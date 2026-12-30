# AnyAgent Launch Kit (Zero-Fluff, Evidence-Backed)

All posts below use exact measured numbers from [`benchmarks/results.json`](../benchmarks/results.json) (Node `v22.22.2`, `darwin/arm64`, Apple M5, `2026-12-30`). Pair each post with [`docs/demo/anyagent-walkthrough.mp4`](demo/anyagent-walkthrough.mp4) or a link to the GitHub repository (`https://github.com/GuilhermeBianeck/AnyAgent`).

---

## 1. Show HN

**Title:**
> Show HN: AnyAgent – Self-hosted MCP mesh for multi-machine agents (2.9 MB Rust worker, MIT)

**Top-level comment:**
> Hi HN — I built AnyAgent because I wanted Claude Code / Cursor on my laptop to reach MCP servers and local GPUs across my other machines (Mac Studio Xcode MCP, Linux GPU running Ollama/vLLM/llama-server, headless boxes) through a single endpoint, without opening inbound worker ports or letting `.env` secrets hit vendor clouds.
>
> **When you don't need it:** If you're editing one remote repo interactively, Tailscale + Remote-SSH is still better.
>
> **What AnyAgent does differently:**
> - **Direct `mcp-proxy` native schema passthrough:** Upstream stdio/HTTP MCP tools project straight into `tools/list` with their original JSON Schemas (no inner-LLM wrapper or `intent` tax), with `notifications/progress` and coalesced stdout chunks streamed over `POST /mcp` SSE when requested.
> - **Stateful session affinity:** Logical `session_id`s stick to the same online worker and pass validated native `claude --resume` / `codex exec resume` IDs automatically.
> - **Dirty-tree Git worktree councils:** `anyagent ctl council --sync --verify "npm test"` captures tracked, staged, *and* untracked local files (using a temp `GIT_INDEX_FILE` so your `.git/index` is untouched), runs candidate agents in parallel detached worktrees, and lands the winning patch on a clean branch via `anyagent ctl apply <taskId> --branch`.
> - **Security guardrails measured in `benchmarks/`:**
>   - OWASP MCP tool-poisoning firewall (raw pre-sanitization scan for Unicode Tag/BiDi smuggling, `<IMPORTANT>` hijacks, credential exfil): **100% recall (28/28), 0% FPR (0/18), 1.4 µs p50**.
>   - Reversible RAM-only Privacy Vault (`PRIVACY_SHIELD=pseudonymize`): **0% leak rate (0/23), 100% round-trip rehydration (21/21), 0% FPR (0/12), 5.7 µs p50** (and writing that benchmark actually caught 3 real regex gaps — `whsec_`, bare `API_KEY=`, and `export STRIPE_SECRET_KEY=` — which are now fixed).
>   - Native Rust `anyagent-worker-lite`: **2.89 MB idle RSS / 3.34 MB post-load RSS, 1.86 ms p50 dispatch round-trip** (3.24 ms p95).
> - **100% MIT, zero cloud dependencies:** Single Node 22 binary (`brew install GuilhermeBianeck/tap/anyagent`), Rust worker (`brew install GuilhermeBianeck/tap/anyagent-worker-lite`), TypeScript SDK (`npm install @gbianeck/anyagent-sdk`), Python SDK (`pip install anyagent-worker`), GHCR Docker images, and Official MCP Registry (`io.github.GuilhermeBianeck/anyagent`).
>
> Repo (includes 2m33s video walkthrough, 14 SHA-256 pinned recipes, and reproducible benchmarks): https://github.com/GuilhermeBianeck/AnyAgent

---

## 2. `r/LocalLLaMA`

**Title:**
> Bridge local MLX, vLLM, llama-server & Ollama across your machines to Claude Code / Cursor — 2.89 MB Rust worker, RAM-only secret vault (MIT)

**Body:**
> I built **AnyAgent** (MIT, self-hosted) to turn a mix of machines — e.g. an Apple Silicon Mac running `mlx_lm.server`, a Linux GPU box running `vLLM` / `llama-server` / `Ollama`, and a headless server — into a single MCP endpoint with **zero inbound worker firewall ports** (workers dial outbound over mutual Ed25519 WebSockets).
>
> Relevant pieces for local LLM setups:
> - **14 SHA-256 pinned recipes** bundled inside the CLI, including new recipes for **`mlx-lm`**, **`llama-server`**, **`playwright-mcp`**, and read-only **`host-diagnostics`**, alongside `ollama`, `vllm`, `comfyui`, `claude-code`, `codex`, `aider`, `goose`, `gemini-cli`, `xcode-mcp`, and `postgres-mcp`.
> - **`anyagent-worker-lite` (Rust):** Measured **2.89 MB idle RSS** (3.34 MB after 20 tasks) and **1.86 ms p50 dispatch round-trip** on Apple M5 — leaves virtually all RAM/VRAM for your models.
> - **RAM-only Privacy Vault (`PRIVACY_SHIELD=pseudonymize`):** Keeps prompts intact in RAM for local models while replacing API/Stripe/AWS/PEM/DB secrets with ephemeral `__AA_VAULT_*__` tokens before hitting any cloud CLI, then rehydrates returned code locally (`0/23` leaks, `21/21` exact rehydration, `0/12` false positives in `benchmarks/`).
> - **Parallel Git-worktree Council:** Run local + cloud models side by side against the same dirty repo (`--sync` captures untracked files too), score by real tests (`--verify`), and apply the winning diff onto a new branch with `anyagent ctl apply <taskId> --branch`.
>
> Install: `brew install GuilhermeBianeck/tap/anyagent` (or `pip install anyagent-worker` / `docker pull ghcr.io/guilhermebianeck/anyagent/hub:latest`).
> GitHub: https://github.com/GuilhermeBianeck/AnyAgent

---

## 3. `r/ClaudeAI`

**Title:**
> Open-source MCP mesh for Claude Code: native `mcp-proxy` tool schemas, SSE progress streaming, `claude --resume` affinity & dirty-tree worktree councils (MIT)

**Body:**
> If you use Claude Code on a laptop and wish it could call your Mac Studio's Xcode MCP, a local Postgres MCP, or another machine's CLI/GPU without opening ports or paying a huge token tax, check out **AnyAgent** (MIT, self-hosted).
>
> What makes the daily Claude Code workflow nicer:
> - **Zero inner-LLM tax on `mcp-proxy` tools:** Proxied stdio/HTTP MCP tools now project their original JSON Schemas directly into `tools/list` (`smart` mode keeps multi-machine fleets lean; `anyagent_pg_query` takes `{ sql }` directly, no `intent` wrapper).
> - **Live SSE streaming on `POST /mcp`:** Sends `notifications/progress` and coalesced ANSI-stripped stdout chunks when clients pass a `progressToken` (or `notifications/message` with `X-AnyAgent-Stream: 1`). Pure JSON callers still get pure JSON.
> - **Stateful `session_id` affinity:** Follow-up turns stick to the same online machine and pass validated native `claude --resume <id>` / `codex exec resume <id>` arguments automatically without duplicating `[Recent tasks]` context.
> - **Dirty-tree sync & branch apply:** `anyagent ctl council --sync --verify "npm test"` copies tracked, staged, *and* untracked files via a temporary `GIT_INDEX_FILE` into detached worktrees across machines, then `anyagent ctl apply <taskId> --branch` pre-checks the diff before creating a branch.
> - **OWASP MCP Tool-Poisoning Firewall:** Quarantines hostile tool metadata (Unicode Tag/BiDi smuggling, `<IMPORTANT>` hijacks, credential exfil) before Claude sees it — **100% recall (28/28), 0% FPR (0/18), 1.4 µs p50** in `benchmarks/`.
>
> Quick start: `brew install GuilhermeBianeck/tap/anyagent && anyagent quickstart`
> GitHub: https://github.com/GuilhermeBianeck/AnyAgent

---

## 4. `r/selfhosted`

**Title:**
> AnyAgent (MIT) – Self-hosted multi-machine MCP & agent hub: SQLite, mutual Ed25519, zero open worker ports, 2.89 MB Rust worker

**Body:**
> I built **AnyAgent** to keep all orchestration, memory, audit logs, and secret handling on hardware I own.
>
> Operational profile:
> - **Zero inbound worker ports:** Every worker (Node, Python, or the 2.89 MB Rust `anyagent-worker-lite`) dials outbound to the Hub over WebSocket with mutual Ed25519 authentication and pinned Hub fingerprints (`anyagent://join/<token>`).
> - **Single-binary or Docker:** No Postgres/Redis/cloud account required — built-in `node:sqlite` WAL storage, Ed25519 hash-chained execution receipts (`anyagent ctl receipts verify`), optional OAuth 2.1 + PKCE, WebAuthn Passkeys, OIDC SSO, and AWS Cedar-WASM policies.
> - **Embedded 4-view WCAG AA Operator Console (`:3030`):** Zero external CDNs, Dark/Light themes, ANSI-aware terminal, visual pipeline builder, quarantine diff review, and searchable audit log.
> - **Measured footprint & security (`benchmarks/`):** Rust worker `2.89 MB` idle RSS (`1.86 ms` p50 round-trip), Privacy Vault `0/23` secret leaks (`100%` rehydration), Tool-Poisoning Firewall `28/28` caught (`0/18` false positives).
> - **Read-only host diagnostics recipe:** Ships a pinned `host-diagnostics` recipe (`docker-ps`, `docker-stats`, `disk-usage` with `shell: false`, `sandbox: strict`).
>
> Repo & Docker images (`ghcr.io/guilhermebianeck/anyagent/hub:latest`): https://github.com/GuilhermeBianeck/AnyAgent
