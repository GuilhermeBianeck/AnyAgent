<h1 align="center">AnyAgent</h1>

<p align="center">
  <strong>Self-hosted Zero-Trust fabric for multi-machine AI agents &amp; MCP tools.</strong>
</p>

<p align="center">
  <a href="#quick-start">Quick Start</a> &middot;
  <a href="docs/demo/anyagent-walkthrough.mp4">2m33s Video Walkthrough</a> &middot;
  <a href="#mcp-tools">MCP Tools</a> &middot;
  <a href="#management">Management</a> &middot;
  <a href="#configuration">Configuration</a> &middot;
  <a href="#security">Security</a> &middot;
  <a href="docs/ROADMAP.md">Roadmap</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/license-MIT-blue" alt="License" />
  <img src="https://img.shields.io/badge/node-%3E%3D22.5-brightgreen" alt="Node.js" />
  <img src="https://img.shields.io/badge/rust-worker--lite%20%3C3MB-DEA584" alt="Rust Worker-Lite" />
  <img src="https://img.shields.io/badge/MCP-compatible-purple" alt="MCP" />
  <img src="https://img.shields.io/badge/self--hosted-zero--trust-orange" alt="Self-hosted Zero-Trust" />
</p>

---

Bridge your heterogeneous private hardware — **Mac (Apple Silicon) + Linux GPU + Edge Rust workers (`< 3 MB` RSS)** — into one governed MCP & A2A fabric with an active **MCP Tool-Poisoning Firewall**, **Reversible RAM-Only Privacy Vault**, **Verified Git-Worktree Councils**, **official `@cedar-policy/cedar-wasm` policy-as-code**, and **Ed25519 Execution Receipts**. Expose Claude Code, Codex, local Ollama/vLLM, and scripts across all your machines as Zero-Trust MCP tools — 100% MIT Open Source, zero cloud lock-in.

```
 Claude Code ─── MCP ───→  AnyAgent Hub  ←── WebSocket ──── Workers
 Cursor                       │  ↕  │                     (any machine)
 Any MCP client        Console  ctl  Chat/ntfy
                       (:3030) (sock) (optional)
```

<p align="center">
  <a href="docs/demo/anyagent-walkthrough.mp4">
    <img src="docs/demo/anyagent-poster.png" alt="Watch the 2m33s AnyAgent 0-to-1 Video Walkthrough" width="100%" />
  </a>
  <br />
  <sub>
    <strong>▶ <a href="docs/demo/anyagent-walkthrough.mp4">Watch the full 2m 33s 1080p walkthrough video (MP4 with voiceover)</a></strong>
    &middot; <a href="docs/demo/anyagent-walkthrough.srt">Subtitles (.srt)</a>
    &middot; Real split-hardware scenario: fixing a Stripe webhook replay bug across a MacBook + Linux Rust GPU worker without leaking secrets or trusting poisoned MCP tools.
  </sub>
</p>

### What AnyAgent Genuinely Offers That Claude, ChatGPT, Cursor, OpenRouter & LiteLLM Do Not

> **Honest 2026 Reality Check ([`docs/REALITY-CHECK-2026-12.md`](docs/REALITY-CHECK-2026-12.md)):** Claude Code Desktop, Codex, and Cursor already have local cron/background tasks; Cursor/OpenRouter/LiteLLM already support cloud multi-model routing; Mem0 already offers hosted cross-client memory. AnyAgent does **not** pretend otherwise — instead, it solves the **5 structural gaps none of those tools solve together**:

| Defensible Moat | Why Claude / ChatGPT / Cursor / LiteLLM don't solve it | **AnyAgent** |
|---|---|---|
| **1. Ed25519 Verifiable Execution Receipts** | Standard logs can be altered and don't prove which pinned binary/policy ran | Every task dispatch, denial, and completion appends an **Ed25519-signed hash-chained receipt** (`prevHash → receiptHash`) committing `intentSha256`, pinned `agentDefinitionHash`, policy decision, and `outputSha256` — verifiable offline via `/.well-known/jwks.json` & `anyagent ctl receipts verify`. |
| **2. MCP Tool-Poisoning & Indirect Prompt Injection Firewall** | AI clients trust MCP tool descriptions and inter-agent outputs blindly | Scans raw worker/`mcp-proxy` tool metadata for Unicode Tag/Bidi smuggling & `<IMPORTANT>` hijacks (**auto-quarantining** poisoned tools before any client sees them), wraps pipeline handoffs in cryptographic nonce boundaries (`<untrusted_agent_data nonce="...">`), and halts injected handoffs fail-closed. |
| **3. Reversible RAM-Only Privacy Vault** | Cloud apps see raw secrets; naive `[REDACTED]` breaks generated code | `PRIVACY_SHIELD=pseudonymize` replaces secrets with ephemeral RAM-only `__AA_VAULT_*__` tokens before hitting cloud models and **rehydrates returned code locally** (or forces `local_only` to Ollama/vLLM / `block` fail-closed). |
| **4. Verified Git-Worktree Diff Council** | Parallel agents collide on files; prose councils don't verify code | Both Node workers and `< 3 MB` Rust `anyagent-worker-lite` run parallel agents (Claude, Codex, local Ollama) in isolated ephemeral `git worktree add --detach` sandboxes, capture real unified `git diff HEAD`, run worker-allowlisted `verifyCommand` (`shell: false`), and rank candidates by **passing tests** while keeping your repo spotless. |
| **5. Zero-Trust Multi-Machine Physical Fabric (`< 3 MB` Rust + Node + Python)** | Cloud/IDE tools live in one host or vendor cloud | Bridges Mac (Xcode/Apple Silicon) + Linux RTX GPU (Ollama/vLLM/ComfyUI) + Raspberry Pi (`anyagent-worker-lite` **`< 3 MB` RSS**) + VPS with mutual Ed25519 auth, OS/OCI container sandboxes, official `@cedar-policy/cedar-wasm` policy-as-code, OIDC + PKCE (`S256`) + JWKS SSO, cross-harness 429 failover, local SQLite Memory Vault, and Zero-Knowledge Blind E2E Relay. |

---

## Prerequisites

- **Node.js 22+** on the hub machine — the hub uses the built-in `node:sqlite` module, which is stable since Node 22.5. Install via `brew install node@22`, `nvm install 22`, or NodeSource.
- **Node.js 20+** on worker machines — the worker still uses `node-pty` for interactive CLI spawning; 20 LTS or newer works.
- **Build tools** — only needed if `node-pty`'s prebuilt binary isn't available for your Node version on your platform. On most Linux/macOS boxes the install skips the compile step entirely.
  - macOS: `xcode-select --install`
  - Ubuntu/Debian: `sudo apt install python3 build-essential`
  - Alpine (Docker): `apk add python3 build-base`

## Quick Start

> **Got Claude Code or Codex on this machine?** Paste the prompt in
> [docs/SETUP-WITH-AI.md](docs/SETUP-WITH-AI.md) into your agent and it'll
> do the whole install — hub, worker, or MCP-client role, your choice.

### Option 0 — One-line install (no git, no npm, no Node)

```bash
curl -fsSL https://raw.githubusercontent.com/GuilhermeBianeck/AnyAgent/main/packaging/sea/install.sh | bash
anyagent demo-security   # optional: verify all 3 Zero-Trust defenses offline in <1 second
anyagent quickstart
```

Installs a ~110MB single-file binary at `~/.local/bin/anyagent`. The binary bundles Node 22, the hub, the worker, **and** the native `pty.node` + `spawn-helper` — nothing else to install. `anyagent quickstart`:

1. Detects a local AI CLI (`claude`, `codex`, `aider`, `ollama`, or `gemini`; pass `--allow-shell` or `--binary bash` to opt in to raw shell)
2. Writes `./anyagent-hub/.env` and `./anyagent-worker/.env` with generated secrets
3. Starts the hub + a local worker as child processes (auto-paired over loopback)
4. Injects the `anyagent` entry into `~/.claude.json` (backs up first)

When it's done, reopen Claude Code. Ctrl+C stops both processes.

Available subcommands:

```bash
anyagent hub             # run a hub (ws :8080, MCP :3000, Operator Console :3030, headless admin.sock)
anyagent worker          # run a worker (reads anyagent.yaml or ./.env)
anyagent worker join URI --recipe ollama,codex  # pair + apply SHA-256 verified recipes
anyagent ctl status      # headless control over admin.sock (workers, agents, run, logs -f, pair, policy, pause/panic)
anyagent ctl console-link # mint a single-use Operator Console magic login link (works on localhost, LAN & Firefox)
anyagent service install hub  # install SEA-aware launchd (macOS) or systemd --user (Linux) service
anyagent demo-security   # offline <1s live self-test: MCP tool-poisoning quarantine, RAM privacy vault & Ed25519 receipts
anyagent recipes list    # list, show, verify, or apply curated worker recipes
anyagent pair            # print a fresh pair code
anyagent wire-mcp ...    # inject the anyagent entry into an MCP config
anyagent doctor PATH     # validate a worker .env / anyagent.yaml + OS sandbox
anyagent --help
```

> **Polyglot Workers, Edge Binary, Companions & 60s Demo:**
> - **Native Rust Edge Worker (`< 3 MB` RSS):** [`worker-lite/`](worker-lite/) (`anyagent-worker-lite`) — `1.9 MB` static binary with all 4 drivers (`exec`/`pty`/`http`/`mcp-proxy`), isolated ephemeral Git worktrees + deterministic `verifyCommand` verification, and OS & OCI/microVM container sandboxing (`sandbox: container`).
> - **Python SDK:** [`python-sdk/`](python-sdk/) (`pip install anyagent-worker`) — async Protocol v3 worker with mutual Ed25519 auth, parallel `TaskHandle`, and Ollama/vLLM/ComfyUI/PyTorch examples.
> - **Zero-Knowledge Blind E2E Relay & Native Companions:** [`relay/`](relay/) (`X25519` + `HKDF-SHA256` + `AES-256-GCM`), Apple macOS Menu Bar + iOS SwiftUI ([`companions/apple/`](companions/apple/)), and Android Kotlin ([`companions/android/`](companions/android/)).
> - **Protocol Spec & Audit Scope:** [`docs/PROTOCOL-v3.md`](docs/PROTOCOL-v3.md) | [`@anyagent/protocol`](protocol/) | [`docs/SECURITY-AUDIT-SCOPE.md`](docs/SECURITY-AUDIT-SCOPE.md) | [`docs/DEMO-60S.md`](docs/DEMO-60S.md) | [`packaging/homebrew/anyagent.rb`](packaging/homebrew/anyagent.rb).

### Option A — git clone + quickstart (~60 seconds)

If you already have an AI CLI installed (`claude`, `codex`, `ollama`, `aider`, or `gemini`) and you prefer a source install:

```bash
git clone https://github.com/GuilhermeBianeck/AnyAgent.git
cd AnyAgent
./quickstart.sh
```

That script:

1. Detects an AI CLI on your PATH
2. Builds hub + worker
3. Starts both in the background
4. Auto-pairs over loopback (no code dance)
5. Writes the MCP entry into your Claude Code / Cursor config

When it's done, reopen your MCP client. Your CLI is now callable as `anyagent_<name>`.

```bash
./quickstart.sh --stop                    # halt the background processes
./packaging/install-service.sh hub         # promote to systemd / launchd
./packaging/install-service.sh worker
```

### Option B — Multi-machine setup

For a hub on one machine and workers on others:

```bash
# Machine A (hub):
git clone https://github.com/GuilhermeBianeck/AnyAgent.git
cd AnyAgent && ./setup.sh       # 2 questions, Telegram optional
cd hub && npm start

# Machine B (worker) — first run only:
# In the hub CLI, type: pair (or /pair in Telegram)
# Copy the code, then on machine B:
git clone https://github.com/GuilhermeBianeck/AnyAgent.git
cd AnyAgent && ./add-worker.sh   # auto-detects installed CLIs
```

Approve the pairing (`y` in the hub CLI, or tap Approve in Telegram).

Pass `--install-service` to either script to install a systemd/launchd unit at the end.

Then wire up your MCP client:

```bash
# From the hub checkout, inject into ~/.claude.json (backup saved automatically, token passed via env):
ANYAGENT_MCP_TOKEN="$(grep '^MCP_TOKEN=' hub/.env | cut -d= -f2)" \
  node hub/dist/tools/wire-mcp.js --url http://HUB_IP:3000
```

Or add manually to Claude Code / Cursor's `.mcp.json`:

```json
{
  "mcpServers": {
    "anyagent": {
      "type": "http",
      "url": "http://HUB_IP:3000",
      "headers": { "Authorization": "Bearer YOUR_MCP_TOKEN" }
    }
  }
}
```

Try: *"Use anyagent_route to fix the bug in auth.ts"*

### Option C — Docker

```bash
cp .env.hub.example .env.hub       # edit with your tokens
cp .env.worker.example .env.worker
docker compose up -d
```

### Keeping it online

Neither `quickstart.sh` nor `npm start` survive a reboot. For production:

```bash
./packaging/install-service.sh hub      # systemd (Linux) / launchd (macOS)
./packaging/install-service.sh worker
```

Full operations guide: [`docs/OPERATIONS.md`](docs/OPERATIONS.md).

---

## MCP Tools

The hub speaks **MCP 2026-07-28** (stateless core, `server/discover`, `resultType`/`cacheScope` hints), **MCP 2025-11-25**, native **MCP Tasks (`io.modelcontextprotocol/tasks`, SEP-2663)** (`tasks/get`, `tasks/list`, `tasks/cancel`, `tasks/result`, `tasks/update`), **SEP-2127 MCP Server Cards** (`/.well-known/mcp/server-card.json`, `/mcp/server-card`, `/.well-known/ai-catalog.json`), **MCP Apps** inline UI cards (`ui://anyagent/task-card`, `ui://anyagent/fleet-overview`), and **OAuth 2.1 + PKCE (`S256`)** alongside scoped Bearer tokens.

### Token-Lean Exposure Modes (`MCP_TOOL_MODE` or `?mode=`)

- **`smart` (default):** Exposes `anyagent_<name>` when unique across your fleet and `anyagent_<name>_<alias>` only on name collisions — keeping a 2-worker / 6-agent fleet under **1,300 tokens** (down from 6,068).
- **`compact`:** Constant O(1) footprint (**~540 tokens even at 50+ agents**): exposes `anyagent_list_agents`, `anyagent_run`, `anyagent_route`, `anyagent_task` (plus `anyagent_context` when allowed).
- **`explicit`:** Legacy full surface listing both short-form and `_<alias>` tools for every agent.

| Tool | Input | Description |
|------|-------|-------------|
| `anyagent_route` | `intent`, `session_id?`, `cwd?`, `timeout_ms?`, `async?` | 3-stage deterministic hybrid load-aware router (exact mention, capabilities + BM25 + local semantic, free slots & EWMA health tie-breaker). |
| `anyagent_<name>` / `anyagent_<name>_<alias>` | `intent`, `arguments?`, `session_id?`, `cwd?`, `timeout_ms?`, `async?` | Call a specific agent directly (`cwd` is validated fail-closed against worker `allowedCwds`). |
| `anyagent_run` *(compact mode)* | `agent` (`name` or `name@node`), `intent`, ... | Run any scoped agent in O(1) compact mode. |
| `anyagent_list_agents` | — | List all agents with capabilities, online status, and tool names. |
| `anyagent_task_status` / `anyagent_task_cancel` | `task_id` | Check progress/result or cancel a task (`anyagent_task` in `compact` mode; also native `tasks/get`, `tasks/list`, `tasks/result`, `tasks/cancel`). |
| `anyagent_context` | — | Read the operator's persistent context notes (admin or `--allow-context` tokens only). |
| `anyagent_orchestrate` | `mode`, `prompt`, `agents?`, `judge?`, `steps?`, `project?`, `privacy?` | Run Multi-Model Council (+ Judge), Cross-Model Pipeline (`{{input}}`/`{{prev}}`), or Automatic Failover Chain. |
| `anyagent_memory` | `action` (`save\|search\|list\|delete`), `project?`, `key?`, `value?`, `query?`, `tags?` | Vendor-neutral local SQLite Shared Memory Vault accessible across Claude, ChatGPT, Cursor, Codex, and Ollama (`--allow-context` / admin). |

**Blocking by default + multi-turn sessions:** Tool calls wait up to `60s` by default (`timeout_ms`, max `600s`; pass `async: true` or `timeout_ms: 0` for immediate async handles). Pass `session_id` (or A2A `contextId`) to isolate multi-turn task history per conversation. If the client sends a `progressToken`, worker status/progress updates stream as MCP `notifications/progress`.

**Structured results & MCP Apps:** Every call returns `structuredContent` alongside text (`taskId`, `status`, MCP Tasks `taskStatus`, `pollIntervalMs`, `ttlMs`, `agent`, `node`, `sessionId`, and `routingDecision` on routed calls), plus `_meta.ui.resourceUri` pointers for MCP Apps-capable clients. Tools carry MCP annotations (`readOnlyHint`, `destructiveHint`, `openWorldHint`).

**A2A v1.0+ (opt-in `A2A_ENABLED=1`):** Publishes an **Ed25519 JWS-signed Agent Card** (`/.well-known/agent-card.json`) verifiable against `/.well-known/jwks.json`, supports **`SendStreamingMessage` / `message/stream`** SSE streaming, `SubscribeToTask`, multi-turn `contextId`, and **Ed25519-signed Push Notification Webhooks**.

---

## Management

AnyAgent ships three complementary control surfaces sharing one EventBus & Admin control plane — use any combination:

### Operator Console (Web App + Installable PWA on `:3030`)

Enabled by default on loopback (`http://127.0.0.1:3030`, disabled with `UI_ENABLED=0`). Zero external CDNs, **~15 KB gzipped**, embedded directly inside the Hub and single-file binary:

- **Pragmatic Tiered Auth (zero LAN/Firefox lockout):**
  1. Run `anyagent ctl console-link` (or pass `--url http://<LAN_IP>:3030`) to mint a single-use 5-minute magic login link → `HttpOnly; SameSite=Strict` sliding session cookie (default 14 days, persisted in SQLite).
  2. Sign in with `MCP_TOKEN` directly from the Console login card.
  3. Zero-click Tailscale Serve auth (`Tailscale-User-Login`) when `UI_TRUST_TAILSCALE_PROXY=1` on loopback (with optional `UI_TAILSCALE_ALLOWED_USERS`).
  4. Optional HTTPS/localhost WebAuthn Passkeys + mutation-only step-up (`UI_REQUIRE_STEPUP=1`).
- **Full Cockpit Capabilities:**
  - **Fleet Topology & 1-Click Join QR:** Live concurrency slot bars, driver/sandbox badges, offline SVG QR for `anyagent://join/<token>`, worker revoke.
  - **Task Launcher & Live Inspector:** Dispatch `route` or `agent@node` with optional `session_id`/`cwd`, real-time SSE stdout/stderr streaming (`<100ms`), interactive PTY nudge & `Ctrl+C` input bar, syntax-highlighted unified git diff output, Cancel & Retry.
  - **WYSIWYS Governance Inbox:** Pending task approvals (`Approve` / `Trust` / `Deny`), quarantined agent side-by-side Approved vs. Proposed diff with `definition_hash` TOCTOU guard, and Declarative Policy Rules CRUD.
  - **Tokens & Client Config Wizard:** Mint/revoke `node_id`-bound scoped tokens + 1-click config snippets for Claude Code, Cursor, Codex, Goose, and A2A/OAuth 2.1 (`smart`/`compact`/`explicit` modes).
  - **Searchable Audit Explorer, Emergency Controls & Wakeups:** Global Pause/Resume, PANIC STOP ALL, standard Web Push (VAPID P-256), plus self-hosted `ntfy` and `Gotify` wakeup alerts. Keyboard shortcuts: `1`–`6` switch tabs, `/` focuses Task Launcher, `Esc` closes modals.

### CLI (always available)

```
anyagent> agents
  ● claude — Claude Code [coding, refactoring]
  ● shell — Bash executor [shell, scripts]
  ○ ollama — Local LLM (offline)

anyagent> route fix the authentication bug
✓ claude started. Type to interact, "stop" to end.
```

| Command | Description |
|---------|-------------|
| `pair` | Generate pairing code |
| `workers` | List workers |
| `agents` | List agents |
| `call <name>` | Start agent |
| `route <intent>` | Route by capability |
| `switch` | Switch agent |
| `stop` | Stop session |
| `tasks` | Last 10 tasks (compact view) |
| `history [task_id]` | Last 20 tasks, or full detail for one |
| `retry <id>` | Retry failed task |
| `cancel <id>` | Cancel queued task |
| `y` / `n` / `trust` | Approve / deny / trust pending task |
| `default [name\|off]` | Auto-start agent |
| `approve [off\|mcp\|always]` | Approval mode |
| `context [set\|add\|clear]` | Operator context |
| `revoke <node_id>` | Revoke worker |
| `review [approve\|reject <#\|name@alias>]` | Inspect quarantined agent diffs and approve or reject them |
| `purge` | Clear all task history and `VACUUM` SQLite |
| `events [watch]` | Recent worker/task events, or tail live |
| `net` | Recent outbound connections (requires `AUDIT_NETWORK=1`) |
| `audit [n]` | Recent MCP tool calls: token, tool, `agent@node`, outcome (full log in `hub/logs/audit.log`) |
| `token create <label> [--agents a,b@alias] [--readonly] [--allow-context]` | Scoped MCP token (shown once). `token list`, `token revoke <label>` |
| `status` | Current status |

Any unrecognized text is forwarded as input to the active agent session.

### Telegram (optional — set `BOT_TOKEN`)

Same commands with `/` prefix: `/pair`, `/workers`, `/nodes`, `/agents`, `/call`, `/tasks`, `/history`, `/stop`, `/default`, `/approve`, `/context`, `/revoke`, `/review`, `/purge`, `/status`, `/switch`.

`/agents` and `/nodes` group by machine (each worker has an **alias** derived from its `WORKER_NAME` — `Spot.local` → `spot`). `/call <name>` lets the hub pick (oldest online pairing wins); `/call <name>@<alias>` targets a specific machine when multiple workers declare the same agent name.

Plus: inline buttons for pairing approval, task approval/deny/trust, retry, cancel, and agent selection. Live pinned status message auto-updates every 30 seconds and shows the agent count per machine.

---

## Configuration

### Hub

| Variable | Default | Description |
|----------|---------|-------------|
| `BOT_TOKEN` | — | Telegram bot token. Omit to run CLI-only. |
| `ALLOWED_USER_ID` | — | Your Telegram user ID (numeric). Required only when `BOT_TOKEN` is set. |
| `WS_PORT` | `8080` | WebSocket port for workers |
| `WS_SECRET` | — | Shared secret for worker auth (recommended) |
| `MCP_HOST` | `127.0.0.1` | Bind address for the MCP/A2A HTTP server. Defaults to loopback-only; set `0.0.0.0` for LAN/Tailscale/Docker. |
| `MCP_PORT` | `3000` | MCP HTTP server port |
| `MCP_TOKEN` | — | Full-access ("admin") MCP bearer token. The MCP server starts if this is set or any scoped token exists. |
| `MCP_TOOL_MODE` | `smart` | MCP tool exposure mode: `smart` (collision-only `_<alias>`, <1,500 tokens), `compact` (O(1) 4-5 static tools), or `explicit` (legacy full surface). Can also be overridden per-request via `?mode=` or `X-AnyAgent-Tool-Mode`. |
| `MCP_DEFAULT_WAIT_MS` | `60000` | Default blocking wait time in ms for MCP agent calls (max `600000`; set `0` for async-by-default). |
| `MCP_PUBLIC_URL` | `http://127.0.0.1:<MCP_PORT>` | Base URL advertised in SEP-2127 MCP Server Cards, OAuth 2.1 metadata, and A2A Agent Cards. |
| `OAUTH_ENABLED` | `1` | Self-hosted OAuth 2.1 + PKCE (`S256`) authorization server (`/.well-known/oauth-protected-resource`, `/oauth/*`). Set `=0` to disable. |
| `ROUTER_LOCAL_SEMANTIC` | `1` | Enable zero-network offline concept + char-trigram similarity boost in the 3-stage hybrid router (`0` to disable). |
| `SESSION_TIMEOUT_MS` | `1800000` | Inactivity timeout (30 min) |
| `MAX_QUEUE_DEPTH` | `3` | Max queued tasks per worker |
| `APPROVAL_TIMEOUT_MINUTES` | `15` | How long `pending_approval` tasks wait before expiring (persisted in SQLite across restarts) |
| `NOTIFY_MCP_TO_TELEGRAM` | `0` | Set `=1` to mirror passive MCP task completions to Telegram (off by default for privacy) |
| `AUTO_APPROVE_LOOPBACK` | — | Set `=1` to auto-approve pair requests from `127.0.0.1`/`::1` (ignored when proxy headers are present). Used by `quickstart.sh`. |
| `A2A_ENABLED` | — | Set `=1` to publish an Ed25519 JWS-signed A2A v1.0+ Agent Card at `/.well-known/agent-card.json` (+ `/.well-known/jwks.json`) and accept A2A JSON-RPC & SSE streaming at `/a2a`. |
| `A2A_PUBLIC_URL` | `http://127.0.0.1:<MCP_PORT>` | Base URL advertised in the Agent Card (fallback if `MCP_PUBLIC_URL` is unset; non-loopback `Host` headers are never reflected). |
| `A2A_WAIT_MS` | `60000` | How long `SendMessage` / SSE stream waits for the agent before returning (max `600000`). |
| `AGENT_REVIEW` | `changes` | Agent definition pinning. `changes`: an agent whose binary, args, description or capabilities change is hidden until you approve it with `review`. `all`: new agents need review too. `off`: accept changes automatically. |
| `ANYAGENT_ADMIN_SOCK` | `<hub>/run/admin.sock` | Path to the `0600` Unix Admin Socket serving `/v1/*` + SSE `/v1/events` for `anyagent ctl` |
| `ANYAGENT_HEADLESS` | — | Set `=1` to skip interactive stdin CLI even on a TTY (non-TTY daemons automatically run headless) |
| `TLS_CERT_FILE` / `TLS_KEY_FILE` | — | Optional PEM cert + key enabling native `wss://` (gateway) and `https://` (MCP/A2A) |
| `DISCORD_WEBHOOK_URL` | — | Optional Discord webhook for EventBus approval/quarantine/presence embeds |
| `SLACK_WEBHOOK_URL` | — | Optional Slack webhook for EventBus Block Kit alerts |
| `NTFY_URL` / `NTFY_TOKEN` | — | Optional self-hosted `ntfy` topic URL (+ Bearer token) for approval/quarantine/disconnect wakeups |
| `GOTIFY_URL` / `GOTIFY_TOKEN` | — | Optional self-hosted `Gotify` server URL + app token for wakeup alerts |
| `UI_ENABLED` | `1` | Embedded Operator Console Web App + PWA (`0` to disable) |
| `UI_HOST` / `UI_PORT` | `127.0.0.1` / `3030` | Bind address and port for Operator Console (loopback-default; set `0.0.0.0` for LAN/Tailscale/Docker) |
| `UI_PUBLIC_URL` | `http://127.0.0.1:<UI_PORT>` | Base URL used by `anyagent ctl console-link` when minting magic links |
| `UI_SESSION_DAYS` | `14` | Sliding `HttpOnly; SameSite=Strict` console session TTL in days (`1`–`30`) |
| `UI_TRUST_TAILSCALE_PROXY` | `0` | Set `=1` to trust `Tailscale-User-Login` from strict loopback peers (`UI_TAILSCALE_ALLOWED_USERS` allowlist optional) |
| `UI_REQUIRE_STEPUP` | `0` | Set `=1` to require fresh passkey or `MCP_TOKEN` step-up on privilege-widening mutations |
| `DATABASE_URL` | — | Optional `postgres://...` URL enabling PostgreSQL HA `StorageAdapter` + `LISTEN`/`NOTIFY` cross-replica `EventBus` sync (`HA_REPLICA_ID`, `PG_HA_CHANNEL`) |
| `OIDC_ISSUER` / `OIDC_CLIENT_ID` / `OIDC_REDIRECT_URI` | — | Optional Enterprise OIDC SSO (Authorization Code + PKCE `S256` + JWKS verification) mapped to RBAC roles (`admin`/`operator`/`viewer`) |
| `CEDAR_POLICY_FILE` | — | Optional Cedar Policy-as-Code file evaluated by the official `@cedar-policy/cedar-wasm` engine (forbid-overrides-permit; also manageable via `/api/cedar` and `/v1/cedar`) |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | — | Optional OTLP/HTTP trace collector URL (`/v1/traces`); Prometheus metrics exposed at `/metrics` and cost/latency analytics at `/api/telemetry` (`AGENT_COST_USD_PER_1K`) |
| `BLIND_RELAY_URL` / `BLIND_RELAY_RECIPIENT_PUBKEY` | — | Optional Zero-Knowledge Blind E2E Wakeup Relay (`X25519` + `HKDF-SHA256` + `AES-256-GCM`) for native Apple/Android companions |
| `PRIVACY_SHIELD` | `redact` | Secret shield before cloud dispatch: `pseudonymize` (reversible RAM-only vault + local rehydration), `redact`, `local_only`, `block`, `warn`, or `off` |
| `INJECTION_GUARD` | `quarantine` | MCP Tool-Poisoning auto-quarantine & cross-agent indirect prompt injection firewall (`quarantine` \| `block` \| `warn` \| `off`) |

### A2A (Agent2Agent), opt-in

With `A2A_ENABLED=1`, other agents and orchestrators that speak [A2A v1.0](https://github.com/a2aproject/A2A) can discover and delegate to your fleet:

- `GET /.well-known/agent-card.json` lists one skill per `agent@machine`, plus `route` (the hub picks by capability). Quarantined agents are never listed.
- `POST /a2a` implements the JSON-RPC binding: `SendMessage`, `GetTask` and `CancelTask`. It uses the same bearer tokens as MCP, so scoped tokens apply. To pick an agent, set `metadata.skillId` to `claude@laptop`, `claude`, or `route` (the default).

`SendMessage` waits up to `A2A_WAIT_MS` for the result (returned as a `result` artifact). With `configuration.returnImmediately: true` it returns at once; poll with `GetTask`. Calls appear in the audit log as `a2a.<Method>`. Tested against the official `@a2a-js/sdk` client.

### Scoped MCP tokens

`MCP_TOKEN` can call everything. To give an MCP client less, create a scoped token in the hub CLI:

```
anyagent> token create cursor-laptop --agents claude@laptop
anyagent> token create dashboard --readonly
anyagent> token create claude-anywhere --agents claude
```

- `claude@laptop` allows only that machine's agent (only the explicit `anyagent_claude_laptop` tool is listed).
- `claude` allows that agent on any machine, including the short-form `anyagent_claude`.
- `--readonly` lists agents and reads task status, but cannot run anything.

The client only sees tools it may call. `anyagent_route` picks only from in-scope agents. `anyagent_task_status` answers "not found" for tasks it may not see. Tokens are stored as SHA-256 hashes and shown once. Every call is recorded in `hub/logs/audit.log` under the token's label. Tokens are managed from the CLI only, so they never end up in Telegram chat history.

### Agent definition pinning

Agent descriptions become MCP tool descriptions that every connected client feeds to its model, so a compromised worker could use them for prompt injection ("tool poisoning"). The hub defends in two layers:

1. **Sanitization.** Invisible characters (zero-width, bidi, Unicode tag characters), HTML-like tags such as `<IMPORTANT>`, and oversized fields are stripped when a worker declares its agents. Invalid names or binaries are rejected, and the worker's log says why.
2. **Pinning.** Each agent's definition is hashed the first time the hub sees it. If a worker later declares something different, that agent is quarantined: it disappears from MCP, routing and `/agents`, and you get a notice in the CLI (and Telegram). `review` shows a before/after diff. If the change looks wrong, `revoke` the worker instead of approving.

### Worker

| Variable | Default | Description |
|----------|---------|-------------|
| `HUB_URL` | `ws://localhost:8080` | Hub WebSocket URL |
| `PAIR_CODE` | — | One-time pairing code (first run only) |
| `WS_SECRET` | — | Must match hub if set |
| `WORKER_NAME` | hostname | Display name |
| `ANYAGENT_CONFIG` | `./anyagent.yaml` | Declarative YAML worker config supporting all 4 drivers (`exec`, `pty`, `http`, `mcp-proxy`), `maxConcurrency`, `resourceLock`, and OS `sandbox` (`standard`/`strict`). See [`anyagent.yaml.example`](anyagent.yaml.example). |
| `HUB_FINGERPRINT` | — | Pinned Hub Ed25519 SHA-256 fingerprint (auto-populated by `anyagent worker join <uri>`) |
| `REQUIRE_TLS` | `0` | Set `=1` to refuse plaintext `ws://` connections to non-loopback hubs |
| `WORKER_AGENTS` | *fallback* | Legacy JSON array of agent declarations when `anyagent.yaml` is absent (fails closed on malformed JSON) |
| `WORKER_ENV_ALLOWLIST` | — | Optional comma-separated extra env vars forwarded to child processes (host secrets are stripped by default) |

Worker also accepts CLI flags: `join <anyagent://join/...>`, `--config`, `--hub`, `--pair`, `--secret`, `--name`, `--agents`, `--doctor`, `--help`.

### Agent declaration

```json
[{
  "name": "claude",
  "binary": "claude",
  "args": [],
  "description": "Claude Code AI assistant",
  "capabilities": ["coding", "refactoring", "testing"]
}]
```

---

## Architecture

```
                    manager.ts (business logic)
                   /          |           \
              bot.ts       cli.ts       mcp.ts
            (Telegram)   (terminal)   (MCP tools)
                   \          |           /
                    gateway.ts (WebSocket + workers)
                         |
                       db.ts (SQLite)
```

| Module | Role |
|--------|------|
| **manager.ts** | Pure business logic: routing, tasks, queue, approval, context. No UI. |
| **cli.ts** | Terminal interface. Always active. |
| **bot.ts** | Telegram interface. Optional. |
| **mcp.ts** | MCP server. Exposes agents as tools. |
| **gateway.ts** | WebSocket server. Worker auth, heartbeat, I/O relay. |
| **sdk/** | Worker SDK: connection, auth, structured output helpers. |

---

## Security

- Ed25519 challenge-response authentication + browser `Origin` CSWSH rejection
- SHA-256 constant-time token comparison (MCP + WebSocket)
- Worker-local `(binary, args)` authority — workers never run arbitrary hub-supplied args
- Environment allowlist — child processes do not inherit AnyAgent keys or host credentials (`AWS_*`, `SSH_AUTH_SOCK`, `GH_TOKEN`, etc.)
- Durable `agent_pins` hash-pinning + hash-bound `review approve`/`reject` (survives empty re-declares)
- Frozen `nodes.alias` + immutable token `nodeBindings` + per-token context isolation (`--allow-context` opt-in)
- `.env`, SQLite DB, and rotated logs enforced `0600` (`0700` data/log dirs)
- Output ownership + `running`-state verification — workers can't spoof other workers' or unapproved tasks' results
- Hub-wide task approval gate (`approve mcp`/`always`) with persisted 15-minute TTL
- Synchronous WebSocket teardown on `revoke` (`4403`) + session takeover protection (`4409`)
- 1MB max payload (WebSocket + MCP HTTP) + loopback-only MCP bind by default (`MCP_HOST=127.0.0.1`)
- Non-root Docker containers (compiler/build tools excluded from worker runtime image)
- 30-day auto-cleanup + full `purge` (`DELETE` + `VACUUM` + SQLite `secure_delete=ON`)

See [PRIVACY.md](docs/PRIVACY.md) for the full trust model.

---

## Contributing

Found a bug? Have a feature idea? [Open an issue](https://github.com/GuilhermeBianeck/AnyAgent/issues).

Want to contribute code? See the [architecture section](#architecture) for module boundaries. The codebase is TypeScript (hub + SDK) with a clean separation: `manager.ts` owns business logic, frontends (`bot.ts`, `cli.ts`, `mcp.ts`) own rendering.

```bash
cd hub && npm run dev    # hot-reload development
cd worker && npm run dev
```

---

## Documentation

| | |
|---|---|
| [Operations](docs/OPERATIONS.md) | systemd/launchd install, health endpoints, backup, upgrades |
| [Networking](docs/NETWORKING.md) | LAN / Tailscale / reverse-proxy / air-gapped patterns |
| [Troubleshooting](docs/TROUBLESHOOTING.md) | 15 anchored fixes for common setup failures |
| [Privacy Model](docs/PRIVACY.md) | What Telegram sees, what stays local, retention policy |
| [Reliability Plan](docs/RELIABILITY-PLAN.md) | What improvements shipped and what's next |
| [Roadmap](docs/ROADMAP.md) | 6-phase plan from npm publish to community building |
| [Market Comparison](docs/MARKET-COMPARISON.md) | AnyAgent vs Manus, OpenClaw, AgentGateway, Claude Channels |
| [Product Requirements](docs/PRD-v2-agent-control-plane.md) | Goals, requirements, acceptance criteria |
| [User Personas](docs/USER-TESTING-personas.md) | 5 persona evaluations with actionable feedback |
| [Research](docs/RESEARCH-requirement-validation.md) | Market validation for the "Personal MCP Bridge" niche |

---

<p align="center">
  <strong>MIT License</strong>
</p>
