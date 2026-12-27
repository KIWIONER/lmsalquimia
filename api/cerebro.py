"""Vercel Python Serverless entrypoint for cerebro-py inside the single lmsalquimia project."""

from __future__ import annotations

import sys
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent
CEREBRO_DIR = ROOT_DIR / "cerebro-py"
if str(CEREBRO_DIR) not in sys.path:
    sys.path.insert(0, str(CEREBRO_DIR))

from main import app as _fastapi_app

PREFIX = "/_cerebro"


class _CerebroPrefixStripper:
    """Strips the `/_cerebro` rewrite prefix when invoked behind Vercel rewrites."""

    def __init__(self, inner_app: Any, prefix: str = PREFIX) -> None:
        self._app = inner_app
        self._prefix = prefix
        self._prefix_bytes = prefix.encode("latin-1")

    async def __call__(
        self,
        scope: dict[str, Any],
        receive: Callable[[], Awaitable[dict[str, Any]]],
        send: Callable[[dict[str, Any]], Awaitable[None]],
    ) -> None:
        if scope.get("type") in ("http", "websocket"):
            path = scope.get("path") or ""
            if path == self._prefix or path.startswith(f"{self._prefix}/"):
                scope = dict(scope)
                new_path = path[len(self._prefix) :] or "/"
                scope["path"] = new_path
                raw_path = scope.get("raw_path")
                if isinstance(raw_path, (bytes, bytearray)) and raw_path.startswith(
                    self._prefix_bytes
                ):
                    stripped = bytes(raw_path[len(self._prefix_bytes) :])
                    scope["raw_path"] = stripped or b"/"
        await self._app(scope, receive, send)


app = _CerebroPrefixStripper(_fastapi_app)
