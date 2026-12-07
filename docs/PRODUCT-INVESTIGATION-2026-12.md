# AnyAgent — Comprehensive Product Investigation Report (December 2026)

| | |
|---|---|
| **Date** | 2026-12-07 |
| **Code Baseline** | `main` @ `683a167` |
| **Investigation Method** | 6-Agent Clean-Slate Code Audit, Isolated Live Runtime Benchmarks (Node `v22.22.2`), Adversarial Security Red-Team, UX/DX & PRD-v3 Critique, and Fresh December 2026 Competitive Intelligence |
| **Companion Plan** | [`MASTER-IMPROVEMENT-PLAN-2026-12.md`](MASTER-IMPROVEMENT-PLAN-2026-12.md) |

> **Scope & Ground Truth Standard:** Every existing document (`README.md`, `MARKET-COMPARISON.md`, `PRIVACY.md`, `REQUIREMENTS-2026-11.md`, `ROADMAP.md`, `PRD-v3-operator-console.md`) was treated as an unverified claim and checked directly against source code, live isolated hub/worker executions, and fresh December 2026 web research. Where static inference diverged from live execution (notably `node:sqlite`'s default `PRAGMA foreign_keys = 1`), the live empirical result is recorded as ground truth.

---

## Executive Summary

AnyAgent occupies a **genuinely defensible, #1 market wedge** — *self-hosted, privacy-first, model-agnostic multi-machine federation of arbitrary local binaries into a single MCP `2026-07-28` + A2A `v1.0` endpoint*. Its hub is cleanly architected around zero native dependencies (`node:sqlite`), outbound NAT-friendly Ed25519 workers, and forward-looking protocol & governance primitives (dual-stack MCP v2, A2A v1.0, metadata sanitization, hash pinning, scoped tokens, audit logging).

**However, empirical testing reveals four severe reality gaps at `HEAD 683a167`:**

1. **The Core Product Fails Out of the Box for Stock Users:**
   - Default `node-pty` workers never send structured `result` frames and Hub never captures PTY output into `tasks.result_summary` — so **every MCP and A2A call against stock workers returns empty output** (`"Task completed (agent@node)."` / no A2A artifact) while leaking raw stdout into Hub stdout (`V13`, confirmed live).
   - Every major Day-0 install path has broken defaults: SEA `anyagent quickstart`/`wire-mcp` omits `"type": "http"` (silently ignored by Claude Code), both `quickstart.sh` and SEA `quickstart` write `"args": []` (breaking `claude`, `codex`, `ollama`, `aider`, `gemini`), fresh macOS arm64 `npm ci` ships non-executable `node-pty` `spawn-helper` (`0644`, causing 100% spawn failure, `RT-01`), `cd worker && npm run doctor` always fails (`dotenv` never loaded), Docker Compose deadlocks on pairing with no AI binaries installed, and Linux systemd units break `/home/*` installs (`ProtectHome=true`) and mangle JSON `WORKER_AGENTS` via `EnvironmentFile=`.
2. **The Zero-Trust Security Moat Has Critical Live Bypasses:**
   - Beyond all 19 documented defects (`V1–V19`, still unfixed), our red-team + runtime audits uncovered **23 new security/privacy findings** (6 Critical, 8 High, 5 Medium, 4 Low) and **11 new runtime/reliability bugs**, including:
     - **2-frame AR-3 definition pinning bypass** (`declare(agents: [])` deletes rows/hashes → `declare(poisoned)` auto-approves, `SEC-01`).
     - **Fail-open `token create` flag parser** (any typo like `--agent` mints an unrestricted `*` read-write token — **exploited live**, `SEC-05 / RT-03`).
     - **Cross-token secret exfiltration via shared `chat_id = 0` `[Recent tasks]`** (a narrowly scoped token harvested forbidden admin intents and results verbatim — **exploited live**, `SEC-08 / RT-04`).
     - **Worker allowlist ignores `args` + one-way auth over plaintext `ws://`** (instant worker RCE on LAN MITM or hub compromise, `SEC-03`).
     - **SEA binary predictable `/tmp` `pty.node` extraction with size-only validation before `dlopen()`** (`SEC-04`).
     - **Mutable node aliases bypass `name@alias` scoped tokens** (`SEC-06`).
     - **Superseded WS reconnect (`4409`) deletes the NEW live worker from `nodeMap`**, marking it `"Worker offline"` (**reproduced live**, `RT-02 / SEC-14`), brief reconnects during a task **permanently wedge the worker** (**reproduced live**, `RT-05`), workers **ignore `SIGTERM`/`SIGINT` forever** (**reproduced live**, `RT-06`), and `AIRGAP=1` is ignored in `.env` while breaking **all legitimate `127.0.0.1` loopback calls** when set in process env (**reproduced live**, `V18 / RT-09`).
3. **Competitive Reality Shifted Dramatically Since April/November 2026:**
   - **OpenClaw** hit **330K+ ★**, moved to a 501(c)(3) foundation, and shipped **outbound WS Gateway-and-Node pairing + node MCP + `openclaw mcp serve`** — invalidating April's multi-machine claim, while creating a massive security backlash (**500+ CVEs**, `ClawBleed`, `Claw Chain` CVSS 9.6).
   - A new **"Mobile/Remote Coding-Agent Control Plane"** category emerged (**Omnara + `omnarad`**, **Happy Coder**, **VibeTunnel**, **Coder `agentapi`**, **OpenHands Agent Canvas 92K+ ★**) that `MARKET-COMPARISON.md` completely missed — directly undercutting `PRD-v3`'s approval-only 38–51 week iOS PWA.
   - `MARKET-COMPARISON.md` contains glaring factual errors (e.g., claiming Meta owns Manus after China's NDRC unwound the deal in April 2026; calling AgentGateway K8s-only with no UI when it ships a single standalone binary + editable Web UI).
4. **Zero Market Distribution:** Every item in `ROADMAP.md` Phase 0 (npm, Docker Hub, Official MCP Registry, PulseMCP, Show HN) remains 0% shipped, while 44K–53K MCP records flooded public registries.

---

## 1. How AnyAgent Actually Works (Code-Verified Architecture)

### 1.1 Process Topology & Runtime Components

AnyAgent is a **two-process hub-and-spoke system** (Node ≥ 22.5.0 on Hub for built-in `node:sqlite`, `hub/package.json:5-7`; Node ≥ 20 on Worker) plus a unified esbuild/Node-22 SEA single binary (`cli/`):

```mermaid
flowchart LR
  subgraph Clients["MCP & A2A Callers"]
    MCP["Claude Code / Cursor / Codex<br/>MCP 2026-07-28 + 2025-11-25"]
    A2A["A2A v1.0 Orchestrators<br/>POST /a2a + agent-card.json"]
  end

  subgraph Hub["Hub Process (hub/src/index.ts)"]
    HTTP["HTTP Server (:3000, 0.0.0.0)<br/>mcp.ts + a2a.ts + /health /ready /metrics"]
    MGR["manager.ts<br/>Routing · Tasks · Queue · Approval"]
    CLI["cli.ts (stdin REPL)<br/>Always started; dies on EOF"]
    BOT["bot.ts (grammY)<br/>Optional Telegram long-poll"]
    GW["gateway.ts (WS :8080, 0.0.0.0)<br/>Pairing · Ed25519 · Binary TTY Relay"]
    DB[("SQLite (node:sqlite)<br/>data/anyagent.db · 8 tables<br/>No WAL · No secondary indexes")]
    LOGS["Flat Files & JSONL<br/>context.md · hub.log · events.log<br/>audit.log · network.log"]
  end

  subgraph Workers["Worker Processes (worker/src/run.ts + sdk/src/worker.ts)"]
    W["Outbound WebSocket Client<br/>5s fixed reconnect · single activeTerminal<br/>node-pty (xterm-256color, 80x24, cwd=$HOME)"]
  end

  MCP --> HTTP
  A2A --> HTTP
  HTTP --> MGR
  CLI --> MGR
  BOT --> MGR
  CLI -.->|"layer bypass"| DB
  BOT -.->|"layer bypass"| DB
  CLI -.->|"layer bypass"| GW
  BOT -.->|"layer bypass"| GW
  MGR --> DB
  MGR --> GW
  Hub --> LOGS
  W -- "JSON-RPC text (control/output)<br/>+ Binary frames (raw PTY I/O)" --> GW
```

### 1.2 Storage & Flat-File Layout

Root path resolution (`hub/src/paths.ts:41-56`): `$ANYAGENT_HUB_DIR` → `process.cwd()` (SEA/bundle) → parent of `hub/dist/`.

- **SQLite (`data/anyagent.db`, `hub/src/db.ts:9-190`):** Single synchronous `DatabaseSync` handle with **no `WAL` mode**, **no `busy_timeout`**, **no explicit `PRAGMA foreign_keys = ON`** (relies on Node 22 `node:sqlite`'s implicit default `1`), and **zero secondary indexes on `tasks` or `sessions`**.
  - 8 tables: `nodes` (with unique derived `alias`), `pair_codes` (ISO `...T...Z` expiry), `agents` (`UNIQUE(name, node_id)`, SHA-256 `definition_hash`/`approved_hash`), `sessions` (cleared on boot; PK is `session_id`, not `node_id`), `default_agents` (PK `chat_id`), `approval_config` (PK `chat_id`), `tasks` (9 lifecycle states; `running`/`routed`/`pending_approval` marked failed on restart while `queued` persists), and `mcp_tokens` (SHA-256 hashed bearer tokens).
- **Flat files & JSONL logs:**
  - `data/context.md` (`0600`) — operator context prepended to `context_aware` spawns (`hub/src/context.ts:37-66`).
  - `logs/hub.log` (`0600`, `10MB × 5`) — mirrors `console.log/warn/error` with secret redaction (`hub/src/logger.ts`).
  - `logs/events.log` (`0600`, `5MB × 3`, 100-item RAM ring) — 15 event types + flap detection (`hub/src/events.ts`).
  - `logs/audit.log` (`0600`, `10MB × 5`, 200-item RAM ring) — every MCP/A2A call with SHA-256 intent prefix (`hub/src/audit.ts`).
  - `logs/network.log` (unrotated, default permissions, not `0600`) — outbound TCP/HTTP audit when `AUDIT_NETWORK=1` (`hub/src/netlog.ts`).

### 1.3 Wire Protocol (Hub ↔ Worker)

Hybrid WebSocket framing (`hub/src/gateway.ts`, `sdk/src/worker.ts`):
1. **Upgrade Gate:** Optional `x-ws-secret` header checked via `timingSafeEqual` (close `4401` on mismatch). Plaintext `ws://` only; no native TLS.
2. **Pairing:** Worker generates Ed25519 keypair, sends `pair` `{ code, publicKey, name, description }`. Hub validates & deletes code *before* approval (`gateway.ts:427`), stashes request in RAM `pendingPairs`, auto-approves if `AUTO_APPROVE_LOOPBACK=1 && isLoopbackAddr(remoteAddress)`, else notifies CLI/Telegram. Approval sends `pair_result { nodeId, success: true }`; worker writes `NODE_ID` + `PRIVATE_KEY_HEX` to `./.env` and sends `declare`.
3. **Auth:** Returning worker sends `auth { nodeId }`, signs Hub's 32-byte random `auth_challenge` with PKCS8 Ed25519 key, sends `auth_response`. Auth is strictly **one-way** (worker never authenticates the hub).
4. **Declare:** Worker declares up to 50 agents. Hub sanitizes metadata (`sanitize.ts`), hashes `(binary, args, description, capabilities, contextAware)`, quarantines hash changes under `AGENT_REVIEW=changes|all`, and hard-deletes omitted agents (`declare.ts:116-118`).
5. **Execution:** Hub sends `spawn { binary, args, taskId, context }`. Default worker checks `binary` (ignoring `args`), spawns `node-pty` (`80×24`, `cwd: $HOME`, 5-key env denylist), immediately writes `context + '\n'` + `\x04` (Ctrl+D) if `context` is truthy (`worker/src/run.ts:125-137`), streams raw PTY bytes as binary frames, and sends `exit { code }`. Structured `output { taskId, type: status|progress|result|error, payload }` is emitted only by custom SDK workers.

### 1.4 MCP & A2A Protocol Layers

- **MCP (`hub/src/mcp.ts`):** `@modelcontextprotocol/server@2.4.0` + `@modelcontextprotocol/node@2.1.2` with `{ legacy: 'stateless', maxRequestBodySize: 1_048_576 }`. Serves **MCP `2026-07-28`** natively (`server/discover`, stateless headers, per-request `_meta`) and **`2025-11-25` & earlier** via stateless fallback. Builds a fresh `McpServer` per authenticated request scoped to `TokenScope`. Every tool declares `title`, `annotations`, `outputSchema`, and returns `structuredContent` + `content`. Native `io.modelcontextprotocol/tasks` RPC methods (`tasks/get`, `tasks/cancel`) are not yet implemented.
- **A2A v1.0 (`hub/src/a2a.ts`):** Opt-in via `A2A_ENABLED=1`. Serves unauthenticated `GET /.well-known/agent-card.json` (unsigned, `streaming: false`, `pushNotifications: false`) and Bearer-authenticated `POST /a2a` (`SendMessage`, `GetTask`, `CancelTask`) sharing MCP `TokenScope` and `audit.log`.

### 1.5 Packaging & CI/CD

- **Node 22 SEA Single Binary (`cli/bundle.mjs`, `cli/src/node-pty-shim.cjs`, `packaging/sea/build.sh`):** `esbuild` bundles `cli` + `hub` + `worker` + `sdk` into a `2.66 MB` CJS bundle injected into a ~110 MB Node 22 binary with embedded `pty.node` + `spawn-helper` assets; `release.yml` builds 4 targets (`darwin-arm64/x64`, `linux-x64/arm64`).
- **Critical CI/Packaging Drift:** `.github/workflows/ci.yml` never typechecks, builds, or tests `cli/`. Zero unit/integration tests exist in `sdk/`, `worker/`, or `cli/`. Copy-pasted files in `cli/src/commands/{wire-mcp,doctor,quickstart}.ts` silently drifted behind fixes made in `hub/`, `worker/`, and `add-worker.sh`.

---

## 2. Functionality Inventory & Documentation Fact-Check

### 2.1 Code-Verified Feature Status

| Capability | Verified Status | Key Code Citations | Operational Reality / Caveats |
|---|---|---|---|
| Outbound WS + Ed25519 worker auth | **Working (with bugs)** | `hub/src/gateway.ts:455-534`; `sdk/src/worker.ts:165-284` | Plaintext `ws://`, one-way auth (`SEC-03`), `nodeMap.delete` race (`RT-02`), `!valid` skips metrics/events (`SEC-14`). |
| Metadata sanitization (AR-2) | **Working (bypassable)** | `hub/src/sanitize.ts:1-180` | Strips invisible/tag chars, but single-pass nested tag bypass (`<<IMPORTANT>IMPORTANT>`) & missing Unicode ranges (`SEC-13`). |
| Agent definition pinning & quarantine (AR-3) | **Bypassed** | `hub/src/declare.ts:65-166`; `hub/src/db.ts:357-458` | Live quarantine works on single-frame change, but 2-frame `declare([]) → declare(poisoned)` deletes pin and auto-approves (`SEC-01`); no `review reject`; TOCTOU row-ID approval (`T17`). |
| Multi-machine `name@alias` addressing | **Partial** | `hub/src/db.ts:256-346`; `hub/src/mcp.ts:546-619` | Works in MCP/A2A; CLI `call`/`switch`/`retry` & Telegram `/call`/`/switch`/`/default` silently fall back to another node (`SEC-18`); workers can hijack aliases (`SEC-06`). |
| MCP `2026-07-28` + `2025-11-25` dual-stack (AR-7) | **Partial** | `hub/src/mcp.ts:4-5,654-666` | Dual-stack works cleanly; native `io.modelcontextprotocol/tasks` RPC methods (`tasks/get`/`cancel`) unbuilt. |
| MCP blocking execution, output & progress (AR-6) | **Broken for stock workers** | `hub/src/mcp.ts:210-302`; `worker/src/run.ts:114-146` | Works ONLY for custom SDK workers emitting `sendResult()`; stock PTY workers return `"Task completed (agent@node)."` with zero output and zero progress (`V13`). |
| MCP/A2A Task cancellation (`anyagent_task_cancel`) | **Partial** | `hub/src/manager.ts:288-302`; `worker/src/terminal.ts:49` | Kills normal child processes/groups; fails on `SIGHUP`-trapping children (`RT-08`); Telegram has no `/cancel` for running tasks. |
| Scoped MCP tokens (AR-5) | **Partial (critical CLI bug)** | `hub/src/tokens.ts:1-120`; `hub/src/cli.ts:536-560` | Direct MCP/A2A scope enforcement works; `token create` fails open to wildcard `*` on any typo flag (`SEC-05 / RT-03`); shared `chat_id=0` context leaks forbidden tasks across tokens (`SEC-08 / RT-04`). |
| MCP/A2A Audit log (AR-4) | **Working** | `hub/src/audit.ts:1-93`; `hub/src/mcp.ts:352-365` | Privacy-first SHA-256 intent prefix in `logs/audit.log`; CLI-only (absent from Telegram). |
| A2A v1.0 Agent Card + JSON-RPC (AR-8) | **Partial** | `hub/src/a2a.ts:1-266`; `hub/src/mcp.ts:706-711` | Verified with `@a2a-js/sdk`; stock PTY workers yield empty artifacts (`V13`); unauthenticated card vulnerable to Host-header cache poisoning (`SEC-10`); unsigned, no SSE streaming. |
| Capability routing (`anyagent_route`) | **Broken / Misleading** | `hub/src/manager.ts:81-110` | Substring matching causes `"for"` → `"refactoring"`, `"ops"` → `"stops"`; README's flagship prompt scores `0`; ignores agent names, descriptions, and worker load. |
| Task queue (FIFO, auto-advance) | **Broken (multi-bug)** | `hub/src/manager.ts:189-260`; `hub/src/bot.ts:292`; `hub/src/cli.ts:114` | Double-dispatch when Telegram enabled; `spawn_result(false)` deadlocks queue (`RT-07`); SDK `result`-then-`exit` corrupts next task; brief reconnect permanently wedges slot (`RT-05`). |
| Approval gate (`approve off\|mcp\|always`) | **Broken** | `hub/src/manager.ts:167-186`; `hub/src/bot.ts:815` | Per-`chat_id` mismatch means Telegram `/approve` never affects MCP/A2A (`V3`); mode `mcp` skips direct `anyagent_<name>` tools (`V4`); approvals die after 5m or restart (`V5`). |
| CLI REPL & Telegram Management | **Partial (major bugs)** | `hub/src/cli.ts`; `hub/src/bot.ts` | REPL dies on service stdin EOF (`V1`); Ctrl+C kills REPL (`V2`); `stop` never kills worker (`V7`); `revoke` keeps WS open (`V8`); Telegram TTY overwrites itself every 1s, pinned status dies after 30s, `/tasks` hides MCP/A2A, `/pair` leaks `WS_SECRET` (`V12`), unknown `/cmd` runs as task (`V17`). |
| Network audit & `AIRGAP=1` | **Broken** | `hub/src/netlog.ts:23-126`; `hub/src/index.ts:1-6` | Ignored in `.env` (ESM hoist order, `V18`); breaks legitimate `127.0.0.1` loopback in process env (`RT-09`); allows `127.evil.com`; misses UDP/DNS & workers (`SEC-15`). |
| Installers, Docker & OS Services | **Broken on common setups** | `quickstart.sh`; `cli/src/commands/*`; `docker-compose.yml`; `packaging/systemd/*` | SEA `wire-mcp` missing `"type": "http"`; `args: []` in quickstarts; macOS `spawn-helper` `0644` (`RT-01`); `worker --doctor` missing `dotenv`; systemd `ProtectHome=true` & `EnvironmentFile=` JSON corruption; Docker bootstrap deadlock & zero AI CLIs; macOS missing GNU `timeout`. |
| MCP Server Card (SEP-2127), Native MCP Tasks, HTTP/MCP-proxy drivers, Python SDK, Recipes, Native TLS, Multi-user, Console | **Not Built** | `docs/ROADMAP.md`; `docs/PRD-v3-operator-console.md` | Documented/proposed only; zero code implementation. |

### 2.2 Documentation Claims Fact-Check (`README.md` & `docs/PRIVACY.md`)

| Claim | Source | Verified Reality |
|---|---|---|
| `node >= 18` badge | `README.md:18` | **False:** Hub crashes immediately on Node 18 (`ERR_UNKNOWN_BUILTIN_MODULE: node:sqlite`); requires `>= 22.5.0`. |
| Manual `.mcp.json` snippet | `README.md:144-153` | **Broken:** Omits `"type": "http"` required by Claude Code (`TROUBLESHOOTING.md:184`). |
| *"Full feature parity"* between CLI and Telegram | `README.md:201` | **False (`V14`):** `token`, `audit`, `events`, `net`, `route`, running-task `cancel` are CLI-only; MCP/A2A tasks don't appear in Telegram `/tasks`. |
| *"Air-gappable… refuses every non-loopback outbound connection"* | `README.md:38`, `NETWORKING.md:138` | **Broken (`V18`, `RT-09`, `SEC-15`):** Ignored in `.env`, blocks `127.0.0.1` in process env, misses `127.evil.com`/UDP/DNS/workers. |
| *"MCP traffic stays entirely local — no Telegram involvement"* | `docs/PRIVACY.md:25` | **False (`SEC-16`):** `hub/src/index.ts:71-79` pushes 80-char MCP intents to Telegram whenever `BOT_TOKEN` is set. |
| *"Use `/purge`… deletes all stored intents and results from SQLite"* | `docs/PRIVACY.md:24,31` | **False (`SEC-16`):** Telegram `/purge` deletes only Telegram `chat_id` (leaving all MCP/A2A/CLI rows); `purgeAllTasks()` is dead code; no `secure_delete`. |
| *"`anyagent.db`… No secrets"* | `docs/OPERATIONS.md:157` | **False (`SEC-16`):** Stores plaintext `pair_codes` and task intents/results. |

---

## 3. Empirical Live Runtime, Reliability & Performance Audit

All builds, tests, and live multi-worker benchmarks were executed cleanly from `git archive HEAD` inside an isolated `/tmp/anyagent-audit-*` directory using **Node `v22.22.2`** (zero workspace files modified).

### 3.1 Clean Build, Test Coverage & Dependency Audit

| Package | `npm ci` | Build / Typecheck | Automated Tests | In CI (`ci.yml`) | `npm audit` (Prod / Total) |
|---|---|---|---|---|---|
| `sdk` (`2.0.0`) | Pass (695 ms) | `tsc` **PASS** | **0 tests** | Yes | 1 High (`ws`) / 1 High |
| `hub` (`1.0.0`) | Pass (2 s) | `tsc` + `typecheck:test` **PASS** | **82/82 PASS** across 12 files (2.38 s) | Yes | 4 (1 Mod, 3 High: `hono`, `ws`, `zod`) / 14 (2 Crit, 8 High) |
| `worker` (`1.0.0`) | Pass (894 ms) | `tsc` **PASS** | **0 tests** | Yes | 1 High (`ws`) / 2 (1 High) |
| `cli` (`1.0.0`) | Pass (1 s) | `tsc` + `esbuild` (79 ms, `2.66 MB` CJS) **PASS** | **0 tests** | **No** | 2 High (`ws`, `zod`) / 3 (2 High) |

*Note on local checkout:* Existing `hub/node_modules` and `hub/dist/` in the local directory are from April 23, 2026 (pre-AR-0..AR-10); running `npm ci && npm run build` with Node 22 updates them cleanly.

### 3.2 Measured Multi-Machine Performance Benchmarks

**Live Topology:** Real `hub` (`WS_PORT`, `MCP_PORT`, `MCP_TOKEN`, `A2A_ENABLED=1`, `ENABLE_METRICS=1`, `MAX_QUEUE_DEPTH=3`) + 2 real `node-pty` workers (`alpha`: 4 agents; `beta`: 2 agents; overlapping `echo` on both).

| Metric | Raw Measured Result | Diagnosis |
|---|---|---|
| Hub cold-start to `GET /health` 200 | **188.6 ms** (170–189 ms) | Fast startup. |
| Hub RSS (idle / 2 workers / after 60 calls) | **109.2 MB → 109.8 MB → 208.9 MB** | High allocation churn per HTTP request. |
| Hub RSS over 500× MCP `tools/list` | **123.3 MB → 269.1 MB plateau (+145.8 MB)**; p50 **1.31 ms**, p99 **4.63 ms** | Rebuilding `McpServer` + Zod schemas on every request creates heavy GC pressure (not unbounded leak). |
| Worker pair + connect + declare | **73.2 ms** (`alpha`), **72.7 ms** (`beta`); RSS **65.7–66.3 MB** | Fast pairing, heavy idle RSS for edge/Pi boxes (Node runtime). |
| MCP `2026-07-28` `tools/list` (16 tools) | p50 **4.66 ms** (raw) / **12.96 ms** (SDK v2); **`24,483 B` (~6,068 tokens!)** | **Severe token bloat:** 2× duplication (`anyagent_<name>` + `_<alias>`) + repeated 13-field `outputSchema` (~1,530 B/tool). A 30-tool fleet burns ~12K tokens/turn. |
| Legacy `2025-11-25` `tools/list` (16 tools) | `initialize` **13.88 ms**; `tools/list` p50 **3.60 ms** (raw) / **25.97 ms** (SDK v1); **`24,341 B`** | Dual-stack works cleanly. |
| MCP blocking `tools/call` (`echo@alpha`) | **p50 257.1 ms** (min **256.6 ms**); Legacy `echo@beta` **509.8 ms** | **250 ms latency floor** caused by `waitForTerminal(..., pollMs=250)` busy-polling SQLite (`hub/src/manager.ts:263`). Returned empty output (`V13`). |
| A2A Agent Card + `SendMessage` | Card **1.22 ms** (`1,617 B`, 7 skills); `SendMessage` **253.7 ms** | Same 250 ms polling floor; `result.task.artifacts` absent (`V13`). |
| Async submit + `anyagent_task_cancel` | Cancel **5.06 ms**; `ps` verified normal `/bin/sleep` & `/bin/sh` grandchild killed | Works for normal processes; fails on `trap '' HUP` (`RT-08`). |
| Burst queueing (5 calls, `MAX_QUEUE_DEPTH=3`) | 3 queued (5–16 ms), 2 rejected `queue_full` (19–20 ms), 3 drained in **177.3 ms** | Queue backpressure works cleanly under single-owner dispatch. |

### 3.3 Live Verification of PRD-v3 Bugs (`V1–V19`) & SDK Exit Race

All 19 defects documented in `PRD-v3` Section 1.5 were verified still **OPEN** at `HEAD 683a167`, with live empirical reproductions confirming:
- **`V1`:** Hub with `stdio: ['ignore','pipe','pipe']` closed REPL silently; remote pairing hung with zero reply while consuming the pair code from SQLite (`-32001` on retry).
- **`V2`:** Live PTY test confirmed 1st `Ctrl+C` silently killed REPL (`alive: true, replResponded: false`); 2nd `Ctrl+C` exited hub.
- **`V3 / V4 / V5`:** Confirmed live: Telegram `chat_id=99999` approval mode had zero effect on MCP (`chat_id=0`); CLI `approve mcp` let `anyagent_sdk_agent_sdkbox` bypass approval while gating only `anyagent_route`; pending approvals were marked `failed: Hub restarted` on reboot.
- **`V6`:** Confirmed live: typing in Hub CLI while MCP task ran injected text directly into the MCP task's PTY.
- **`V7`:** Confirmed live: CLI `stop` left PID `25317` alive, spawned PID `25321` concurrently on the same worker, and permanently orphaned PID `25317` even after cancelling Task 2.
- **`V8` *(Reconciled Live)*:** Confirmed live that `revoke` left the worker WS open and authenticated. Sending `declare` on that socket did **not** re-insert agents (because Node 22 `node:sqlite` defaults `PRAGMA foreign_keys = 1`), but instead caused an uncaught **`unhandledRejection: Error: FOREIGN KEY constraint failed`** in `gateway.ts:317` with no JSON-RPC reply while the zombie socket remained open.
- **`V11 / V13 / V18` & SDK Exit Race:** All reproduced live (agent result text written verbatim to `hub.log`; MCP & A2A returned zero output while leaking PTY stdout to Hub stdout; `AIRGAP=1` in `.env` ignored; SDK Task 1's delayed `exit(1)` after `output(result)` corrupted newly running Task 2 to `status: "failed"`).

### 3.4 Newly Discovered Runtime & Reliability Bugs (`RT-01`..`RT-11`)

| ID | Severity | Location | Live Empirical Proof |
|---|---|---|---|
| **RT-01** | **Critical** | `worker/package-lock.json` (`node-pty@1.0.0`), `worker/src/doctor.ts` | Fresh `npm ci` on macOS arm64 extracts `node-pty/prebuilds/darwin-arm64/spawn-helper` as `0644` (missing `+x`), breaking **100% of worker spawns** (`posix_spawnp failed.`) while `worker --doctor` passes blindly. |
| **RT-02** *(see `SEC-14`)* | **High** | `hub/src/gateway.ts:327,508-518` | Superseded WS reconnect (`4409`) fires old socket's async `close` handler, unconditionally calling `nodeMap.delete(nodeId)` without checking `connId` — marking the **NEW live worker `"Worker offline"`** (reproduced live). |
| **RT-03** *(see `SEC-05`)* | **High** | `hub/src/cli.ts:536-556` | `token create typo --agent dump@alpha --readonly` hits `break` on unknown flag and falls through to mint an **unscoped `*` read-write token** (exploited live: granted all 15 tools). |
| **RT-04** *(see `SEC-08`)* | **High** | `hub/src/context.ts:48-59`, `hub/src/mcp.ts:230` | Scoped token `lowpriv` (restricted to `dump@alpha`) received forbidden admin intent `ADMIN_SECRET_BETA_DEPLOY_KEY_ROTATION_9911` AND result `ROTATED_DB_PASS_SECRET_4455` injected into stdin via shared `chat_id = 0` `[Recent tasks]` (exploited live). |
| **RT-05** | **High** | `hub/src/gateway.ts:335-353,368-371`, `sdk/src/worker.ts:315` | Brief WS disconnect + reconnect (<60s) during a running task kills child on worker while Hub keeps ghost `running` session alive; 30m sweeper calls `touchSession()` forever — **permanently wedging the worker** (reproduced live). |
| **RT-06** | **High** | `worker/src/run.ts:167-171`, `worker/src/index.ts:17` | Worker completely ignores `SIGTERM`/`SIGINT` (`workerBetaAliveAfterSigterm1500ms: true`), never closing WS or killing child — requires `SIGKILL`, breaking systemd/launchd graceful shutdowns. |
| **RT-07** | **Medium** | `hub/src/gateway.ts:536-555`, `worker/src/run.ts:106-111` | `spawn_result: { success: false }` (e.g., binary allowlist reject) clears session without calling `sessionEndCallbacks`, **deadlocking queued tasks forever** (reproduced live). |
| **RT-08** | **Medium** | `worker/src/terminal.ts:49` | `anyagent_task_cancel` sends only `SIGHUP` with no `SIGTERM→SIGKILL` escalation; `trap '' HUP` processes stay alive while Hub reports `"its process was stopped"` (reproduced live). |
| **RT-09** *(see `SEC-15`)* | **Medium** | `hub/src/netlog.ts:79-101` | `net.Socket.prototype.connect` patch fails to unwrap Node's normalized `[options, cb]` array — breaking **all legitimate `127.0.0.1` loopback calls** under `AIRGAP=1` (`outbound connection to :0 blocked`) and logging `host:"", port:0` under `AUDIT_NETWORK=1` (reproduced live). |
| **RT-10** | **Low-Med** | `hub/src/db.ts:582-593`, `worker/src/run.ts:144-145` | `updateTaskStatus()` double-increments `anyagent_tasks_total{status="failed"}` when spawn errors trigger both `sendSpawnResult(false)` and `sendError()` (observed `34` counted for `17` failures). |
| **RT-11** | **Low** | `hub/src/build-info.ts:33`, `hub/src/db.ts:22` | `version` reports `"0.0.0"` on `/health`, `/metrics`, MCP `serverInfo`, and A2A Agent Card whenever `ANYAGENT_HUB_DIR` is set; SQLite defaults to non-WAL `journal_mode: "delete"` and `0644`. |

*(Also confirmed in code: `bot.ts:292` + `cli.ts:114` double-dispatching `processNextQueued()` when Telegram is enabled, leaking PTY processes and creating duplicate `sessions` rows.)*

---

## 4. Adversarial Security & Privacy Red-Team Audit

Beyond `V1–V19`, our red-team audit uncovered **23 new security and privacy findings** (`SEC-01`..`SEC-23`):

| ID | Severity | Title | Exact Location(s) | Realistic Exploit / Impact |
|---|---|---|---|---|
| **SEC-01** | **Critical** | **2-frame AR-3 pinning bypass** | `hub/src/declare.ts:79-87,116-118`, `hub/src/db.ts:433-435` | Compromised worker sends `declare(agents: [])` (hard-deletes pinned rows/hashes) → `declare(poisoned)` (auto-approved under default `AGENT_REVIEW=changes`), or declares a new name. Complete rug-pull / tool-poisoning bypass. |
| **SEC-03** | **Critical** | **Worker allowlist ignores `args` + one-way plaintext `ws://` auth** | `worker/src/run.ts:99-123`, `sdk/src/worker.ts:156-292` | Worker validates `binary` only and executes arbitrary hub-supplied `args` (`python3 -c ...`, `claude --dangerously-skip-permissions`). Combined with plaintext `ws://` and zero hub authentication, LAN MITM or hub compromise = instant worker RCE. |
| **SEC-04** | **Critical** | **SEA predictable `/tmp` `pty.node` hijack before `dlopen()`** | `cli/src/node-pty-shim.cjs:50-107` | Extracts native addon to `/tmp/anyagent-pty-<nodever>` validating **only byte length** (no UID/mode/SHA-256). Local attacker pre-plants padded malicious ELF/Mach-O library for code execution on shared hosts. |
| **SEC-05** *(live: `RT-03`)* | **Critical** | **Fail-open `token create` flag parser** | `hub/src/cli.ts:536-560`, `hub/src/tokens.ts:55` | Any typo/unknown flag breaks the parser loop, resets `agents = undefined; readonly = false`, and mints an unrestricted `*` read-write token. |
| **SEC-06** | **Critical** | **Cross-worker alias hijacking + unpinned `nodeName` injection** | `hub/src/declare.ts:170-179`, `hub/src/db.ts:270-298`, `hub/src/tokens.ts:99-102`, `hub/src/mcp.ts:600-606` | `declare` mutates `nodes.alias` without review; scoped tokens bind to `alias`, not `node_id`. A compromised worker claims a revoked/renamed machine's alias (`laptop`) to hijack `claude@laptop` calls, and injects unpinned 64-char `nodeName` into MCP tool descriptions. |
| **SEC-07** | **Critical** | **Prompt-injected MCP client → unrestricted worker host compromise** | `worker/src/run.ts:125-137`, `worker/src/terminal.ts:11-36`, `quickstart.sh:106`, `add-worker.sh:267-320` | Default `approve=off`, auto-exposed `bash`/`python3`, raw PTY stdin injection, 5-key env denylist leaking cloud/API keys, and same-OS-user disk access letting any spawned agent directly read `worker/.env` (`PRIVATE_KEY_HEX`), `hub/.env` (`MCP_TOKEN`/`BOT_TOKEN`), and `~/.ssh/*`. |
| **SEC-02** *(reconciled with `V8`)* | **High** | **Revoked worker retains open WS & triggers unhandled rejection** | `hub/src/gateway.ts:317,630-655`, `hub/src/manager.ts:344-346`, `hub/src/db.ts:510-512` | Live test showed `node:sqlite` defaults `foreign_keys = 1` (blocking re-insert), so `declare` on the unclosed revoked socket triggers uncaught `unhandledRejection: FOREIGN KEY constraint failed` while the zombie socket stays authenticated. `db.ts` should explicitly assert `PRAGMA foreign_keys = ON`, `getAllAgents()` must `JOIN nodes WHERE approved = 1`, and `revoke` must terminate the WS. |
| **SEC-08** *(live: `RT-04`)* | **High** | **Cross-token exfiltration & 2nd-order prompt injection (`chat_id=0`)** | `hub/src/context.ts:37-66`, `hub/src/mcp.ts:230,530-543`, `hub/src/a2a.ts:201` | Shared `chat_id = 0` injects last 5 completed tasks across all tokens/surfaces; `anyagent_context` is exposed to all `--readonly`/scoped tokens. Compromised worker can poison the next 5 admin prompts via crafted `result_summary`. |
| **SEC-09** | **High** | **Unsanitized worker outputs to caller LLMs + CLI ANSI injection** | `hub/src/mcp.ts:266-288`, `hub/src/sanitize.ts:114,152`, `hub/src/cli.ts:80-156` | Worker `result`/`error`/`progress` fed raw to calling LLMs (indirect prompt injection); `\x1b`/bidi allowed in `binary`/`args` and unstripped in CLI `review`/`pair` output (disguising malicious definitions). |
| **SEC-10** | **High** | **Host-header injection & cache poisoning on `/.well-known/agent-card.json`** | `hub/src/mcp.ts:706-711`, `hub/src/a2a.ts:67-99` | Reflects `req.headers.host` into `supportedInterfaces[0].url` with `Cache-Control: max-age=60` when `A2A_PUBLIC_URL` unset — poisoning a proxy cache steals A2A Bearer tokens. |
| **SEC-11** | **High** | **Supply-chain tampering (`install.sh`, `build.sh`, CI, Docker)** | `packaging/sea/install.sh:91-107`, `packaging/sea/build.sh:144`, `.github/workflows/release.yml`, `worker/Dockerfile:28` | `install.sh` fails **open** if `.sha256` 404s or `shasum` missing; official releases run unpinned `npx --yes postject`; floating `main` URL, mutable Action tags, floating `node:22-alpine`, `build-base` left in worker runtime image. |
| **SEC-12** | **High** | **Compromised worker task state forgery & cross-worker CLI spoofing** | `hub/src/gateway.ts:593-628`, `hub/src/cli.ts:80-112` | `output` handler never verifies `task.status === 'running'` — worker can forge results for its own `pending_approval`/`queued` tasks (bypassing approval) or overwrite historical results, and inject into other workers' CLI stdout. |
| **SEC-13** | **High** | **`sanitize.ts` filter bypasses** | `hub/src/sanitize.ts:33-63` | Single-pass `TAG_RE` reconstructs `<<IMPORTANT>IMPORTANT>`; >200-char attrs, HTML comments, homoglyphs, and Unicode BMP variation selectors / Hangul fillers / Braille blanks pass through. |
| **SEC-14** *(live: `RT-02`)* | **High** | **Gateway auth state machine, eviction race, CSWSH & DoS** | `hub/src/gateway.ts:268-534,662-682`, `hub/src/mcp.ts:727-732` | `!valid` signature skips metrics/events & keeps challenge alive; `4409` eviction deletes new worker from `nodeMap`; no Ed25519 SPKI validation or PoP on pairing; no WS `Origin` check (CSWSH), auth timeout, socket cap, or auth rate limits. |
| **SEC-15** *(live: `RT-09`)* | **Medium** | **AIRGAP bypasses beyond `V18` + `LOG_MAX_*` ignored** | `hub/src/netlog.ts:23-126`, `hub/src/logger.ts:18-19` | `dgram`/UDP & DNS unhooked; `0.0.0.0` treated as loopback; workers unguarded; `network.log` world-readable & unrotated; `LOG_MAX_*` read before `dotenv`. |
| **SEC-16** | **Medium** | **Privacy & secret-hygiene failures** | `hub/src/bot.ts:739`, `hub/src/index.ts:71-79`, `sdk/src/worker.ts:107`, `wire-mcp.ts:114-136`, `logger.ts:52-115` | `/purge` misses MCP/A2A/CLI rows; MCP leaks intents to Telegram; `writeFileSync({mode:0o600})` leaves existing `0644` `.env` world-readable; `.bak` copies & repo `./.mcp.json` token leak; `--token`/`--secret` in `ps`; unredacted stdout/journal logs; Docker `0755` data/logs. |
| **SEC-17** | **Medium** | **Prometheus injection/DoS + DNS rebinding on `:3000`** | `hub/src/metrics.ts:40-44,94-97`, `hub/src/a2a.ts:255`, `hub/src/mcp.ts:675-786` | Unbounded unescaped caller `method` in `anyagent_mcp_calls_total`; `:3000` binds `0.0.0.0` with no `Host`/`Origin` check, permitting browser DNS rebinding to read `/metrics`, `/health`, and Agent Card. |
| **SEC-18** | **Medium** | **Silent wrong-machine fallback + A2A existence oracle** | `hub/src/bot.ts:682-1066`, `hub/src/cli.ts:277-656`, `hub/src/a2a.ts:170-176` | Explicit `call claude@staging` silently falls back to `prod` if `staging` is quarantined/renamed; A2A checks DB existence before `scopeAllows()`. |
| **SEC-19** | **Medium** | **Fixed `/tmp` PID/log symlink attacks & shell JSON injection** | `quickstart.sh:27-62,184`, `add-worker.sh:75-92,211-243` | Predictable `/tmp/anyagent-quickstart-*.pid` enables symlink/arbitrary-kill attacks; unquoted `$SCAN`/`$SEL` and raw JSON string interpolation in installers. |
| **SEC-20..23** | **Low** | **Minor hardening gaps** | `worker/src/doctor.ts:96-100`, `hub/src/db.ts:229-245`, `hub/src/mcp.ts:734-752`, `hub/src/tokens.ts:88-90` | `doctor` executes every declared binary with `--version` & calls `which` without `--`; `deleteExpiredPairCodes()` fails same-day cleanup (ISO `T` vs SQLite space); split UTF-8/413 body reader bug; pre-check leaks token length. |

*(Also verified open: PRD-v3 `T17` review row-ID TOCTOU race and `SEC-32` unbounded `pending_approval` memory/notification flood.)*

---

## 5. UX, Onboarding, Agent-as-User DX & PRD-v3 Critique

### 5.1 Day-0 Install & Multi-Machine Friction Traps (`UX-01`..`UX-08`)

- **`UX-01` (SEA breaks Claude Code silently):** `cli/src/commands/wire-mcp.ts:69-78,116-119` is a drifted fork of `hub/src/tools/wire-mcp.ts` that omits `"type": "http"`. Every `anyagent quickstart` / `anyagent wire-mcp` user gets a dead `~/.claude.json`; corrupt JSON also silently wipes the file.
- **`UX-02` (Empty `args: []` in both quickstarts):** `cli/src/commands/quickstart.ts:169-175` and `quickstart.sh:184` omit CLI print-mode flags (`-p`, `exec -`, `run <model>`) — spawning interactive TUIs inside headless PTYs or printing Ollama help text and exiting `0`.
- **`UX-03` (SEA workspace pollution, TTY fight & broken worker snippet):** `anyagent quickstart` creates `./anyagent-hub` in arbitrary `cwd`, spawns hub + worker both inheriting `stdio`, sleeps hardcoded `800ms` before pairing, and prints a `worker` command missing both `--secret` and `--agents`; macOS Apple Silicon installs to `~/.local/bin` (off `$PATH`) while printing the PATH tip above a 110 MB download bar; `install-service.sh` doesn't support SEA binaries at all.
- **`UX-04` (`npm run doctor` always fails):** `worker/src/index.ts:10-14` intercepts `--doctor` *before* `worker/src/run.ts:14` loads `dotenv/config`, so `doctor.ts` reads every env var as `undefined` even on valid configs.
- **`UX-05` (Systemd units broken by default):** `packaging/systemd/anyagent-hub.service:24` sets `ProtectHome=true` (breaking every `/home/*` checkout and `~/.nvm` Node); `anyagent-worker.service:12` loads `WORKER_AGENTS` via `EnvironmentFile=`, which strips double quotes from JSON and causes the worker to declare **0 agents**, and sets no `PATH`.
- **`UX-06` (macOS setup script breakage):** `setup.sh:187` and `add-worker.sh:75,406` call GNU `timeout 3` (absent on stock macOS); `setup.sh:39` references undefined `${DIM}` and `:221` instructs users to run a nonexistent `status` command.
- **`UX-07` (Docker Compose Option C is unusable):** Requires a `PAIR_CODE` before Hub boots, runs detached with no stdin (`V1`), marks `BOT_TOKEN` required in `.env.hub.example`, ships a bare `node:22-alpine` worker with **zero AI CLIs** (not even `bash`), lacks a persistent worker credential volume, and `/pair` references an unpublished `anyagent/worker` Docker Hub image.
- **`UX-08` (3-secret pairing dance):** Remote workers require transferring `HUB_URL`, `WS_SECRET`, and a 10-minute `PAIR_CODE` that is consumed before human approval (`V9`).

### 5.2 Daily Operator, MCP/A2A Client & Worker Author DX (`UX-09`..`UX-15`)

- **`UX-09` (Telegram UX defects):** `hub/src/bot.ts:173-206` clears `buf.text = ''` every 1s and overwrites the *same* message via `editMessageText`, erasing previous terminal output; `:349-351` nulls `pinnedMessageId` on `"message is not modified"` (killing live status after 30s); `/tasks` & `/history` filter by Telegram `chat_id` so MCP/A2A tasks never appear; approval buttons place `Always Allow Agent` (`tasttrust:` typo) between Approve and Deny.
- **`UX-10` (MCP `tools/list` 2× bloat & stale caching):** Registers both short-form and explicit `_<alias>` tools even when unique, repeating verbose 13-field `outputSchema` per tool (~6,068 tokens for just 6 agents across 2 workers). Dynamic tool names also go stale in clients like Claude Code/Cursor that cache `tools/list` per session.
- **`UX-11` (`anyagent_route` broken substring matching):** `manager.ts:81-110` matches `capLower.includes(word)` for `len ≥ 3`, so `"for"` matches `"refactoring"`, `"ops"` matches `"stops"`, and README's own prompt (*"fix the bug in auth.ts"*) scores `0` and falls back to arbitrary `agents[0]`.
- **`UX-12` (Async-by-default & 120s ceiling):** Omitting optional `timeout_ms` forces multi-turn LLM polling loops; blocking calls cap at 120s (too short for real coding agents) and poll SQLite every 250ms.
- **`UX-13` (PTY noise, `^D` interactive killer & one-shot rigidity):** Hardcoded `80×24` wraps code/JSON; `stripAnsi()` leaves `\r` spinners; `worker/src/run.ts:125-137` sends `\x04` immediately even on interactive `cli.ts:288` / `bot.ts:695` `call bash` sessions (killing `bash`!); callers cannot pass `cwd` or multi-turn `session_id`; `contextAware: true` breaks shell binaries by feeding `[Operator context]` to stdin.
- **`UX-14` (`WORKER_AGENTS` JSON-in-`.env` & single-slot ceiling):** A single trailing comma makes `JSON.parse` fail while the worker still connects with `agents: []` — **deleting all of that node's agents from the Hub!** Workers are locked to 1 active task per entire machine regardless of CPU/GPU capacity.
- **`UX-15` (SDK & Extensibility vacuum):** `@anyagent/sdk` is unpublished (`file:../sdk`), silently reads/mutates `process.env` and `cwd/.env`, lacks `close()` / `onConnected` / `onError`, uses a single mutable `currentTaskId`, has zero example workers, no `exec`/`http`/`mcp-proxy` drivers, no Python SDK, no recipes, and no wire protocol spec.

### 5.3 Critical Evaluation of `docs/PRD-v3-operator-console.md`

- **What PRD-v3 gets right:** Forensic verification of `V1–V19`; Phase 0 core fixes first; Phase 1 `0600` Unix Admin Socket (`admin.sock`) + headless CLI (`DEC-07`); WYSIWYS decision integrity bound to `definition_hash` (`CORE-04`); SQLite-persisted approval timeouts (`OWN-04`); loopback-default UI binding (`OWN-09`); acknowledging all personas are synthetic (`E57`, `UC-06`).
- **Where PRD-v3 fails strategically and ergonomically:**
  1. **Enterprise bureaucracy bolted onto a pre-launch tool:** 4,792 lines, 42 screens, 89 API endpoints, 6 auth levels, OWASP ASVS 5.0 L2 matrix, 8-device physical QA matrix, mandatory paid security audit (`OWN-06`), and **38–51 person-weeks (9–12 months full-time)** — while freezing `ROADMAP.md`'s distribution launch for a year.
  2. **The Approval-Only Paradox (`NG-01`, `DEC-06`):** Explicitly **forbids** launching tasks, chatting, nudging hung agents, or viewing live terminals. For developers who keep `approve off` on their own machines, the Inbox stays empty ~100% of the time; even for approval users, M1 (`OWN-08`) burns 20–35 weeks to deliver a **read-only** dashboard that tells you to SSH in to approve.
  3. **Hostile LAN & Auth Friction (`DEC-09`, `DEC-11`, `ENROLL-15`):** Hard-blocks `http://192.168.x.x:3030`, `http://*.local:3030`, `http://127.0.0.1:3030`, and Linux Firefox without a hardware FIDO2 key, while a 15-minute idle timeout (`ENROLL-09`) forces **two Face ID prompts** (login + step-up) just to approve one task.

---

## 6. December 2026 Competitive Analysis & Benchmarks

### 6.1 Fact-Check Delta vs. `docs/MARKET-COMPARISON.md`

| Existing Repo Claim | Verified December 2026 Reality | Impact |
|---|---|---|
| **Manus owned by Meta ($2B)** (`MARKET-COMPARISON.md:52,63`) | **FALSE:** China's NDRC blocked and ordered the deal unwound in April 2026; Manus operates independently (Tencent-backed) with Streamable HTTP MCP client + Slack/WhatsApp/Telegram ($0–$200/mo). | High credibility hit |
| **OpenClaw multi-machine = multiple Docker/VPS instances; MCP via community bridge; 247K ★** (`:53-67,114-124`) | **OUTDATED:** Now **330K+ ★** under the 501(c)(3) OpenClaw Foundation; ships native **Gateway-and-Node outbound WS pairing**, node-hosted MCP tools, native **`openclaw mcp serve`**, and Claude/Codex/OpenCode delegation. New weakness: **500+ CVEs** (`ClawBleed` CVE-2026-25253, `Claw Chain` CVE-2026-44112 CVSS 9.6) + Anthropic subscription crackdown; spawned **NanoClaw**, **Hermes**, **ZeroClaw/PicoClaw**, **OpenTeam**. | **Critical** — invalidates April diff |
| **AgentGateway = K8s + Gateway API, no UI, 5K+ ★** (`:59,135-136`) | **INACCURATE:** Now **6.6K–6.8K+ ★** (AAIF/LF); ships a **single standalone binary/Docker mode with an editable Web UI** + unified LLM gateway. | High |
| **Claude Code Channels = single-machine** (`:72-73`) | **OUTDATED:** Anthropic shipped Remote Control (`claude rc`), Telegram/Discord Channels, `claude mcp serve`, cross-session `ListAgents`/`SendMessage`, Self-Hosted Runners (Aug 2026), and **Self-Hosted Claude Managed Agents (beta, Nov 2026, $0.08/session-hr)**. Strictly Claude-locked. | High |
| **Docker MCP Gateway behind paid governance** (`REQUIREMENTS-2026-11.md:16`) | **NUANCE MISSED:** Core `docker-mcp` CLI & Gateway remain **MIT open-source** and free locally; only enterprise centralized Governance is paid. | Medium |
| **SEP-2127 Server Cards = experimental** (`REQUIREMENTS-2026-11.md:18,133`) | **OUTDATED:** Both **Tasks (SEP-2663)** and **Server Cards (SEP-2127)** reached **Final (Extensions Track)** in 2026. Next MCP core release targets **March 30, 2027**. | Medium |
| **Submit to MintMCP directory** (`ROADMAP.md:38`) | **OBSOLETE:** MintMCP rebranded to **Mintive**, a commercial HIPAA/SOC 2 enterprise gateway. MCP directories now index **44K–53K+ records**. | Low |
| **Entire 2026 categories omitted** | **CRITICAL OMISSION:** Mobile/remote coding control planes (**Omnara + `omnarad`**, **Happy Coder**, **VibeTunnel**, **Coder `agentapi`**, **OpenHands Agent Canvas 92K+ ★**); modern gateways (**IBM ContextForge**, **Docker MCP Gateway**, **ToolHive**, **MetaMCP**, **Bifrost**, **LiteLLM**, **Obot AI**, **Portkey/Prisma AIRS**, **Composio**, **Kong**); vendor hubs (**OpenAI Codex** — notably phased out `codex mcp-server`, **Cursor Cloud Agents**, **GitHub Agent HQ**, **Block Goose 57.4K+ ★**, **Google Jules/ADK**). | **Critical** |

### 6.2 Late-2026 Multi-Axis Competitive Matrix

| Product (Traction) | Core Model | Self-Hosted / Privacy | Outbound Multi-Machine | Binary / Model-Agnostic → MCP/A2A | MCP `2026-07-28` / Tasks | A2A v1.0 | Security & Governance | Mobile / Web / Chat UX | Setup Friction | Ecosystem / Recipes | Price / License |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **AnyAgent** *(Pre-launch)* | Multi-machine CLI-to-MCP/A2A bridge | **100% self-hosted**, SQLite | **Outbound WS** (Ed25519) | **Core strength:** any binary *(stock output bug `V13`)* | **2026-07-28 dual-stack**; Tasks vocab only | Opt-in unsigned JSON-RPC | Pinning, sanitization, scoped tokens, audit *(bypasses `SEC-01..07`)* | CLI + Telegram *(headless bug `V1`, no Web UI)* | ~5m SEA/script *(broken defaults; no npm/Docker)* | 0 recipes | Free / **MIT** |
| **OpenClaw** *(330K+ ★)* | Chat-native personal AI OS | Self-hosted (+ API providers) | **Gateway + Paired Nodes** | Assistant + coding-agent delegation | MCP client + `openclaw mcp serve` | Weak | **500+ CVEs** (`ClawBleed`, `Claw Chain 9.6`) | **Top chat UX** (Telegram/WA/Slack/iMessage + mobile) | Fast local; complex multi-node | **Massive** (Foundation) | Free / **MIT** (+ API $) |
| **NanoClaw / Hermes** | Security-hardened OpenClaw forks | **100% self-hosted**, microVM/Docker | Mostly single-host/VPS | LLM assistant + MCP | MCP client-first | Minimal | **Strong microVM/Docker isolation** | Telegram + 12 channels | Fast | Growing | Free / **OSS** |
| **Claude Code Ecosystem** | Vendor coding agent + Managed | Local + Self-Hosted Runners/Managed (beta) | RC + cross-session + self-hosted | **Claude-locked** | 1st-party MCP + Channels | None | Enterprise controls, SOC 2 | **Polished** mobile/web/Channels | ~5–15m | Official plugins | **$20–$200/mo** + $0.08/hr |
| **Omnara** *(Apache 2.0)* | Self-hosted agent control plane + `omnarad` | **Self-hosted** (PG/Redis/S3) or Cloud | **Outbound `omnarad` daemon** | Multi-CLI (Claude/Codex); not MCP tool bridge | MCP client integrations | None | RBAC, durable PG logs, HITL gates | **Strong:** mobile push, diffs, voice | Moderate (PG/Redis/S3) | Growing | Free (**Apache 2.0**) |
| **Happy Coder** *(OSS)* | E2E mobile/desktop CLI harness | Local exec + E2E sync | Multi-device + Coder QR | **Multi-CLI:** Claude, Codex, Gemini, Grok (reuses subs) | MCP config integrations | None | E2E encryption, role permissions | **Best mobile coding UX** (native iOS/Android) | Very low (~2–5m) | Growing | Free / **OSS** |
| **OpenHands (Agent Canvas)** *(92K+ ★)* | Self-hosted visual agent center | **Self-hosted** (Docker/VMs) | Local/Docker/enterprise | Multi-agent (OpenHands/Claude/Codex/Gemini) | Dynamic MCP scoping; REST/WS | Custom Agent Server | Isolated git worktrees, secret scoping | **Strong desktop Web UI** | Low–moderate | **Huge (92K+ ★)** | Free / **MIT** |
| **AgentGateway** *(6.8K ★, AAIF)* | Rust MCP/A2A/LLM data plane | **100% self-hosted** (binary/Docker/K8s) | Network proxy only | **None** (proxies existing servers) | **Native MCP** | **Native A2A v1.0** | **Enterprise:** JWT/OIDC, Cedar/CEL, OTel | Standalone editable Web UI | Low standalone; high K8s | AAIF/LF enterprise | Free / **Apache 2.0** |
| **IBM ContextForge** | Universal MCP/A2A/REST/gRPC gateway | **100% self-hosted** | Network proxy only | REST/gRPC reflection → MCP (not CLIs) | **Full MCP** + Virtual Servers | **Native A2A** | RBAC, OAuth DCR, PII guardrails, OTel | Electron Admin UI | Moderate–High | IBM/enterprise | Free / **Apache 2.0** |
| **Docker MCP Gateway** | Containerized MCP proxy & catalog | Local OCI (air-gappable) | Single-host containers | Containerized MCP servers only | **Full MCP** + Dynamic Discovery | None | **Strong OCI isolation** + OAuth/secrets | Docker Desktop UI | **Very low** | **Huge** OCI catalog | Free (**MIT** CLI) / Paid Gov |
| **MCPJungle** *(~1.65K ★)* | Lightweight Go MCP aggregator | **100% self-hosted** (SQLite/PG) | Proxies HTTP + local stdio | **None** (existing MCPs only) | MCP gateway/registry | None | ACLs & tool groups | CLI-centric | **Very low** | Niche | Free / **MPL-2.0** |
| **ToolHive** *(~2.4K ★)* | Supply-chain-secure MCP runtime | **100% self-hosted** | K8s VirtualMCPServer | Containerized MCPs only | MCP + VirtualMCPServer | None | **Top container & supply-chain sec** | Desktop UI (`toolhive-studio`) | Low desktop | Stacklok | Free / **Apache 2.0** |
| **Block Goose** *(57.4K ★, AAIF)* | Local-first Rust agent & recipes | **100% self-hosted**, 85+ providers | Headless ACP + `goosetown` | Agent runtime (not foreign-CLI bridge) | **Deepest MCP client + MCP Apps** | ACP / ext | Sandboxing, permission hooks | Desktop (MCP Apps) + CLI | **Very low** | **70+ ext & YAML Recipes** | Free / **Apache 2.0** |

### 6.3 Weighted Competitive Scorecards (0–10 Scale)

#### Arena A: Personal Self-Hosted Multi-Machine MCP/A2A Bridge
*Weights: Outbound Multi-Machine (25%) · Binary→MCP/A2A (25%) · MCP 2.0/Tasks/A2A Depth (20%) · Personal Security (15%) · Solo Ops Simplicity (15%)*

| Rank | Competitor | Multi-Machine | Binary→MCP/A2A | Protocol Depth | Security | Setup/DX | **Weighted Score** |
|---|---|---:|---:|---:|---:|---:|---:|
| **1** | **AnyAgent *(Architecture Potential / Post-P0)*** | 8.5 | 9.0 | 8.5 | 8.0 | 7.0 | **8.3** *(~6.1 today pre-P0 fixes)* |
| 2 (tie) | IBM ContextForge | 6.0 | 5.5 | 9.0 | 9.0 | 5.5 | **6.9** |
| 2 (tie) | Omnara (`omnarad`) | 8.5 | 6.5 | 5.0 | 8.0 | 6.0 | **6.9** |
| 4 | OpenClaw | 8.5 | 7.0 | 6.5 | 3.5 | 6.5 | **6.7** |
| 5 | AgentGateway (LF/AAIF) | 5.5 | 3.0 | 9.5 | 9.5 | 7.5 | **6.6** |
| 6 | Coder `agentapi` (DIY) | 4.5 | 8.5 | 4.5 | 5.0 | 7.5 | **6.0** |
| 7 | Docker MCP Gateway | 3.5 | 4.0 | 7.0 | 8.5 | 8.5 | **5.8** |
| 8 | MCPJungle | 4.5 | 2.5 | 6.5 | 7.0 | 8.0 | **5.3** |

#### Arena B: Personal AI Fleet + Everyday Mobile/Web UX
*Weights: Mobile/Web UX (30%) · Multi-Agent Breadth (20%) · Multi-Machine (20%) · Ecosystem (15%) · Privacy/Cost (15%)*

| Rank | Competitor | Weighted Score |
|---|---|---:|
| **1 (tie)** | **Happy Coder** / **OpenClaw** | **8.3** |
| 3 | Omnara | **8.1** |
| 4 | OpenHands (Agent Canvas) | **7.9** |
| 5 | VibeTunnel | **7.3** |
| 6 (tie) | Claude Code Ecosystem / Cursor Cloud Agents | **7.0** |
| **8 (Dead Last)** | **AnyAgent (Today)** | **6.6** |

#### Arena C: Team / Small-Org Self-Hosted Agent Control Plane
*Weights: Governance/RBAC (30%) · Observability/Audit (20%) · Interop (20%) · Sandboxing/Rel (20%) · Team UI (10%)*

| Rank | Competitor | Weighted Score |
|---|---|---:|
| **1** | **AgentGateway (LF/AAIF)** | **9.1** |
| 2 | IBM ContextForge | **8.8** |
| 3 | ToolHive (Stacklok) | **8.4** |
| 4 | Bifrost (Maxim AI) | **8.3** |
| 5 | Self-Hosted Claude Managed Agents | **8.1** |
| 6 (tie) | Omnara / OpenHands | **7.9** |
| 8 | MCPJungle | **6.2** |
| **9 (Dead Last)** | **AnyAgent (Today)** | **5.0** |

### 6.4 Key Competitive Conclusion

**Arena A is the ONLY arena where AnyAgent holds a decisive structural lead (+1.4 pts once Phase 0 bugs are fixed)** — reinforced by OpenAI dropping `codex mcp-server`, Anthropic remaining Claude-only, OpenClaw suffering a 500+ CVE trust crisis, and MCP gateways proxying only existing servers rather than NAT'd host CLIs/APIs/stdio-MCPs. Conversely, jumping directly into Arena B with an approval-only PWA (`PRD-v3`) or Arena C against Linux Foundation gateways is strategically fatal.

See [`MASTER-IMPROVEMENT-PLAN-2026-12.md`](MASTER-IMPROVEMENT-PLAN-2026-12.md) for the complete strategic pivot, target-state architecture, and phased execution plan with explicit cut-lines.
