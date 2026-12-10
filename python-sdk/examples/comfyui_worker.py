"""ComfyUI queue + poll image rendering worker example using `anyagent-worker`."""

from __future__ import annotations

import asyncio
import json
import os
import urllib.request
from pathlib import Path

from anyagent_worker import TaskHandle, Worker

COMFY_BASE = os.environ.get("COMFYUI_URL", "http://127.0.0.1:8188").rstrip("/")


def _post_json(url: str, data: dict) -> dict:
    req = urllib.request.Request(
        url,
        data=json.dumps(data).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _get_json(url: str) -> dict:
    with urllib.request.urlopen(url, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def build_worker() -> Worker:
    w = Worker(
        os.environ.get("HUB_URL", "ws://127.0.0.1:8080"),
        name="gpu-comfyui",
        description="ComfyUI local diffusion renderer",
        max_concurrency=1,
        credentials_path=Path(".env.comfyui-worker"),
    )

    @w.agent(
        name="comfyui",
        description="Render images locally via ComfyUI",
        capabilities=["image", "diffusion", "render", "art"],
        concurrency=1,
        resource_lock="gpu0",
    )
    async def render_image(task: TaskHandle) -> None:
        workflow = task.tool_args.get("workflow") or {"prompt_text": task.intent}
        await task.status("Submitting workflow to ComfyUI")
        queued = await asyncio.to_thread(_post_json, f"{COMFY_BASE}/prompt", {"prompt": workflow})
        prompt_id = queued.get("prompt_id")
        if not prompt_id:
            await task.error("ComfyUI did not return prompt_id")
            return

        for step in range(1, 121):
            await task.progress(step, 120, f"Rendering {prompt_id}")
            history = await asyncio.to_thread(_get_json, f"{COMFY_BASE}/history/{prompt_id}")
            if prompt_id in history:
                outputs = history[prompt_id].get("outputs", {})
                images = [
                    f"{COMFY_BASE}/view?filename={img['filename']}"
                    for node_out in outputs.values()
                    for img in node_out.get("images", [])
                    if "filename" in img
                ]
                await task.result("\n".join(images) if images else f"ComfyUI job {prompt_id} finished.")
                return
            await asyncio.sleep(1.0)
        await task.error(f"ComfyUI job {prompt_id} timed out")

    return w


if __name__ == "__main__":
    asyncio.run(build_worker().run_forever(install_signal_handlers=True))
