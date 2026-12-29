# 60-Second Multi-Machine Demo

> **"Call your GPU box's Ollama/ComfyUI + VPS's Codex + Mac Studio's Xcode MCP from Claude Code on your laptop — zero cloud relay, zero inbound worker ports, verified git-worktree patch sync."**
>
> **Full 0-to-1 Video Walkthrough (2m 33s, 1080p + Voiceover):** Watch [`docs/demo/anyagent-walkthrough.mp4`](demo/anyagent-walkthrough.mp4) ([captions `.srt`](demo/anyagent-walkthrough.srt), [poster](demo/anyagent-poster.png)) for an end-to-end live demonstration fixing a Stripe webhook timestamp-replay vulnerability across a MacBook (`Node` worker) and a Linux GPU box (`1.9 MB` Rust `anyagent-worker-lite` at `< 3 MB` RSS).

---

## Step 1 (15s) — Start the Hub on your always-on machine (or Tailscale node)

```bash
# Install via Homebrew (macOS & Linux) or compressed standalone archive:
brew install GuilhermeBianeck/tap/anyagent
# or: curl -fsSL https://raw.githubusercontent.com/GuilhermeBianeck/AnyAgent/main/packaging/sea/install.sh | bash -s -- --with-lite

# Start Hub as a background launchd/systemd service:
anyagent service install hub

# Mint a self-authorizing single-use Ed25519-pinned Join URI (auto-detects Tailscale/LAN IP):
anyagent ctl pair
# → anyagent://join/eyJ2IjoxLCJ1cmwiOiJ3czovLzEwMC42NC4xLjEwOjgwODAiLC...
```

## Step 2 (20s) — Join Heterogeneous Machines Outbound

No inbound firewall rules on workers, no SSH keys, no cloud relay. Every worker dials **outbound** over mutual-Ed25519 WebSocket using its self-authorizing Join URI:

```bash
# Machine 1 — Linux GPU Box (Ollama + ComfyUI, or <3 MB Rust worker-lite)
anyagent worker join anyagent://join/<TOKEN_1> --recipe ollama,comfyui
# (Or custom Python PyTorch/vLLM worker: pip install "git+https://github.com/GuilhermeBianeck/AnyAgent.git#subdirectory=python-sdk")

# Machine 2 — Cloud VPS (OpenAI Codex CLI, sandboxed with bubblewrap)
anyagent worker join anyagent://join/<TOKEN_2> --recipe codex

# Machine 3 — Mac Studio (Apple Xcode MCP proxied outbound via mcp-proxy + Seatbelt)
anyagent worker join anyagent://join/<TOKEN_3> --recipe xcode-mcp
```

All agent & MCP tool definitions are scanned by the active MCP Tool-Poisoning Firewall and cryptographically pinned in SQLite `agent_pins`.

## Step 3 (15s) — Wire Claude Code / Cursor on Your Laptop

```bash
ANYAGENT_MCP_TOKEN="$MCP_TOKEN" anyagent wire-mcp --url http://100.64.1.10:3000/mcp
```

With `MCP_TOOL_MODE=smart` enabled by default, all 3 machines' agents land in Claude Code under **`1,500` tokens** (or switch to `?mode=compact` for a constant 6-tool surface even at 50+ agents).

## Step 4 (10s) — Orchestrate & Apply Verified Remote Git Patches

In Claude Code or Cursor on your laptop:

> *"Run a parallel Git-Worktree Council across `claude` and `codex` with my uncommitted diff, verify with `npm test`, and return the winning patch."*

Apply any verified remote worktree patch straight into your local repo:

```bash
anyagent ctl apply <taskId>
anyagent ctl receipts verify
```
