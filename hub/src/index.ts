// Friendly Node.js >= 22.5 check before initializing built-in `node:sqlite` runtime services.
const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(n => parseInt(n, 10));
if (nodeMajor < 22 || (nodeMajor === 22 && nodeMinor < 5)) {
  console.error(
    `[hub] AnyAgent Hub requires Node.js >= 22.5.0 (for built-in node:sqlite). Detected Node.js ${process.versions.node}.\n` +
    `      Upgrade Node.js (e.g. \`nvm install 22 && nvm use 22\`) and restart.`,
  );
  process.exit(1);
}

import { randomBytes } from 'crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import dotenv from 'dotenv';
import { hubRoot } from './paths.js';
import { initLogger } from './logger.js';
import { initNetlog } from './netlog.js';

// Load `$ANYAGENT_HUB_DIR/.env` (or `hub/.env` under `npm start`) as the single canonical Hub `.env`.
const hubEnvPath = join(hubRoot(), '.env');
if (existsSync(hubEnvPath)) {
  dotenv.config({ path: hubEnvPath });
}

// Order matters: dotenv loads .env, then logger + netlog read env flags.
initLogger();
initNetlog();

import { createBot, sendApprovalPrompt } from './bot.js';
import { createGateway, onWorkerOnline, onSessionEnd } from './gateway.js';
import { createMcpServer, onMcpTask, onApprovalPending } from './mcp.js';
import { hasScopedTokens, flushTokenTouches } from './tokens.js';
import { startCli } from './cli.js';
import { startAdminSocket, type AdminSocketHandle } from './admin-socket.js';
import { startConsoleServer, type ConsoleServerHandle } from './console.js';
import { startChatPlugins } from './plugins/index.js';
import { initCedarFromEnv } from './cedar.js';
import { startTelemetry, stopTelemetry } from './otel.js';
import { startCronScheduler, stopCronScheduler } from './cron.js';
import { failStaleTasks, clearAllSessions, cleanOldTasks, expireStaleApprovals } from './db.js';
import { escapeHtml } from './format.js';
import { emit as emitEvent } from './events.js';
import { processNextQueued } from './manager.js';
import { getBuildInfo } from './build-info.js';

/**
 * Append or fill `MCP_TOKEN=<token>` in `$ANYAGENT_HUB_DIR/.env` (`0o600`)
 * safely without clobbering any existing operator keys.
 */
function persistBootstrapMcpToken(envPath: string, token: string): void {
  mkdirSync(hubRoot(), { recursive: true, mode: 0o700 });
  let content = existsSync(envPath) ? readFileSync(envPath, 'utf-8') : '';
  if (/^[ \t]*MCP_TOKEN[ \t]*=[ \t]*$/m.test(content)) {
    content = content.replace(/^[ \t]*MCP_TOKEN[ \t]*=[ \t]*$/m, `MCP_TOKEN=${token}`);
  } else if (!/^[ \t]*MCP_TOKEN[ \t]*=/m.test(content)) {
    const sep = content.length === 0 || content.endsWith('\n') ? '' : '\n';
    content = `${content}${sep}MCP_TOKEN=${token}\n`;
  }
  writeFileSync(envPath, content, { mode: 0o600 });
  try { chmodSync(envPath, 0o600); } catch { /* best effort on non-POSIX */ }
}

const BOT_TOKEN = process.env.BOT_TOKEN;
const ALLOWED_USER_ID = process.env.ALLOWED_USER_ID;
const WS_PORT = parseInt(process.env.WS_PORT ?? '8080', 10);
const WS_SECRET = process.env.WS_SECRET;
const MCP_PORT = parseInt(process.env.MCP_PORT ?? '3000', 10);
const MCP_HOST = process.env.MCP_HOST?.trim() || '127.0.0.1';
const UI_ENABLED = process.env.UI_ENABLED !== '0';
const UI_PORT = parseInt(process.env.UI_PORT ?? '3030', 10);
const UI_HOST = process.env.UI_HOST?.trim() || '127.0.0.1';

// Zero-lockout bootstrap: if MCP_TOKEN is unset and no scoped tokens exist,
// mint a cryptographic `aa_admin_<base64url>` token, persist to `$ANYAGENT_HUB_DIR/.env`
// (0600), and wire it to both MCP and Operator Console so first-run works immediately!
let adminToken = process.env.MCP_TOKEN?.trim() || undefined;
let bootstrappedToken = false;
if (!adminToken && !hasScopedTokens()) {
  adminToken = `aa_admin_${randomBytes(24).toString('base64url')}`;
  process.env.MCP_TOKEN = adminToken;
  bootstrappedToken = true;
  try {
    persistBootstrapMcpToken(hubEnvPath, adminToken);
  } catch (err) {
    console.warn('[hub] Could not persist bootstrap MCP_TOKEN to .env:', err instanceof Error ? err.message : String(err));
  }
}

if (BOT_TOKEN && !ALLOWED_USER_ID) throw new Error('ALLOWED_USER_ID env var required when BOT_TOKEN is set');
const allowedUserId = parseInt(ALLOWED_USER_ID ?? '0', 10);

// Startup cleanup. NOTE: failStaleTasks only marks 'running'/'routed'/'pending_approval'
// as failed — queued tasks are intentionally preserved so they can be re-offered to
// workers when they reconnect (see onWorkerOnline below).
const stale = failStaleTasks();
if (stale > 0) console.log(`[hub] Marked ${stale} stale task(s) as failed (hub restart)`);
clearAllSessions();
cleanOldTasks(30);

const buildInfo = getBuildInfo();
console.log(`[hub] AnyAgent v${buildInfo.version} on ${buildInfo.node}`);
emitEvent('hub.started', { detail: `v${buildInfo.version}` });

// Opt-in OTel telemetry, Cedar policy-as-code, and cron scheduler
startTelemetry();
initCedarFromEnv();
startCronScheduler();

// Operator Console (Phase 4 — loopback-default :3030, installable PWA cockpit)
let consoleHandle: ConsoleServerHandle | null = null;
const useTls = Boolean(process.env.TLS_CERT_FILE && process.env.TLS_KEY_FILE);
const scheme = useTls ? 'https' : 'http';
const consoleBaseUrl = `${scheme}://${UI_HOST === '0.0.0.0' ? '127.0.0.1' : UI_HOST}:${UI_PORT}`;
const mcpDisplayHost = MCP_HOST === '0.0.0.0' ? '127.0.0.1' : MCP_HOST;
const mcpEndpointUrl = `${scheme}://${mcpDisplayHost}:${MCP_PORT}/mcp`;

// Headless Unix Admin Socket (`$ANYAGENT_HUB_DIR/run/admin.sock`, mode 0600) — V1/V2/V14
let adminHandle: AdminSocketHandle | null = null;
startAdminSocket({ wsPort: WS_PORT, wsSecret: WS_SECRET, useTls, consoleUrl: process.env.UI_PUBLIC_URL?.trim() || consoleBaseUrl })
  .then((handle) => {
    adminHandle = handle;
    console.log(`[hub] Admin socket listening on ${handle.socketPath}`);
  })
  .catch((err) => {
    console.error('[hub] Failed to start admin socket:', err instanceof Error ? err.message : String(err));
  });

if (UI_ENABLED) {
  startConsoleServer({
    port: UI_PORT,
    host: UI_HOST,
    adminToken,
    wsPort: WS_PORT,
    wsSecret: WS_SECRET,
    mcpPort: MCP_PORT,
  })
    .then((handle) => {
      consoleHandle = handle;
      const magic = handle.createMagicLink();
      console.log(
        `\n┌──────────────────────────────────────────────────────────────\n` +
        `│ AnyAgent Hub Ready (v${buildInfo.version})\n` +
        `│ MCP Endpoint : ${mcpEndpointUrl}\n` +
        `│ Console URL  : ${handle.url}\n` +
        `│ Magic Login  : ${magic.url}\n` +
        (bootstrappedToken ? `│ Admin Token  : saved to ${hubEnvPath} (mode 0600)\n` : '') +
        `└──────────────────────────────────────────────────────────────`,
      );
    })
    .catch((err) => {
      console.error('[hub] Failed to start Operator Console:', err instanceof Error ? err.message : String(err));
    });
} else if (bootstrappedToken) {
  console.log(`[hub] Auto-generated MCP_TOKEN saved to ${hubEnvPath} (mode 0600) — MCP endpoint: ${mcpEndpointUrl}`);
}

// Modular Chat Plugins (Discord, Slack) subscribed to EventBus (P1.3)
const chatPluginsPromise = startChatPlugins();

// Graceful shutdown — flush debounced token writes, stop chat plugins, unlink admin.sock
let shuttingDown = false;
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[hub] Received ${sig}, shutting down...`);
    flushTokenTouches();
    emitEvent('hub.stopped', { detail: sig });
    void Promise.allSettled([
      chatPluginsPromise.then(p => p.stopAll()),
      consoleHandle?.close(),
      adminHandle?.close(),
    ]).finally(() => {
      stopCronScheduler();
      stopTelemetry();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 500).unref();
  });
}

// WebSocket gateway (always starts)
const bot = BOT_TOKEN ? createBot(BOT_TOKEN, allowedUserId, { wsPort: WS_PORT, wsSecret: WS_SECRET, mcpPort: MCP_PORT, mcpToken: adminToken }) : null;
createGateway(WS_PORT, bot, allowedUserId, WS_SECRET);

// Re-offer any queued tasks whenever a worker comes online.
onWorkerOnline((nodeId) => {
  const result = processNextQueued(nodeId);
  if (result.outcome === 'started') {
    console.log(`[hub] Worker ${nodeId} came back — dispatched queued task ${result.taskId}`);
  }
});

// Single canonical queue dispatcher (prevents duplicate spawns when both CLI and Telegram are active).
onSessionEnd((nodeId) => {
  const qr = processNextQueued(nodeId);
  if (qr.outcome === 'started') {
    console.log(`[hub] Queued task started: ${qr.agentName} (${qr.taskId})`);
    if (bot && qr.chatId && qr.chatId > 0) {
      bot.api.sendMessage(
        qr.chatId,
        `▶️ Queued task started on <code>${escapeHtml(qr.agentName ?? '')}</code>.`,
        { parse_mode: 'HTML' },
      ).catch(() => {});
    }
  }
});

// Periodically expire persisted pending_approval rows (V5).
setInterval(() => { expireStaleApprovals(); }, 30_000).unref();

// MCP server — enabled by MCP_TOKEN (admin) and/or scoped tokens from `token create`
if (adminToken || hasScopedTokens()) {
  createMcpServer(MCP_PORT, adminToken);

  if (bot) {
    onApprovalPending((task) => {
      sendApprovalPrompt(bot, allowedUserId, task).catch(() => {});
    });

    if (process.env.NOTIFY_MCP_TO_TELEGRAM === '1') {
      onMcpTask((task) => {
        if (task.status === 'pending_approval') return;
        bot.api.sendMessage(
          allowedUserId,
          `MCP: <i>${escapeHtml(task.intent.length > 80 ? task.intent.slice(0, 80) + '...' : task.intent)}</i> → <code>${escapeHtml(task.agent_name ?? 'unknown')}</code>`,
          { parse_mode: 'HTML' }
        ).catch(() => {});
      });
    }
  }

  console.log(`[hub] MCP server on port ${MCP_PORT}${adminToken ? '' : ' (scoped tokens only; MCP_TOKEN unset)'}`);
} else {
  console.log('[hub] MCP server disabled (set MCP_TOKEN, or run "token create <label>" and restart)');
}

// Telegram bot (optional — only if BOT_TOKEN set)
if (bot) {
  bot.start();
  console.log('[hub] Telegram bot started');
} else {
  console.log('[hub] Telegram bot disabled (set BOT_TOKEN to enable)');
}

// Interactive stdin CLI only when attached to a real TTY (V1/V2/V14).
if (process.stdin.isTTY && process.env.ANYAGENT_HEADLESS !== '1') {
  startCli();
} else {
  console.log('[hub] Headless mode (no TTY) — control via `anyagent ctl` over admin.sock');
}

// Daily cleanup
setInterval(() => cleanOldTasks(30), 24 * 60 * 60 * 1000).unref();

console.log(`[hub] WebSocket gateway on port ${WS_PORT}`);
console.log('[hub] Ready. Type "help" for CLI commands.');
