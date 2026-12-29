# Troubleshooting

Common first-run failures, grouped by anchor so `setup.sh` / `add-worker.sh` can
link directly to a fix.

---

## nodejs-missing

**Symptom:** `Node.js not found`

**Fix:**
- **macOS (Homebrew):** `brew install node@22 && export PATH="/opt/homebrew/opt/node@22/bin:$PATH"` (add to `~/.zshrc` if `node@22` is keg-only)
- **Ubuntu/Debian:** `curl -fsSL https://deb.nodesource.com/setup_22.x | sudo bash - && sudo apt install -y nodejs`
- **Any OS via nvm:** `curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash && nvm install 22`
- **Zero-Node alternative:** install the standalone single-file binary via `packaging/sea/install.sh` or `brew install GuilhermeBianeck/tap/anyagent`.

Then re-run `./quickstart.sh` or `./setup.sh`.

## nodejs-too-old

**Symptom:** `Node.js 20 found, 22+ required.`

**Fix:** the hub needs Node **22+** (for the built-in `node:sqlite`). If you're locked to an older version, use `nvm`:
```bash
nvm install 22
nvm use 22
./setup.sh
```
Worker machines still accept Node 20+.

## native-build-deps

**Symptom:** npm install fails on `node-pty` with `gyp ERR!` and `Python not found` (worker only — the hub no longer has native deps since v1.1).

**Fix (hub):** upgrade to **Node 22+**. The hub uses the built-in `node:sqlite` module and needs no compiler. `nvm install 22` then re-run `./setup.sh`.

**Fix (worker):** node-pty ships prebuilt binaries for most platforms — if yours is missing, install build tools:
- **macOS:** `xcode-select --install` (installs Clang + python3)
- **Ubuntu/Debian:** `sudo apt install python3 build-essential`
- **Fedora/RHEL:** `sudo dnf install python3 gcc gcc-c++ make`
- **Alpine (Docker):** `apk add python3 build-base`

After installing, delete `worker/node_modules` and re-run `./add-worker.sh`.

## sdk-build-failed / hub-build-failed / worker-build-failed

**Symptom:** `npm run build` fails with TypeScript errors.

**Fix:** ensure you ran `(cd sdk && npm run build)` before the hub/worker build. The hub and worker depend on `@anyagent/sdk` as a file dependency, so the SDK must be built first.

```bash
(cd sdk && npm ci && npm run build)
(cd hub && npm ci && npm run build)
(cd worker && npm ci && npm run build)
```

## telegram-token-format

**Symptom:** `Warning: doesn't match Telegram format.`

**Fix:** Telegram tokens look like `1234567890:ABCdefGHIjklMNOpqrsTUVwxyz-0123456789`. Get a fresh one from `@BotFather` → `/newbot` or `/token`. Or skip Telegram entirely — press Enter at the prompt for CLI-only mode.

## telegram-user-id

**Symptom:** `ALLOWED_USER_ID must be a number.`

**Fix:** open Telegram → search `@userinfobot` → `/start` → copy the numeric `id`. It's ~10 digits, not a `@username`.

## pair-code-missing

**Symptom:** Worker setup fails at "Pairing code required."

**Fix:**
1. On the hub machine, type `pair` in the hub CLI (or send `/pair` in Telegram).
2. You'll see a code like `A1B2C3D4E5F6…`.
3. Paste it into `add-worker.sh` within 10 minutes (codes expire).

Need a new code? Just type `pair` again.

## verify-failed

**Symptom:** `./setup.sh --verify` reports hub didn't bind.

**Fix:** look at `/tmp/anyagent-verify.log` (hub) or `/tmp/anyagent-worker-verify.log` (worker). Common causes:
- **Port already in use:** another process on 8080 or 3000. `lsof -iTCP:8080`.
- **.env unreadable:** `chmod 600 hub/.env`.
- **Bad JSON in `WORKER_AGENTS`:** the worker will log `Failed to parse agents`.

## port-in-use

**Symptom:** `EADDRINUSE: address already in use :::8080`

**Fix:**
- Find the offender: `lsof -nP -iTCP:8080 -sTCP:LISTEN`
- Kill or change the port: set `WS_PORT=8090` in `hub/.env` and update every worker's `HUB_URL` to match.

## firewall-blocking

**Symptom:** Worker connects from localhost but not from another machine; times out with `ETIMEDOUT`.

**Fix:**
- **Linux (ufw):** `sudo ufw allow 8080/tcp` (workers) and `sudo ufw allow 3000/tcp` (MCP clients)
- **Linux (firewalld):** `sudo firewall-cmd --permanent --add-port=8080/tcp --add-port=3000/tcp && sudo firewall-cmd --reload`
- **macOS:** System Settings → Network → Firewall → Options → "Allow incoming connections" for `node`
- **Cloud VPS:** also open the ports in your cloud provider's security-group / VPC firewall

## worker-not-authenticated

**Symptom:** Worker log shows `Auth failed: Invalid signature` or `Unknown or revoked node`.

**Fix:**
- The hub doesn't know this worker. Clear the worker's credentials and re-pair:
  ```bash
  cd worker
  sed -i '' '/^NODE_ID=/d;/^PRIVATE_KEY_HEX=/d' .env   # BSD sed (macOS)
  # or: sed -i '/^NODE_ID=/d;/^PRIVATE_KEY_HEX=/d' .env  (GNU)
  # then generate a fresh pair code on the hub and add PAIR_CODE=... back to .env
  ```
- Or on the hub: `revoke <node_id>` and have the worker re-pair from scratch.

## binary-not-on-path

**Symptom:** Worker spawns reject with `Spawn rejected: binary "claude" not in allowlist` or `claude: command not found`.

**Fix:**
- Install the CLI on the **worker** machine (not the hub!) and make sure it's on the worker service's PATH.
- For systemd, either set `PATH=/usr/local/bin:...` in `worker/.env` or install the binary into `/usr/bin`.
- On macOS (launchd), the plist sets `PATH` explicitly because launchd's default is minimal. The installer seeds it with `/Users/<you>/.local/bin`, `/opt/homebrew/bin`, and `/usr/local/bin`; if your CLI lives elsewhere, edit `~/Library/LaunchAgents/com.anyagent.worker.plist` and `launchctl unload && load` it.
- Run `cd worker && npm run doctor` to see exactly which binaries resolve.

## posix-spawnp-failed

**Symptom:** MCP calls return `Task failed: posix_spawnp failed.` for *every* agent, regardless of which CLI. Worker logs show `new UnixTerminal (.../node-pty/lib/unixTerminal.js:92)`.

**Root cause:** `node-pty`'s prebuilt `spawn-helper` binary lost its execute bit during npm extraction. Without it, every `pty.spawn()` call fails at the syscall level — before PATH lookup even happens.

**Fix:**
```bash
find worker/node_modules/node-pty/prebuilds -type f -name 'spawn-helper' -exec chmod +x {} \;
launchctl unload ~/Library/LaunchAgents/com.anyagent.worker.plist
launchctl load ~/Library/LaunchAgents/com.anyagent.worker.plist
```

`add-worker.sh` and `quickstart.sh` apply the `chmod +x` automatically after `npm ci` — this manual fix is only needed if you installed `node-pty` by other means or a package manager stripped permissions later.

## cli-not-authenticated

**Symptom:** Worker spawns the `claude` binary, but Claude itself says "please run `claude /login`".

**Fix:** AnyAgent doesn't handle model API keys — each CLI authenticates itself. SSH into the worker machine and run the CLI's login flow once:
```bash
claude /login          # Claude CLI
ollama serve           # Ollama daemon, if the binary is `ollama run …`
```

Credentials live in the CLI's own config dir and persist between spawns.

## hub-restarts-task-running

**Symptom:** Tasks show `status=failed, error="Hub restarted"` after a hub restart.

**Fix:** this is expected. Running tasks can't survive a hub restart because the PTY on the worker has already been killed. Queued tasks ARE preserved and re-dispatched on worker reconnect.

## agents-same-name

**Symptom:** Two (or more) workers each declared an agent named `claude` (or `codex`, or any other). In `/agents`, `anyagent_list_agents`, or the CLI, they used to show up as one entry — the second registration silently overwrote the first and routing was undefined.

**Fix:** v2.1+ groups every listing by the worker's **alias** (derived from its `WORKER_NAME`, e.g. `Spot.local` → `spot`). Each machine shows its agents under its own header, and MCP exposes two tool forms per agent:

```
anyagent_claude           # short form — hub picks the oldest online pairing
anyagent_claude_spot      # explicit — targets that machine's claude
anyagent_claude_beacon    # explicit — the other machine's claude
```

Use the explicit form when you need to address a specific machine. The short form is deterministic within a given fleet state (online agents first, then oldest pairing wins), and every multi-candidate resolution is logged at `[router]` so you can see which node it picked.

`/call claude@spot` and `/call claude@beacon` work the same way in Telegram and the hub CLI. The pinned status message shows a per-machine agent count so you know, at a glance, what each node is carrying.

## mcp-tool-not-found

**Symptom:** After wiring the MCP server in `~/.claude.json` and reopening Claude Code, `anyagent_list_agents` (or any `anyagent_*` tool) isn't callable. The CLI says "No tool named anyagent_codex is available" or similar.

**Root cause:** Claude Code requires a `"type": "http"` field for HTTP MCP servers. If the entry has `url` and `headers` but no `type`, the CLI treats it as stdio, fails to parse, and silently omits it from the tool list.

**Fix, three options:**

1. **Easiest — use `claude mcp add`** (canonical path, handles the field shape for you):
   ```bash
   claude mcp add --scope user --transport http anyagent http://HUB_HOST:3000 \
     --header "Authorization: Bearer MCP_TOKEN"
   claude mcp list     # should print "anyagent: ... ✓ Connected"
   ```

2. **Re-run the updated `wire-mcp.js`** — in AnyAgent builds dated 2026-04-23 or later, `node hub/dist/tools/wire-mcp.js --url ... --token ...` writes the correct shape including `type`.

3. **Manual edit** of `~/.claude.json`, adding the missing field:
   ```json
   "mcpServers": {
     "anyagent": {
       "type": "http",
       "url": "http://HUB_HOST:3000",
       "headers": { "Authorization": "Bearer MCP_TOKEN" }
     }
   }
   ```

**Then fully quit Claude Code** (`⌘Q` on macOS — closing the window is not enough) and reopen. MCP tool manifests are loaded at session start and not hot-reloaded when the config file changes.

## mcp-401

**Symptom:** MCP client (Claude Code, Cursor) returns `Unauthorized`.

**Fix:**
- Verify the MCP token: `curl http://HUB:3000/health` should return 200 without auth. Then `curl -H "Authorization: Bearer $(grep MCP_TOKEN hub/.env | cut -d= -f2)" http://HUB:3000` should not 401.
- Make sure your `.mcp.json` header is `Authorization: Bearer <token>`, not just the token.

## worker-flapping

**Symptom:** `events.log` shows repeated `worker.online`/`worker.offline` pairs.

**Fix:** something on the worker side is restarting it in a loop. Check:
1. `journalctl -u anyagent-worker --no-pager -n 100` — look for crashes
2. Worker's heartbeat is failing — usually a NAT/firewall dropping idle WebSocket. Try `HEARTBEAT_INTERVAL_MS=15000` on the hub.
3. `WS_SECRET` mismatch — worker hits auth, gets 4401, gives up (no retry). Check both .env files.
