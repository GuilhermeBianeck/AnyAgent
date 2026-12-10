"""Ollama streaming worker example using `anyagent-worker` (zero inbound ports)."""

from __future__ import annotations

import asyncio
import json
import os
import urllib.request
from pathlib import Path

from anyagent_worker import TaskHandle, Worker

OLLAMA_URL = os.environ.get("OLLAMA_URL", "http://127.0.0.1:11434/api/chat")
OLLAMA_MODEL = os.environ.get("OLLAMA_MODEL", "qwen3:32b")


def _stream_ollama_sync(prompt: str) -> list[str]:
    req = urllib.request.Request(
        OLLAMA_URL,
        data=json.dumps({"model": OLLAMA_MODEL, "messages": [{"role": "user", "content": prompt}], "stream": True}).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    chunks: list[str] = []
    with urllib.request.urlopen(req, timeout=300) as resp:
        for raw_line in resp:
            line = raw_line.decode("utf-8", "replace").strip()
            if not line:
                continue
            obj = json.loads(line)
            content = (obj.get("message") or {}).get("content") or ""
            if content:
                chunks.append(content)
    return chunks


def build_worker() -> Worker:
    join_uri = os.environ.get("ANYAGENT_JOIN_URI")
    creds = Path(os.environ.get("ANYAGENT_CREDS", ".env.python-worker"))
    if join_uri:
        w = Worker.from_join_uri(join_uri, name="gpu-ollama", description="Local Ollama worker", max_concurrency=2, credentials_path=creds)
    else:
        w = Worker(
            os.environ.get("HUB_URL", "ws://127.0.0.1:8080"),
            name="gpu-ollama",
            description="Local Ollama worker",
            max_concurrency=2,
            credentials_path=creds,
        )

    @w.agent(
        name="ollama",
        description=f"Local {OLLAMA_MODEL} inference via Ollama",
        capabilities=["llm", "local", "summarize", "chat"],
        concurrency=2,
        resource_lock="gpu0",
    )
    async def run_ollama(task: TaskHandle) -> None:
        await task.status(f"Running {OLLAMA_MODEL} on Ollama...")
        chunks = await asyncio.to_thread(_stream_ollama_sync, task.intent)
        for piece in chunks:
            await task.chunk("stdout", piece)
        await task.result("".join(chunks))

    return w


if __name__ == "__main__":
    asyncio.run(build_worker().run_forever(install_signal_handlers=True))
