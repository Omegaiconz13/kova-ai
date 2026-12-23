"""Web reader tool: fetch a URL as Markdown text via the Jina Reader API."""

from __future__ import annotations

import ipaddress
import json
import logging
import socket
import threading
from urllib.parse import urlsplit

import requests

from src.kernel.progress import emit_progress
from src.data_gateway.reads import managed_reader, public_data_read
from src.agent.tools import BaseTool
from src.tools._arguments import boolean_argument
from src.security.scanner import with_security_warnings

logger = logging.getLogger(__name__)

_JINA_PREFIX = "https://r.jina.ai/"
_TIMEOUT = 30
_MAX_LENGTH = 8000
_CACHED_MARKER = "Warning: This is a cached snapshot"
_DNS_TIMEOUT_SECONDS = 2.0
_DNS_MAX_INFLIGHT = 4
_DNS_INFLIGHT = threading.BoundedSemaphore(_DNS_MAX_INFLIGHT)
_DNS_MAX_THREADS = 8
_DNS_LIVE = 0
_DNS_LIVE_LOCK = threading.Lock()
_DNS_UNVERIFIED_PREFIX = "could not verify host"


_INTERNAL_HOST_SUFFIXES = (
    ".localhost", ".local", ".internal", ".home.arpa", ".lan",
    ".intranet", ".corp", ".private", ".localdomain", ".arpa",
)
_INTERNAL_HOSTS = frozenset({"localhost", "metadata", "instance-data"})


def _is_public_address(address: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    """Return whether an address is globally routable and not multicast."""
    mapped = getattr(address, "ipv4_mapped", None)
    if mapped is not None:
        address = mapped
    return not (
        address.is_private
        or address.is_loopback
        or address.is_link_local
        or address.is_multicast
        or address.is_reserved
        or address.is_unspecified
        or not address.is_global
    )


def _resolve_addresses(
    host: str,
) -> tuple[list[ipaddress.IPv4Address | ipaddress.IPv6Address] | None, str]:
    """Resolve ``host`` afresh with a bounded wait and bounded lookup threads.

    Every call resolves the host again so a name that later rebinds to a
    private address is refused. A timed-out lookup returns its permit so a
    hanging resolver cannot disable later reads, while the live-thread cap
    stops abandoned lookups from accumulating without bound.

    Args:
        host: Normalized hostname to resolve.

    Returns:
        ``(addresses, "")`` on success, or ``(None, reason)`` when the lookup
        fails, times out, or returns no addresses.
    """
    global _DNS_LIVE
    if not _DNS_INFLIGHT.acquire(timeout=_DNS_TIMEOUT_SECONDS):
        return None, f"{_DNS_UNVERIFIED_PREFIX}: DNS lookup timed out"
    with _DNS_LIVE_LOCK:
        if _DNS_LIVE >= _DNS_MAX_THREADS:
            _DNS_INFLIGHT.release()
            return None, f"{_DNS_UNVERIFIED_PREFIX}: DNS lookup timed out"
        _DNS_LIVE += 1
    outcome: dict[str, object] = {}
    permit_lock = threading.Lock()
    permit_held = True

    def release_permit() -> None:
        nonlocal permit_held
        with permit_lock:
            if not permit_held:
                return
            permit_held = False
        _DNS_INFLIGHT.release()

    def lookup() -> None:
        global _DNS_LIVE
        try:
            infos = socket.getaddrinfo(host, None, socket.AF_UNSPEC, socket.SOCK_STREAM)
        except OSError:
            outcome["failed"] = True
            return
        finally:
            release_permit()
            with _DNS_LIVE_LOCK:
                _DNS_LIVE -= 1
        resolved: list[ipaddress.IPv4Address | ipaddress.IPv6Address] = []
        for info in infos:
            try:
                resolved.append(ipaddress.ip_address(str(info[4][0]).split("%", 1)[0]))
            except ValueError:
                continue
        outcome["addresses"] = resolved

    thread = threading.Thread(target=lookup, name="read-url-dns", daemon=True)
    try:
        thread.start()
    except RuntimeError:
        release_permit()
        with _DNS_LIVE_LOCK:
            _DNS_LIVE -= 1
        return None, f"{_DNS_UNVERIFIED_PREFIX}: DNS lookup failed"
    thread.join(_DNS_TIMEOUT_SECONDS)
    if thread.is_alive():
        release_permit()
        return None, f"{_DNS_UNVERIFIED_PREFIX}: DNS lookup timed out"
    if outcome.get("failed"):
        return None, f"{_DNS_UNVERIFIED_PREFIX}: DNS lookup failed"
    addresses = outcome.get("addresses")
    if not isinstance(addresses, list) or not addresses:
        return None, f"{_DNS_UNVERIFIED_PREFIX}: no addresses resolved"
    return addresses, ""


def _url_allowed(url: str) -> tuple[bool, str]:
    """Return whether a URL is safe to forward to the remote reader service."""
    try:
        parsed = urlsplit(url.strip())
    except ValueError:
        return False, "target URL is not allowed"

    if parsed.scheme.lower() not in {"http", "https"}:
        return False, "target URL is not allowed"
    if not parsed.hostname:
        return False, "target URL is not allowed"
    if parsed.username or parsed.password:
        return False, "target URL is not allowed"

    host = parsed.hostname.rstrip(".").lower()
    if not host or "%" in host:
        return False, "target URL is not allowed"
    if host in _INTERNAL_HOSTS or any(host.endswith(suffix) for suffix in _INTERNAL_HOST_SUFFIXES):
        return False, "target URL is not allowed"

    ip_host = host.split("%", 1)[0]
    try:
        ip = ipaddress.ip_address(ip_host)
    except ValueError:
        try:
            ip = ipaddress.IPv4Address(socket.inet_aton(ip_host))
        except OSError:
            ip = None
    if ip is not None:
        if not _is_public_address(ip):
            return False, "target URL is not allowed"
        return True, ""

    addresses, error = _resolve_addresses(host)
    if addresses is None:
        return False, error
    if any(not _is_public_address(address) for address in addresses):
        return False, "target URL is not allowed"
    return True, ""


@managed_reader
def read_url(url: str, no_cache: bool = False) -> str:
    """Fetch web page content via the Jina Reader API.

    The full URL (including query string) is sent to the third-party Jina
    Reader service (r.jina.ai); never pass credentials/tokens or private
    addresses. Results may be a cached snapshot.

    Args:
        url: Target URL.
        no_cache: When true, ask the reader for a fresh (uncached) fetch.

    Returns:
        JSON result with title, content, url; ``cached: true`` is added
        when the reader served a stale snapshot.
    """
    target_url = url.strip()
    allowed, error = _url_allowed(target_url)
    if not allowed:
        return json.dumps({"status": "error", "error": error}, ensure_ascii=False)

    try:
        headers = {"Accept": "text/markdown"}
        if no_cache:
            headers["x-no-cache"] = "true"
        emit_progress(
            "fetching",
            message=f"GET {target_url[:60]}{'…' if len(target_url) > 60 else ''}",
        )
        resp = requests.get(
            f"{_JINA_PREFIX}{target_url}",
            headers=headers,
            timeout=_TIMEOUT,
        )
        emit_progress("parsing", message="extracting markdown")
        if resp.status_code != 200:
            logger.warning("read_url upstream HTTP %s: %s", resp.status_code, resp.text[:500])
            return json.dumps({
                "status": "error",
                "error": f"remote reader returned HTTP {resp.status_code}: {resp.text[:500]}",
            }, ensure_ascii=False)

        text = resp.text
        title = ""
        for line in text.split("\n"):
            if line.startswith("Title:"):
                title = line[6:].strip()
                break

        if len(text) > _MAX_LENGTH:
            text = text[:_MAX_LENGTH] + f"\n\n... (truncated, total {len(resp.text)} chars)"

        result = {
            "status": "ok",
            "title": title,
            "url": target_url,
            "content": text,
            "length": len(resp.text),
        }
        if _CACHED_MARKER in resp.text:
            result["cached"] = True
        result = with_security_warnings(result, fields=("content",))
        return json.dumps(result, ensure_ascii=False)

    except requests.Timeout:
        return json.dumps({"status": "error", "error": f"Request timed out ({_TIMEOUT}s)"}, ensure_ascii=False)
    except Exception as exc:
        logger.warning("read_url request failed: %s", exc)
        return json.dumps(
            {"status": "error", "error": f"remote reader request failed: {exc}"},
            ensure_ascii=False,
        )


class WebReaderTool(BaseTool):
    """Web reader tool."""

    name = "read_url"
    background_safe = True
    description = "Fetch web page content: provide a URL and receive the page as Markdown text. Useful for reading docs, articles, API references, etc."
    catalog_summary = (
        "Fetch a web page by URL and return it as Markdown text; find URLs first with web_search."
    )
    parameters = {
        "type": "object",
        "properties": {
            "url": {"type": "string", "description": "URL of the web page to read"},
            "no_cache": {
                "type": "boolean",
                "description": (
                    "Request a fresh (uncached) fetch. Use only when the prior "
                    "read explicitly reported cached=true or the task genuinely "
                    "requires newer data. Never set no_cache merely because a "
                    "previous result was compacted or replayed."
                ),
                "default": False,
            },
        },
        "required": ["url"],
    }
    repeatable = True
    # Normal repeated reads remain allowed while the prior payload is visible.
    # If compaction removes an exact successful read, AgentRuntime may restore the
    # run-scoped result instead of hitting Jina/the origin again. ``no_cache``
    # remains the explicit freshness escape hatch and bypasses that replay.
    replay_after_compaction = True

    @public_data_read(cacheable=False)
    def execute(self, **kwargs) -> str:
        """Fetch web page."""
        try:
            no_cache = boolean_argument(kwargs.get("no_cache", False), field="no_cache")
        except ValueError as exc:
            return json.dumps({"status": "error", "error": str(exc)}, ensure_ascii=False)
        return read_url(kwargs["url"], no_cache=no_cache)
