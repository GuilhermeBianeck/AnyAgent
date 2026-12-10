import { initLogger } from './logger.js';
import { initNetlog } from './netlog.js';
import 'dotenv/config';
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
import { initStorageAdapter, getStorageAdapter } from './storage-adapter.js';
import { startCronScheduler, stopCronScheduler } from './cron.js';
import { failStaleTasks, clearAllSessions, cleanOldTasks, expireStaleApprovals } from './db.js';
import { escapeHtml } from './format.js';
import { emit as emitEvent } from './events.js';
import { processNextQueued } from './manager.js';
import { getBuildInfo } from './build-info.js';

const BOT_TOKEN = process.env.BOT_TOKEN;
const ALLOWED_USER_ID = process.env.ALLOWED_USER_ID;
const WS_PORT = parseInt(process.env.WS_PORT ?? '8080', 10);
const WS_SECRET = process.env.WS_SECRET;
const MCP_PORT = parseInt(process.env.MCP_PORT ?? '3000', 10);
const MCP_TOKEN = process.env.MCP_TOKEN;
const UI_ENABLED = process.env.UI_ENABLED !== '0';
const UI_PORT = parseInt(process.env.UI_PORT ?? '3030', 10);
const UI_HOST = process.env.UI_HOST?.trim() || '127.0.0.1';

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

// Phase 5: Opt-in OTel telemetry, Cedar policy-as-code, and StorageAdapter (SQLite default / Postgres HA)
startTelemetry();
initCedarFromEnv();
startCronScheduler();
initStorageAdapter().catch((err) => {
  console.error('[storage] Failed to initialize storage adapter:', err instanceof Error ? err.message : String(err));
});

// Operator Console (Phase 4 — loopback-default :3030, installable PWA cockpit)
let consoleHandle: ConsoleServerHandle | null = null;
const useTls = Boolean(process.env.TLS_CERT_FILE && process.env.TLS_KEY_FILE);
const consoleBaseUrl = `${useTls ? 'https' : 'http'}://${UI_HOST === '0.0.0.0' ? '127.0.0.1' : UI_HOST}:${UI_PORT}`;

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
    adminToken: MCP_TOKEN,
    wsPort: WS_PORT,
    wsSecret: WS_SECRET,
    mcpPort: MCP_PORT,
  })
    .then((handle) => {
      consoleHandle = handle;
    })
    .catch((err) => {
      console.error('[hub] Failed to start Operator Console:', err instanceof Error ? err.message : String(err));
    });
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
      getStorageAdapter().close(),
    ]).finally(() => {
      stopCronScheduler();
      stopTelemetry();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 500).unref();
  });
}

// WebSocket gateway (always starts)
const bot = BOT_TOKEN ? createBot(BOT_TOKEN, allowedUserId, { wsPort: WS_PORT, wsSecret: WS_SECRET, mcpPort: MCP_PORT, mcpToken: MCP_TOKEN }) : null;
createGateway(WS_PORT, bot, allowedUserId, WS_SECRET);

// Re-offer any queued tasks whenever a worker comes online. This covers:
//   - Hub was restarted and the worker reconnects with queued rows waiting
//   - Worker briefly dropped, reconnected within the grace window
// Loop until empty so a chain of queued tasks doesn't stall at 1-per-reconnect.
onWorkerOnline((nodeId) => {
  // processNextQueued spawns the next queued task and returns 'started' or 'empty'.
  // If the worker becomes busy immediately after spawning one, that's fine —
  // the next one will fire on the next 'session end' event.
  const result = processNextQueued(nodeId);
  if (result.outcome === 'started') {
    console.log(`[hub] Worker ${nodeId} came back — dispatched queued task ${result.taskId}`);
  }
});

// Single canonical queue dispatcher (prevents duplicate spawns when both
// CLI and Telegram are active — fixes 01 §4.1 double-dispatch bug).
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
if (MCP_TOKEN || hasScopedTokens()) {
  createMcpServer(MCP_PORT, MCP_TOKEN);

  if (bot) {
    // Always deliver interactive Approve/Deny cards when an MCP or A2A task
    // enters pending_approval (V5).
    onApprovalPending((task) => {
      sendApprovalPrompt(bot, allowedUserId, task).catch(() => {});
    });

    // Respect PRIVACY.md:25 ("MCP traffic stays entirely local — no Telegram
    // involvement") unless the operator explicitly opts in with NOTIFY_MCP_TO_TELEGRAM=1 (SEC-16).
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

  console.log(`[hub] MCP server on port ${MCP_PORT}${MCP_TOKEN ? '' : ' (scoped tokens only; MCP_TOKEN unset)'}`);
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
// Headless daemons (systemd/launchd/Docker) are controlled cleanly via `anyagent ctl` over admin.sock.
if (process.stdin.isTTY && process.env.ANYAGENT_HEADLESS !== '1') {
  startCli();
} else {
  console.log('[hub] Headless mode (no TTY) — control via `anyagent ctl` over admin.sock');
}

// Daily cleanup
setInterval(() => cleanOldTasks(30), 24 * 60 * 60 * 1000);

console.log(`[hub] WebSocket gateway on port ${WS_PORT}`);
console.log('[hub] Ready. Type "help" for CLI commands.');
