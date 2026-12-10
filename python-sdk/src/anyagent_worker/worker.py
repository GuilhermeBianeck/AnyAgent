"""Async Protocol v3 Worker & parallel `TaskHandle` for Python agents."""

from __future__ import annotations

import asyncio
import json
import os
import secrets
import signal
import ssl
from pathlib import Path
from typing import Any, Awaitable, Callable, Dict, List, Optional

from .crypto import (
    KeyPair,
    fingerprint_from_spki_hex,
    generate_keypair,
    keypair_from_private_hex,
    save_credentials_env,
    verify_hub_signature,
)
from .protocol import (
    CLOSE_CODE_REVOKED,
    PROTOCOL_VERSION,
    AgentSpec,
    JoinOffer,
    is_loopback_ws_url,
    parse_join_uri,
)
from .ws_client import AsyncWebSocket, WebSocketClosed, connect_ws


def _extract_current_intent(context: str) -> str:
    marker = "[Current task]\n"
    idx = context.rfind(marker)
    if idx >= 0:
        return context[idx + len(marker) :]
    return context


class TaskHandle:
    """Per-execution handle passed into async `@worker.agent(...)` handlers."""

    def __init__(
        self,
        *,
        worker: "Worker",
        agent_name: str,
        task_id: str,
        execution_id: Optional[str],
        intent: str,
        tool_args: Optional[Dict[str, Any]] = None,
        cwd: Optional[str] = None,
    ) -> None:
        self._worker = worker
        self.agent_name = agent_name
        self.task_id = task_id
        self.execution_id = execution_id
        self.context = intent
        self.intent = _extract_current_intent(intent)
        self.tool_args = tool_args or {}
        self.cwd = cwd
        self._terminal_sent = False

    async def status(self, text: str) -> None:
        await self._worker._send_output(self.task_id, "status", {"text": text}, self.execution_id)

    async def progress(self, current: int, total: Optional[int] = None, label: str = "") -> None:
        payload: Dict[str, Any] = {"current": current}
        if total is not None:
            payload["total"] = total
        if label:
            payload["label"] = label
        await self._worker._send_output(self.task_id, "progress", payload, self.execution_id)

    async def chunk(self, stream: str, text: str) -> None:
        if stream not in ("stdout", "stderr", "tty"):
            stream = "stdout"
        await self._worker._send_rpc(
            "chunk",
            {
                "taskId": self.task_id,
                **({"executionId": self.execution_id} if self.execution_id else {}),
                "stream": stream,
                "text": text,
            },
        )

    async def result(self, text: str) -> None:
        if self._terminal_sent:
            return
        self._terminal_sent = True
        await self._worker._send_output(self.task_id, "result", {"text": text}, self.execution_id)

    async def error(self, message: str) -> None:
        if self._terminal_sent:
            return
        self._terminal_sent = True
        await self._worker._send_output(self.task_id, "error", {"message": message}, self.execution_id)


class Worker:
    """Async AnyAgent Protocol v3 Worker with mutual Ed25519 auth & parallel TaskHandles."""

    def __init__(
        self,
        hub_url: str,
        *,
        name: str = "python-worker",
        description: str = "",
        max_concurrency: int = 4,
        pair_code: Optional[str] = None,
        ws_secret: Optional[str] = None,
        node_id: Optional[str] = None,
        private_key_hex: Optional[str] = None,
        hub_fingerprint: Optional[str] = None,
        require_tls: Optional[bool] = None,
        credentials_path: Optional[Path] = None,
        ssl_context: Optional[ssl.SSLContext] = None,
    ) -> None:
        self.hub_url = hub_url
        self.name = name
        self.description = description
        self.max_concurrency = max(1, min(64, int(max_concurrency)))
        self.pair_code = pair_code or os.environ.get("PAIR_CODE")
        self.ws_secret = ws_secret or os.environ.get("WS_SECRET")
        self.node_id = node_id or os.environ.get("NODE_ID")
        self.hub_fingerprint = (hub_fingerprint or os.environ.get("HUB_FINGERPRINT") or "").strip().lower() or None
        self.require_tls = require_tls if require_tls is not None else (os.environ.get("REQUIRE_TLS") == "1")
        self.credentials_path = credentials_path
        self.ssl_context = ssl_context

        priv = private_key_hex or os.environ.get("PRIVATE_KEY_HEX")
        self._keypair: KeyPair = keypair_from_private_hex(priv) if priv else generate_keypair()

        self._agents: Dict[str, AgentSpec] = {}
        self._ws: Optional[AsyncWebSocket] = None
        self._rpc_seq = 0
        self._active_tasks: Dict[str, asyncio.Task[None]] = {}
        self._task_ids_by_key: Dict[str, str] = {}
        self._exec_ids_by_key: Dict[str, str] = {}
        self._stop_event = asyncio.Event()
        self._ready_event = asyncio.Event()
        self._revoked = False

    @classmethod
    def from_join_uri(
        cls,
        join_uri: str,
        *,
        name: str = "python-worker",
        description: str = "",
        max_concurrency: int = 4,
        credentials_path: Optional[Path] = None,
        ssl_context: Optional[ssl.SSLContext] = None,
    ) -> "Worker":
        offer: JoinOffer = parse_join_uri(join_uri)
        return cls(
            offer.url,
            name=name,
            description=description,
            max_concurrency=max_concurrency,
            pair_code=offer.code,
            ws_secret=offer.ws_secret,
            hub_fingerprint=offer.hub_fingerprint,
            credentials_path=credentials_path,
            ssl_context=ssl_context,
        )

    def agent(
        self,
        name: str,
        *,
        description: str = "",
        capabilities: Optional[List[str]] = None,
        driver: str = "http",
        concurrency: int = 1,
        resource_lock: Optional[str] = None,
        sandbox: str = "standard",
        context_aware: bool = True,
        input_schema: Optional[Dict[str, Any]] = None,
    ) -> Callable[[Callable[[TaskHandle], Awaitable[Optional[str]]]], Callable[[TaskHandle], Awaitable[Optional[str]]]]:
        def decorator(fn: Callable[[TaskHandle], Awaitable[Optional[str]]]) -> Callable[[TaskHandle], Awaitable[Optional[str]]]:
            self.register_agent(
                AgentSpec(
                    name=name,
                    handler=fn,
                    description=description,
                    capabilities=capabilities or [],
                    driver=driver,
                    concurrency=concurrency,
                    resource_lock=resource_lock,
                    sandbox=sandbox,
                    context_aware=context_aware,
                    input_schema=input_schema,
                )
            )
            return fn

        return decorator

    def register_agent(self, spec: AgentSpec) -> None:
        self._agents[spec.name] = spec

    @property
    def private_key_hex(self) -> str:
        return self._keypair.private_key_hex

    @property
    def public_key_hex(self) -> str:
        return self._keypair.public_key_hex

    async def wait_until_ready(self, timeout: float = 15.0) -> None:
        await asyncio.wait_for(self._ready_event.wait(), timeout=timeout)

    def request_stop(self) -> None:
        self._stop_event.set()

    def _next_id(self) -> int:
        self._rpc_seq += 1
        return self._rpc_seq

    async def _send_rpc(self, method: str, params: Dict[str, Any], req_id: Optional[int] = None) -> None:
        if not self._ws:
            return
        msg: Dict[str, Any] = {"jsonrpc": "2.0", "method": method, "params": params}
        if req_id is not None:
            msg["id"] = req_id
        await self._ws.send_text(json.dumps(msg))

    async def _send_output(
        self,
        task_id: str,
        out_type: str,
        payload: Dict[str, Any],
        execution_id: Optional[str] = None,
    ) -> None:
        params: Dict[str, Any] = {"taskId": task_id, "type": out_type, "payload": payload}
        if execution_id:
            params["executionId"] = execution_id
        await self._send_rpc("output", params)

    async def _send_spawn_result(
        self,
        success: bool,
        *,
        task_id: Optional[str] = None,
        execution_id: Optional[str] = None,
        error: Optional[str] = None,
    ) -> None:
        params: Dict[str, Any] = {"success": success}
        if success:
            params["pid"] = os.getpid()
        if error:
            params["error"] = error
        if task_id:
            params["taskId"] = task_id
        if execution_id:
            params["executionId"] = execution_id
        await self._send_rpc("spawn_result", params)

    async def _send_exit(self, code: int, task_id: Optional[str] = None, execution_id: Optional[str] = None) -> None:
        params: Dict[str, Any] = {"code": code}
        if task_id:
            params["taskId"] = task_id
        if execution_id:
            params["executionId"] = execution_id
        await self._send_rpc("exit", params)

    def _verify_hub_identity(self, params: Dict[str, Any], client_nonce: str) -> None:
        hub_pub = params.get("hubPublicKey")
        hub_fp = params.get("hubFingerprint")
        hub_sig = params.get("hubSignature")

        if self.hub_fingerprint:
            if not isinstance(hub_pub, str) or not isinstance(hub_sig, str):
                raise PermissionError("Hub did not return Ed25519 identity proof matching pinned hub_fingerprint")
            if not verify_hub_signature(hub_pub, self.hub_fingerprint, client_nonce, hub_sig):
                raise PermissionError("Hub Ed25519 signature or pinned fingerprint mismatch (possible MITM)")
        elif isinstance(hub_pub, str) and isinstance(hub_sig, str):
            computed_fp = fingerprint_from_spki_hex(hub_pub)
            if isinstance(hub_fp, str) and hub_fp.lower() != computed_fp.lower():
                raise PermissionError("Hub fingerprint does not match hubPublicKey")
            if not verify_hub_signature(hub_pub, computed_fp, client_nonce, hub_sig):
                raise PermissionError("Hub Ed25519 signature failed verification")
            self.hub_fingerprint = computed_fp

    async def _declare(self) -> None:
        req_id = self._next_id()
        await self._send_rpc(
            "declare",
            {
                "name": self.name,
                "description": self.description,
                "protocolVersion": PROTOCOL_VERSION,
                "maxConcurrency": self.max_concurrency,
                "agents": [a.to_wire_declaration() for a in self._agents.values()],
            },
            req_id=req_id,
        )

    def _persist_credentials(self) -> None:
        if not self.credentials_path:
            return
        save_credentials_env(
            self.credentials_path,
            node_id=self.node_id,
            private_key_hex=self._keypair.private_key_hex,
            hub_fingerprint=self.hub_fingerprint,
            hub_url=self.hub_url,
            ws_secret=self.ws_secret,
        )

    async def _handle_spawn(self, params: Dict[str, Any]) -> None:
        agent_name = params.get("agentName") or params.get("binary")
        task_id = params.get("taskId")
        execution_id = params.get("executionId")
        intent = params.get("context") or ""
        tool_args = params.get("toolArgs") if isinstance(params.get("toolArgs"), dict) else {}
        cwd = params.get("cwd") if isinstance(params.get("cwd"), str) else None

        if not isinstance(agent_name, str) or agent_name not in self._agents:
            await self._send_spawn_result(
                False,
                task_id=task_id,
                execution_id=execution_id,
                error=f"Unknown Python worker agent: {agent_name!r}",
            )
            return

        spec = self._agents[agent_name]
        handle_key = str(execution_id or task_id or f"run_{self._next_id()}")
        handle = TaskHandle(
            worker=self,
            agent_name=spec.name,
            task_id=str(task_id or handle_key),
            execution_id=str(execution_id) if execution_id else None,
            intent=str(intent),
            tool_args=tool_args,
            cwd=cwd,
        )

        await self._send_spawn_result(True, task_id=handle.task_id, execution_id=handle.execution_id)

        async def _runner() -> None:
            exit_code = 0
            try:
                ret = await spec.handler(handle)
                if not handle._terminal_sent:
                    await handle.result(ret if isinstance(ret, str) else "")
            except asyncio.CancelledError:
                exit_code = 137
                raise
            except Exception as exc:
                exit_code = 1
                if not handle._terminal_sent:
                    await handle.error(str(exc))
            finally:
                self._active_tasks.pop(handle_key, None)
                self._task_ids_by_key.pop(handle_key, None)
                self._exec_ids_by_key.pop(handle_key, None)
                try:
                    await self._send_exit(exit_code, task_id=handle.task_id, execution_id=handle.execution_id)
                except Exception:
                    pass

        task = asyncio.create_task(_runner(), name=f"anyagent:{spec.name}:{handle_key}")
        self._active_tasks[handle_key] = task
        self._task_ids_by_key[handle_key] = handle.task_id
        if handle.execution_id:
            self._exec_ids_by_key[handle_key] = handle.execution_id

    async def _handle_kill(self, params: Dict[str, Any]) -> None:
        exec_id = params.get("executionId") if isinstance(params, dict) else None
        if isinstance(exec_id, str) and exec_id:
            t = self._active_tasks.get(exec_id)
            if t and not t.done():
                t.cancel()
            return
        for t in list(self._active_tasks.values()):
            if not t.done():
                t.cancel()

    async def _run_session(self) -> None:
        if self.require_tls and self.hub_url.startswith("ws://") and not is_loopback_ws_url(self.hub_url):
            raise PermissionError(f"Refusing insecure plaintext ws:// for non-loopback Hub URL: {self.hub_url}")

        headers: Dict[str, str] = {}
        if self.ws_secret:
            headers["X-WS-Secret"] = self.ws_secret

        self._ready_event.clear()
        ws = await connect_ws(self.hub_url, headers=headers, ssl_context=self.ssl_context)
        self._ws = ws
        client_nonce = secrets.token_hex(32)
        auth_req_id: Optional[int] = None
        declare_req_id: Optional[int] = None

        async def _send_declare() -> int:
            rid = self._next_id()
            await self._send_rpc(
                "declare",
                {
                    "name": self.name,
                    "description": self.description,
                    "protocolVersion": PROTOCOL_VERSION,
                    "maxConcurrency": self.max_concurrency,
                    "agents": [a.to_wire_declaration() for a in self._agents.values()],
                },
                req_id=rid,
            )
            return rid

        try:
            if self.node_id:
                await self._send_rpc(
                    "auth",
                    {"nodeId": self.node_id, "clientNonce": client_nonce},
                    req_id=self._next_id(),
                )
            elif self.pair_code:
                await self._send_rpc(
                    "pair",
                    {
                        "code": self.pair_code,
                        "publicKey": self._keypair.public_key_hex,
                        "name": self.name,
                        "description": self.description,
                        "clientNonce": client_nonce,
                    },
                    req_id=self._next_id(),
                )
            else:
                raise ValueError("Worker requires either node_id (already paired) or pair_code / join_uri")

            while not self._stop_event.is_set():
                recv_task = asyncio.create_task(ws.recv())
                stop_task = asyncio.create_task(self._stop_event.wait())
                done, pending = await asyncio.wait(
                    {recv_task, stop_task},
                    return_when=asyncio.FIRST_COMPLETED,
                )
                for p in pending:
                    p.cancel()
                    try:
                        await p
                    except asyncio.CancelledError:
                        pass
                if stop_task in done:
                    break

                raw = recv_task.result()
                if isinstance(raw, bytes):
                    continue
                msg = json.loads(raw)
                method = msg.get("method")
                params = msg.get("params") if isinstance(msg.get("params"), dict) else {}

                if method == "pair_result":
                    if not params.get("success"):
                        raise PermissionError(f"Pairing rejected: {params.get('error', 'unknown')}")
                    self._verify_hub_identity(params, client_nonce)
                    self.node_id = str(params["nodeId"])
                    self.pair_code = None
                    self._persist_credentials()
                    declare_req_id = await _send_declare()

                elif method == "auth_challenge":
                    self._verify_hub_identity(params, client_nonce)
                    challenge = str(params["challenge"])
                    signature = self._keypair.sign_challenge(challenge)
                    auth_req_id = self._next_id()
                    await self._send_rpc(
                        "auth_response",
                        {
                            "nodeId": self.node_id,
                            "challenge": challenge,
                            "signature": signature,
                            "activeTaskIds": list(self._task_ids_by_key.values()),
                            "activeExecutions": list(self._exec_ids_by_key.values()),
                        },
                        req_id=auth_req_id,
                    )

                elif method == "auth_result":
                    if not params.get("success"):
                        raise PermissionError(f"Auth rejected: {params.get('error', 'unknown')}")
                    declare_req_id = await _send_declare()

                elif auth_req_id is not None and msg.get("id") == auth_req_id:
                    auth_req_id = None
                    if "error" in msg:
                        err_obj = msg["error"]
                        raise PermissionError(f"Auth failed: {err_obj}")
                    res_obj = msg.get("result") if isinstance(msg.get("result"), dict) else {}
                    if not res_obj.get("success"):
                        raise PermissionError(f"Auth rejected: {res_obj.get('error', 'unknown')}")
                    declare_req_id = await _send_declare()

                elif method == "spawn":
                    await self._handle_spawn(params)

                elif method == "kill":
                    await self._handle_kill(params)

                elif declare_req_id is not None and msg.get("id") == declare_req_id:
                    if "error" in msg:
                        raise RuntimeError(f"declare failed: {msg['error']}")
                    self._ready_event.set()

                elif "error" in msg and msg.get("result") is None:
                    err_obj = msg["error"]
                    code = err_obj.get("code") if isinstance(err_obj, dict) else None
                    message = err_obj.get("message") if isinstance(err_obj, dict) else str(err_obj)
                    if code in (-32001, -32002, -32003, -32006):
                        raise PermissionError(f"Hub error ({code}): {message}")
        finally:
            await ws.close(1000, "worker shutdown")
            self._ws = None

    async def run_forever(self, *, install_signal_handlers: bool = False, reconnect: bool = True) -> None:
        if install_signal_handlers:
            loop = asyncio.get_running_loop()
            for sig in (signal.SIGINT, signal.SIGTERM):
                try:
                    loop.add_signal_handler(sig, self.request_stop)
                except (NotImplementedError, RuntimeError):
                    pass

        backoff = 0.5
        try:
            while not self._stop_event.is_set() and not self._revoked:
                try:
                    await self._run_session()
                    if not reconnect:
                        break
                    backoff = 0.5
                except WebSocketClosed as closed:
                    if closed.code == CLOSE_CODE_REVOKED:
                        self._revoked = True
                        break
                    if not reconnect or self._stop_event.is_set():
                        break
                    await asyncio.sleep(backoff)
                    backoff = min(15.0, backoff * 2)
                except PermissionError:
                    raise
                except Exception:
                    if not reconnect or self._stop_event.is_set():
                        raise
                    await asyncio.sleep(backoff)
                    backoff = min(15.0, backoff * 2)
        finally:
            for t in list(self._active_tasks.values()):
                if not t.done():
                    t.cancel()
            if self._active_tasks:
                await asyncio.gather(*self._active_tasks.values(), return_exceptions=True)
