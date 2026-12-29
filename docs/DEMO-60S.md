# 60-Second Multi-Vendor Demo

> **"Call your GPU box's Ollama/ComfyUI + VPS's Codex + Mac Studio's Xcode MCP from Claude Code on your laptop — zero cloud, zero inbound ports, rug-pull pinned."**
>
> **Full 0-to-1 Video Walkthrough (2m 33s, 1080p + Voiceover):** Watch [`docs/demo/anyagent-walkthrough.mp4`](demo/anyagent-walkthrough.mp4) ([captions `.srt`](demo/anyagent-walkthrough.srt), [poster](demo/anyagent-poster.png)) for an end-to-end live demonstration fixing a Stripe webhook timestamp-replay vulnerability across a MacBook (`Node` worker) and a Linux GPU box (`1.9 MB` Rust `anyagent-worker-lite` at `< 3 MB` RSS) behind AnyAgent's MCP Tool-Poisoning Firewall, Reversible RAM Privacy Vault, Verified Git-Worktree Council, and Ed25519 Execution Receipts.

---

## Step 1 (15s) — Start the Hub on your always-on machine (or Tailscale node)

```bash
# Install single binary (macOS/Linux) or via Homebrew:
curl -fsSL https://raw.githubusercontent.com/GuilhermeBianeck/AnyAgent/main/packaging/sea/install.sh | bash
# or: brew install GuilhermeBianeck/tap/anyagent

# Start Hub headlessly (or install as background launchd/systemd service)
anyagent service install hub
# Generate a single-use Ed25519-pinned Join URI:
anyagent ctl pair
# → anyagent://join/eyJ2IjoxLCJ1cmwiOiJ3c3M6Ly9odWIudHMubmV0OjgwODAiLC...
```

## Step 2 (20s) — Join 3 Heterogeneous Machines with Signed Recipes

No inbound firewall rules, no SSH keys, no cloud relay. Every worker connects **outbound** over mutual-Ed25519 `wss://`:

```bash
# Machine 1 — Linux GPU Box (Ollama + ComfyUI, guarded by resourceLock: gpu0)
anyagent worker join anyagent://join/<TOKEN_1> --recipe ollama,comfyui
# (Or run a custom Python PyTorch/vLLM worker: `pip install anyagent-worker`)

# Machine 2 — Cloud VPS (OpenAI Codex CLI, sandboxed with bubblewrap)
anyagent worker join anyagent://join/<TOKEN_2> --recipe codex

# Machine 3 — Mac Studio (Apple Xcode MCP proxied outbound via mcp-proxy + Seatbelt)
anyagent worker join anyagent://join/<TOKEN_3> --recipe xcode-mcp
```

All agent definitions (including every tool discovered from `xcode-mcp`) are cryptographically pinned in Hub SQLite `agent_pins`. Any silent mutation quarantines the agent until operator approval via `anyagent ctl review`.

## Step 3 (15s) — Wire Claude Code / Cursor on Your Laptop

```bash
ANYAGENT_MCP_TOKEN="$MCP_TOKEN" anyagent wire-mcp --url https://hub.ts.net:3000
```

Because `MCP_TOOL_MODE=smart` is enabled by default, all 3 machines' agents land in Claude Code at **`< 1,300` tokens** (or switch to `?mode=compact` for **`~540` tokens constant** even at 50+ agents).

## Step 4 (10s) — Orchestrate Across All 3 Vendors in One Prompt

In Claude Code on your laptop:

> *"Ask `ollama` on my GPU box to draft the release notes, ask `comfyui` to render a banner, have `codex` on my VPS run the migration tests, and trigger an iOS build through `xcode` on my Mac Studio."*

- Blocking by default (`timeout_ms: 60000`, streaming MCP `notifications/progress`)
- Multi-turn `session_id` isolation & fail-closed worker `allowedCwds`
- Zero telemetry, zero third-party cloud relay, full audit trail (`anyagent ctl audit`)
