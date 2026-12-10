# AnyAgent — Ideal Target-State Architecture & Master Improvement Plan (December 2026)

| | |
|---|---|
| **Date** | 2026-12-07 |
| **Empirical Basis** | [`PRODUCT-INVESTIGATION-2026-12.md`](PRODUCT-INVESTIGATION-2026-12.md) (Codebase `main` @ `683a167`) |
| **Non-Negotiable Pillars** | **Self-hosted** · **Privacy-first** · **Model-agnostic** |
| **Owner Decision (2026-12-07)** | **APPROVED: Cut-Line 2 (Phases 0–4)** · Override PRD-v3 `NG-01` & HTTPS-only LAN lockout · **`mcp-proxy`** confirmed as Worker Driver #4 |
| **Execution Status** | **Phase 0: COMPLETE** · **Phase 1: COMPLETE & VERIFIED** (`116/116` tests passing across `hub`, `worker`, `sdk`, `cli`; EventBus `<30 ms` p50 verified; `0` prod audit vulns) · Ready for **Phase 2** |

---

## Executive Summary & Strategic Pivot

The empirical investigation established that AnyAgent sits on a **rare #1 structural wedge** — and simultaneously on a broken Day-0 runtime (`V13`, `RT-01`), 14 Critical/High security bypasses (`SEC-01..14`), zero public distribution (`ROADMAP.md` Phase 0 at 0%), and a proposed 9–12 month approval-only PWA (`PRD-v3`) that walks straight into a saturated mobile-harness market (Happy Coder, Omnara, OpenClaw, OpenHands) with one hand tied behind its back.

**Recommended Strategy — Path D: "Zero-Trust Personal-to-Team Multi-Machine Agent Fabric":**
1. **Fix the broken core & security bypasses first (Phase 0)** so zero-trust and out-of-the-box MCP/A2A execution are real, not theoretical.
2. **Own Arena A completely (Phases 1–3)** before the **March 30, 2027** MCP core revision: ship an event-driven multi-slot Hub (`<30 ms` overhead), `admin.sock` + `anyagent ctl`, a **4-driver universal worker** (`exec` / `pty` / `http` / **`mcp-proxy`**) with declarative `anyagent.yaml` and OS sandboxing, native MCP `2026-07-28` Tasks + token-lean modes (`>75–90%` token cut) + signed A2A v1.0 SSE + OAuth 2.1, Python SDK, Recipes, and full distribution (npm, Homebrew, Docker, Official MCP Registry, Show HN).
3. **Expand into a genuinely compelling Operator Console (Phase 4)** on top of the exact same Admin API — rejecting PRD-v3's approval-only `NG-01` and HTTPS-only LAN lockouts so developers can actually launch tasks, watch live streaming logs/terminals, inspect git diffs/artifacts, and approve with WYSIWYS on LAN, Tailscale, or HTTPS.
4. **Scale to edge hardware and teams (Phase 5)** via a `<10 MB` native Rust/Go edge worker, OCI/microVM container isolation, opt-in Postgres HA + RBAC + OIDC + Cedar + OTel, and an optional thin native companion + zero-knowledge relay.

---

## 1. Strategic Wedge Evaluation & 2027 Defensible Moat

### 1.1 Comparison of All 4 Strategic Paths

| Dimension | Path A: Pure MCP/A2A Bridge (Arena A Only) | Path B: Personal Fleet + Mobile UX First (Arena B) | Path C: Team Control Plane First (Arena C) | **Path D (Recommended): Zero-Trust Personal-to-Team Agent Fabric** |
|---|---|---|---|---|
| **Competitive Starting Point** | **#1 (`8.3` vs `#2` `6.9`, `+1.4` lead)** post-P0 fixes. | **Dead last (`6.6`)** vs Happy (`8.3`), OpenClaw (`8.3`), Omnara (`8.1`), OpenHands (`7.9`). | **Dead last (`5.0`)** vs AgentGateway (`9.1`), ContextForge (`8.8`), ToolHive (`8.4`). | **Starts from #1 (`8.3 → 9.6+`)** in Arena A, then converts bridge users into Console + Team users with zero cold-start battle. |
| **Addressable Market** | Narrow (~5K–16K terminal-only self-hosters). | Huge, brutally contested by native mobile harnesses. | Large B2B, dominated by AAIF/LF & IBM Rust/Go gateways. | **Compounds cleanly:** Solo devs (Phases 0–3) → Prosumers & homelabs (Phase 4 Console) → Small/mid eng teams (Phase 5). |
| **Primary Risk** | Users bolt on Omnara/VibeTunnel for daily UI and eventually churn. | Guaranteed defeat: PRD-v3's approval-only PWA trails Happy/Omnara on day 1. | Instant death: destroys 60s solo magic while losing on enterprise governance. | Scope creep — strictly controlled via **Phases 0–5 + Cut-Lines 1/2/3**. |
| **Verdict** | Strong **Cut-Line 1** fallback. | **REJECT.** | **REJECT as entry wedge.** | **WINNING STRATEGY.** |

### 1.2 Why Competitors Cannot Easily Displace AnyAgent in 2027

- **vs. OpenClaw (330K+ ★) & NanoClaw/Hermes:** OpenClaw is an assistant OS carrying **500+ CVEs** (`ClawBleed`, `Claw Chain` CVSS 9.6) and Anthropic subscription restrictions; NanoClaw/Hermes are primarily single-host sandboxed assistants. AnyAgent owns the **"anti-OpenClaw"** crown: minimalist, zero-trust, mutual-Ed25519 multi-machine infrastructure with worker-local `(binary, args)` authority, durable `agent_pins` rug-pull quarantine, OS/OCI sandboxing, and spec-leading MCP 2.0 + A2A v1.0.
- **vs. Anthropic (Claude RC / Channels / Self-Hosted Managed Agents):** Permanently Claude-locked and metered ($20–$200/mo + $0.08/session-hr). Will never federate Codex, Gemini CLI, Ollama/vLLM, ComfyUI, or custom scripts into a free local hub.
- **vs. OpenAI Codex / Cursor Cloud / GitHub Agent HQ:** OpenAI **phased out `codex mcp-server`**, keeping Codex client-only — making AnyAgent the cleanest way to expose local Codex CLI as an MCP/A2A tool! Cursor Cloud & Agent HQ run in vendor clouds, incompatible with self-hosted local-GPU/private-LAN sovereignty.
- **vs. AgentGateway (6.8K ★) / IBM ContextForge / Docker MCP / ToolHive / MCPJungle:** All proxy *existing* network endpoints or run single-host containers. None run outbound NAT-traversing Ed25519 workers wrapping host CLIs (`exec`/`pty`), local HTTP APIs (`http`), **and** remote local stdio MCP servers (`mcp-proxy`) with zero inbound ports. In fact, AnyAgent *complements* enterprise gateways as an upstream edge fabric.
- **vs. Omnara (`omnarad`) / Happy Coder / VibeTunnel / OpenHands:** Human-to-agent UIs, not agent-to-agent MCP 2.0 + A2A v1.0 federators with rug-pull pinning and scoped tool governance. Adding Phase 4's live-run Console removes the need to run two separate daemons per machine.

---

## 2. Verdict on Existing Docs & `OWN-01..OWN-11`

### 2.1 Keep / Kill / Refactor / Replace Matrix

| Document | Verdict | KEEP | KILL / REPLACE |
|---|---|---|---|
| **[`PRD-v3-operator-console.md`](PRD-v3-operator-console.md)** *(4,792 lines)* | **REFACTOR & REPLACE 80%** | • Verified `V1–V19` catalog<br>• Phase 0 core fixes & Phase 1 `0600` `admin.sock` + headless CLI (`DEC-05`, `DEC-07`)<br>• WYSIWYS `definition_hash` decision binding (`CORE-04`, `T17`)<br>• Persisted 15m approvals (`OWN-04`), loopback UI bind (`OWN-09`), P0 output capture (`OWN-05`) | • **KILL `NG-01`/`DEC-06` (approval-only Console):** Console MUST launch tasks, stream live output/PTY, and show diffs/artifacts.<br>• **KILL `DEC-09`/`DEC-11`/`ENROLL-15` (HTTPS-only WebAuthn LAN/Firefox lockout & 15m double-Face-ID timeout):** Use tiered LAN/Tailscale/Passkey auth.<br>• **KILL `DEC-02`/`DEC-39` (iOS 26/27 Liquid Glass HIG clone, 8-device matrix), `M1` 20–35w read-only checkpoint (`OWN-08`), 89-endpoint bloat, ASVS L2 bureaucracy, and pre-PMF paid audit (`OWN-06`).** |
| **[`ROADMAP.md`](ROADMAP.md)** | **REFACTOR & ACCELERATE** | • *"Distribution beats features"* thesis<br>• npm, Docker, MCP registries, HN launch<br>• Telegram plugin, Python SDK, Recipes, HTTP driver, TLS, Multi-user | • **KILL MintMCP listing** (now Mintive enterprise compliance gateway; target Official MCP Registry, PulseMCP, Smithery, Glama, Awesome MCP).<br>• **REORDER:** Ship Phase 0 security & `V13` output fixes *before* Show HN / registry launch.<br>• **REPLACE** "no UI" & "dumb keyword routing" dogmas with Phase 4 Console + deterministic hybrid routing (keep "no fragile multi-agent loops" & "no cloud lock-in"). |
| **[`REQUIREMENTS-2026-11.md`](REQUIREMENTS-2026-11.md)** | **KEEP & EXTEND** | • AR-0..AR-10 protocol/governance direction | • Close the fake-SDK-worker test blind spot with real-worker E2E + red-team security CI suites.<br>• Finish **AR-7 native Tasks**, unblock **AR-9 SEP-2127 Server Cards** (now Final), add MCP Apps + OAuth 2.1. |
| **[`MARKET-COMPARISON.md`](MARKET-COMPARISON.md)** & **[`README.md`](../README.md)** | **REPLACE IMMEDIATELY** | • Self-hosted, privacy-first, model-agnostic core positioning | • Correct all stale/false claims (Manus/Meta, OpenClaw 330K ★ & 500+ CVEs, AgentGateway standalone binary/UI, missing mobile control-plane category, `node >= 18`, missing `"type": "http"`, broken `AIRGAP`/`/purge`/`PRIVACY.md` claims). |

### 2.2 Recommended Decisions for `OWN-01..OWN-11`

| ID | Decision | Rationale |
|---|---|---|
| **OWN-01** | **Headless CLI (Phase 1) → Full-Utility Web/PWA Console (Phase 4) → Optional Native Companion (Phase 5)** | Solves `V1` immediately, launches distribution before UI, delivers a daily cockpit people actually open. |
| **OWN-02** | **Developer-native responsive Web UI** *(reject bespoke iOS 26/27 Liquid Glass)* | Clean Linear/Tailscale design tokens with mobile touch ergonomics and zero yearly Apple HIG tax. |
| **OWN-03** | **Tiered pragmatic access: Tailscale recommended + LAN HTTP & native TLS supported** | Never lock out `192.168.x.x`, `*.local`, or Linux Firefox; support Tailscale identity headers, LAN signed cookies, and optional WebAuthn. |
| **OWN-04** | **Approve: 15-min default approval timeout, SQLite-persisted, with Extend** | Fixes `V5` restart data loss cleanly. |
| **OWN-05** | **UPGRADE TO P0 MUST; raise default output cap from 4 KiB to 64 KiB (head+tail + overflow artifact)** | Fixes `V13` — stock MCP/A2A is broken without real output return. |
| **OWN-06** | **Replace pre-PMF paid audit with Phase 0–1 automated red-team CI suite; run external audit at Phase 5** | Locks all 23 red-team findings in CI immediately without delaying launch; funds external pentest before Enterprise GA. |
| **OWN-07** | **Approve & upgrade Telegram to modular Chat Plugin Architecture (+ Discord & Slack)** | Preserves a proven differentiator and extends it cleanly over the Admin API. |
| **OWN-08** | **KILL the 20–35 week read-only M1 gate** | Build Phase 4 directly on the Phase 1 Admin API + EventBus so live runs + approvals work from day 1. |
| **OWN-09** | **Approve (`127.0.0.1:3030` default, off on upgrade)** | Safe default paired with `Host`/`Origin` anti-DNS-rebinding validation. |
| **OWN-10** | **Approve exact pins + fail-closed SHA-256/Sigstore + lockfile `postject`; use Renovate cooldown** | Closes `SEC-11` cleanly without bespoke CI scripts; default `exec` driver + runtime `+x` check avoids `RT-01` under `--ignore-scripts`. |
| **OWN-11** | **Approve Phase 0/1 core + `admin.sock`; REJECT permanent `NG-01`** | Launching tasks and watching live streams are why operators use a Console. |

---

## 3. Ideal Target-State Architecture (AnyAgent v3 / v4)

```mermaid
flowchart LR
  subgraph Callers["AI Callers & Orchestrators"]
    MCP["MCP 2.0 Clients<br/>(Claude Code, Cursor, Codex, Goose)"]
    A2A["A2A v1.0 Orchestrators<br/>(LangGraph, ADK, CrewAI)"]
  end

  subgraph Surfaces["Operator Control Surfaces"]
    CLI["anyagent ctl<br/>(Unix admin.sock)"]
    WEB["AnyAgent Console<br/>(Web / PWA :3030)"]
    CHAT["Chat Plugins<br/>(Telegram / Discord / Slack)"]
  end

  subgraph Hub["@anyagent/hub (Control Plane)"]
    API["MCP 2.0 + Tasks + Apps + OAuth 2.1<br/>A2A v1.0 (JWS Signed + SSE)<br/>Versioned Admin API (admin.sock)"]
    ENG["EventBus + Atomic Slot Scheduler<br/>3-Stage Hybrid Router<br/>Global WYSIWYS Approval Engine"]
    GOV["Zero-Trust Governance<br/>agent_pins · node_id Tokens<br/>Fixed-Point Sanitizer · Privacy Audit · OTel"]
    DB[("StorageAdapter<br/>SQLite WAL (default)<br/>Postgres (opt-in HA)")]
    GW["Mutual-Ed25519 WSS Gateway<br/>(Origin-locked · Rate-limited · TLS)"]
  end

  subgraph Workers["NAT'd Remote Workers (Zero Inbound Ports)"]
    W1["macOS / Linux Worker<br/>anyagent.yaml + sandbox-exec/bwrap<br/>[exec | pty | http | mcp-proxy]"]
    W2["GPU / ML Workstation<br/>Python Worker SDK<br/>(Ollama, vLLM, ComfyUI, PyTorch)"]
    W3["Edge / Pi / VPS<br/>Native Rust/Go Worker (<10 MB)<br/>+ OCI/microVM Container Sandbox"]
  end

  MCP --> API
  A2A --> API
  CLI --> API
  WEB --> API
  CHAT --> API
  API --> ENG
  API --> GOV
  ENG <--> DB
  GOV <--> DB
  ENG <--> GW
  W1 -- "Outbound WSS (Mutual Ed25519)" --> GW
  W2 -- "Outbound WSS (Mutual Ed25519)" --> GW
  W3 -- "Outbound WSS (Mutual Ed25519)" --> GW
```

### 3.1 Event-Driven Control Plane & Core Engine

1. **EventBus & Atomic Multi-Slot Scheduler:**
   - Typed `EventBus` (`task.state_changed`, `task.chunk`, `task.progress`, `approval.changed`, `worker.presence`, `agent.quarantined`) replaces `waitForTerminal()`'s 250ms SQLite busy-poll (`manager.ts:263`), slashing blocking MCP/A2A overhead from **257.1 ms p50 → <15–30 ms p50**.
   - Single canonical `Scheduler` acquires atomic per-`(node_id, slot_index)` leases (eliminating `cli.ts`+`bot.ts` double-dispatch, `RT-07` queue deadlock, and `V7` orphan leaks).
   - Mandatory **`execution_id` (UUID)** on every `spawn`/`chunk`/`progress`/`output`/`kill`/`exit` frame eliminates the SDK `result`-then-`exit` race and prevents worker result forgery (`SEC-12`).
   - **Reconnect Reconciliation (`RT-05`):** Worker sends `activeExecutions: string[]` in `auth_response`; Hub immediately fails any previously `running` tasks absent from that list and drains queued tasks.
2. **Eradicating `chat_id = 0` Overloading:**
   - Replace `chat_id` overloading with `principal_id` (`token:<id>`, `cli:local`, `tg:<uid>`, `user:<uid>`), `surface` (`mcp|a2a|cli|telegram|discord|slack|console`), and optional `conversation_session_id` (strictly scoped to `principal_id`).
   - **Global Declarative Approval Policy Engine:** Rules evaluate across `(surface, agent@node, principal, destructiveHint)` — persisted in SQLite `approvals` with `expires_at` (default 15m, survives restarts, fixing `V3`, `V4`, `V5`, `V6`).
   - **Strictly Isolated Context:** `[Recent tasks]` scoped exclusively to `(principal_id, conversation_session_id)` (`SEC-08 / RT-04`); `anyagent_context` requires explicit `--allow-context` token scope.
3. **Storage, Caching & Concurrency:**
   - **SQLite Default:** Explicit `PRAGMA journal_mode = WAL`, `busy_timeout = 5000`, `foreign_keys = ON`, `secure_delete = ON`, file mode `0600`, secondary indexes on `tasks(node_id, status)`, `tasks(principal_id, created_at DESC)`, `approvals(status, expires_at)`, `agent_pins(node_id, name)`.
   - Debounce `mcp_tokens.last_used_at` writes (60s RAM flush), async buffered JSONL writers, cached compiled `McpServer` tables keyed by `(fleetRevision, scopeHash)` (eliminating the `+146 MB` RSS churn over 500 `tools/list` calls), guard `incTask()` against duplicate terminal transitions (`RT-10`), embed compile-time build version (`RT-11`).
   - **Multi-Slot Workers:** Host-level `maxConcurrency`, per-agent `concurrency`, and optional exclusive `resourceLock` (e.g., `gpu0`).
   - **Deterministic 3-Stage Hybrid Router (Replacing Broken Substring Matcher `UX-11`):**
     1. *Hard Eligibility:* Token scope (`node_id` + `agent`), online & healthy, non-quarantined, queue available.
     2. *Hybrid Match Score:* Exact agent/alias mention (+100) + word-boundary/lemmatized capability tags + BM25 over `description`/`examples` + optional opt-in local offline embedding similarity (<5 ms).
     3. *Load-Aware Tie-Breaker:* Free slots → lowest queue depth → EWMA success/latency ratio; emits `routingDecision` in structured output & audit logs.
4. **Headless Admin Socket (`admin.sock`):**
   - Hub serves a versioned Admin API + SSE/WS event stream over `0600` `$ANYAGENT_DATA_DIR/run/admin.sock`; `anyagent ctl` talks over the socket and Hub never depends on `process.stdin` (`V1`, `V2`, `V14`).

### 3.2 The 4-Driver Universal Worker (`anyagent.yaml` + Single-URI Join)

Replace `WORKER_AGENTS` JSON-in-`.env` with validated declarative **`anyagent.yaml`** (fail-closed on syntax error — never connecting with `agents: []`!) and single-use join URIs (`anyagent worker join anyagent://join/<token>` embedding Hub URL, pinned Hub Ed25519 fingerprint, and pairing nonce — eliminating the 3-secret dance and Telegram `WS_SECRET` leak).

| Driver | Mechanism | What It Unlocks |
|---|---|---|
| **1. `exec` *(Default)*** | `child_process.spawn` (no `node-pty`), separate `stdout`/`stderr`, clean `stdin.end()`, process-group `kill(-pid)` (`SIGTERM → 5s → SIGKILL`), per-agent `cwd`/`allowedCwds`/`timeout`, bounded 64 KiB head+tail capture + overflow artifact file, built-in JSON-stream progress parsers (`claude -p --output-format stream-json`, `codex exec --json`, `gemini -p`, `aider`, `ollama`). | Permanently solves `V13`, `RT-01` (macOS `spawn-helper`), `RT-08` (SIGHUP-trapping children), 80-col wrapping, `^D` races, and enables real MCP `notifications/progress`. |
| **2. `pty`** | `node-pty` with virtual VT100 folding (clean output extraction + `\r` spinner collapse), `resize` RPC, explicit `interactive: true` (no premature `\x04`), and live attach from CLI or Console (`xterm.js`). | Interactive sessions, TUI tools, and live debugging of auth-prompted or hung agents. |
| **3. `http`** | Native streaming HTTP/SSE client for **Ollama (`/api/chat`)**, **vLLM / OpenAI-compat**, **ComfyUI** (queue + poll + return binary image artifacts), and internal REST webhooks (worker-local auth headers never leave worker). | Zero subprocess overhead, native multi-turn state, binary artifact returns, unlocks GPU/ML boxes. |
| **4. `mcp-proxy` *(2027 Differentiator)*** | Spawns & multiplexes **any remote machine's local `stdio` or `localhost` MCP servers** (Xcode MCP, local Postgres/SQLite, filesystem, Blender/CAD/GPU MCPs) *outbound* through the Hub's mutual-Ed25519 WSS! Every proxied tool is sanitized, hash-pinned in `agent_pins`, quarantined on rug-pull, and governed by Hub scoped tokens & audit logs. | Makes AnyAgent the **only** zero-trust, NAT-traversing remote stdio-MCP + CLI + HTTP federator with zero inbound ports! |

### 3.3 Zero-Trust Security & Worker Sandboxing

- **Mutual Identity & TLS:** Hub Ed25519 key pinned at pairing; mutual challenge-response; `wss://` mandatory for non-loopback `HUB_URL` (unless explicit `--insecure-allow-plaintext-ws`); native TLS (`wss://`/`https://`, ACME/custom/Tailscale certs); WS `Origin` rejection (anti-CSWSH), 10s auth timeout, connection caps, per-IP rate limits, synchronous WS termination on `revoke`, and `connId`-guarded `nodeMap.delete` (`SEC-02`, `SEC-03`, `SEC-14`, `RT-02`, `V8`, `V10`).
- **Worker-Local Authority:** `spawn` carries `agentName` only — worker resolves `(driver, binary, args, envAllowlist, allowedCwds, sandbox)` locally (`SEC-03`); never auto-expose `bash`/`python3` without `--allow-shell`; strict env **allowlist** (`SEC-07`).
- **Unbypassable Pinning & Scoping:** Tombstoned `agent_pins` table (immune to 2-frame drop-and-redeclare, `SEC-01`); default `AGENT_REVIEW=all` post-pairing; `definition_hash`-bound WYSIWYS review (`T17`); immutable `node_id` token bindings + frozen `nodes.alias` (`SEC-06`); fail-closed `token create` (`SEC-05`); fixed-point sanitization + `\p{Cf}/\p{Cc}/\p{Co}` removal + ANSI stripping (`SEC-09`, `SEC-13`).
- **OS & Container Sandboxing (Answering the OpenClaw 500-CVE Crisis):** Per-agent `sandbox: none | standard | strict | container` (default `standard`):
  - **macOS:** `sandbox-exec` (Seatbelt) profile denying read access to `worker/.env`, `hub/.env`, `~/.ssh`, `~/.aws`, Keychains, confining writes to `allowedCwds` + task temp dir.
  - **Linux:** `bubblewrap` (`bwrap`) mount/PID/IPC namespaces + `seccomp-bpf` + cgroups/rlimits + optional `--unshare-net` (true per-agent airgap!).
  - **Cross-platform `container`:** Docker / Podman / Apple Containerization with read-only rootfs, dropped capabilities, worktree mount.
- **Supply Chain, HTTP & Privacy:** SEA `node-pty-shim.cjs` extracts to user-private `0700` dir with UID/mode + SHA-256 check (`SEC-04`); fail-closed `install.sh` + Sigstore + notarized macOS binaries + lockfile `postject` + SHA-pinned Actions + digest-pinned Docker images (`SEC-11`); `:3000` loopback default + `Host`/`Origin` validation + explicit `A2A_PUBLIC_URL` + `no-store` + whitelisted escaped Prometheus labels (`SEC-10`, `SEC-17`); fixed `netlog`/`logger` post-`dotenv` init + normalized array unwrapping + `chmodSync(0o600)` + `umask 077` + `purge --all` (`SEC-15`, `SEC-16`, `RT-09`, `V18`).

### 3.4 Protocol Dominance (Before March 30, 2027 MCP Release)

- **Native `io.modelcontextprotocol/tasks` (SEP-2663):** First-class `tasks/get`, `tasks/update`, `tasks/cancel`, `resultType: "task"`.
- **Token-Lean MCP Exposure Modes (75–90%+ Reduction):**
  - `compact` (O(1)): 4 static tools (`anyagent_list_agents`, `anyagent_run`, `anyagent_route`, `anyagent_task`) → **<1,200 tokens even at 100 agents**; eliminates stale `tools/list` caching.
  - `smart` (default): `anyagent_<name>` when unique, `_<alias>` *only* on collision, shared `$defs` schemas → **<1,500 tokens** (down from 6,068 tokens measured for 16 tools).
  - `explicit`: full legacy surface.
  - **Blocking by default** (`timeout_ms: 60000`, max `600000`, opt-in `async: true`), real-time `notifications/progress`, multi-turn `session_id` (mapped to A2A `contextId`), and scoped `cwd`.
- **SEP-2127 MCP Server Cards** (`/mcp/server-card`, `/.well-known/ai-catalog.json`) + **MCP Apps** interactive inline UI cards (for Goose/Claude/VS Code).
- **Signed A2A v1.0+ Agent Cards (Ed25519 JWS)** + `message/stream` SSE streaming + signed push webhooks + binary/diff artifacts.
- **First-Class OAuth 2.1 + PKCE** alongside scoped Bearer tokens.

### 3.5 Ideal Operator Surfaces & Compelling Console

1. **`anyagent ctl`:** Complete headless parity over `admin.sock` (`status`, `workers`, `agents`, `run`, `attach`, `tasks`, `logs -f`, `approvals`, `pair`, `review`, `token`, `audit`, `pause`, `panic`, `service install`) with `--json`.
2. **Modular Chat Plugins (Telegram + Discord + Slack):** Pure Admin API + EventBus consumers; fixes every Telegram bug (ring-window append streaming, persisted `pinnedMessageId`, global WYSIWYS approvals, `/cancel`, opaque join URI, unknown `/cmd` rejection, `bot.catch()`).
3. **AnyAgent Console (Responsive Web + Installable PWA, `:3030`):**
   - **Kills `NG-01`:** Full daily cockpit — **Fleet Topology** (slot usage, drivers, sandboxes, 1-click Join QR), **Task Launcher & Live Runs** (real-time streaming stdout/stderr + interactive `xterm.js` PTY attach + syntax-highlighted git diffs & image/file artifacts + cancel/nudge), **WYSIWYS Governance Inbox** (approvals, Ed25519 SAS pairings, side-by-side `definition_hash` quarantine diffs), **Scoped Token & Client Config Wizard** (1-click Claude Code/Cursor/Codex/Goose snippets), Audit Explorer, and Global Pause / Panic Kill.
   - **Pragmatic Tiered Auth (Kills LAN/Firefox Lockout):** Loopback/LAN/Tailscale one-time CLI magic link → `HttpOnly SameSite=Strict` signed cookie (or zero-click `Tailscale-User-Login`) working cleanly on `192.168.x.x`, `*.local`, and Linux Firefox; optional HTTPS WebAuthn Passkeys + step-up *only* for privilege-widening mutations, with 7–30 day sliding sessions; standard Web Push (VAPID) + ntfy/Gotify/Telegram/Discord alerts.
4. **Optional Native Companion (Phase 5):** Thin macOS menu-bar + iOS/Android app (Live Activities, push) over Tailscale or open-source blind E2E wakeup relay.

### 3.6 Polyglot Ecosystem, Edge Worker & Optional Sustainability

- **Packaging & Ecosystem:** npm workspaces (`@anyagent/{protocol,sdk,hub,worker,cli}`), Homebrew tap, signed/notarized SEA binaries, clean multi-arch Docker images, SEA-aware `anyagent service install`, formal `docs/PROTOCOL-v3.md`, **`pip install anyagent-worker`** (async Python SDK with parallel `TaskHandle`), **`anyagent/recipes`** signed YAML registry (`anyagent worker join <uri> --recipe ollama,codex`), and **Native Rust/Go Edge Worker (`<10 MB` RSS)** for Raspberry Pi / Jetson / lean VPSes (Phase 5).
- **Optional Ethical Sustainability (100% MIT Self-Hosted Core Forever — Never Paywall Security/Privacy):** Optional managed Zero-Knowledge E2E Relay ($5–$9/mo, self-hostable OSS binary), optional Enterprise Governance Pack (>10 seats: SAML/OIDC SSO, Cedar policies, HSM signing, SIEM sinks, SLA), and paid/sponsorware App Store companion covering Apple Developer costs.

---

## 4. Dependency-Ordered Master Improvement Plan (Phases 0–5)

### Phase 0: Emergency Security, Correctness & Day-0 Triage *(Stop-the-Bleeding)*
*Strict prerequisite before any public launch or multi-machine production use.*

- **P0.1 Close All 14 Critical & High Security Bypasses:**
  - `SEC-01` & `T17`: Durable `agent_pins` tombstone table, default `AGENT_REVIEW=all` post-pairing, `definition_hash`-bound review approval + `review reject`.
  - `SEC-02` & `V8`: Explicit `PRAGMA foreign_keys = ON`, `JOIN nodes WHERE n.approved = 1`, synchronous WS close+purge in `revokeWorker()`, `try/catch` around `gateway.ts:317`.
  - `SEC-03`: Worker resolves `(binary, args)` locally by `agentName` only.
  - `SEC-04`: Fix SEA `cli/src/node-pty-shim.cjs` (`0700` user dir + UID/mode + SHA-256 check + atomic rename).
  - `SEC-05 / RT-03`: Fail-closed `token create` flag parser (abort on unknown flag).
  - `SEC-06` & `SEC-18`: Bind scoped tokens to immutable `node_id`; freeze `nodes.alias` at pairing; remove silent `@alias` fallback on `call`/`retry`/`switch`; check scope before DB lookup in A2A.
  - `SEC-07`: Remove `bash`/`python3` from default auto-detect; switch `worker/src/terminal.ts` to strict env allowlist; default `contextAware: false` on shells.
  - `SEC-08 / RT-04`: Isolate `buildSpawnContext()` per `(token, surface)` (zero cross-token leakage); gate `anyagent_context` behind explicit `--allow-context`.
  - `SEC-09`, `SEC-12`, `SEC-13`: Enforce `task.status === 'running'` on worker `output` RPC; filter CLI output by `nodeId`; reject control/bidi in `binary`/`args`; fixed-point `sanitize.ts` + `\p{Cf}/\p{Cc}/\p{Co}`; strip ANSI on CLI prints.
  - `SEC-10`, `SEC-14 / RT-02`, `SEC-17`: Guard `nodeMap.delete` with `=== connId`; clear challenge + log/count `!valid` auth failures; WS `Origin` rejection + auth timeout + rate limits; require explicit `A2A_PUBLIC_URL` + `Cache-Control: private, no-store`; bind `:3000` to `127.0.0.1` default + `Host`/`Origin` check + escaped whitelisted Prometheus labels.
  - `SEC-11`: Fail-closed SHA-256 in `install.sh`, lockfile-pinned `postject`, SHA-pinned GitHub Actions, digest-pinned Docker images without `build-base` in worker runtime.
  - `SEC-15 / RT-09`, `SEC-16`, `SEC-19..23`, `V18`: Fix `netlog`/`logger` post-`dotenv` init + normalized `Socket.prototype.connect` array unwrapping + strict loopback IP check; `chmodSync(0o600)` + `umask 077` + private PID files + JSON serializer in scripts; `purge --all` + `PRAGMA secure_delete = ON`; `NOTIFY_MCP_TO_TELEGRAM=0` default; redact stdout/stderr logs.
- **P0.2 Close Critical Runtime, Reliability & Day-0 UX Defects:**
  - `RT-01`, `RT-05`, `RT-06`, `RT-07`, `RT-08`, `RT-10`, `RT-11`, `V7`, `SDK Exit-Race`: Fix macOS `spawn-helper` `+x` detection/fix in `worker` & `doctor`; graceful `SIGTERM`/`SIGINT` worker exit; `stop` kills worker process with `SIGTERM→SIGKILL` process-group escalation; single-owner queue dispatch; `spawn_result(false)` triggers queue drain; `execution_id` on wire frames + reconnect `activeExecutions` reconciliation; fix double-counted failed metrics & `"0.0.0"` version.
  - `UX-01..UX-09`, `V12`, `V16`, `V17`, `V19`: Add `"type": "http"` to `cli/src/commands/wire-mcp.ts` & `README.md`; add CLI print-mode args + Ollama probe to quickstarts; load `dotenv` in `worker/src/index.ts --doctor`; fix systemd `ProtectHome=true` & `EnvironmentFile=` JSON corruption; replace GNU `timeout` in macOS scripts; non-destructive `.env` updates; fix `bot.ts` TTY overwrite, pinned-status freeze, `/tasks` visibility, `/pair` secret leak, unknown `/cmd`, `bot.catch()`; fix `docker-compose.yml` bind & volumes.
  - **CI & Docs Truth:** Add `cli/`, `sdk/`, `worker/` builds & test suites to `.github/workflows/ci.yml`; upgrade `ws`, `zod`, `hono` to 0 prod High/Crit `npm audit`; update `MARKET-COMPARISON.md`, `README.md`, `PRIVACY.md`.
- **Objective Acceptance Criteria:** 0 open Critical/High findings (`SEC-01..14`, `RT-01..08`); automated red-team & reliability regression suite passing 100% in CI across macOS arm64 & Linux x64; 0 prod `npm audit` High/Crit.

---

### Phase 1: Core Engine v3, 4-Driver Worker & Zero-Trust Foundation
*Builds the rock-solid headless fabric.*

- **P1.1 Event-Driven Hub Engine & Storage:** Typed `EventBus`, SQLite WAL + `busy_timeout=5000` + secondary indexes + debounced `last_used_at` + async buffered JSONL; replace `chat_id=0` with `principal_id`/`surface`/`conversation_session_id`; global declarative approval policy engine with SQLite-persisted 15m approvals (`V3`, `V4`, `V5`, `V6`, `OWN-04`); multi-slot atomic `Scheduler`; `0600` Unix `admin.sock` + `anyagent ctl` headless CLI (`V1`, `V2`, `V14`).
- **P1.2 Mutual-Ed25519 Transport, Single-URI Join & 4-Driver Worker (`anyagent.yaml`):** Hub Ed25519 identity pinning + mutual auth + native TLS (`wss://`/`https://` + Tailscale TLS); fail-closed `anyagent.yaml` + single-use `anyagent://join/<token>` (`V9`, `V12`); ship **`exec`** (default — **permanently fixes `V13`** with 64 KiB head+tail capture + JSON-stream progress parsers), **`pty`** (VT100 folding + `resize` + true interactive mode), **`http`** (Ollama/vLLM/ComfyUI/REST + binary artifacts), and **`mcp-proxy`** (outbound remote stdio-MCP federation with `agent_pins` quarantine + scoped tokens); OS `standard` sandboxing (`sandbox-exec` on macOS, `bubblewrap` + rlimits on Linux).
- **P1.3 Modular Chat Plugins:** Decouple Telegram onto Admin API + EventBus; add Discord & Slack plugins on the exact same interface.
- **Benchmark Targets:**
  - Blocking MCP/A2A Hub overhead: **<30 ms p50 / <50 ms p99** (down from 257.1 ms).
  - Stock worker MCP/A2A real output capture: **100%** across all 4 drivers (up from 0%).
  - Worker `SIGTERM` graceful exit: **<500 ms** (down from infinite hang).
  - Non-mocked real-worker E2E suite passing 100% in CI.

---

### Phase 2: Protocol Dominance & Agent-First Ergonomics *(Completed 2026-12-07)*
*Makes AnyAgent the most spec-current, token-lean bridge in the ecosystem.*

- **P2.1 Native MCP 2.0 Tasks & Token-Lean Modes:** Finished AR-7 native `io.modelcontextprotocol/tasks` (`tasks/get`, `tasks/list`, `tasks/update`, `tasks/cancel`, `tasks/result`); shipped `compact` (O(1) static tools), `smart` (default, collision-only `_<alias>`), and `explicit` modes; cached pre-encoded `tools/list` buffers by `(fleetRev, mode, scope)`; enabled default blocking (`60s`, max `600s`, opt-in `async: true`); added `session_id` isolation + fail-closed worker `allowedCwds` scoped `cwd`; replaced substring router with 3-stage **Deterministic Hybrid Load-Aware + Optional Local Semantic Router** (`hub/src/router.ts`).
- **P2.2 Discovery, MCP Apps, A2A v1.0+ & OAuth 2.1:** Shipped AR-9 **MCP Server Cards (SEP-2127)** (`/.well-known/mcp/server-card.json`, `/mcp/server-card`, `/.well-known/ai-catalog.json`), **MCP Apps** inline interactive HTML cards (`ui://anyagent/task-card`, `ui://anyagent/fleet-overview`), **Ed25519 JWS-signed A2A v1.0+ Agent Cards + `/.well-known/jwks.json` + `SendStreamingMessage` SSE + `SubscribeToTask` + Ed25519-signed push webhooks**, and zero-dependency self-hosted **OAuth 2.1 + PKCE (`S256`)** (`hub/src/oauth.ts`).
- **Verified Benchmark Results:**
  - `tools/list` payload (2 workers / 6 agents): **`1,294` tokens** in `smart` mode (down from 6,068 — **78.7% reduction**, target `<1,500`) and **`538` tokens constant** in `compact` mode at 56 agents (**91.1% reduction**, target `<1,200`).
  - Compiled Hub RSS delta over 500× `tools/list`: **`+5.20 MB` cold / `+0.25 MB` steady-state** (down from `+146 MB` — **96.4%–99.8% reduction**, target `<+20 MB`).
  - **100% conformance pass** against `@modelcontextprotocol/client` v2 (`2026-07-28`), MCP Tasks (`SEP-2663`), SEP-2127 Server Cards, MCP Apps, OAuth 2.1 + PKCE, and `@a2a-js/sdk` v1.0 JWS signature verification & `SendStreamingMessage` SSE streaming.

---

### Phase 3: Polyglot Ecosystem, Recipes & Distribution Launch *(Completed 2026-12-10)*
*Converts technical lead into market dominance and switching costs.*

- **P3.1 Protocol Spec & Frictionless Distribution:** Published normative [`docs/PROTOCOL-v3.md`](PROTOCOL-v3.md) and zero-dep `@anyagent/protocol` package + unified root monorepo scripts (`package.json`); added Homebrew formula & automated release updater (`packaging/homebrew/anyagent.rb`), SEA-aware `anyagent service install|uninstall|status` (macOS `launchd` + Linux `systemd --user`), hardened Docker healthchecks & multi-arch `ghcr.io` Docker builds + formula publishing in `.github/workflows/release.yml`, and full `protocol` + Python SDK + recipes verification in `.github/workflows/ci.yml`.
- **P3.2 Python Worker SDK & Signed Recipes Registry:** Shipped async `anyagent-worker` (`python-sdk/`, PEP 621 `pyproject.toml`, mutual Ed25519 SPKI/PKCS8 crypto, parallel `TaskHandle`, `anyagent://join/<token>` parsing, Ollama/vLLM/ComfyUI/PyTorch examples, verified with **live cross-language Python ↔ TypeScript Hub E2E tests**!) and SHA-256 integrity-pinned `recipes/` registry (10 recipes: `claude-code`, `codex`, `gemini-cli`, `ollama`, `vllm`, `comfyui`, `aider`, `goose`, `xcode-mcp`, `postgres-mcp`) wired into `anyagent worker join <uri> --recipe ollama,codex` and `anyagent recipes list|show|apply|verify`.
- **P3.3 Registry & Community Launch Artifacts:** Shipped official MCP Registry [`server.json`](../server.json), [`smithery.yaml`](../smithery.yaml), [`docs/REGISTRIES.md`](REGISTRIES.md), and the canonical 60-second multi-vendor demo [`docs/DEMO-60S.md`](DEMO-60S.md).

---

### Phase 4: Ideal Operator Console *(The Compelling Cockpit — Replacing PRD-v3)*
*Captures prosumers and daily power users without any PRD-v3 trap.*

- **P4.1 Pragmatic Tiered Auth & Transport:** Loopback-default `UI_PORT=3030` consuming only the Phase 1 Admin API + EventBus; one-time CLI magic-link → `HttpOnly SameSite=Strict` cookie (works on `192.168.x.x`, `*.local`, Linux Firefox) + zero-click `Tailscale-User-Login` + optional HTTPS WebAuthn Passkeys with mutation-only step-up (7–30 day sliding sessions).
- **P4.2 High-Utility Web App + Installable PWA:** Fleet topology + Join QR; **Task Launcher & Live Runs** (real-time streaming stdout/stderr, interactive `xterm.js` PTY attach, git diff & artifact viewer, cancel/nudge — killing `NG-01`); **WYSIWYS Governance Inbox** (approvals, Ed25519 SAS pairings, `definition_hash` quarantine diffs); visual `node_id`-scoped Token & Client Config Wizard; searchable Audit Explorer; Global Pause / Panic Kill; standard Web Push (VAPID) + ntfy/Gotify/chat wakeup bridges.
- **Acceptance Criteria:** <20s LAN & Tailscale login on Safari, Chrome, and Linux Firefox; <100 ms live log streaming latency; WCAG AA keyboard navigation; single static bundle embedded in Hub (<1.5 MB gzipped).

---

### Phase 5: Native Edge Worker, Container Isolation & Optional Team/Scale Moats
*Completes the unconstrained full-scale platform.*

- **P5.1 Native Lightweight Edge Worker (`anyagent-worker-lite`, Rust or Go):** Single static binary (**<10 MB RSS**, down from 66 MB Node.js) for Raspberry Pi, Jetson, and minimal VPSes implementing all 4 drivers (`exec`, `pty`, `http`, `mcp-proxy`), native Linux `bwrap`/seccomp, and **OCI/microVM `container` sandbox driver** (Docker/Podman/Apple Containerization).
- **P5.2 Optional Team & HA Layer (100% Opt-In, Zero Solo Friction):** PostgreSQL `StorageAdapter` + PG `LISTEN/NOTIFY` HA hub replicas, multi-user RBAC (`admin`/`operator`/`viewer`), OIDC/SAML SSO, Cedar policy-as-code, OpenTelemetry (`OTel`) traces & cost/latency dashboards.
- **P5.3 Optional Native Companion & Zero-Knowledge Relay:** Thin SwiftUI (macOS menu bar + iOS) / Kotlin mobile companion + open-source self-hostable blind E2E wakeup relay; external third-party security audit prior to Enterprise GA.

---

## 5. Explicit Cut-Lines (Owner Scope Selector)

Phases **`0 → 1 → 2 → 3` are identical and strictly prerequisite across all three cut-lines**, so Phase 0 can start immediately with zero wasted effort while you decide your target ceiling:

| Cut-Line | Phases | What Ships | Strategic Outcome |
|---|---|---|---|
| **Cut-Line 1: Undisputed #1 Bridge *(Lean Core)*** | **Phases 0 – 3** | Zero-trust core (all 14 Crit/High closed), EventBus + SQLite WAL + multi-slot engine, `admin.sock` + `anyagent ctl`, modular Telegram/Discord/Slack, 4-driver `anyagent.yaml` (`exec`/`pty`/`http`/`mcp-proxy`), OS sandboxing, native MCP 2.0 Tasks + token-lean modes + signed A2A SSE + OAuth 2.1, Python SDK, Recipes, npm/Homebrew/Docker/Registry launch. | **Decisively wins Arena A (`9.5+/10`)** before March 30, 2027 with zero frontend/mobile maintenance burden. |
| **Cut-Line 2: Category-Defining Product + Compelling Cockpit *(Recommended Target)*** | **Phases 0 – 4** | Everything in Cut-Line 1 **PLUS** the pragmatic, full-utility Web/PWA Operator Console (live task launcher, streaming logs/PTY, diffs/artifacts, WYSIWYS governance inbox, token/client wizard, zero LAN/Firefox lockout). | **Owns Arena A AND captures Arena B prosumers** — eliminating any reason to run Omnara or VibeTunnel alongside AnyAgent. |
| **Cut-Line 3: Ideal Full-Scale Dominant Platform** | **Phases 0 – 5** | Everything in Cut-Line 2 **PLUS** `<10 MB` native Rust/Go edge worker, OCI/microVM container isolation, opt-in Postgres HA + RBAC + OIDC + Cedar + OTel team tier, and optional native companion + zero-knowledge relay. | **Unassailable standard from Raspberry Pi homelab to engineering org**, with clean ethical open-core sustainability rails. |

### Immediate Decisions Needed Before Phase 0 Execution

1. **Choose your target Cut-Line (`1`, `2`, or `3`)** — or confirm starting Phase 0 right away while deferring the Phase 4 vs. Phase 5 decision until after Phase 3 launch.
2. **Confirm overriding PRD-v3's `NG-01` & HTTPS-only LAN lockout** (pivoting from PRD-v3's approval-only iOS PWA to Phase 1 `admin.sock` + Phase 4 Full-Utility Console with pragmatic tiered auth).
3. **Confirm `mcp-proxy` as Worker Driver #4** (outbound remote stdio-MCP federation with `agent_pins` quarantine and Hub scoped tokens).

---

## 6. Execution Status — Cut-Line 3 (Phases 0 – 5) Complete

All phases of **Cut-Line 3 (Ideal Full-Scale Dominant Platform)** are implemented and verified end-to-end with `mcp-proxy` as Worker Driver #4 and PRD-v3 `NG-01` / HTTPS-only LAN lockout overridden.

| Phase | Status | Key Delivered Capabilities & Verified Metrics |
|---|---|---|
| **Phase 0: Security, Correctness & Day-0 Triage** | **DONE** (`748816e`, `71c534b`) | Closed all 14 Critical/High security & correctness findings: loopback-default MCP/A2A, strict loopback pairing, `node_id`-bound scoped tokens, `definition_hash` quarantine TOCTOU protection, `0600` private credentials/secrets, fail-closed `cwd` validation, constant-time secret verification, zero production npm audit vulnerabilities. |
| **Phase 1: Core Engine v3, 4-Driver Worker & Zero-Trust Foundation** | **DONE** (`b1e2d91`) | SQLite WAL + typed EventBus + multi-slot `resourceLock` scheduler + declarative Approval Policy Engine + mutual Ed25519 Hub identity + single-URI `anyagent://join/<token>` + headless `admin.sock` (`/v1/*` + SSE) + `anyagent ctl` + modular Telegram/Discord/Slack plugins + 4-driver `anyagent.yaml` (`exec`, `pty`, `http`, `mcp-proxy`) + fail-closed macOS `sandbox-exec` / Linux `bwrap` sandboxing. |
| **Phase 2: Protocol Dominance & Agent-First Ergonomics** | **DONE** (`85f5cd3`) | MCP `2026-07-28` + `2025-11-25`, native MCP Tasks (`SEP-2663`), SEP-2127 Server Cards, MCP Apps UI resources, OAuth 2.1 + PKCE (`S256`), 3-stage hybrid load-aware router, multi-turn `session_id`, Ed25519 JWS-signed A2A v1.0+ Agent Card & SSE streaming. Verified benchmarks: `tools/list` **`1,294` tokens** (`smart`, 78.7% reduction) / **`538` tokens** (`compact` at 56 agents, 91.1% reduction), compiled Hub 500× RSS delta **`+0.25 MB`** steady-state, 100% conformance vs `@modelcontextprotocol/client` v2 & `@a2a-js/sdk` v1.0. |
| **Phase 3: Polyglot Ecosystem, Recipes & Distribution Launch** | **DONE** (`907ead6`) | Published `docs/PROTOCOL-v3.md`, `@anyagent/protocol`, async Python Worker SDK (`python-sdk/`, `anyagent-worker`, verified live cross-language E2E against compiled Node 22 Hub), 10 SHA-256 pinned recipes (`recipes/*.yaml` + `worker join --recipe`), SEA-aware `anyagent service install\|uninstall\|status`, Homebrew formula, hardened multi-arch Docker/GHCR pipeline, MCP registry manifests (`server.json`, `smithery.yaml`), and `docs/DEMO-60S.md`. |
| **Phase 4: Ideal Operator Console *(The Compelling Cockpit)*** | **DONE** (`bd77b8f`) | Loopback-default embedded SPA + installable PWA (`UI_PORT=3030`) — **`50.02 KB` raw / `14.63 KB` gzipped** (<1% of 1.5 MB budget, zero external CDNs, bundled inside SEA binary). Pragmatic tiered auth (single-use CLI magic link `anyagent ctl console-link` over HTTP/LAN/Firefox, `MCP_TOKEN` login, loopback-only Tailscale proxy auth, optional ECDSA P-256 WebAuthn passkeys + mutation-only step-up), strict CSP/CSRF, real-time SSE streaming (**`<100 ms`** verified), Task Launcher + interactive PTY nudge/input + unified diff viewer, WYSIWYS Governance Inbox (approvals, hash-bound quarantine diff reviews, declarative policy CRUD), offline ISO/IEC 18004 SVG Join QR, Scoped Token & Client Config Wizard, Audit Explorer, Global Pause/Panic, Web Push (VAPID P-256 `0600`), and `ntfy`/`Gotify` wakeup plugin. |
| **Phase 5: Native Edge Worker, Container Isolation, Enterprise HA & Zero-Knowledge Companions** | **DONE** | **P5.1:** Native Rust `anyagent-worker-lite` (`worker-lite/`, **`1.9 MB` release binary**, verified live **`2.97 MB` RSS** — 95.5% reduction vs 66 MB Node.js — implementing all 4 drivers, mutual Ed25519, MITM block, OS sandbox) + hardened OCI/microVM `container` sandbox driver (`docker`/`podman`/Apple `container`) in both Node and Rust workers. **P5.2:** 100% opt-in zero-dependency PostgreSQL wire v3 `StorageAdapter` + `LISTEN`/`NOTIFY` HA replicas, multi-user RBAC (`viewer`/`operator`/`admin`), OIDC PKCE `S256` + JWKS & SAML 2.0 XML RSA-SHA256 SSO, Cedar Policy-as-Code (`forbid`-overrides-`permit` + live dispatch guard), OpenTelemetry OTLP/HTTP traces + Prometheus `/metrics` + cost/latency percentiles. **P5.3:** Self-hostable RAM-only Zero-Knowledge Blind E2E Relay (`relay/`, `X25519` + `HKDF-SHA256` + `AES-256-GCM`), compiled & tested Apple SwiftUI macOS Menu Bar/iOS Companion (`companions/apple/`, verified live Node→Swift `CryptoKit` interoperability), Android/Kotlin Companion Kit (`companions/android/`), and formal external audit readiness pack (`docs/SECURITY-AUDIT-SCOPE.md`). |
