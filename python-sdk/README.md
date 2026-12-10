# `anyagent-worker` — Async Python Worker SDK (Protocol v3)

Turn any Python model, GPU pipeline (Ollama, vLLM, ComfyUI, PyTorch, MLX), or internal tool into a zero-trust, NAT-traversing MCP & A2A tool on your AnyAgent Hub — with **zero inbound ports**.

## Features

- **Full Protocol v3:** Mutual Ed25519 authentication with pinned Hub fingerprint (`anyagent://join/<token>`), `wss://` TLS enforcement for non-loopback hubs, single-use challenges, and automatic stop on `4403` revocation.
- **Parallel Async `TaskHandle`:** Run multiple concurrent tasks (`max_concurrency`), guard scarce GPUs with `resource_lock="gpu0"`, stream real-time `status()`, `progress()`, and `chunk()` updates, and handle cancellation via standard `asyncio.CancelledError`.
- **Zero-Cloud & Air-Gappable:** Pure outbound WebSocket; includes a built-in stdlib `asyncio` RFC 6455 fallback if `websockets` is unavailable in minimal environments.

## Quick Start

```bash
pip install anyagent-worker
```

```python
import asyncio
from anyagent_worker import Worker, TaskHandle

worker = Worker.from_join_uri(
    "anyagent://join/<token-from-hub>",
    name="gpu-box",
    description="Python ML inference worker",
    max_concurrency=4,
)

@worker.agent(
    name="summarize",
    description="Summarize text on local GPU",
    capabilities=["llm", "summarize"],
    concurrency=2,
    resource_lock="gpu0",
)
async def summarize(task: TaskHandle) -> None:
    await task.status("Loading prompt...")
    await task.progress(1, 2, "Running inference")
    await task.chunk("stdout", "Partial stream...\n")
    await task.result(f"Summary of: {task.intent[:80]}")

asyncio.run(worker.run_forever())
```

See [examples/](examples/) for ready-to-run **Ollama**, **vLLM**, **ComfyUI**, and **PyTorch** workers.
