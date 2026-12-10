"""PyTorch / custom GPU Python worker example using `anyagent-worker` with `resource_lock`."""

from __future__ import annotations

import asyncio
import os
from pathlib import Path

from anyagent_worker import TaskHandle, Worker


def build_worker() -> Worker:
    w = Worker(
        os.environ.get("HUB_URL", "ws://127.0.0.1:8080"),
        name="gpu-pytorch",
        description="Custom PyTorch / MLX Python pipelines",
        max_concurrency=2,
        credentials_path=Path(".env.pytorch-worker"),
    )

    @w.agent(
        name="pytorch_embed",
        description="Compute local embeddings or run custom PyTorch inference",
        capabilities=["embeddings", "pytorch", "gpu", "ml"],
        concurrency=1,
        resource_lock="gpu0",
    )
    async def run_embed(task: TaskHandle) -> None:
        await task.status("Running PyTorch pipeline on gpu0")
        await task.progress(1, 2, "Tokenizing input")
        # Replace with real `torch` / `sentence_transformers` / `mlx` inference
        tokens = task.intent.split()
        await task.progress(2, 2, "Inference complete")
        await task.result(f"Processed {len(tokens)} tokens on gpu0")

    return w


if __name__ == "__main__":
    asyncio.run(build_worker().run_forever(install_signal_handlers=True))
