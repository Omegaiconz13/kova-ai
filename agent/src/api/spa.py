"""Static-file serving rules for the bundled single-page application."""

from __future__ import annotations

from pathlib import PurePosixPath
from typing import Any

from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException

_STATIC_ASSET_SUFFIXES = frozenset(
    {
        ".avif",
        ".css",
        ".eot",
        ".gif",
        ".ico",
        ".jpeg",
        ".jpg",
        ".js",
        ".json",
        ".map",
        ".mjs",
        ".mp3",
        ".mp4",
        ".otf",
        ".pdf",
        ".png",
        ".svg",
        ".ttf",
        ".txt",
        ".wasm",
        ".webm",
        ".webmanifest",
        ".webp",
        ".woff",
        ".woff2",
        ".xml",
    }
)


class SPAStaticFiles(StaticFiles):
    """Serve index.html for browser refreshes on client-side routes."""

    async def get_response(self, path: str, scope: dict[str, Any]):
        try:
            return await super().get_response(path, scope)
        except StarletteHTTPException as exc:
            if exc.status_code != 404:
                raise
            normalized = path.lstrip("/")
            if normalized == "api" or normalized.startswith("api/"):
                raise
            if normalized.startswith("assets/") or (
                PurePosixPath(normalized).suffix.lower() in _STATIC_ASSET_SUFFIXES
            ):
                raise
            return await super().get_response("index.html", scope)
