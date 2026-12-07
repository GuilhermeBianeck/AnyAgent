/**
 * Discord Chat Plugin (Phase 1 — P1.3).
 *
 * Zero external dependencies — consumes EventBus and delivers rich Discord
 * Embed alerts (WYSIWYS approvals, rug-pull quarantines, worker presence,
 * and opted-in task updates) via `DISCORD_WEBHOOK_URL`.
 */

import { eventBus } from '../event-bus.js';
import type { ChatPlugin, ChatPluginNotifyOptions } from './types.js';

export interface DiscordPluginOptions extends ChatPluginNotifyOptions {
  webhookUrl: string;
  fetchImpl?: typeof fetch;
}

const COLOR_AMBER = 0xf59e0b;
const COLOR_RED = 0xef4444;
const COLOR_GREEN = 0x22c55e;
const COLOR_SLATE = 0x64748b;

export function createDiscordPlugin(opts: DiscordPluginOptions): ChatPlugin {
  const unsubs: Array<() => void> = [];
  const doFetch = opts.fetchImpl ?? fetch;

  async function postEmbed(title: string, description: string, color: number, fields?: Array<{ name: string; value: string; inline?: boolean }>): Promise<void> {
    try {
      await doFetch(opts.webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'AnyAgent Hub',
          embeds: [{
            title: title.slice(0, 250),
            description: description.slice(0, 1500),
            color,
            timestamp: new Date().toISOString(),
            ...(fields && fields.length > 0 ? { fields } : {}),
          }],
        }),
      });
    } catch (err) {
      console.warn('[plugin:discord] webhook delivery failed:', err instanceof Error ? err.message : String(err));
    }
  }

  return {
    name: 'discord',
    start() {
      unsubs.push(
        eventBus.on('approval.changed', (ev) => {
          if (ev.status !== 'pending') return;
          const preview = (ev.intent ?? '').slice(0, 300);
          void postEmbed(
            'Approval Required',
            preview ? `\`\`\`\n${preview}\n\`\`\`` : 'Task awaiting approval.',
            COLOR_AMBER,
            [
              { name: 'Task ID', value: `\`${ev.taskId}\``, inline: true },
              { name: 'Agent', value: `\`${ev.agentName ?? 'unknown'}\``, inline: true },
              { name: 'Action', value: `Run \`anyagent ctl approve ${ev.taskId}\` or \`deny\`` },
            ],
          );
        }),
        eventBus.on('agent.quarantined', (ev) => {
          void postEmbed(
            'Agent Quarantined (Definition Changed)',
            `Agent \`${ev.name}\` on node \`${ev.nodeId}\` was quarantined until reviewed.`,
            COLOR_RED,
            [
              ...(ev.changed?.length ? [{ name: 'Changed Fields', value: ev.changed.join(', '), inline: true }] : []),
              ...(ev.definitionHash ? [{ name: 'Hash', value: `\`${ev.definitionHash.slice(0, 12)}\``, inline: true }] : []),
              { name: 'Action', value: 'Inspect diff with `anyagent ctl review`' },
            ],
          );
        }),
        eventBus.on('worker.presence', (ev) => {
          void postEmbed(
            ev.online ? 'Worker Online' : 'Worker Offline',
            `Worker \`${ev.alias ?? ev.nodeId}\` is now **${ev.online ? 'online' : 'offline'}**.`,
            ev.online ? COLOR_GREEN : COLOR_SLATE,
          );
        }),
        eventBus.on('task.state_changed', (ev) => {
          const isMcp = ev.surface === 'mcp' || ev.surface === 'a2a';
          if (isMcp && !opts.notifyMcp) return;
          if (ev.status !== 'complete' && ev.status !== 'failed') return;
          const detail = ev.status === 'complete'
            ? (ev.resultSummary ?? 'Completed').slice(0, 400)
            : (ev.error ?? 'Task failed').slice(0, 400);
          void postEmbed(
            `Task ${ev.status === 'complete' ? 'Completed' : 'Failed'}: ${ev.agentName ?? 'agent'}`,
            detail,
            ev.status === 'complete' ? COLOR_GREEN : COLOR_RED,
            [{ name: 'Task ID', value: `\`${ev.taskId}\``, inline: true }],
          );
        }),
      );
    },
    stop() {
      while (unsubs.length > 0) unsubs.pop()?.();
    },
  };
}
