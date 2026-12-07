/**
 * Slack Chat Plugin (Phase 1 — P1.3).
 *
 * Zero external dependencies — consumes EventBus and delivers Block Kit alerts
 * (WYSIWYS approvals, rug-pull quarantines, worker presence, and opted-in task
 * updates) via `SLACK_WEBHOOK_URL`.
 */

import { eventBus } from '../event-bus.js';
import type { ChatPlugin, ChatPluginNotifyOptions } from './types.js';

export interface SlackPluginOptions extends ChatPluginNotifyOptions {
  webhookUrl: string;
  fetchImpl?: typeof fetch;
}

export function createSlackPlugin(opts: SlackPluginOptions): ChatPlugin {
  const unsubs: Array<() => void> = [];
  const doFetch = opts.fetchImpl ?? fetch;

  async function postBlocks(fallbackText: string, header: string, bodyMrkdwn: string, footer?: string): Promise<void> {
    const blocks: Array<Record<string, unknown>> = [
      { type: 'header', text: { type: 'plain_text', text: header.slice(0, 150) } },
      { type: 'section', text: { type: 'mrkdwn', text: bodyMrkdwn.slice(0, 2800) } },
    ];
    if (footer) {
      blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: footer.slice(0, 500) }] });
    }
    try {
      await doFetch(opts.webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: fallbackText, blocks }),
      });
    } catch (err) {
      console.warn('[plugin:slack] webhook delivery failed:', err instanceof Error ? err.message : String(err));
    }
  }

  return {
    name: 'slack',
    start() {
      unsubs.push(
        eventBus.on('approval.changed', (ev) => {
          if (ev.status !== 'pending') return;
          const preview = (ev.intent ?? '').slice(0, 300);
          void postBlocks(
            `Approval required for ${ev.agentName ?? 'agent'} (${ev.taskId})`,
            'Approval Required',
            `*Agent:* \`${ev.agentName ?? 'unknown'}\`\n*Task:* \`${ev.taskId}\`\n${preview ? `\`\`\`${preview}\`\`\`` : ''}`,
            `Approve with \`anyagent ctl approve ${ev.taskId}\` or deny with \`anyagent ctl approve ${ev.taskId} deny\``,
          );
        }),
        eventBus.on('agent.quarantined', (ev) => {
          void postBlocks(
            `Agent ${ev.name} quarantined on ${ev.nodeId}`,
            'Agent Quarantined',
            `Agent \`${ev.name}\` on node \`${ev.nodeId}\` changed its definition and was hidden from MCP/A2A.${ev.changed?.length ? `\n*Changed:* ${ev.changed.join(', ')}` : ''}`,
            'Inspect diff with `anyagent ctl review`',
          );
        }),
        eventBus.on('worker.presence', (ev) => {
          const state = ev.online ? 'online' : 'offline';
          void postBlocks(
            `Worker ${ev.alias ?? ev.nodeId} is ${state}`,
            ev.online ? 'Worker Online' : 'Worker Offline',
            `Worker \`${ev.alias ?? ev.nodeId}\` is now *${state}*.`,
          );
        }),
        eventBus.on('task.state_changed', (ev) => {
          const isMcp = ev.surface === 'mcp' || ev.surface === 'a2a';
          if (isMcp && !opts.notifyMcp) return;
          if (ev.status !== 'complete' && ev.status !== 'failed') return;
          const detail = ev.status === 'complete'
            ? (ev.resultSummary ?? 'Completed').slice(0, 400)
            : (ev.error ?? 'Failed').slice(0, 400);
          void postBlocks(
            `Task ${ev.taskId} ${ev.status}`,
            ev.status === 'complete' ? 'Task Completed' : 'Task Failed',
            `*Agent:* \`${ev.agentName ?? 'unknown'}\` · *Task:* \`${ev.taskId}\`\n${detail}`,
          );
        }),
      );
    },
    stop() {
      while (unsubs.length > 0) unsubs.pop()?.();
    },
  };
}
