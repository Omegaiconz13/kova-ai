"""Security tests for the web reader tool."""

from __future__ import annotations

import json
import socket
import time
from types import SimpleNamespace

import pytest

from src.tools import web_reader_tool


@pytest.fixture(autouse=True)
def _clear_dns_cache():
    with web_reader_tool._DNS_CACHE_LOCK:
        web_reader_tool._DNS_CACHE.clear()
    yield
    with web_reader_tool._DNS_CACHE_LOCK:
        web_reader_tool._DNS_CACHE.clear()


@pytest.mark.parametrize(
    "url",
    [
        "",
        "file:///etc/passwd",
        "ftp://example.com/report",
        "https:///missing-host",
        "https://user:pass@example.com/private",
        "http://localhost:8899/health",
        "http://api.localhost/health",
        "http://service.local/status",
        "http://127.0.0.1:8899/health",
        "http://0.0.0.0:8899/health",
        "http://10.0.0.5/metadata",
        "http://172.16.0.5/metadata",
        "http://192.168.1.5/metadata",
        "http://169.254.169.254/latest/meta-data",
        "http://224.0.0.1/",
        "http://[::1]/",
        "http://[fc00::1]/",
        "http://[fe80::1]/",
    ],
)
def test_read_url_rejects_non_public_targets_without_network(
    monkeypatch: pytest.MonkeyPatch, url: str,
) -> None:
    def fail_get(*_args: object, **_kwargs: object) -> None:
        raise AssertionError("requests.get should not be called for blocked URLs")

    monkeypatch.setattr(web_reader_tool.requests, "get", fail_get)

    result = json.loads(web_reader_tool.read_url(url))

    assert result["status"] == "error"
    assert "target URL is not allowed" in result["error"]


def test_read_url_allows_public_http_targets(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[dict[str, object]] = []

    def fake_get(url: str, **kwargs: object) -> SimpleNamespace:
        calls.append({"url": url, **kwargs})
        return SimpleNamespace(
            status_code=200,
            text="Title: Example\n\n# Example\n\nPublic content",
        )

    monkeypatch.setattr(web_reader_tool.requests, "get", fake_get)
    monkeypatch.setattr(
        web_reader_tool.socket,
        "getaddrinfo",
        lambda *args, **kwargs: [
            (web_reader_tool.socket.AF_INET, web_reader_tool.socket.SOCK_STREAM, 6, "", ("93.184.216.34", 0))
        ],
    )

    result = json.loads(web_reader_tool.read_url("https://example.com/docs?x=1"))

    assert result["status"] == "ok"
    assert result["title"] == "Example"
    assert result["url"] == "https://example.com/docs?x=1"
    assert calls == [
        {
            "url": "https://r.jina.ai/https://example.com/docs?x=1",
            "headers": {"Accept": "text/markdown"},
            "timeout": 30,
        }
    ]


@pytest.mark.parametrize(
    "url",
    [
        "http://2130706433/",
        "http://0x7f000001/",
        "http://0177.0.0.1/",
        "http://[::ffff:127.0.0.1]/",
        "http://metadata.google.internal/",
        "http://service.internal/",
        "http://instance-data/",
    ],
)
def test_read_url_rejects_non_canonical_and_internal_hosts(
    monkeypatch: pytest.MonkeyPatch, url: str,
) -> None:
    def fail_get(*_args: object, **_kwargs: object) -> None:
        raise AssertionError("requests.get should not be called for blocked URLs")

    monkeypatch.setattr(web_reader_tool.requests, "get", fail_get)
    monkeypatch.setattr(
        web_reader_tool.socket,
        "getaddrinfo",
        lambda *args, **kwargs: pytest.fail("internal hosts must not be resolved"),
    )

    result = json.loads(web_reader_tool.read_url(url))

    assert result["status"] == "error"
    assert "target URL is not allowed" in result["error"]


@pytest.mark.parametrize(
    ("host", "address"),
    [
        ("127.0.0.1.nip.io", "127.0.0.1"),
        ("169.254.169.254.nip.io", "169.254.169.254"),
        ("rebind.example", "10.0.0.5"),
        ("mesh.example", "100.64.0.1"),
    ],
)
def test_read_url_rejects_dns_names_resolving_to_non_public_addresses(
    monkeypatch: pytest.MonkeyPatch, host: str, address: str,
) -> None:
    def fail_get(*_args: object, **_kwargs: object) -> None:
        raise AssertionError("requests.get should not be called for blocked URLs")

    monkeypatch.setattr(web_reader_tool.requests, "get", fail_get)
    monkeypatch.setattr(
        web_reader_tool.socket,
        "getaddrinfo",
        lambda *args, **kwargs: [
            (web_reader_tool.socket.AF_INET, web_reader_tool.socket.SOCK_STREAM, 6, "", (address, 0))
        ],
    )

    result = json.loads(web_reader_tool.read_url(f"http://{host}/"))

    assert result["status"] == "error"
    assert "target URL is not allowed" in result["error"]


def test_read_url_reports_unverifiable_host_on_dns_failure(monkeypatch: pytest.MonkeyPatch) -> None:
    def fail_get(*_args: object, **_kwargs: object) -> None:
        raise AssertionError("requests.get should not be called for unresolvable hosts")

    def raise_gaierror(*_args: object, **_kwargs: object) -> None:
        raise socket.gaierror("not found")

    monkeypatch.setattr(web_reader_tool.requests, "get", fail_get)
    monkeypatch.setattr(web_reader_tool.socket, "getaddrinfo", raise_gaierror)

    result = json.loads(web_reader_tool.read_url("http://unresolvable.example/"))

    assert result["status"] == "error"
    assert "could not verify host" in result["error"]
    assert "target URL is not allowed" not in result["error"]


def test_read_url_caches_dns_lookups(monkeypatch: pytest.MonkeyPatch) -> None:
    lookups: list[str] = []

    def fake_getaddrinfo(host: str, *_args: object, **_kwargs: object) -> list[tuple]:
        lookups.append(host)
        return [
            (web_reader_tool.socket.AF_INET, web_reader_tool.socket.SOCK_STREAM, 6, "", ("93.184.216.34", 0))
        ]

    def fake_get(url: str, **_kwargs: object) -> SimpleNamespace:
        return SimpleNamespace(status_code=200, text="Title: Example\n\n# Example\n\nContent")

    monkeypatch.setattr(web_reader_tool.socket, "getaddrinfo", fake_getaddrinfo)
    monkeypatch.setattr(web_reader_tool.requests, "get", fake_get)

    first = json.loads(web_reader_tool.read_url("https://example.com/one"))
    second = json.loads(web_reader_tool.read_url("https://example.com/two"))

    assert first["status"] == "ok" and second["status"] == "ok"
    assert lookups == ["example.com"]


def test_read_url_bounds_dns_lookup_wait(monkeypatch: pytest.MonkeyPatch) -> None:
    def fail_get(*_args: object, **_kwargs: object) -> None:
        raise AssertionError("requests.get should not be called when DNS timed out")

    def slow_getaddrinfo(*_args: object, **_kwargs: object) -> list[tuple]:
        time.sleep(1.0)
        return [
            (web_reader_tool.socket.AF_INET, web_reader_tool.socket.SOCK_STREAM, 6, "", ("93.184.216.34", 0))
        ]

    monkeypatch.setattr(web_reader_tool, "_DNS_TIMEOUT_SECONDS", 0.05)
    monkeypatch.setattr(web_reader_tool.requests, "get", fail_get)
    monkeypatch.setattr(web_reader_tool.socket, "getaddrinfo", slow_getaddrinfo)

    started = time.monotonic()
    result = json.loads(web_reader_tool.read_url("http://slow-dns.example/"))
    elapsed = time.monotonic() - started

    assert result["status"] == "error"
    assert "could not verify host" in result["error"]
    assert elapsed < 0.8
