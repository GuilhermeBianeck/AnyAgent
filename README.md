<h1 align="center">AnyAgent</h1>

<p align="center">
  <strong>Connect MCP servers, local GPU models, and parallel git-worktree coding agents across your Mac, Linux GPU box, and edge machines — one MCP endpoint for Claude Code &amp; Cursor, zero open worker ports.</strong>
</p>

<p align="center">
  <a href="#install--60-second-quick-start">Quick Start</a> &middot;
  <a href="docs/demo/anyagent-walkthrough.mp4">2m33s Video Walkthrough</a> &middot;
  <a href="#when-to-use-anyagent-vs-remote-ssh">When to Use</a> &middot;
  <a href="#mcp-tools--patch-sync">MCP Tools</a> &middot;
  <a href="#benchmarks">Benchmarks</a> &middot;
  <a href="#4-view-operator-console">Console (:3030)</a> &middot;
  <a href="docs/LAUNCH-KIT.md">Launch Kit</a>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D22.5-brightgreen" alt="Node.js >= 22.5" />
  <img src="https://img.shields.io/badge/rust-worker--lite%20%3C3MB-DEA584" alt="Rust Worker-Lite <3 MB RSS" />
  <img src="https://img.shields.io/badge/MCP-Streamable%20HTTP-purple" alt="MCP Compatible" />
  <a href="https://glama.ai/mcp/servers/GuilhermeBianeck/AnyAgent"><img src="https://glama.ai/mcp/servers/GuilhermeBianeck/AnyAgent/badges/score.svg" alt="AnyAgent MCP Server on Glama" /></a>
</p>

---

```
 Claude Code / Cursor ── MCP (:3000) ──► AnyAgent Hub (:3030 Console)
                                              ▲     ▲
                     outbound mutual-Ed25519  │     │  outbound mutual-Ed25519
                                              │     │
                               MacBook Worker ┘     └ Linux GPU / Edge Worker
                         (Xcode MCP, Claude CLI)    (1.9 MB Rust worker-lite,
                                                     Ollama/vLLM, git worktrees)
```

<p align="center">
  <a href="docs/demo/anyagent-walkthrough.mp4">
    <img src="docs/demo/anyagent-poster.png" alt="Watch the 2m33s AnyAgent 0-to-1 Video Walkthrough" width="100%" />
  </a>
  <br />
  <sub>
    <strong>▶ <a href="docs/demo/anyagent-walkthrough.mp4">Watch the 2m 33s 1080p walkthrough (MP4 + voiceover)</a></strong>
    &middot; <a href="docs/demo/anyagent-walkthrough.srt">Subtitles (.srt)</a>
  </sub>
</p>

---

## When to Use AnyAgent (vs. Remote-SSH)

- **Editing one remote codebase interactively?** Use **Tailscale + Cursor / VS Code Remote-SSH**. Nothing beats an editor buffer sitting directly on the remote disk.
- **Need your laptop's Claude Code or Cursor to bridge multiple physical machines at once — without trusting poisoned MCP servers or leaking `.env` secrets to cloud APIs?** That is what **AnyAgent** does:
  1. **Direct `mcp-proxy` Hardware & MCP Mesh (`2.89 MB` Rust + Node + Python):** Project a Mac Studio's Xcode MCP, a headless Playwright MCP, a local Postgres MCP, and local `mlx-lm` / `vLLM` / `llama-server` / `Ollama` models through one MCP endpoint with their **native upstream JSON Schemas** (zero inner-LLM wrapper tax) and **zero inbound worker firewall ports**.
  2. **Native MCP SSE Streaming & Stateful Session Affinity:** `POST /mcp` streams `notifications/progress` and coalesced ANSI-stripped log chunks when clients pass a `progressToken` (or `X-AnyAgent-Stream: 1`). Logical `session_id`s stick to the same online machine and resume native `claude --resume` / `codex exec resume` sessions automatically.
  3. **Dirty-Tree Git Worktree Councils & 1-Command Branch Apply:** `anyagent ctl council --sync --verify "npm test"` captures tracked, staged, **and newly created untracked files** (via a temporary `GIT_INDEX_FILE` that never mutates `.git/index`), executes candidates in parallel detached `git worktree` sandboxes, and lands the winning diff onto a clean branch with `anyagent ctl apply <taskId> --branch`.
  4. **Active MCP Tool-Poisoning Quarantine:** Scans raw worker and `mcp-proxy` metadata (plus structured `toolArgs`) for invisible Unicode Tag/Bidi smuggling and prompt hijacks, auto-quarantining hostile tools before any IDE client sees them (**100% recall, 0% FPR** in [`benchmarks/`](benchmarks/README.md)).
  5. **Reversible RAM-Only Privacy Vault (`PRIVACY_SHIELD=pseudonymize`):** Replaces API keys, Stripe keys (`sk_live_`, `rk_test_`, `whsec_`), PEM keys, `.env` secrets, and DB URIs with ephemeral RAM-only `__AA_VAULT_*__` tokens before cloud egress (**0% leak rate, 100% exact rehydration** in [`benchmarks/`](benchmarks/README.md)).
  6. **Offline-Verifiable Ed25519 Execution Receipts:** Every dispatch, policy denial, and output hash is recorded in an Ed25519-signed hash-chained receipt (`anyagent ctl receipts verify`).

> Full competitive analysis: [`docs/REALITY-CHECK-2026-12.md`](docs/REALITY-CHECK-2026-12.md).
>
> **Try & Inspect AnyAgent on Glama:** Browse AnyAgent's MCP tool definitions, check its quality score on [Glama (`GuilhermeBianeck/AnyAgent`)](https://glama.ai/mcp/servers/GuilhermeBianeck/AnyAgent), or test the Streamable HTTP endpoint interactively with the [Glama MCP Inspector](https://glama.ai/mcp/inspector).

---

## Install & 60-Second Quick Start

### Option A — Homebrew (macOS & Linux)

```bash
brew install GuilhermeBianeck/tap/anyagent
anyagent demo-security   # optional: verify all 3 security engines offline in <100ms
anyagent quickstart
```

### Option B — Standalone Binary (`curl | bash`, no Node or Docker required)

Downloads the compressed single-executable archive (`~40 MB` transfer) to `~/.local/bin/anyagent`. Add `-- --with-lite` to also install the `1.9 MB` native Rust `anyagent-worker-lite` binary:

```bash
curl -fsSL https://raw.githubusercontent.com/GuilhermeBianeck/AnyAgent/main/packaging/sea/install.sh | bash -s -- --with-lite
anyagent quickstart
```

What `anyagent quickstart` does:
1. Detects installed AI CLIs (`claude`, `codex`, `aider`, `ollama`, `gemini`, `goose`) and configures clean `allowedCwds` for your workspace
2. Creates `~/.anyagent/hub` and `~/.anyagent/worker` (keeping your project directory clean; override with `--dir <path>`)
3. Starts the Hub (`:3000` MCP, `:8080` WS, `:3030` Console) + local Worker auto-paired over loopback
4. Wires `~/.claude.json` / `.cursor/mcp.json` (saving a `.bak` backup first) and prints a 1-click Operator Console login link

### Option C — Pair a Second Machine (LAN / Tailscale / VPS)

```bash
# On Machine A (Hub): mint a self-authorizing single-use Ed25519-pinned Join URI
anyagent ctl pair
# → anyagent://join/eyJ2IjoxLCJ1cmwiOiJ3czovLzEwMC42NC4xLjEwOjgwODAiLC...

# On Machine B (Linux GPU / Mac / VPS): pair outbound with verified recipes
anyagent worker join anyagent://join/<TOKEN> --recipe ollama,codex
# Or use the <3 MB Rust worker-lite binary (zero Node/Python runtime):
anyagent-worker-lite join anyagent://join/<TOKEN>
```

### Option D — Source Checkout or Docker

```bash
# Source checkout (requires Node.js >= 22.5 for built-in node:sqlite):
git clone https://github.com/GuilhermeBianeck/AnyAgent.git
cd AnyAgent
./quickstart.sh

# Multi-arch Docker images (linux/amd64, linux/arm64):
docker pull ghcr.io/guilhermebianeck/anyagent/hub:latest
docker pull ghcr.io/guilhermebianeck/anyagent/worker:latest

# Python & TypeScript Worker SDKs (Protocol v3):
pip install anyagent-worker
npm install @gbianeck/anyagent-sdk
```

---

## Core CLI Commands

```bash
anyagent quickstart                   # zero-config local Hub + Worker + MCP client wiring
anyagent hub                          # run Hub (:8080 WS, :3000 MCP/A2A, :3030 Console, admin.sock)
anyagent worker                       # run Worker from ./anyagent.yaml (or ~/.anyagent/worker)
anyagent worker join <URI> --recipe ollama,codex
anyagent ctl status                   # headless Fleet/Task control over Unix admin.sock
anyagent ctl pair                     # mint a self-authorizing Ed25519 Join URI (auto-detects Tailscale/LAN IP)
anyagent ctl console-link             # mint a single-use Operator Console login URL
anyagent ctl council "<prompt>" --sync --verify "npm test"
                                      # sync tracked+untracked dirty tree, run parallel worktree council
anyagent ctl apply <taskId> --branch [name]
                                      # pre-check & apply winning diff onto a new local Git branch
anyagent ctl receipts verify          # verify Ed25519 hash-chained execution receipts offline
anyagent recipes list                 # list, show, verify, or apply 14 bundled SHA-256 pinned recipes
anyagent doctor [PATH]                # validate worker directory / anyagent.yaml / .env + OS sandbox
anyagent service install hub|worker   # install launchd (macOS) or systemd --user (Linux) service
anyagent demo-security                # offline <100ms self-test of Firewall, RAM Vault & Ed25519 Receipts
```

---

## MCP Tools & Patch Sync

AnyAgent exposes three token-lean modes (`MCP_TOOL_MODE` or `?mode=smart|compact|explicit`):
- **`smart` (default):** Short `anyagent_<name>` tools (`anyagent_<name>_<node>` only on name collisions) — `< 1,500` tokens for a multi-machine fleet.
- **`compact`:** Constant `O(1)` tool surface (`anyagent_list_agents`, `anyagent_run`, `anyagent_route`, `anyagent_task`, `anyagent_orchestrate`, `anyagent_memory`).
- **`explicit`:** Lists both short and node-qualified tools for every agent.

| Tool | Highlights |
|---|---|
| `anyagent_route` | 3-stage hybrid load-aware router (exact mention, capabilities + BM25 + offline semantic, free slots, EWMA health, `cwd` compatibility, and stateful `session_id` affinity). |
| `anyagent_<name>` / `anyagent_run` | Call an agent directly (`timeout_ms` up to `600000`; `session_id` keeps affinity and resumes native `claude --resume` / `codex exec resume` sessions). `mcp-proxy` tools expose their **native upstream JSON Schemas** directly (no `intent` wrapper required; legacy `{ intent, arguments }` still unwraps cleanly) and stream progress over SSE when `progressToken` or `X-AnyAgent-Stream: 1` is sent. |
| `anyagent_task_status` / `anyagent_task` | Live rolling partial `stdout` tail while `running`, optional `wait_ms` long-polling, `input` for task-scoped PTY stdin, `cancel`, and uncapped `worktreeDiff`. |
| `anyagent_orchestrate` | `council` (+ Judge, `worktree`, `verify_cmd`, `base_patch` dirty-tree sync, live SSE progress), `pipeline` (`{{input}}`/`{{prev}}`), or `failover` (`fallback`) chain. |
| `anyagent_memory` | Local SQLite Shared Memory Vault (`save`, `search`, `list`, `delete`) gated by `--allow-context` / admin tokens. |

---

## Benchmarks

Reproducible results from [`npm run benchmark`](benchmarks/README.md) (`Node v22.22.2`, `darwin/arm64`, `Apple M5`, [`benchmarks/results.json`](benchmarks/results.json)):

| Suite | Metric | Measured |
|---|---|---:|
| **OWASP MCP Tool-Poisoning Firewall** | Recall (`28/28`) / FPR (`0/18`) / F1 | **100% / 0% / 100%** (`1.4 µs` p50) |
| **RAM-Only Privacy Vault (`pseudonymize`)** | Leak Rate (`0/23`) / Rehydration (`21/21`) / FPR (`0/12`) | **0% / 100% / 0%** (`5.7 µs` p50) |
| **Rust `anyagent-worker-lite`** | Idle RSS / Post-Load RSS (`20` runs) | **2.89 MB / 3.34 MB** |
| | Dispatch round-trip (`p50` / `p95` / `p99`) | **1.86 ms / 3.24 ms / 4.69 ms** |

---

## 4-View Operator Console (`:3030`)

Embedded inside the Hub (`http://127.0.0.1:3030`, `~15 KB` gzipped, zero external CDNs, Dark & Light themes meeting WCAG AA contrast, responsive desktop & mobile):

1. **`1 · Fleet & Clients`:** Guided Day-1 setup checklist, live worker slot bars, quarantine alerts, self-authorizing Join QR/URI generator, `node_id`-bound scoped token minter, and 1-click config snippets for Claude Code, Cursor, Codex, Goose, and ChatGPT Actions.
2. **`2 · Runs & Terminal`:** Task launcher, live SGR ANSI color & `\r`-aware terminal inspector, task-scoped PTY stdin bar, and 1-click unified `[WORKTREE DIFF]` copy / `anyagent ctl apply` commands.
3. **`3 · Council & Pipelines`:** Parallel Git-Worktree Council runner (with explicit repo `cwd`), visual Pipeline Step-Card Builder, persistent orchestration history, Shared Memory Vault, and Scheduled Automations.
4. **`4 · Security & Audit`:** Line-highlighted WYSIWYS Quarantined Agent diff reviews, Pending Task Approvals, Declarative Scope Policies, opt-in AWS `@cedar-policy/cedar-wasm` Policy-as-Code editor (strict default-deny when `permit` policies are active), Ed25519 Receipt Chain verifier, WebAuthn Passkeys, OIDC SSO, and unified Searchable Audit Log.

*(Keyboard shortcuts: `1`–`4` switch views without hijacking `Cmd/Ctrl+1..4`, `/` focuses Task Launcher, `Esc` closes modals.)*

---

## Configuration Reference

### Hub Environment (`~/.anyagent/hub/.env` or `ANYAGENT_HUB_DIR`)

| Variable | Default | Description |
|---|---|---|
| `WS_PORT` / `WS_SECRET` | `8080` / auto | Worker WebSocket port and optional shared pre-auth secret |
| `MCP_HOST` / `MCP_PORT` | `127.0.0.1` / `3000` | MCP & A2A HTTP bind address (`0.0.0.0` for LAN/Tailscale/Docker) and port |
| `MCP_TOKEN` | auto-generated | Admin Bearer token (auto-generated and saved `0600` on first Hub boot if unset) |
| `MCP_TOOL_MODE` | `smart` | Default MCP tool exposure (`smart` \| `compact` \| `explicit`) |
| `MCP_DEFAULT_WAIT_MS` | `60000` | Default blocking wait per MCP call (`0`–`600000`) |
| `UI_ENABLED` / `UI_HOST` / `UI_PORT` | `1` / `127.0.0.1` / `3030` | Embedded 4-View Operator Console bind config |
| `PRIVACY_SHIELD` | `redact` | `pseudonymize` (reversible RAM vault), `redact`, `local_only`, `block`, `warn`, or `off` |
| `INJECTION_GUARD` | `quarantine` | `quarantine` (auto-quarantine poisoned tools), `block` (fail-closed prompts), `warn`, or `off` |
| `AGENT_REVIEW` | `changes` | `changes` (quarantine mutated definitions), `all` (quarantine new + mutated), or `off` |
| `CEDAR_POLICY_FILE` | — | Optional `.cedar` file loaded into `@cedar-policy/cedar-wasm` (also editable in Console View 4) |
| `OIDC_ISSUER` / `OIDC_CLIENT_ID` / `OIDC_REDIRECT_URI` | — | Optional OIDC Authorization Code + PKCE (`S256`) + JWKS SSO |
| `A2A_ENABLED` | `0` | Set `=1` to serve Ed25519 JWS-signed `/.well-known/agent-card.json` and `/a2a` |
| `TLS_CERT_FILE` / `TLS_KEY_FILE` | — | Optional native TLS (`wss://` and `https://`) |
| `NTFY_URL` / `GOTIFY_URL` / `DISCORD_WEBHOOK_URL` / `SLACK_WEBHOOK_URL` / `BOT_TOKEN` | — | Optional wakeup & chat plugins |

### Declarative Worker Config (`anyagent.yaml`)

See [`anyagent.yaml.example`](anyagent.yaml.example) and [`recipes/`](recipes/) for all 4 drivers (`exec`, `pty`, `http`, `mcp-proxy`), `{{prompt}}` argv substitution, `allowedCwds`, `worktree`, `verifyCommand`, `resourceLock`, and OS/OCI sandboxing (`standard`, `strict`, `container`).

---

## Repository Layout

| Package | Role |
|---|---|
| [`hub/`](hub/) | Node 22+ Zero-Trust Hub: Streamable HTTP MCP/A2A/OAuth 2.1, Ed25519 WS Gateway, Hybrid Router, Council/Pipeline Orchestrator, Privacy Vault, Injection Firewall, Cedar-WASM, 4-View Console, SQLite WAL + Receipt Ledger |
| [`worker/`](worker/) | Node 20+ full-featured Worker (`exec`, `pty`, `http`, `mcp-proxy`, ephemeral Git worktrees + dirty-tree patch sync, Seatbelt/`bwrap`/OCI sandboxes) |
| [`worker-lite/`](worker-lite/) | `1.9 MB` static Rust Worker (`< 3 MB` RSS) with full 4-driver, OS/container sandbox, and verified Git worktree parity |
| [`cli/`](cli/) | Unified `anyagent` CLI & Node 22 Single-Executable Application (SEA) bundler (`hub`, `worker`, `ctl`, `quickstart`, `recipes`, `doctor`, `service`, `wire-mcp`, `demo-security`) |
| [`sdk/`](sdk/) | TypeScript Worker SDK (`npm install @gbianeck/anyagent-sdk` — Protocol v3 mutual-Ed25519 handshake, task handles, structured outputs) |
| [`python-sdk/`](python-sdk/) | Async Python Worker SDK (`pip install anyagent-worker` — PyTorch, vLLM, ComfyUI, and ML pipelines) |
| [`recipes/`](recipes/) | 14 SHA-256 manifest-pinned worker recipes bundled directly into the CLI & SEA binary (`claude-code`, `codex`, `gemini-cli`, `aider`, `goose`, `ollama`, `vllm`, `mlx-lm`, `llama-server`, `comfyui`, `xcode-mcp`, `postgres-mcp`, `playwright-mcp`, `host-diagnostics`) |
| [`benchmarks/`](benchmarks/) | Reproducible OWASP MCP tool-poisoning, RAM Privacy Vault, and Rust `worker-lite` RSS/latency benchmark suite |

---

## Documentation

- [Reproducible Benchmarks](benchmarks/README.md)
- [Launch Kit (Show HN / Reddit)](docs/LAUNCH-KIT.md)
- [60-Second Multi-Machine Demo](docs/DEMO-60S.md)
- [2026 Competitive Reality Check](docs/REALITY-CHECK-2026-12.md)
- [Protocol v3 Wire Specification](docs/PROTOCOL-v3.md)
- [Operations & Systemd/Launchd Guide](docs/OPERATIONS.md)
- [Networking (LAN, Tailscale, Reverse Proxy, Air-Gap)](docs/NETWORKING.md)
- [Security Audit Scope & Cryptographic Inventory](docs/SECURITY-AUDIT-SCOPE.md)
- [Privacy & Data Retention Model](docs/PRIVACY.md)
- [Troubleshooting Guide](docs/TROUBLESHOOTING.md)
- [AI-Assisted Setup Prompt](docs/SETUP-WITH-AI.md)

---

<p align="center">
  Released under the <a href="LICENSE"><strong>MIT License</strong></a>.
</p>
