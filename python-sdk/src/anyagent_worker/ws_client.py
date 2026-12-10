"""Async WebSocket client abstraction.

Uses `websockets` when installed; falls back cleanly to a pure-stdlib asyncio
RFC 6455 client (`ws://` and `wss://`, client masking, ping/pong, close codes,
and custom handshake headers) so the SDK works even in minimal/air-gapped Python
environments.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import os
import ssl
import struct
from typing import Dict, Optional, Tuple, Union
from urllib.parse import urlparse

_WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"


class WebSocketClosed(Exception):
    def __init__(self, code: int = 1000, reason: str = "") -> None:
        super().__init__(f"WebSocket closed (code={code}, reason={reason!r})")
        self.code = code
        self.reason = reason


class AsyncWebSocket:
    """Minimal unified interface over `websockets` or stdlib RFC 6455 transport."""

    async def send_text(self, text: str) -> None:
        raise NotImplementedError

    async def recv(self) -> Union[str, bytes]:
        raise NotImplementedError

    async def close(self, code: int = 1000, reason: str = "") -> None:
        raise NotImplementedError


class _WebsocketsAdapter(AsyncWebSocket):
    def __init__(self, conn: object) -> None:
        self._conn = conn

    async def send_text(self, text: str) -> None:
        await self._conn.send(text)  # type: ignore[attr-defined]

    async def recv(self) -> Union[str, bytes]:
        try:
            return await self._conn.recv()  # type: ignore[attr-defined]
        except Exception as exc:
            code = getattr(exc, "code", None)
            if code is None:
                rcvd = getattr(exc, "rcvd", None)
                code = getattr(rcvd, "code", 1006) if rcvd is not None else 1006
            reason = getattr(exc, "reason", "") or ""
            raise WebSocketClosed(int(code), str(reason)) from exc

    async def close(self, code: int = 1000, reason: str = "") -> None:
        try:
            await self._conn.close(code=code, reason=reason)  # type: ignore[attr-defined]
        except Exception:
            pass


class _StdlibWebSocket(AsyncWebSocket):
    """Lightweight RFC 6455 asyncio client (text/binary/ping/pong/close)."""

    def __init__(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        self._reader = reader
        self._writer = writer
        self._write_lock = asyncio.Lock()
        self._closed = False

    @classmethod
    async def connect(
        cls,
        url: str,
        headers: Optional[Dict[str, str]] = None,
        ssl_context: Optional[ssl.SSLContext] = None,
        timeout: float = 15.0,
    ) -> "_StdlibWebSocket":
        parsed = urlparse(url)
        if parsed.scheme not in ("ws", "wss"):
            raise ValueError(f"Unsupported WebSocket URL scheme: {parsed.scheme}")
        host = parsed.hostname or "127.0.0.1"
        port = parsed.port or (443 if parsed.scheme == "wss" else 80)
        path = parsed.path or "/"
        if parsed.query:
            path = f"{path}?{parsed.query}"

        ssl_arg: Optional[Union[bool, ssl.SSLContext]] = None
        if parsed.scheme == "wss":
            ssl_arg = ssl_context if ssl_context is not None else ssl.create_default_context()

        reader, writer = await asyncio.wait_for(
            asyncio.open_connection(host, port, ssl=ssl_arg),
            timeout=timeout,
        )

        key = base64.b64encode(os.urandom(16)).decode("ascii")
        host_header = f"{host}:{port}" if parsed.port else host
        req_lines = [
            f"GET {path} HTTP/1.1",
            f"Host: {host_header}",
            "Upgrade: websocket",
            "Connection: Upgrade",
            f"Sec-WebSocket-Key: {key}",
            "Sec-WebSocket-Version: 13",
        ]
        for k, v in (headers or {}).items():
            req_lines.append(f"{k}: {v}")
        req_bytes = ("\r\n".join(req_lines) + "\r\n\r\n").encode("utf-8")
        writer.write(req_bytes)
        await writer.drain()

        status_line = await asyncio.wait_for(reader.readline(), timeout=timeout)
        if not status_line.startswith(b"HTTP/1.1 101"):
            writer.close()
            raise ConnectionError(f"WebSocket upgrade rejected: {status_line.decode('utf-8', 'replace').strip()}")

        resp_headers: Dict[str, str] = {}
        while True:
            line = await asyncio.wait_for(reader.readline(), timeout=timeout)
            if line in (b"\r\n", b"\n", b""):
                break
            decoded = line.decode("latin-1").strip()
            if ":" in decoded:
                hk, hv = decoded.split(":", 1)
                resp_headers[hk.strip().lower()] = hv.strip()

        expected_accept = base64.b64encode(
            hashlib.sha1((key + _WS_GUID).encode("ascii")).digest()
        ).decode("ascii")
        if resp_headers.get("sec-websocket-accept") != expected_accept:
            writer.close()
            raise ConnectionError("Invalid Sec-WebSocket-Accept header")

        return cls(reader, writer)

    async def _send_frame(self, opcode: int, payload: bytes) -> None:
        if self._closed:
            raise WebSocketClosed(1006, "socket already closed")
        mask = os.urandom(4)
        length = len(payload)
        header = bytearray([0x80 | (opcode & 0x0F)])
        if length < 126:
            header.append(0x80 | length)
        elif length < 65536:
            header.append(0x80 | 126)
            header.extend(struct.pack("!H", length))
        else:
            header.append(0x80 | 127)
            header.extend(struct.pack("!Q", length))
        header.extend(mask)
        masked = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))
        async with self._write_lock:
            self._writer.write(bytes(header) + masked)
            await self._writer.drain()

    async def send_text(self, text: str) -> None:
        await self._send_frame(0x1, text.encode("utf-8"))

    async def _read_frame(self) -> Tuple[bool, int, bytes]:
        try:
            hdr = await self._reader.readexactly(2)
        except (asyncio.IncompleteReadError, ConnectionError) as exc:
            self._closed = True
            raise WebSocketClosed(1006, "connection closed") from exc
        fin = bool(hdr[0] & 0x80)
        opcode = hdr[0] & 0x0F
        masked = bool(hdr[1] & 0x80)
        length = hdr[1] & 0x7F
        if length == 126:
            length = struct.unpack("!H", await self._reader.readexactly(2))[0]
        elif length == 127:
            length = struct.unpack("!Q", await self._reader.readexactly(8))[0]
        mask_key = await self._reader.readexactly(4) if masked else b""
        data = await self._reader.readexactly(length) if length else b""
        if masked:
            data = bytes(b ^ mask_key[i & 3] for i, b in enumerate(data))
        return fin, opcode, data

    async def recv(self) -> Union[str, bytes]:
        fragments: list[bytes] = []
        msg_opcode: Optional[int] = None
        while True:
            fin, opcode, data = await self._read_frame()
            if opcode == 0x9:  # ping -> pong
                await self._send_frame(0xA, data)
                continue
            if opcode == 0xA:  # pong
                continue
            if opcode == 0x8:  # close
                code = 1005
                reason = ""
                if len(data) >= 2:
                    code = struct.unpack("!H", data[:2])[0]
                    reason = data[2:].decode("utf-8", "replace")
                await self.close(code, reason)
                raise WebSocketClosed(code, reason)
            if opcode in (0x1, 0x2):
                msg_opcode = opcode
                fragments = [data]
            elif opcode == 0x0 and msg_opcode is not None:
                fragments.append(data)
            else:
                continue
            if fin and msg_opcode is not None:
                full = b"".join(fragments)
                return full.decode("utf-8") if msg_opcode == 0x1 else full

    async def close(self, code: int = 1000, reason: str = "") -> None:
        if self._closed:
            return
        self._closed = True
        try:
            payload = struct.pack("!H", code) + reason.encode("utf-8")[:120]
            mask = os.urandom(4)
            hdr = bytes([0x88, 0x80 | len(payload)]) + mask
            masked = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))
            self._writer.write(hdr + masked)
            await self._writer.drain()
        except Exception:
            pass
        try:
            self._writer.close()
        except Exception:
            pass


async def connect_ws(
    url: str,
    headers: Optional[Dict[str, str]] = None,
    ssl_context: Optional[ssl.SSLContext] = None,
) -> AsyncWebSocket:
    """Connect to Hub WebSocket using `websockets` if installed, else stdlib RFC 6455."""
    try:
        import websockets  # type: ignore[import-not-found]

        kwargs: Dict[str, object] = {}
        if headers:
            kwargs["additional_headers"] = headers
        if ssl_context is not None and url.startswith("wss://"):
            kwargs["ssl"] = ssl_context
        conn = await websockets.connect(url, **kwargs)
        return _WebsocketsAdapter(conn)
    except ImportError:
        return await _StdlibWebSocket.connect(url, headers=headers, ssl_context=ssl_context)
