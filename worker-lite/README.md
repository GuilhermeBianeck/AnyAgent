# `anyagent-worker-lite` (Native Rust Edge Worker)

Single native binary implementing **AnyAgent Protocol v3** with **<10 MB RSS** — built for Raspberry Pi, NVIDIA Jetson, minimal VPSes, and air-gapped edge hosts.

## Features

- **All 4 Worker Drivers:** `exec`, native Unix `pty` (`openpty` + `stdin` + `TIOCSWINSZ`), `http` (Ollama / OpenAI / ComfyUI / raw with worker-local `headersEnv`), and `mcp-proxy` (stdio MCP server discovery + `tools/call`).
- **OS & Container Sandboxing:** Linux `bwrap`, macOS `sandbox-exec`, and hardened OCI/microVM `container` (`docker`, `podman`, Apple `container` CLI).
- **Zero-Trust Protocol v3:** `anyagent://join/<token>` pairing, `0600` Ed25519 key persistence, mutual Hub Ed25519 signature verification (MITM-resistant), multi-slot concurrency, targeted `kill`, and clean stop on `4403` revocation.

## Build & Run

```bash
cargo build --release
./target/release/anyagent-worker-lite join "anyagent://join/..." --config anyagent.yaml
```
