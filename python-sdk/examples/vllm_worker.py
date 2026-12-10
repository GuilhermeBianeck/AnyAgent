"""vLLM / OpenAI-compatible SSE worker example using `anyagent-worker`."""

from __future__ import annotations

import asyncio
import json
import os
import urllib.request
from pathlib import Path

from anyagent_worker import TaskHandle, Worker

VLLM_URL = os.environ.get("VLLM_URL", "http://127.0.0.1:8000/v1/chat/completions")
VLLM_MODEL = os.environ.get("VLLM_MODEL", "Qwen/Qwen2.5-Coder-32B-Instruct")


def _call_vllm_sync(prompt: str) -> str:
    headers = {"Content-Type": "application/json"}
    api_key = os.environ.get("VLLM_API_KEY")
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    payload = {
        "model": VLLM_MODEL,
        "messages": [{"role": "user", "content": prompt}],
        "stream": False,
    }
    req = urllib.request.Request(VLLM_URL, data=json.dumps(payload).encode("utf-8"), headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=300) as resp:
        body = json.loads(resp.read().decode("utf-8"))
        return body["choices"][0]["message"]["content"]


def build_worker() -> Worker:
    w = Worker(
        os.environ.get("HUB_URL", "ws://127.0.0.1:8080"),
        name="gpu-vllm",
        description="vLLM inference server",
        max_concurrency=4,
        credentials_path=Path(".env.vllm-worker"),
    )

    @w.agent(
        name="vllm",
        description=f"Local vLLM ({VLLM_MODEL})",
        capabilities=["llm", "coding", "vllm", "local"],
        concurrency=4,
    )
    async def run_vllm(task: TaskHandle) -> None:
        await task.status(f"Dispatching to vLLM ({VLLM_MODEL})")
        text = await asyncio.to_thread(_call_vllm_sync, task.intent)
        await task.result(text)

    return w


if __name__ == "__main__":
    asyncio.run(build_worker().run_forever(install_signal_handlers=True))
