"""Unit & Live Cross-Language E2E tests for `anyagent-worker` (Python SDK <-> Real TypeScript Hub)."""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
import urllib.request
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SRC_DIR = REPO_ROOT / "python-sdk" / "src"
if str(SRC_DIR) not in sys.path:
    sys.path.insert(0, str(SRC_DIR))

from anyagent_worker import (  # noqa: E402
    TaskHandle,
    Worker,
    fingerprint_from_spki_hex,
    generate_keypair,
    keypair_from_private_hex,
    parse_join_uri,
    verify_hub_signature,
)


def _find_node22() -> str:
    nvm_candidate = Path.home() / ".nvm" / "versions" / "node" / "v22.22.2" / "bin" / "node"
    if nvm_candidate.exists():
        return str(nvm_candidate)
    node = shutil.which("node")
    if node:
        return node
    raise RuntimeError("Node 22 binary not found for cross-language E2E test")


class PythonSdkUnitTests(unittest.TestCase):
    def test_ed25519_keypair_and_signature_verification(self) -> None:
        kp = generate_keypair()
        self.assertEqual(len(bytes.fromhex(kp.public_key_hex)), 44)  # Ed25519 SPKI DER is 44 bytes
        reloaded = keypair_from_private_hex(kp.private_key_hex)
        self.assertEqual(reloaded.public_key_hex, kp.public_key_hex)

        fp = fingerprint_from_spki_hex(kp.public_key_hex)
        self.assertEqual(len(fp), 64)
        nonce = "0123456789abcdef" * 4
        sig = kp.sign_challenge(nonce)
        self.assertTrue(verify_hub_signature(kp.public_key_hex, fp, nonce, sig))
        self.assertFalse(verify_hub_signature(kp.public_key_hex, "0" * 64, nonce, sig))
        self.assertFalse(verify_hub_signature(kp.public_key_hex, fp, "deadbeef", sig))

    def test_join_uri_codec(self) -> None:
        import base64

        fp = "ab" * 32
        payload = {"v": 1, "url": "wss://hub.local:8080", "code": "PAIR99", "fp": fp, "wsSecret": "s3cr3t"}
        tok = base64.urlsafe_b64encode(json.dumps(payload).encode("utf-8")).decode("ascii").rstrip("=")
        offer = parse_join_uri(f"anyagent://join/{tok}")
        self.assertEqual(offer.url, "wss://hub.local:8080")
        self.assertEqual(offer.code, "PAIR99")
        self.assertEqual(offer.hub_fingerprint, fp)
        self.assertEqual(offer.ws_secret, "s3cr3t")

        with self.assertRaises(ValueError):
            parse_join_uri("https://invalid.example")


class LiveCrossLanguageHubE2ETests(unittest.IsolatedAsyncioTestCase):
    """Spins up the REAL compiled TypeScript AnyAgent Hub and connects our Python Worker SDK over live WS."""

    async def asyncSetUp(self) -> None:
        self.hub_dist = REPO_ROOT / "hub" / "dist"
        if not (self.hub_dist / "gateway.js").exists():
            self.skipTest("hub/dist not built yet (run `cd hub && npm run build`)")

        self.tmp_dir = Path(tempfile.mkdtemp(prefix="anyagent-py-e2e-"))
        self.admin_token = "py-e2e-admin-secret"
        self.ws_secret = "py-e2e-ws-secret"

        hub_script = f"""
import {{ createGateway }} from {json.dumps(str(self.hub_dist / "gateway.js"))};
import {{ createMcpServer }} from {json.dumps(str(self.hub_dist / "mcp.js"))};
import {{ createJoinOffer }} from {json.dumps(str(self.hub_dist / "join.js"))};

process.env.AUTO_APPROVE_LOOPBACK = '1';
const wss = createGateway(0, null, 0, {json.dumps(self.ws_secret)});
await new Promise(r => wss.address() ? r() : wss.once('listening', r));
const wsPort = wss.address().port;

const mcp = createMcpServer(0, {json.dumps(self.admin_token)});
await new Promise(r => mcp.listening ? r() : mcp.once('listening', r));
const mcpPort = mcp.address().port;

const offer = createJoinOffer(`ws://127.0.0.1:${{wsPort}}`, {{ wsSecret: {json.dumps(self.ws_secret)} }});

process.stdout.write('READY_JSON:' + JSON.stringify({{ wsPort, mcpPort, joinUri: offer.uri, hubFingerprint: offer.hubFingerprint }}) + '\\n');
process.stdin.resume();
"""
        env = {
            **os.environ,
            "ANYAGENT_HUB_DIR": str(self.tmp_dir),
            "AUTO_APPROVE_LOOPBACK": "1",
        }
        self.hub_proc = subprocess.Popen(
            [_find_node22(), "--no-warnings=ExperimentalWarning", "--input-type=module", "-e", hub_script],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=env,
            text=True,
        )
        assert self.hub_proc.stdout is not None
        ready_payload = None
        for _ in range(30):
            line = await asyncio.to_thread(self.hub_proc.stdout.readline)
            if not line:
                break
            if line.startswith("READY_JSON:"):
                ready_payload = line[len("READY_JSON:") :].strip()
                break
        if not ready_payload:
            err = self.hub_proc.stderr.read() if self.hub_proc.stderr else ""
            raise RuntimeError(f"Hub failed to emit READY_JSON: {err}")
        info = json.loads(ready_payload)
        self.ws_port: int = info["wsPort"]
        self.mcp_port: int = info["mcpPort"]
        self.join_uri: str = info["joinUri"]
        self.hub_fp: str = info["hubFingerprint"]

    async def asyncTearDown(self) -> None:
        if getattr(self, "hub_proc", None):
            self.hub_proc.terminate()
            try:
                self.hub_proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.hub_proc.kill()
                self.hub_proc.wait(timeout=5)
            if self.hub_proc.stdout:
                self.hub_proc.stdout.close()
            if self.hub_proc.stderr:
                self.hub_proc.stderr.close()
        if getattr(self, "tmp_dir", None):
            shutil.rmtree(self.tmp_dir, ignore_errors=True)

    def _mcp_rpc(self, method: str, params: dict) -> dict:
        req = urllib.request.Request(
            f"http://127.0.0.1:{self.mcp_port}/mcp",
            data=json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "Accept": "application/json, text/event-stream",
                "Authorization": f"Bearer {self.admin_token}",
                "MCP-Protocol-Version": "2025-11-25",
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=15) as resp:
            raw = resp.read().decode("utf-8")
            ctype = resp.headers.get("Content-Type", "")
            if "text/event-stream" in ctype:
                for line in raw.splitlines():
                    if line.startswith("data:"):
                        obj = json.loads(line[5:].strip())
                        if "result" in obj or "error" in obj:
                            return obj
                raise RuntimeError(f"No JSON-RPC result in SSE stream: {raw}")
            return json.loads(raw)

    async def test_join_parallel_tasks_cancel_reconnect_and_mitm_rejection(self) -> None:
        creds_file = self.tmp_dir / ".env.pyworker"
        worker = Worker.from_join_uri(
            self.join_uri,
            name="pygpu",
            description="Python GPU Worker E2E",
            max_concurrency=2,
            credentials_path=creds_file,
        )

        cancelled_event = asyncio.Event()
        parallel_started = asyncio.Event()
        running_count = 0

        @worker.agent(
            name="py_fast",
            description="Fast parallel Python task",
            capabilities=["python", "ml"],
            concurrency=2,
        )
        async def py_fast(task: TaskHandle) -> None:
            nonlocal running_count
            running_count += 1
            if running_count >= 2:
                parallel_started.set()
            await task.status(f"Starting {task.task_id}")
            await task.progress(1, 2, "Halfway")
            await task.chunk("stdout", f"echo:{task.intent}")
            await asyncio.sleep(0.08)
            running_count -= 1
            await task.result(f"PY_OK:{task.intent}")

        @worker.agent(
            name="py_slow",
            description="Cancellable Python task",
            capabilities=["slow"],
            concurrency=1,
        )
        async def py_slow(task: TaskHandle) -> None:
            try:
                await task.status("Waiting to be cancelled")
                await asyncio.sleep(30)
            except asyncio.CancelledError:
                cancelled_event.set()
                raise

        run_task = asyncio.create_task(worker.run_forever(reconnect=False))
        try:
            await worker.wait_until_ready(timeout=10.0)
            self.assertIsNotNone(worker.node_id)
            self.assertEqual(worker.hub_fingerprint, self.hub_fp)
            self.assertTrue(creds_file.exists())
            mode = stat.S_IMODE(creds_file.stat().st_mode)
            self.assertEqual(mode, 0o600, "Credentials file must be owner-only 0600")

            # 1. Verify Hub exposes our Python worker agents via MCP tools/list
            tools_res = await asyncio.to_thread(self._mcp_rpc, "tools/list", {})
            tool_names = [t["name"] for t in tools_res["result"]["tools"]]
            self.assertIn("anyagent_py_fast", tool_names)
            self.assertIn("anyagent_py_slow", tool_names)

            # 2. Run 2 parallel tasks simultaneously via Hub MCP HTTP
            r1_fut = asyncio.to_thread(
                self._mcp_rpc,
                "tools/call",
                {"name": "anyagent_py_fast", "arguments": {"intent": "job-A", "timeout_ms": 10000}},
            )
            r2_fut = asyncio.to_thread(
                self._mcp_rpc,
                "tools/call",
                {"name": "anyagent_py_fast", "arguments": {"intent": "job-B", "timeout_ms": 10000}},
            )
            r1, r2 = await asyncio.gather(r1_fut, r2_fut)
            self.assertTrue(parallel_started.is_set(), "Both Python TaskHandles should execute concurrently")
            self.assertEqual(r1["result"]["structuredContent"]["result"], "PY_OK:job-A")
            self.assertEqual(r2["result"]["structuredContent"]["result"], "PY_OK:job-B")

            # 3. Cancel a running Python task via native MCP tasks/cancel
            started = await asyncio.to_thread(
                self._mcp_rpc,
                "tools/call",
                {"name": "anyagent_py_slow", "arguments": {"intent": "sleep forever", "async": True}},
            )
            slow_task_id = started["result"]["structuredContent"]["taskId"]
            await asyncio.sleep(0.05)
            cancel_res = await asyncio.to_thread(self._mcp_rpc, "tasks/cancel", {"taskId": slow_task_id})
            self.assertEqual(cancel_res["result"]["status"], "cancelled")
            await asyncio.wait_for(cancelled_event.wait(), timeout=5.0)
        finally:
            worker.request_stop()
            await asyncio.wait_for(run_task, timeout=5.0)

        # 4. Reconnect with persisted NODE_ID + PRIVATE_KEY_HEX + pinned HUB_FINGERPRINT (mutual Ed25519!)
        worker2 = Worker(
            f"ws://127.0.0.1:{self.ws_port}",
            name="pygpu",
            node_id=worker.node_id,
            private_key_hex=worker.private_key_hex,
            hub_fingerprint=self.hub_fp,
            ws_secret=self.ws_secret,
        )

        @worker2.agent(name="py_fast", description="Fast parallel Python task", capabilities=["python", "ml"], concurrency=2)
        async def _noop(task: TaskHandle) -> None:
            await task.result("RECONNECTED_OK")

        run_task2 = asyncio.create_task(worker2.run_forever(reconnect=False))
        try:
            await worker2.wait_until_ready(timeout=10.0)
            res = await asyncio.to_thread(
                self._mcp_rpc,
                "tools/call",
                {"name": "anyagent_py_fast", "arguments": {"intent": "after-reconnect", "timeout_ms": 5000}},
            )
            self.assertEqual(res["result"]["structuredContent"]["result"], "RECONNECTED_OK")
        finally:
            worker2.request_stop()
            await asyncio.wait_for(run_task2, timeout=5.0)

        # 5. Wrong pinned Hub fingerprint MUST fail closed (MITM protection)
        mitm_worker = Worker(
            f"ws://127.0.0.1:{self.ws_port}",
            name="pygpu",
            node_id=worker.node_id,
            private_key_hex=worker.private_key_hex,
            hub_fingerprint="f" * 64,
            ws_secret=self.ws_secret,
        )
        with self.assertRaises(PermissionError):
            await mitm_worker.run_forever(reconnect=False)


if __name__ == "__main__":
    unittest.main()
