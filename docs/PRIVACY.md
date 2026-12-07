# AnyAgent Privacy Model

## What stays on your infrastructure

All agent execution, task storage, and MCP/A2A tool traffic stays on your machines. The hub, workers, and SQLite database are entirely self-hosted. There are no analytics, telemetry, or external API calls (unless you configure an agent that makes them).

MCP traffic between clients (Claude Code, Cursor) and the hub binds to `127.0.0.1` by default (`MCP_HOST=127.0.0.1`) and travels over your local network or Tailscale/VPN when you explicitly expose it. It never touches external servers.

## What flows through Telegram (optional)

Telegram is strictly optional — omit `BOT_TOKEN` to run CLI-only. When `BOT_TOKEN` is configured, items you interact with through the bot flow through Telegram's servers:

- **Task intents & results from Telegram chats** — requests you type in Telegram and their replies
- **Interactive approval prompts** — when `approve mcp` or `approve always` is enabled, approval cards (with a bounded 500-char intent preview) are pushed to Telegram so you can approve/deny from your phone
- **Agent names and status** — which workers are online, which agents are available
- **Pairing codes** — one-time codes for worker registration (`WS_SECRET` is never printed in Telegram `/pair`)
- **Passive MCP results** — **NOT sent to Telegram by default** (`NOTIFY_MCP_TO_TELEGRAM=0`). Opt in with `NOTIFY_MCP_TO_TELEGRAM=1` only if you want MCP task completions mirrored to Telegram.

Telegram bot messages are **not end-to-end encrypted**. Telegram has access to the content of messages between you and your bot. Secret Chats (which are E2E encrypted) are not available for bots.

## Recommendations

- **Do not type secrets directly to agents.** Instead of "set the API key to sk-abc123", use environment variables or config files on the worker machine.
- **Use `purge` (CLI) or `/purge` (Telegram) to erase task history.** This deletes all rows from `tasks`, clears SQLite free pages (`PRAGMA secure_delete = ON` + `VACUUM`), and zeroes deleted data on disk.
- **For sensitive workflows, use MCP without Telegram (or keep `NOTIFY_MCP_TO_TELEGRAM=0`).** MCP traffic stays entirely local.
- **Use scoped MCP tokens without `--allow-context`.** Scoped tokens cannot read operator `context.md` or see another token's task history.
- **Set strong tokens.** Both `WS_SECRET` (worker auth) and `MCP_TOKEN` (MCP client auth) should be long random strings.
- **Air-gap defense-in-depth:** `AIRGAP=1` blocks non-loopback `http`/`https`/`net` calls inside the Node.js hub process (strictly allowing only `127.0.0.0/8`, `::1`, and `localhost`). For hard air-gap isolation (covering child processes and native modules), enforce egress blocking at the OS firewall (`pf`/`nftables`) or container network (`--network=none`) layer as well.

## Data retention

- Task intents and results are stored in SQLite (file mode `0600`, `PRAGMA secure_delete = ON`) for **30 days** by default, then auto-deleted.
- Use `purge` / `/purge` to delete and `VACUUM` all task history immediately.
- Log files (`hub.log`, `audit.log`, `network.log`) rotate with `0600` permissions and redact bearer tokens, Telegram bot tokens, and configured secrets.

## Worker security

- Workers authenticate using Ed25519 key pairs (challenge-response, no passwords transmitted).
- Private keys are stored in the worker's `.env` file with owner-only permissions (`0600`).
- Spawned agent processes run with a **strict environment allowlist** — AnyAgent secrets (`PRIVATE_KEY_HEX`, `WS_SECRET`, `PAIR_CODE`, `NODE_ID`, `MCP_TOKEN`, `BOT_TOKEN`) and host credentials (`AWS_*`, `SSH_AUTH_SOCK`, `GH_TOKEN`, `NPM_TOKEN`, etc.) are stripped by default. Opt in per agent via `envAllowlist` or globally via `WORKER_ENV_ALLOWLIST`.
- Workers enforce **worker-local `(binary, args)` authority** — even a compromised hub cannot inject arbitrary CLI flags or run undeclared binaries.
