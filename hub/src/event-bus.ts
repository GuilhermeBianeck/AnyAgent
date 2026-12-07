/**
 * Typed in-process EventBus (Phase 1 — P1.1).
 *
 * Replaces 250ms SQLite busy-polling in waitForTerminal(), powers SSE streaming
 * over admin.sock (/v1/events), and feeds modular Chat Plugins (Telegram,
 * Discord, Slack) and MCP server-table invalidation via `fleetRevision`.
 */

import type { TaskRow, TaskStatus } from './types.js';
import { isTerminalStatus } from './types.js';

export interface HubBusEvents {
  'task.state_changed': {
    taskId: string;
    status: TaskStatus;
    prevStatus?: TaskStatus;
    nodeId?: string | null;
    agentName?: string | null;
    principalId?: string | null;
    surface?: string | null;
    executionId?: string | null;
    resultSummary?: string | null;
    error?: string | null;
  };
  'task.chunk': {
    taskId: string;
    executionId?: string;
    nodeId: string;
    stream: 'stdout' | 'stderr' | 'tty';
    text: string;
  };
  'task.progress': {
    taskId: string;
    executionId?: string;
    nodeId: string;
    statusText?: string;
    current?: number;
    total?: number;
    label?: string;
  };
  'approval.changed': {
    taskId: string;
    status: 'pending' | 'approved' | 'denied' | 'expired';
    agentName?: string | null;
    nodeId?: string | null;
    intent?: string;
    expiresAt?: string | null;
  };
  'worker.presence': {
    nodeId: string;
    alias?: string;
    online: boolean;
    maxConcurrency?: number;
    activeSlots?: number;
  };
  'agent.quarantined': {
    nodeId: string;
    name: string;
    definitionHash?: string;
    changed?: string[];
  };
  'fleet.changed': {
    revision: number;
    reason: string;
  };
  'hub.paused_changed': {
    paused: boolean;
  };
}

export type HubBusEventName = keyof HubBusEvents;

export interface BusEnvelope<K extends HubBusEventName = HubBusEventName> {
  event: K;
  timestamp: string;
  data: HubBusEvents[K];
}

type EventListener<K extends HubBusEventName> = (payload: HubBusEvents[K]) => void;
type AnyListener = (envelope: BusEnvelope) => void;

class TypedEventBus {
  private listeners = new Map<HubBusEventName, Set<EventListener<any>>>();
  private anyListeners = new Set<AnyListener>();
  private fleetRevision = 1;

  on<K extends HubBusEventName>(event: K, listener: EventListener<K>): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
    };
  }

  onAny(listener: AnyListener): () => void {
    this.anyListeners.add(listener);
    return () => {
      this.anyListeners.delete(listener);
    };
  }

  emit<K extends HubBusEventName>(event: K, data: HubBusEvents[K]): void {
    const set = this.listeners.get(event);
    if (set) {
      for (const fn of [...set]) {
        try { fn(data); } catch { /* isolate listener failure */ }
      }
    }
    if (this.anyListeners.size > 0) {
      const envelope: BusEnvelope<K> = {
        event,
        timestamp: new Date().toISOString(),
        data,
      };
      for (const fn of [...this.anyListeners]) {
        try { fn(envelope); } catch { /* isolate listener failure */ }
      }
    }
  }

  getFleetRevision(): number {
    return this.fleetRevision;
  }

  bumpFleetRevision(reason: string): number {
    this.fleetRevision++;
    this.emit('fleet.changed', { revision: this.fleetRevision, reason });
    return this.fleetRevision;
  }
}

export const eventBus = new TypedEventBus();

/**
 * Wait for a task to reach a terminal state using EventBus push notification.
 * Subscribes BEFORE checking the DB so no transition between the check and
 * subscription can ever be missed. Resolves in <1ms on state change (down from
 * 250ms busy-polling).
 */
export function waitForTaskTerminalEvent(
  taskId: string,
  timeoutMs: number,
  getCurrentTask: (id: string) => TaskRow | undefined,
): Promise<TaskRow | null> {
  const immediate = getCurrentTask(taskId);
  if (immediate && isTerminalStatus(immediate.status)) {
    return Promise.resolve(immediate);
  }

  return new Promise<TaskRow | null>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let unsub: (() => void) | null = null;

    const finish = (row: TaskRow | null): void => {
      if (settled) return;
      settled = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (unsub) {
        unsub();
        unsub = null;
      }
      resolve(row);
    };

    unsub = eventBus.on('task.state_changed', (evt) => {
      if (evt.taskId !== taskId) return;
      if (!isTerminalStatus(evt.status)) return;
      const latest = getCurrentTask(taskId);
      finish(latest ?? null);
    });

    // Re-check immediately after subscribing to close any race window.
    const recheck = getCurrentTask(taskId);
    if (recheck && isTerminalStatus(recheck.status)) {
      finish(recheck);
      return;
    }

    timer = setTimeout(() => {
      const finalCheck = getCurrentTask(taskId);
      finish(finalCheck && isTerminalStatus(finalCheck.status) ? finalCheck : null);
    }, Math.max(0, timeoutMs));
    timer.unref?.();
  });
}
