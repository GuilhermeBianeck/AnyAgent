/**
 * Zero-dependency ntfy & Gotify Wakeup Plugin (Phase 4 — P4.2).
 *
 * Subscribes to the Hub EventBus and sends high-signal wakeup alerts for
 * pending approvals, quarantined agent definitions, and worker disconnects
 * over self-hosted ntfy (`NTFY_URL`) or Gotify (`GOTIFY_URL`).
 */

import { eventBus } from '../event-bus.js';
import type { ChatPlugin } from './types.js';

export interface WakeupPluginConfig {
  ntfyUrl?: string;
  ntfyToken?: string;
  gotifyUrl?: string;
  gotifyToken?: string;
}

export function createWakeupPlugin(cfg: WakeupPluginConfig): ChatPlugin {
  const unsubs: Array<() => void> = [];

  const dispatch = async (title: string, message: string, priority: 'high' | 'default' = 'default'): Promise<void> => {
    const tasks: Array<Promise<unknown>> = [];
    if (cfg.ntfyUrl) {
      const headers: Record<string, string> = {
        Title: title,
        Priority: priority === 'high' ? '4' : '3',
        Tags: priority === 'high' ? 'warning,robot' : 'robot',
      };
      if (cfg.ntfyToken) headers.Authorization = `Bearer ${cfg.ntfyToken}`;
      tasks.push(
        fetch(cfg.ntfyUrl, {
          method: 'POST',
          headers,
          body: message,
          signal: AbortSignal.timeout(8_000),
        }).catch(() => { /* best effort */ }),
      );
    }
    if (cfg.gotifyUrl && cfg.gotifyToken) {
      const url = `${cfg.gotifyUrl.replace(/\/+$/, '')}/message`;
      tasks.push(
        fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Gotify-Key': cfg.gotifyToken },
          body: JSON.stringify({ title, message, priority: priority === 'high' ? 8 : 5 }),
          signal: AbortSignal.timeout(8_000),
        }).catch(() => { /* best effort */ }),
      );
    }
    await Promise.allSettled(tasks);
  };

  return {
    name: [cfg.ntfyUrl ? 'ntfy' : '', cfg.gotifyUrl ? 'gotify' : ''].filter(Boolean).join('+') || 'wakeup',
    async start() {
      unsubs.push(
        eventBus.on('approval.changed', (evt) => {
          if (evt.status !== 'pending') return;
          void dispatch(
            'AnyAgent Approval Required',
            `Task ${evt.taskId} wants to run ${evt.agentName ?? 'agent'}: ${(evt.intent ?? '').slice(0, 140)}`,
            'high',
          );
        }),
        eventBus.on('agent.quarantined', (evt) => {
          void dispatch(
            'AnyAgent Quarantine Alert',
            `Agent "${evt.name}" on ${evt.nodeId} was quarantined (${(evt.changed ?? []).join(', ') || 'new definition'}). Review in Console.`,
            'high',
          );
        }),
        eventBus.on('worker.presence', (evt) => {
          if (evt.online) return;
          void dispatch(
            'AnyAgent Worker Offline',
            `Worker ${evt.alias || evt.nodeId} disconnected.`,
            'default',
          );
        }),
      );
    },
    async stop() {
      while (unsubs.length > 0) unsubs.pop()?.();
    },
  };
}
