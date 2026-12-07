import { Bot, Context } from 'grammy';
import {
  createTaskId, findAgentByCapability, startAgentForTask,
  handleApprovalDecision, generatePairCode,
  approveWorkerPairing, rejectWorkerPairing, revokeWorker,
  getWorkerList, getAgentList, getAllRecentTasks, getTask,
  getActiveSessionByChatId, clearActiveSession, stopActiveSession, sendTtyInput,
  setDefaultAgent, getDefaultAgent, clearDefaultAgent,
  getApprovalMode, setApprovalMode, purgeAllTasks,
  getActiveSession, resolveTaskAgent,
  listPendingReviews, approvePendingAgent, rejectPendingAgent, type PendingReview,
  cancelTask,
} from './manager.js';
import { onEvent } from './events.js';
import {
  getAgentByName, getAgentByNameAndAlias, getNodeById, nodeDisplayAlias,
  insertTask, updateTaskStatus, getRunningTasksByNodeId,
  getAllNodes, getAllAgents, setAgentTrusted,
} from './db.js';
import {
  isNodeOnline,
  approvePair,
  rejectPair,
  onTtyOutput,
  onStructuredOutput,
  onSessionEnd,
  onPairingRequest,
} from './gateway.js';
import { escapeHtml } from './format.js';
import { cleanTerminalOutput } from './output.js';
import { getContext, setContext, appendContext, clearContext } from './context.js';
import type { OutputParams, TaskRow, TaskStatus } from './types.js';

function guardUser(ctx: Context, allowedUserId: number): boolean {
  if (ctx.from?.id !== allowedUserId) {
    ctx.reply('⛔ Unauthorized').catch(() => {});
    return false;
  }
  return true;
}

function splitMessage(text: string, maxLen: number): string[] {
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += maxLen) {
    chunks.push(text.slice(i, i + maxLen));
  }
  return chunks.length > 0 ? chunks : [''];
}

async function sendHtml(ctx: Context, html: string, extra: Record<string, unknown> = {}): Promise<void> {
  try {
    await ctx.reply(html, { parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...extra });
  } catch {
    let plain = html;
    let prev: string;
    do {
      prev = plain;
      plain = plain.replace(/<[^>]*>/g, '');
    } while (plain !== prev);
    await ctx.reply(plain);
  }
}

async function sendHtmlDirect(bot: Bot, chatId: number, html: string, extra: Record<string, unknown> = {}): Promise<number | undefined> {
  try {
    const msg = await bot.api.sendMessage(chatId, html, { parse_mode: 'HTML', ...extra });
    return msg.message_id;
  } catch {
    return undefined;
  }
}

export async function sendApprovalPrompt(bot: Bot, chatId: number, task: TaskRow): Promise<void> {
  const node = task.node_id ? getNodeById(task.node_id) : undefined;
  const alias = node ? nodeDisplayAlias(node) : (task.node_id?.slice(0, 12) ?? 'unknown');
  const target = task.agent_name ? `${task.agent_name}@${alias}` : alias;
  const intentPreview = task.intent.length > 500 ? task.intent.slice(0, 500) + '...' : task.intent;
  await sendHtmlDirect(
    bot,
    chatId,
    `📋 <b>Task approval required</b> (${escapeHtml(task.source)})\n<b>Target:</b> <code>${escapeHtml(target)}</code>\n<b>Task:</b> <code>${escapeHtml(task.task_id)}</code>\n\n<i>${escapeHtml(intentPreview)}</i>`,
    {
      reply_markup: {
        inline_keyboard: [
          [
            { text: '✅ Approve', callback_data: `taskapprove:${task.task_id}` },
            { text: '❌ Deny', callback_data: `taskdeny:${task.task_id}` },
          ],
          [{ text: '🔓 Always Allow Agent', callback_data: `tasktrust:${task.task_id}` }],
        ],
      },
    },
  );
}

// --- Helper to render TaskStartResult from manager to Telegram ---
async function renderTaskStart(bot: Bot, chatId: number, result: ReturnType<typeof startAgentForTask>, taskId: string): Promise<void> {
  // Show "agent@alias" so the operator sees which machine their task landed
  // on — especially relevant when the short form resolved through the picker.
  const target = result.nodeAlias ? `${result.agentName}@${result.nodeAlias}` : result.agentName;
  switch (result.outcome) {
    case 'started':
      await sendHtmlDirect(bot, chatId, `✅ <code>${escapeHtml(target)}</code> started. Send messages to interact. /stop to end.`);
      break;
    case 'queued':
      await sendHtmlDirect(bot, chatId, `⏳ <code>${escapeHtml(target)}</code> is busy. Queued (position #${result.queuePosition}).`, {
        reply_markup: { inline_keyboard: [[{ text: '❌ Cancel', callback_data: `cancel:${taskId}` }]] },
      });
      break;
    case 'pending_approval': {
      const task = getTask(taskId);
      if (task) await sendApprovalPrompt(bot, chatId, task);
      break;
    }
    case 'offline':
      await sendHtmlDirect(bot, chatId, `❌ Agent <code>${escapeHtml(target)}</code> — worker is offline.`);
      break;
    case 'queue_full':
      await sendHtmlDirect(bot, chatId, `❌ Agent <code>${escapeHtml(target)}</code> — queue is full.`);
      break;
    case 'failed':
      await sendHtmlDirect(bot, chatId, `❌ Failed to start <code>${escapeHtml(target)}</code>.`, {
        reply_markup: { inline_keyboard: [[{ text: '🔄 Retry', callback_data: `retry:${taskId}` }]] },
      });
      break;
  }
}

// --- Status emoji helper ---
function statusEmoji(status: TaskStatus): string {
  switch (status) {
    case 'submitted': return '📝';
    case 'queued': return '⏳';
    case 'routed': return '🔀';
    case 'running': return '🔄';
    case 'complete': return '✅';
    case 'failed': return '❌';
    case 'timeout': return '⏰';
    case 'cancelled': return '🚫';
    case 'pending_approval': return '🛂';
    default: return '❓';
  }
}

function formatTaskDetail(t: import('./types.js').TaskRow): string {
  const emoji = statusEmoji(t.status as TaskStatus);
  let text = `${emoji} <b>Task Detail</b>\n\n`;
  text += `<b>ID:</b> <code>${escapeHtml(t.task_id)}</code>\n`;
  text += `<b>Status:</b> ${t.status}\n`;
  text += `<b>Source:</b> ${t.source}\n`;
  if (t.agent_name) text += `<b>Agent:</b> ${escapeHtml(t.agent_name)}\n`;
  if (t.node_id) text += `<b>Node:</b> <code>${escapeHtml(t.node_id)}</code>\n`;
  if (t.routing_method) text += `<b>Routing:</b> ${t.routing_method}\n`;
  if (t.retry_count > 0) text += `<b>Retries:</b> ${t.retry_count}\n`;
  text += `<b>Created:</b> ${escapeHtml(t.created_at)}\n`;
  text += `<b>Updated:</b> ${escapeHtml(t.updated_at)}\n`;
  text += `\n<b>Intent:</b>\n${escapeHtml(t.intent)}\n`;
  if (t.result_summary) {
    text += `\n<b>Result:</b>\n${escapeHtml(t.result_summary)}\n`;
  }
  if (t.error) {
    text += `\n<b>Error:</b>\n❌ ${escapeHtml(t.error)}\n`;
  }
  return text;
}

export interface BotConfig {
  wsPort: number;
  wsSecret?: string;
  mcpPort: number;
  mcpToken?: string;
}

export function createBot(token: string, allowedUserId: number, config?: BotConfig): Bot {
  const bot = new Bot(token);
  // Prevent unhandled grammY middleware exceptions from crashing or leaking tokens (V11).
  bot.catch((err) => {
    console.error('[bot] Middleware error:', err.error instanceof Error ? err.error.message : String(err.error));
  });

  // --- TTY output buffering (rolling append so prior output is never wiped, UX-09) ---
  interface OutputBuffer {
    pending: string;
    rendered: string;
    messageId?: number;
  }
  const outputBuffers = new Map<number, OutputBuffer>();
  let flushTimer: ReturnType<typeof setInterval> | null = null;

  function startFlushing(): void {
    if (flushTimer) return;
    flushTimer = setInterval(async () => {
      for (const [chatId, buf] of outputBuffers) {
        if (!buf.pending) continue;
        const delta = buf.pending;
        buf.pending = '';
        const combined = cleanTerminalOutput(buf.rendered + delta, 16_000);
        if (!combined) continue;

        const escaped = escapeHtml(combined);
        if (buf.messageId && escaped.length <= 3900) {
          buf.rendered = combined;
          try {
            await bot.api.editMessageText(chatId, buf.messageId, `<pre>${escaped}</pre>`, { parse_mode: 'HTML' });
            continue;
          } catch (err) {
            if (String(err).includes('message is not modified')) continue;
            buf.messageId = undefined;
          }
        }

        // Overflow or first chunk: send new message(s) and keep tail in rendered window.
        const chunks = splitMessage(escaped, 3900);
        for (const chunk of chunks) {
          try {
            const sent = await bot.api.sendMessage(chatId, `<pre>${chunk}</pre>`, { parse_mode: 'HTML' });
            buf.messageId = sent.message_id;
          } catch (err) {
            console.error('[bot] Failed to send TTY output:', err);
          }
        }
        buf.rendered = combined.length > 3500 ? combined.slice(-3500) : combined;
      }
    }, 1000);
    flushTimer.unref();
  }

  function appendOutput(chatId: number, data: string): void {
    if (chatId <= 0) return;
    const buf = outputBuffers.get(chatId);
    if (buf) {
      buf.pending += data;
    } else {
      outputBuffers.set(chatId, { pending: data, rendered: '' });
    }
    startFlushing();
    bot.api.sendChatAction(chatId, 'typing').catch(() => {});
  }

  // Legacy TTY output callback — suppressed for tasks using structured output
  onTtyOutput((nodeId, data) => {
    const session = getActiveSession(nodeId);
    if (!session) return;
    // Fix 4: check if this node's running task is using structured output
    const running = getRunningTasksByNodeId(nodeId);
    const isStructured = running.some(t => structuredTasks.has(t.task_id));
    if (isStructured) return; // suppress TTY — structured output is handling rendering
    appendOutput(session.chatId, data.toString('utf-8'));
  });

  // --- Structured output rendering (P0-4 Telegram side) ---
  const structuredMessageIds = new Map<string, number>(); // taskId → messageId for progress edits
  const structuredTasks = new Set<string>(); // taskIds using structured output (suppress TTY for these)

  onStructuredOutput((nodeId, params: OutputParams) => {
    const session = getActiveSession(nodeId);
    const chatId = session?.chatId;
    if (!chatId) return;

    const { taskId, type, payload } = params;

    // Fix 4: mark this task as using structured output
    structuredTasks.add(taskId);

    switch (type) {
      case 'status': {
        const p = payload as { text?: string };
        bot.api.sendMessage(chatId, `<i>${escapeHtml(p.text ?? '')}</i>`, { parse_mode: 'HTML' }).catch(() => {});
        break;
      }
      case 'progress': {
        const p = payload as { current?: number; total?: number; label?: string };
        const pct = p.total ? Math.round(((p.current ?? 0) / p.total) * 100) : 0;
        const label = p.label ? ` — ${escapeHtml(p.label)}` : '';
        const text = `🔄 ${p.current ?? 0}/${p.total ?? '?'} (${pct}%)${label}`;
        const existingMsgId = structuredMessageIds.get(taskId);
        if (existingMsgId) {
          bot.api.editMessageText(chatId, existingMsgId, text, { parse_mode: 'HTML' }).catch(() => {});
        } else {
          bot.api.sendMessage(chatId, text, { parse_mode: 'HTML' }).then(msg => {
            structuredMessageIds.set(taskId, msg.message_id);
          }).catch(() => {});
        }
        break;
      }
      case 'result': {
        const p = payload as { text?: string };
        structuredMessageIds.delete(taskId);
        structuredTasks.delete(taskId);
        const resultText = p.text ?? '';
        const chunks = splitMessage(escapeHtml(resultText), 3900);
        for (const chunk of chunks) {
          bot.api.sendMessage(chatId, chunk, { parse_mode: 'HTML' }).catch(() => {});
        }
        // Session clearing + queue processing now handled by gateway via onSessionEnd
        break;
      }
      case 'error': {
        const p = payload as { message?: string };
        structuredMessageIds.delete(taskId);
        structuredTasks.delete(taskId);
        bot.api.sendMessage(chatId, `❌ ${escapeHtml(p.message ?? 'Unknown error')}`, {
          parse_mode: 'HTML',
          reply_markup: { inline_keyboard: [[{ text: '🔄 Retry', callback_data: `retry:${taskId}` }]] },
        }).catch(() => {});
        // Session clearing + queue processing now handled by gateway via onSessionEnd
        break;
      }
    }
  });

  // --- Session end → refresh pinned status (queue dispatch is owned by index.ts) ---
  onSessionEnd(() => {
    updatePinnedStatus();
  });

  // --- Pinned status message (P0-8) ---
  let pinnedChatId: number | null = null;
  let pinnedMessageId: number | null = null;

  async function updatePinnedStatus(): Promise<void> {
    if (!pinnedChatId || !pinnedMessageId) return;
    const workers = getWorkerList();      // includes alias
    const agents = getAgentList();        // includes nodeAlias
    const onlineWorkers = workers.filter(w => w.online);
    const defaultAgent = getDefaultAgent(pinnedChatId);
    const session = getActiveSessionByChatId(pinnedChatId);
    const recentTasks = getAllRecentTasks(3);
    const mcpPort = process.env.MCP_PORT;

    // Pre-tally agents per node so each worker line can show how many agents
    // it exposes — at a glance the operator sees "spot has 3, beacon has 2"
    // which is the info they were previously fishing for in /agents.
    const agentCountByNode = new Map<string, number>();
    for (const a of agents) {
      agentCountByNode.set(a.nodeAlias, (agentCountByNode.get(a.nodeAlias) ?? 0) + 1);
    }

    let text = '<b>📍 AnyAgent Status</b>\n\n';
    text += `<b>Workers:</b> ${onlineWorkers.length}/${workers.length} online\n`;
    for (const w of workers) {
      const status = w.online ? '🟢' : '🔴';
      const count = agentCountByNode.get(w.alias) ?? 0;
      const label = w.name && w.name !== w.alias ? `${w.alias} (${w.name})` : w.alias;
      text += `  ${status} ${escapeHtml(label)} — ${count} agent${count === 1 ? '' : 's'}\n`;
    }
    text += `\n<b>Agents:</b> ${agents.length} registered across ${workers.length} worker${workers.length === 1 ? '' : 's'}\n`;
    if (mcpPort) {
      text += `<b>MCP:</b> port ${escapeHtml(mcpPort)}\n`;
    }
    text += '\n';
    if (session) {
      text += `<b>Active:</b> <code>${escapeHtml(session.agentName ?? session.nodeId)}</code>\n`;
    }
    if (defaultAgent) {
      text += `<b>Default:</b> <code>${escapeHtml(defaultAgent)}</code>\n`;
    }
    if (recentTasks.length > 0) {
      text += '\n<b>Recent tasks:</b>\n';
      for (const t of recentTasks) {
        const emoji = statusEmoji(t.status as TaskStatus);
        const intent = t.intent.length > 40 ? t.intent.slice(0, 40) + '...' : t.intent;
        text += `  ${emoji} ${escapeHtml(intent)}\n`;
      }
    }

    try {
      await bot.api.editMessageText(pinnedChatId, pinnedMessageId, text, { parse_mode: 'HTML' });
    } catch (err) {
      // Telegram returns "message is not modified" when status hasn't changed —
      // ignore it instead of nulling pinnedMessageId after 30s (UX-09).
      if (String(err).includes('message is not modified')) return;
      pinnedMessageId = null;
    }
  }

  // Update pinned status every 30 seconds
  setInterval(updatePinnedStatus, 30_000).unref();

  // --- /start ---
  bot.command('start', async (ctx) => {
    if (!guardUser(ctx, allowedUserId)) return;

    await sendHtml(ctx,
      '<b>AnyAgent</b> — personal MCP bridge for distributed agents.\n\n' +
      '<b>Setup</b>\n' +
      '/pair — Pair a new worker\n' +
      '/workers — List registered workers\n' +
      '/nodes — Machines + their agents in one view\n\n' +
      '<b>Usage</b>\n' +
      '/agents — List agents grouped by machine (tap to start)\n' +
      '/call <code>&lt;name&gt;</code> or <code>&lt;name&gt;@&lt;alias&gt;</code> — Start an agent; use @alias to target a specific machine\n' +
      '/tasks — Recent task history\n' +
      '/history — Full task history (tap for detail)\n' +
      '/stop — Stop the active session\n\n' +
      '<b>Config</b>\n' +
      '/default — Set an auto-start agent\n' +
      '/status — Show and pin live status\n' +
      '/context — Manage persistent operator context\n' +
      '/approve — Set task approval mode\n' +
      '/revoke — Revoke a paired worker\n' +
      '/review — Agents quarantined after a definition change\n' +
      '/purge — Delete all task history'
    );

    // Create/update pinned status
    if (!pinnedMessageId) {
      pinnedChatId = ctx.chat!.id;
      const nodes = getAllNodes();
      const onlineNodes = nodes.filter(n => isNodeOnline(n.node_id));
      const text = `<b>📍 AnyAgent Status</b>\n\nWorkers: ${onlineNodes.length}/${nodes.length} online\nAgents: ${getAllAgents().length} registered`;
      try {
        const msg = await bot.api.sendMessage(ctx.chat!.id, text, { parse_mode: 'HTML' });
        pinnedMessageId = msg.message_id;
        await bot.api.pinChatMessage(ctx.chat!.id, msg.message_id, { disable_notification: true }).catch(() => {});
      } catch { /* ignore pin failures in non-group chats */ }
    }
  });

  // --- /pair ---
  bot.command('pair', async (ctx) => {
    if (!guardUser(ctx, allowedUserId)) return;
    const { code } = generatePairCode();

    // Never transmit WS_SECRET in plaintext over Telegram chat history (V12).
    const wsPort = config?.wsPort ?? 8080;
    const hasSecret = Boolean(config?.wsSecret);
    const hubHost = 'YOUR_HUB_IP';
    const hubUrl = `ws://${hubHost}:${wsPort}`;
    const secretNote = hasSecret
      ? `\n<i>Set <code>WS_SECRET</code> from your hub's <code>.env</code> in the worker environment (never sent via Telegram).</i>\n`
      : '';

    let msg = `🔑 Pairing code generated. Expires in 10 minutes.\n\n`;
    msg += `<b>Run on your worker machine:</b>\n\n`;
    msg += `<code>cd AnyAgent/worker &amp;&amp; PAIR_CODE=${escapeHtml(code)} HUB_URL=${escapeHtml(hubUrl)} npm start</code>\n`;
    msg += secretNote;
    msg += `\nReplace <code>${escapeHtml(hubHost)}</code> with your hub machine's IP.\n`;
    msg += `Then tap ✅ Approve when prompted.`;

    await sendHtml(ctx, msg);
  });

  // --- /workers ---
  async function handleWorkers(ctx: Context): Promise<void> {
    if (!guardUser(ctx, allowedUserId)) return;
    const workers = getWorkerList();
    if (workers.length === 0) {
      await ctx.reply('No workers registered. Use /pair to add one.');
      return;
    }
    const buttons = workers.map((w) => {
      const status = w.online ? '🟢' : '🔴';
      const label = w.alias || w.name;
      // If the friendly name differs from the alias, show both so operators
      // can recognise the machine either way.
      const suffix = w.name && w.name !== w.alias ? ` (${w.name})` : '';
      const desc = w.description ? ` — ${w.description}` : '';
      return [{ text: `${status} ${label}${suffix}${desc}`, callback_data: `worker:${w.nodeId}` }];
    });
    await sendHtml(ctx, '<b>Workers:</b>', { reply_markup: { inline_keyboard: buttons } });
  }
  bot.command('workers', handleWorkers);
  bot.command('devices', handleWorkers);
  bot.command('list', handleWorkers);

  // --- /nodes — shortcut view showing each machine and the agents it carries ---
  // `/workers` lists the machines alone; `/nodes` folds the agent inventory
  // into each entry so the operator sees, in one shot, which agents run
  // where without having to drill in.
  bot.command('nodes', async (ctx) => {
    if (!guardUser(ctx, allowedUserId)) return;
    const workers = getWorkerList();
    const agents = getAgentList();
    if (workers.length === 0) {
      await ctx.reply('No workers registered. Use /pair to add one.');
      return;
    }
    const byNode = new Map<string, typeof agents>();
    for (const a of agents) {
      if (!byNode.has(a.nodeAlias)) byNode.set(a.nodeAlias, []);
      byNode.get(a.nodeAlias)!.push(a);
    }
    const lines: string[] = ['<b>Nodes:</b>'];
    // Sort workers alphabetically by alias for stable output.
    const sorted = [...workers].sort((a, b) => a.alias.localeCompare(b.alias));
    for (const w of sorted) {
      const status = w.online ? '🟢' : '🔴';
      const nameSuffix = w.name && w.name !== w.alias ? ` (${escapeHtml(w.name)})` : '';
      const desc = w.description ? ` — ${escapeHtml(w.description)}` : '';
      lines.push(`\n${status} <b>${escapeHtml(w.alias)}</b>${nameSuffix}${desc}`);
      const mine = byNode.get(w.alias) ?? [];
      if (mine.length === 0) {
        lines.push('   <i>(no agents declared)</i>');
      } else {
        for (const a of mine) {
          const caps = a.capabilities.length > 0 ? ` [${a.capabilities.join(', ')}]` : '';
          lines.push(`   ${a.online ? '🟢' : '🔴'} <code>${escapeHtml(a.name)}@${escapeHtml(w.alias)}</code>${caps}`);
        }
      }
    }
    // Offer inline buttons to start any agent directly from this view.
    const buttons: Array<Array<{ text: string; callback_data: string }>> = [];
    for (const w of sorted) {
      for (const a of byNode.get(w.alias) ?? []) {
        if (!a.online) continue;
        buttons.push([{ text: `▶️ ${a.name}@${w.alias}`, callback_data: `call:${a.name}@${w.alias}` }]);
      }
    }
    await sendHtml(ctx, lines.join('\n'), buttons.length > 0 ? { reply_markup: { inline_keyboard: buttons } } : undefined);
  });

  // --- /agents (grouped by machine) ---
  bot.command('agents', async (ctx) => {
    if (!guardUser(ctx, allowedUserId)) return;
    const agents = getAgentList();
    if (agents.length === 0) {
      await ctx.reply('No agents registered. Connect a worker with WORKER_AGENTS to declare agents.');
      return;
    }
    // Bucket agents by node alias so the operator can see, at a glance, which
    // machine owns each agent instead of a flat list that collides on names.
    const byNode = new Map<string, { nodeName: string; online: boolean; items: typeof agents }>();
    for (const a of agents) {
      if (!byNode.has(a.nodeAlias)) {
        byNode.set(a.nodeAlias, { nodeName: a.nodeName, online: a.online, items: [] });
      }
      const g = byNode.get(a.nodeAlias)!;
      g.items.push(a);
      if (a.online) g.online = true;
    }

    const buttons: Array<Array<{ text: string; callback_data: string }>> = [];
    const aliases = [...byNode.keys()].sort();
    const textParts: string[] = [];
    for (const alias of aliases) {
      const g = byNode.get(alias)!;
      const nameSuffix = g.nodeName && g.nodeName !== alias ? ` (${escapeHtml(g.nodeName)})` : '';
      textParts.push(`${g.online ? '🟢' : '🔴'} <b>${escapeHtml(alias)}</b>${nameSuffix}`);
      for (const a of g.items) {
        const capsStr = a.capabilities.length > 0 ? ` [${a.capabilities.join(', ')}]` : '';
        const desc = a.description ? ` — ${a.description}` : '';
        // Label shows name@alias so the user always knows which machine they
        // are targeting when they tap. callback_data carries both pieces to
        // let future routing disambiguate explicitly (Phase 2 + 4).
        const label = `${a.online ? '🟢' : '🔴'} ${a.name}@${alias}${desc}${capsStr}`;
        buttons.push([{ text: label, callback_data: `call:${a.name}@${alias}` }]);
      }
    }
    await sendHtml(ctx, `<b>Agents:</b> (tap to start)\n\n${textParts.join('\n')}`, { reply_markup: { inline_keyboard: buttons } });
  });

  // --- /tasks (shows tasks across Telegram, MCP, A2A, and CLI) ---
  bot.command('tasks', async (ctx) => {
    if (!guardUser(ctx, allowedUserId)) return;
    const tasks = getAllRecentTasks(10);
    if (tasks.length === 0) {
      await ctx.reply('No tasks yet.');
      return;
    }
    let text = '<b>Recent tasks:</b>\n\n';
    for (const t of tasks) {
      const emoji = statusEmoji(t.status as TaskStatus);
      const intent = t.intent.length > 50 ? t.intent.slice(0, 50) + '...' : t.intent;
      const agent = t.agent_name ? ` → ${escapeHtml(t.agent_name)}` : '';
      const src = t.source === 'mcp' ? ' (MCP)' : t.source === 'a2a' ? ' (A2A)' : t.source === 'cli' ? ' (CLI)' : '';
      text += `${emoji} <code>${escapeHtml(t.task_id.slice(0, 12))}</code>${agent}${src}\n   ${escapeHtml(intent)}\n`;
      if (t.result_summary) {
        const summary = t.result_summary.length > 60 ? t.result_summary.slice(0, 60) + '...' : t.result_summary;
        text += `   → ${escapeHtml(summary)}\n`;
      }
      if (t.error) {
        text += `   ❌ ${escapeHtml(t.error)}\n`;
      }
      text += '\n';
    }
    await sendHtml(ctx, text);
  });

  // --- /history (P1-1: Task History) ---
  bot.command('history', async (ctx) => {
    if (!guardUser(ctx, allowedUserId)) return;
    const arg = typeof ctx.match === 'string' ? ctx.match.trim() : '';

    // /history <task_id> — show full detail for a specific task
    if (arg) {
      const task = getTask(arg);
      if (!task) {
        await sendHtml(ctx, `❌ Task <code>${escapeHtml(arg)}</code> not found.`);
        return;
      }
      await sendHtml(ctx, formatTaskDetail(task));
      return;
    }

    // /history — show last 20 tasks across all surfaces with inline buttons for detail view
    const tasks = getAllRecentTasks(20);
    if (tasks.length === 0) {
      await ctx.reply('No task history yet.');
      return;
    }
    let text = '<b>Task history:</b>\n\n';
    const buttons: Array<Array<{ text: string; callback_data: string }>> = [];
    for (const t of tasks) {
      const emoji = statusEmoji(t.status as TaskStatus);
      const intent = t.intent.length > 40 ? t.intent.slice(0, 40) + '...' : t.intent;
      const agent = t.agent_name ? ` → ${escapeHtml(t.agent_name)}` : '';
      const src = t.source === 'mcp' ? ' (MCP)' : t.source === 'a2a' ? ' (A2A)' : t.source === 'cli' ? ' (CLI)' : '';
      const result = t.result_summary
        ? `\n   → ${escapeHtml(t.result_summary.length > 50 ? t.result_summary.slice(0, 50) + '...' : t.result_summary)}`
        : '';
      text += `${emoji} <code>${escapeHtml(t.task_id.slice(0, 8))}</code>${agent}${src} ${escapeHtml(intent)}${result}\n`;
      buttons.push([{ text: `${emoji} ${t.task_id.slice(0, 8)} — ${intent}`, callback_data: `taskdetail:${t.task_id}` }]);
    }
    await sendHtml(ctx, text, { reply_markup: { inline_keyboard: buttons } });
  });

  // --- /switch ---
  bot.command('switch', async (ctx) => {
    if (!guardUser(ctx, allowedUserId)) return;
    const agents = getAgentList().filter((a) => a.online);
    if (agents.length === 0) {
      await ctx.reply('No online agents available.');
      return;
    }
    const buttons = agents.map((a) => {
      const desc = a.description ? ` - ${a.description}` : '';
      return [{ text: `🟢 ${a.name}@${a.nodeAlias}${desc}`, callback_data: `switch:${a.name}@${a.nodeAlias}` }];
    });
    await sendHtml(ctx, '<b>Switch to:</b>', { reply_markup: { inline_keyboard: buttons } });
  });

  // --- /status ---
  bot.command('status', async (ctx) => {
    if (!guardUser(ctx, allowedUserId)) return;
    pinnedChatId = ctx.chat!.id;

    // If no pinned message, create one
    if (!pinnedMessageId) {
      const text = '<b>📍 AnyAgent Status</b>\n\nLoading...';
      try {
        const msg = await bot.api.sendMessage(ctx.chat!.id, text, { parse_mode: 'HTML' });
        pinnedMessageId = msg.message_id;
        await bot.api.pinChatMessage(ctx.chat!.id, msg.message_id, { disable_notification: true }).catch(() => {});
      } catch { /* ignore */ }
    }

    await updatePinnedStatus();
    await ctx.reply('Status updated and pinned.');
  });

  // --- /default ---
  async function handleDefault(ctx: Context): Promise<void> {
    if (!guardUser(ctx, allowedUserId)) return;
    const name = typeof ctx.match === 'string' ? ctx.match.trim() : '';
    if (name === 'off' || name === 'clear') {
      clearDefaultAgent(ctx.chat!.id);
      await ctx.reply('Default agent cleared.');
      return;
    }
    if (name) {
      const agent = getAgentByName(name);
      if (!agent) {
        await sendHtml(ctx, `❌ Agent <code>${escapeHtml(name)}</code> not found.`);
        return;
      }
      setDefaultAgent(ctx.chat!.id, name);
      await sendHtml(ctx, `✅ Default agent set to <code>${escapeHtml(name)}</code>. Just type to interact.`);
      return;
    }
    const agents = getAllAgents().filter((a) => isNodeOnline(a.node_id));
    if (agents.length === 0) {
      await ctx.reply('No online agents available.');
      return;
    }
    const buttons = agents.map((a) => {
      const desc = a.description ? ` - ${a.description}` : '';
      return [{ text: `${a.name}${desc}`, callback_data: `default:${a.name}` }];
    });
    buttons.push([{ text: '❌ Clear default', callback_data: 'default:__clear__' }]);
    await sendHtml(ctx, '<b>Set default agent:</b>', { reply_markup: { inline_keyboard: buttons } });
  }
  bot.command('default', handleDefault);
  bot.command('delegate', handleDefault);

  // --- /call ---
  bot.command('call', async (ctx) => {
    if (!guardUser(ctx, allowedUserId)) return;
    const matchText = ctx.match;
    const args = typeof matchText === 'string' ? matchText.trim().split(/\s+/) : [];
    if (args.length < 1 || !args[0]) {
      await ctx.reply('Usage: /call <name> — or /call <name>@<alias> to target a specific machine');
      return;
    }
    // Explicit `@alias` never silently falls back to another machine (SEC-18).
    const spec = args[0];
    const atIdx = spec.lastIndexOf('@');
    const agentName = atIdx >= 0 ? spec.slice(0, atIdx) : spec;
    const alias = atIdx >= 0 ? spec.slice(atIdx + 1) : '';
    const agent = alias
      ? getAgentByNameAndAlias(agentName, alias)
      : getAgentByName(agentName);
    if (!agent) {
      await sendHtml(ctx, `❌ Agent <code>${escapeHtml(spec)}</code> not found. Try /agents to see available ones.`);
      return;
    }
    // Stop existing session (kills running process on worker, V7)
    const existing = getActiveSessionByChatId(ctx.chat!.id);
    if (existing) stopActiveSession(existing.nodeId, 'operator');

    const taskId = createTaskId();
    insertTask(taskId, 'telegram', `/call ${spec}`, ctx.chat!.id);
    {
      const r = startAgentForTask(agent, taskId, `/call ${spec}`, ctx.chat!.id, 'explicit', {
        interactive: true,
        source: 'telegram',
      });
      await renderTaskStart(bot, ctx.chat!.id, r, taskId);
    }
    updatePinnedStatus();
  });

  // --- /stop ---
  bot.command('stop', async (ctx) => {
    if (!guardUser(ctx, allowedUserId)) return;
    const session = getActiveSessionByChatId(ctx.chat!.id);
    if (!session) {
      await ctx.reply('No active session to stop.');
      return;
    }
    const { killed } = stopActiveSession(session.nodeId, 'operator');
    outputBuffers.delete(ctx.chat!.id);
    const label = session.agentName ? `Agent <code>${escapeHtml(session.agentName)}</code>` : `Session on <code>${escapeHtml(session.nodeId)}</code>`;
    await sendHtml(ctx, `🛑 ${label} session ended${killed ? ' (process stopped)' : ''}.`);
    updatePinnedStatus();
  });

  // --- /purge ---
  bot.command('purge', async (ctx) => {
    if (!guardUser(ctx, allowedUserId)) return;
    await sendHtml(ctx, '⚠️ This will permanently delete all task history across Telegram, MCP, A2A, and CLI. Continue?', {
      reply_markup: {
        inline_keyboard: [
          [{ text: '🗑️ Purge all tasks', callback_data: 'purge:confirm' }],
          [{ text: '❌ Cancel', callback_data: 'purge:cancel' }],
        ],
      },
    });
  });

  // --- Callback: purge confirmation ---
  bot.callbackQuery(/^purge:(.+)$/, async (ctx) => {
    if (!guardUser(ctx, allowedUserId)) return;
    const action = ctx.match[1];
    if (action === 'cancel') {
      await ctx.editMessageText('Purge cancelled.');
      await ctx.answerCallbackQuery({ text: 'Cancelled.' });
      return;
    }
    if (action === 'confirm') {
      const chatId = ctx.chat!.id;
      const count = purgeAllTasks();
      clearDefaultAgent(chatId);
      const session = getActiveSessionByChatId(chatId);
      if (session) stopActiveSession(session.nodeId, 'operator');
      await ctx.editMessageText(`🗑️ Purged ${count} task(s) across all surfaces. Default agent and active session cleared.`);
      await ctx.answerCallbackQuery({ text: `${count} tasks purged.` });
      updatePinnedStatus();
    }
  });

  // --- /revoke <node_id> ---
  bot.command('revoke', async (ctx) => {
    if (!guardUser(ctx, allowedUserId)) return;
    const nodeId = typeof ctx.match === 'string' ? ctx.match.trim() : '';
    if (!nodeId) {
      await ctx.reply('Usage: /revoke <node_id>');
      return;
    }
    const revoked = revokeWorker(nodeId);
    if (revoked) {
      await sendHtml(ctx, `✅ Node <code>${escapeHtml(nodeId)}</code> revoked. All agents removed.`);
      updatePinnedStatus();
    } else {
      await sendHtml(ctx, `❌ Node <code>${escapeHtml(nodeId)}</code> not found.`);
    }
  });

  // --- /review — agents quarantined after their definition changed (AR-3) ---
  function reviewHtml(r: PendingReview): string {
    const head = `<b>${escapeHtml(r.name)}@${escapeHtml(r.nodeAlias)}</b> — ${r.before ? `changed: ${escapeHtml(r.changed.join(', '))}` : 'new agent'}`;
    const show = (v: unknown) => escapeHtml((typeof v === 'string' ? v : JSON.stringify(v)).slice(0, 300));
    const lines = r.changed.map(f =>
      (r.before ? `  − ${f}: <code>${show(r.before[f])}</code>\n` : '') + `  + ${f}: <code>${show(r.after[f])}</code>`);
    return [head, ...lines].join('\n');
  }

  bot.command('review', async (ctx) => {
    if (!guardUser(ctx, allowedUserId)) return;
    const pending = listPendingReviews();
    if (pending.length === 0) {
      await ctx.reply('No agents awaiting review.');
      return;
    }
    for (const r of pending) {
      const h = r.definitionHash.slice(0, 16);
      await sendHtml(ctx, `🛡 <b>Awaiting review</b> (hidden from MCP and routing)\n${reviewHtml(r)}`, {
        reply_markup: {
          inline_keyboard: [[
            { text: `✅ Approve ${r.name}@${r.nodeAlias}`, callback_data: `agentok:${r.id}:${h}` },
            { text: '❌ Reject', callback_data: `agentno:${r.id}:${h}` },
          ]],
        },
      });
    }
  });

  bot.callbackQuery(/^agentok:(\d+)(?::([0-9a-f]+))?$/, async (ctx) => {
    if (!guardUser(ctx, allowedUserId)) return;
    const id = parseInt(ctx.match[1], 10);
    const hashPrefix = ctx.match[2];
    const current = listPendingReviews().find(p => p.id === id);
    if (!current || (hashPrefix && !current.definitionHash.startsWith(hashPrefix))) {
      await ctx.answerCallbackQuery({ text: 'Definition changed or already handled — run /review.' });
      return;
    }
    const approved = approvePendingAgent(id, current.definitionHash);
    if (!approved) {
      await ctx.answerCallbackQuery({ text: 'Already handled, or changed again — run /review.' });
      return;
    }
    await ctx.answerCallbackQuery({ text: 'Approved.' });
    await ctx.editMessageText(`✅ Approved <b>${escapeHtml(approved.name)}@${escapeHtml(approved.nodeAlias)}</b>. Visible to MCP and routing again.`, { parse_mode: 'HTML' });
  });

  bot.callbackQuery(/^agentno:(\d+)(?::([0-9a-f]+))?$/, async (ctx) => {
    if (!guardUser(ctx, allowedUserId)) return;
    const id = parseInt(ctx.match[1], 10);
    const hashPrefix = ctx.match[2];
    const current = listPendingReviews().find(p => p.id === id);
    if (!current || (hashPrefix && !current.definitionHash.startsWith(hashPrefix))) {
      await ctx.answerCallbackQuery({ text: 'Already handled or changed — run /review.' });
      return;
    }
    const rejected = rejectPendingAgent(id, current.definitionHash);
    if (!rejected) {
      await ctx.answerCallbackQuery({ text: 'Already handled — run /review.' });
      return;
    }
    await ctx.answerCallbackQuery({ text: 'Rejected.' });
    await ctx.editMessageText(`❌ Rejected <b>${escapeHtml(rejected.name)}@${escapeHtml(rejected.nodeAlias)}</b>. Prior pin kept intact.`, { parse_mode: 'HTML' });
  });

  onEvent((evt) => {
    if (evt.type !== 'agent.quarantined') return;
    const r = listPendingReviews().find(p => p.nodeId === evt.node_id && p.name === evt.name);
    if (!r) return;
    const h = r.definitionHash.slice(0, 16);
    bot.api.sendMessage(allowedUserId, `🛡 <b>Agent quarantined</b> — its definition changed since you last approved it. Hidden until reviewed.\n${reviewHtml(r)}`, {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [[
          { text: `✅ Approve ${r.name}@${r.nodeAlias}`, callback_data: `agentok:${r.id}:${h}` },
          { text: '❌ Reject', callback_data: `agentno:${r.id}:${h}` },
        ]],
      },
    }).catch(() => {});
  });

  // --- /approve ---
  bot.command('approve', async (ctx) => {
    if (!guardUser(ctx, allowedUserId)) return;
    const mode = typeof ctx.match === 'string' ? ctx.match.trim().toLowerCase() : '';
    if (mode === 'off' || mode === 'mcp' || mode === 'always') {
      setApprovalMode(ctx.chat!.id, mode);
      const desc = mode === 'off' ? 'disabled' : mode === 'mcp' ? 'required for MCP tasks' : 'required for all tasks';
      await ctx.reply(`✅ Approval ${desc}.`);
    } else {
      const current = getApprovalMode(ctx.chat!.id);
      await sendHtml(ctx,
        `<b>Task approval mode:</b> <code>${escapeHtml(current)}</code>\n\n` +
        '/approve off — all tasks auto-run\n' +
        '/approve mcp — MCP tasks need approval\n' +
        '/approve always — all tasks need approval'
      );
    }
  });

  // --- Callback: task approval ---
  bot.callbackQuery(/^taskapprove:(.+)$/, async (ctx) => {
    if (!guardUser(ctx, allowedUserId)) return;
    const taskId = ctx.match[1];
    const decision = handleApprovalDecision(taskId, 'approve');
    if (!decision.ok || !decision.task) {
      await ctx.answerCallbackQuery({ text: 'Task not found or already handled.' });
      return;
    }
    const task = decision.task;
    await ctx.answerCallbackQuery({ text: 'Approved!' });
    await ctx.editMessageText(`✅ Approved: <i>${escapeHtml(task.intent.slice(0, 60))}</i>`, { parse_mode: 'HTML' });
    if (!decision.agent) {
      updateTaskStatus(taskId, 'failed', { error: 'Agent no longer exists' });
      return;
    }
    const targetChatId = task.chat_id ?? ctx.chat!.id;
    const _r = startAgentForTask(decision.agent, taskId, task.intent, targetChatId, 'explicit', {
      tokenLabel: task.token_label,
      allowContext: !task.token_label || task.token_label === 'admin',
      source: task.source,
    });
    if (targetChatId > 0) await renderTaskStart(bot, targetChatId, _r, taskId);
    updatePinnedStatus();
  });

  bot.callbackQuery(/^tas[kt]trust:(.+)$/, async (ctx) => {
    if (!guardUser(ctx, allowedUserId)) return;
    const taskId = ctx.match[1];
    const decision = handleApprovalDecision(taskId, 'trust');
    if (!decision.ok || !decision.task) {
      await ctx.answerCallbackQuery({ text: 'Task not found or already handled.' });
      return;
    }
    const task = decision.task;
    await ctx.answerCallbackQuery({ text: `Agent ${task.agent_name} trusted!` });
    await ctx.editMessageText(`🔓 Trusted <code>${escapeHtml(task.agent_name ?? '')}</code>. Approved: <i>${escapeHtml(task.intent.slice(0, 60))}</i>`, { parse_mode: 'HTML' });
    if (!decision.agent) {
      updateTaskStatus(taskId, 'failed', { error: 'Agent no longer exists' });
      return;
    }
    const targetChatId = task.chat_id ?? ctx.chat!.id;
    const _r = startAgentForTask(decision.agent, taskId, task.intent, targetChatId, 'explicit', {
      tokenLabel: task.token_label,
      allowContext: !task.token_label || task.token_label === 'admin',
      source: task.source,
    });
    if (targetChatId > 0) await renderTaskStart(bot, targetChatId, _r, taskId);
    updatePinnedStatus();
  });

  bot.callbackQuery(/^taskdeny:(.+)$/, async (ctx) => {
    if (!guardUser(ctx, allowedUserId)) return;
    const taskId = ctx.match[1];
    const task = getTask(taskId);
    if (!task || task.status !== 'pending_approval') {
      await ctx.answerCallbackQuery({ text: 'Task not found or already handled.' });
      return;
    }
    updateTaskStatus(taskId, 'failed', { error: 'Denied by operator' });
    await ctx.editMessageText(`❌ Denied: <i>${escapeHtml(task.intent.slice(0, 60))}</i>`, { parse_mode: 'HTML' });
    await ctx.answerCallbackQuery({ text: 'Denied.' });
  });

  // --- /context ---
  bot.command('context', async (ctx) => {
    if (!guardUser(ctx, allowedUserId)) return;
    const arg = typeof ctx.match === 'string' ? ctx.match.trim() : '';

    if (!arg) {
      const current = getContext();
      if (!current) {
        await ctx.reply('No context set. Use /context set <text> to add operator context.');
      } else {
        await sendHtml(ctx, `<b>Operator context:</b>\n<pre>${escapeHtml(current)}</pre>`);
      }
      return;
    }

    if (arg.startsWith('set ')) {
      const text = arg.slice(4).trim();
      if (!text) { await ctx.reply('Usage: /context set <text>'); return; }
      setContext(text);
      await ctx.reply('✅ Context updated.');
      return;
    }

    if (arg.startsWith('add ')) {
      const line = arg.slice(4).trim();
      if (!line) { await ctx.reply('Usage: /context add <line>'); return; }
      appendContext(line);
      await ctx.reply('✅ Line appended to context.');
      return;
    }

    if (arg === 'clear') {
      clearContext();
      await ctx.reply('✅ Context cleared.');
      return;
    }

    await ctx.reply('Usage: /context [set <text> | add <line> | clear]');
  });

  // --- Pairing request handler (from gateway) ---
  onPairingRequest((connId, workerName, workerDesc) => {
    const label = workerName ? `<b>${escapeHtml(workerName)}</b>${workerDesc ? ` — ${escapeHtml(workerDesc)}` : ''}` : `Connection ${escapeHtml(connId.slice(0, 8))}`;
    bot.api.sendMessage(allowedUserId, `🔗 New worker wants to pair.\n${label}\nApprove?`, {
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [[
          { text: '✅ Approve', callback_data: `approve:${connId}` },
          { text: '❌ Reject', callback_data: `reject:${connId}` },
        ]],
      },
    }).catch((err) => console.error('[bot] Failed to send pairing request:', err));
  });

  // --- Callback: approve/reject pair ---
  bot.callbackQuery(/^approve:(.+)$/, async (ctx) => {
    if (!guardUser(ctx, allowedUserId)) return;
    const connId = ctx.match[1];
    const nodeId = approvePair(connId);
    if (!nodeId) {
      await ctx.answerCallbackQuery({ text: 'Pair request not found or already handled.' });
      return;
    }
    await ctx.editMessageText(`✅ Approved. Node ID: <code>${escapeHtml(nodeId)}</code>`, { parse_mode: 'HTML' });
    await ctx.answerCallbackQuery({ text: `Approved! Node: ${nodeId}` });
    updatePinnedStatus();
  });

  bot.callbackQuery(/^reject:(.+)$/, async (ctx) => {
    if (!guardUser(ctx, allowedUserId)) return;
    rejectPair(ctx.match[1]);
    await ctx.editMessageText('❌ Pair request rejected.');
    await ctx.answerCallbackQuery({ text: 'Rejected.' });
  });

  // --- Callback: call agent ---
  bot.callbackQuery(/^call:(.+)$/, async (ctx) => {
    if (!guardUser(ctx, allowedUserId)) return;
    const token = ctx.match[1];
    const atIdx = token.lastIndexOf('@');
    const agentName = atIdx >= 0 ? token.slice(0, atIdx) : token;
    const alias = atIdx >= 0 ? token.slice(atIdx + 1) : '';
    const agent = alias
      ? getAgentByNameAndAlias(agentName, alias)
      : getAgentByName(agentName);
    if (!agent) {
      await ctx.answerCallbackQuery({ text: 'Agent not found.' });
      return;
    }
    const existing = getActiveSessionByChatId(ctx.chat!.id);
    if (existing) stopActiveSession(existing.nodeId, 'operator');

    const label = alias ? `${agentName}@${alias}` : agentName;
    await ctx.answerCallbackQuery({ text: `Starting ${label}...` });
    const taskId = createTaskId();
    insertTask(taskId, 'telegram', `call:${label}`, ctx.chat!.id);
    {
      const _r = startAgentForTask(agent, taskId, `call:${label}`, ctx.chat!.id, 'explicit', {
        interactive: true,
        source: 'telegram',
      });
      await renderTaskStart(bot, ctx.chat!.id, _r, taskId);
    }
    updatePinnedStatus();
  });

  // --- Callback: switch agent ---
  bot.callbackQuery(/^switch:(.+)$/, async (ctx) => {
    if (!guardUser(ctx, allowedUserId)) return;
    const spec = ctx.match[1];
    const atIdx = spec.lastIndexOf('@');
    const agentName = atIdx >= 0 ? spec.slice(0, atIdx) : spec;
    const alias = atIdx >= 0 ? spec.slice(atIdx + 1) : '';
    const agent = alias
      ? getAgentByNameAndAlias(agentName, alias)
      : getAgentByName(agentName);
    if (!agent) {
      await ctx.answerCallbackQuery({ text: 'Agent not found.' });
      return;
    }
    const existing = getActiveSessionByChatId(ctx.chat!.id);
    if (existing) stopActiveSession(existing.nodeId, 'operator');

    await ctx.answerCallbackQuery({ text: `Switching to ${spec}...` });
    const taskId = createTaskId();
    insertTask(taskId, 'telegram', `switch:${spec}`, ctx.chat!.id);
    {
      const _r = startAgentForTask(agent, taskId, `switch:${spec}`, ctx.chat!.id, 'user_selected', {
        interactive: true,
        source: 'telegram',
      });
      await renderTaskStart(bot, ctx.chat!.id, _r, taskId);
    }
    updatePinnedStatus();
  });

  // --- Callback: worker detail ---
  bot.callbackQuery(/^worker:(.+)$/, async (ctx) => {
    if (!guardUser(ctx, allowedUserId)) return;
    const nodeId = ctx.match[1];
    const agents = getAllAgents().filter((a) => a.node_id === nodeId);
    const online = isNodeOnline(nodeId) ? '🟢 online' : '🔴 offline';
    const nodes = getAllNodes();
    const node = nodes.find((n) => n.node_id === nodeId);
    const name = node?.name || nodeId;
    // Prefer the short alias in buttons; falls back to the node's short id slice.
    const alias = (node?.alias && node.alias.length > 0) ? node.alias : nodeId.replace(/^node_/, '').slice(0, 8);
    const desc = node?.description ? `\n${escapeHtml(node.description)}` : '';

    if (agents.length === 0) {
      await ctx.editMessageText(`<b>${escapeHtml(name)}</b> ${online}${desc}\n\nNo agents on this worker.`, { parse_mode: 'HTML' });
    } else {
      const buttons = agents.map((a) => {
        const agentDesc = a.description ? ` - ${a.description}` : '';
        return [{ text: `▶️ ${a.name}@${alias}${agentDesc}`, callback_data: `call:${a.name}@${alias}` }];
      });
      await ctx.editMessageText(`<b>${escapeHtml(name)}</b> ${online}${desc}`, {
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: buttons },
      });
    }
    await ctx.answerCallbackQuery();
  });

  // --- Callback: default agent ---
  bot.callbackQuery(/^default:(.+)$/, async (ctx) => {
    if (!guardUser(ctx, allowedUserId)) return;
    const agentName = ctx.match[1];
    if (agentName === '__clear__') {
      clearDefaultAgent(ctx.chat!.id);
      await ctx.editMessageText('Default agent cleared.');
      await ctx.answerCallbackQuery({ text: 'Cleared.' });
      return;
    }
    setDefaultAgent(ctx.chat!.id, agentName);
    await ctx.editMessageText(`✅ Default agent set to <b>${escapeHtml(agentName)}</b>. Just type to interact.`, { parse_mode: 'HTML' });
    await ctx.answerCallbackQuery({ text: `Default: ${agentName}` });
  });

  // --- Callback: retry task (P0-7) ---
  bot.callbackQuery(/^retry:(.+)$/, async (ctx) => {
    if (!guardUser(ctx, allowedUserId)) return;
    const originalTaskId = ctx.match[1];
    const original = getTask(originalTaskId);
    if (!original) {
      await ctx.answerCallbackQuery({ text: 'Task not found.' });
      return;
    }
    if (!original.agent_name) {
      await ctx.answerCallbackQuery({ text: 'Cannot retry — no agent associated.' });
      return;
    }

    const agent = resolveTaskAgent(original);
    if (!agent) {
      await ctx.answerCallbackQuery({ text: 'Agent no longer exists.' });
      return;
    }

    // Fix 2: enforce max 3 retries
    if (original.retry_count >= 3) {
      await ctx.answerCallbackQuery({ text: 'Max retries reached (3).' });
      return;
    }

    await ctx.answerCallbackQuery({ text: 'Retrying...' });

    const taskId = createTaskId();
    // Retry intent includes the error so the agent knows what failed
    const retryIntent = original.error
      ? `${original.intent}\n[Previous attempt failed: ${original.error}]`
      : original.intent;
    insertTask(taskId, original.source, retryIntent, original.chat_id ?? undefined, original.retry_count + 1);
    { const _r = startAgentForTask(agent, taskId, retryIntent, ctx.chat!.id, 'explicit'); await renderTaskStart(bot, ctx.chat!.id, _r, taskId); }
    updatePinnedStatus();
  });

  // --- Callback: cancel queued task ---
  bot.callbackQuery(/^cancel:(.+)$/, async (ctx) => {
    if (!guardUser(ctx, allowedUserId)) return;
    const taskId = ctx.match[1];
    const task = getTask(taskId);
    // This button lives on the "queued" message — don't kill a task that has
    // started since; the user can still stop it with /stop.
    if (!task || task.status !== 'queued') {
      await ctx.answerCallbackQuery({ text: 'Task not found or already started.' });
      return;
    }
    cancelTask(taskId, 'operator');
    await ctx.editMessageText('🚫 Queued task cancelled.');
    await ctx.answerCallbackQuery({ text: 'Cancelled.' });
  });

  // --- Callback: route to specific agent (from ambiguous routing) ---
  bot.callbackQuery(/^route:([^:]+):(.+)$/, async (ctx) => {
    if (!guardUser(ctx, allowedUserId)) return;
    const taskId = ctx.match[1];
    const spec = ctx.match[2];
    const atIdx = spec.lastIndexOf('@');
    const agentName = atIdx >= 0 ? spec.slice(0, atIdx) : spec;
    const alias = atIdx >= 0 ? spec.slice(atIdx + 1) : '';
    const agent = alias ? getAgentByNameAndAlias(agentName, alias) : getAgentByName(agentName);
    const task = getTask(taskId);
    if (!agent || !task) {
      await ctx.answerCallbackQuery({ text: 'Agent or task not found.' });
      return;
    }

    await ctx.answerCallbackQuery({ text: `Routing to ${spec}...` });
    await ctx.editMessageText(`Routing to <code>${escapeHtml(spec)}</code>...`, { parse_mode: 'HTML' });

    { const _r = startAgentForTask(agent, taskId, task.intent, ctx.chat!.id, 'user_selected', { source: 'telegram' }); await renderTaskStart(bot, ctx.chat!.id, _r, taskId); }
    updatePinnedStatus();
  });

  // --- Callback: task detail (P1-1 inline history) ---
  bot.callbackQuery(/^taskdetail:(.+)$/, async (ctx) => {
    if (!guardUser(ctx, allowedUserId)) return;
    const taskId = ctx.match[1];
    const task = getTask(taskId);
    if (!task) {
      await ctx.answerCallbackQuery({ text: 'Task not found.' });
      return;
    }
    await ctx.answerCallbackQuery();
    await sendHtml(ctx, formatTaskDetail(task));
  });

  // --- Plain text → route via capability matching ---
  bot.on('message:text', async (ctx) => {
    if (!guardUser(ctx, allowedUserId)) return;
    const chatId = ctx.chat!.id;
    const text = ctx.message.text;

    // Never spawn agents or inject into PTY on unknown slash commands (V17).
    if (text.trimStart().startsWith('/')) {
      const cmd = text.trimStart().split(/\s+/)[0];
      await sendHtml(ctx, `❓ Unknown command <code>${escapeHtml(cmd)}</code>. Send /start to see available commands.`);
      return;
    }

    // If there's an active session, route input there
    const session = getActiveSessionByChatId(chatId);
    if (session) {
      const ok = sendTtyInput(session.nodeId, text + '\n');
      if (!ok) {
        await ctx.reply('⚠️ Failed to send input — worker may be offline.');
        clearActiveSession(session.nodeId);
      }
      return;
    }

    // No active session — create a task and route it
    const taskId = createTaskId();
    insertTask(taskId, 'telegram', text, chatId);

    // Check default agent first
    const defaultName = getDefaultAgent(chatId);
    if (defaultName) {
      const agent = getAgentByName(defaultName);
      if (!agent) {
        await sendHtml(ctx, `⚠️ Default agent <code>${escapeHtml(defaultName)}</code> no longer exists. Clearing.`);
        clearDefaultAgent(chatId);
        updateTaskStatus(taskId, 'failed', { error: 'Default agent not found' });
        return;
      }
      { const _r = startAgentForTask(agent, taskId, text, chatId, 'default'); await renderTaskStart(bot, chatId, _r, taskId); }
      updatePinnedStatus();
      return;
    }

    // Capability-based routing (P0-5)
    const result = findAgentByCapability(text);
    if (result.type === 'none') {
      updateTaskStatus(taskId, 'failed', { error: 'No agents available' });
      await sendHtml(ctx, 'No agents online. Use /workers to check connectivity.');
      return;
    }

    if (result.type === 'matched' || result.type === 'single') {
      // Clear match — route directly
      { const _r = startAgentForTask(result.agent!, taskId, text, chatId, result.method); await renderTaskStart(bot, chatId, _r, taskId); }
      updatePinnedStatus();
      return;
    }

    // Ambiguous — ask user to pick (encode name@alias so collisions stay distinct)
    updateTaskStatus(taskId, 'routed', { routing_method: 'user_selected' });
    const buttons = (result.agents ?? []).map(a => {
      const node = getNodeById(a.node_id);
      const alias = node ? nodeDisplayAlias(node) : a.node_id.slice(0, 8);
      const caps: string[] = JSON.parse(a.capabilities || '[]');
      const capsStr = caps.length > 0 ? ` [${caps.join(', ')}]` : '';
      return [{ text: `${a.name}@${alias}${capsStr}`, callback_data: `route:${taskId}:${a.name}@${alias}` }];
    });
    await sendHtml(ctx, 'Multiple agents available. Which should handle this?', {
      reply_markup: { inline_keyboard: buttons },
    });

    // Timeout: if user doesn't pick within 5 minutes, mark as timeout
    const routedTaskId = taskId;
    setTimeout(() => {
      const t = getTask(routedTaskId);
      if (t && t.status === 'routed') {
        updateTaskStatus(routedTaskId, 'timeout', { error: 'No agent selected within 5 minutes' });
      }
    }, 5 * 60 * 1000);
  });

  return bot;
}
