/**
 * Atomic Multi-Slot Lease Scheduler (Phase 1 — P1.1).
 *
 * Manages per-node execution slots (`maxConcurrency`), per-agent concurrency
 * limits, optional exclusive `resourceLock` keys (e.g., `gpu0`), mandatory
 * `executionId` correlation, and global Hub pause state.
 *
 * Syncs with legacy `sessions` table at 0↔1 slot transitions so existing
 * CLI/Telegram session semantics stay 100% compatible.
 */

import { randomBytes } from 'crypto';
import { eventBus } from './event-bus.js';

export interface ExecutionLease {
  executionId: string;
  taskId: string;
  nodeId: string;
  agentName: string;
  slotIndex: number;
  resourceLock?: string;
  chatId: number;
  startedAt: number;
}

export interface AcquireSlotParams {
  taskId: string;
  nodeId: string;
  agentName: string;
  chatId: number;
  agentConcurrency?: number;
  resourceLock?: string;
}

export function createExecutionId(): string {
  return `exec_${randomBytes(8).toString('hex')}`;
}

class MultiSlotScheduler {
  private readonly leasesByExecId = new Map<string, ExecutionLease>();
  private readonly leasesByTaskId = new Map<string, ExecutionLease>();
  private readonly leasesByNode = new Map<string, Set<ExecutionLease>>();
  private readonly nodeMaxConcurrency = new Map<string, number>();
  private paused = false;

  isPaused(): boolean {
    return this.paused;
  }

  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    eventBus.emit('hub.paused_changed', { paused });
  }

  setNodeMaxConcurrency(nodeId: string, max: number): void {
    const clamped = Math.max(1, Math.min(64, Math.floor(Number.isFinite(max) ? max : 1)));
    this.nodeMaxConcurrency.set(nodeId, clamped);
  }

  getNodeMaxConcurrency(nodeId: string): number {
    return this.nodeMaxConcurrency.get(nodeId) ?? 1;
  }

  getNodeLeases(nodeId: string): ExecutionLease[] {
    const set = this.leasesByNode.get(nodeId);
    return set ? [...set] : [];
  }

  getAllLeases(): ExecutionLease[] {
    return [...this.leasesByExecId.values()];
  }

  getLeaseByExecutionId(executionId: string): ExecutionLease | undefined {
    return this.leasesByExecId.get(executionId);
  }

  getLeaseByTaskId(taskId: string): ExecutionLease | undefined {
    return this.leasesByTaskId.get(taskId);
  }

  getActiveSlotCount(nodeId: string): number {
    return this.leasesByNode.get(nodeId)?.size ?? 0;
  }

  /**
   * Check whether a node can currently accept another execution for the given
   * agent and optional exclusive resourceLock.
   */
  canAcquireSlot(
    nodeId: string,
    agentName: string,
    agentConcurrency = 1,
    resourceLock?: string,
  ): boolean {
    const current = this.leasesByNode.get(nodeId);
    const maxNode = this.getNodeMaxConcurrency(nodeId);
    if (current && current.size >= maxNode) return false;

    const maxAgent = Math.max(1, Math.min(64, Math.floor(agentConcurrency || 1)));
    if (current) {
      let agentCount = 0;
      for (const lease of current) {
        if (lease.agentName === agentName) agentCount++;
        if (resourceLock && lease.resourceLock === resourceLock) return false;
      }
      if (agentCount >= maxAgent) return false;
    }
    return true;
  }

  /**
   * Atomically acquire the lowest free slot index on `nodeId` if capacity,
   * per-agent concurrency, and `resourceLock` constraints allow.
   */
  tryAcquireSlot(params: AcquireSlotParams): ExecutionLease | null {
    const { taskId, nodeId, agentName, chatId } = params;
    const agentConcurrency = params.agentConcurrency ?? 1;
    const resourceLock = params.resourceLock?.trim() || undefined;

    if (!this.canAcquireSlot(nodeId, agentName, agentConcurrency, resourceLock)) {
      return null;
    }

    const usedSlots = new Set<number>();
    let nodeSet = this.leasesByNode.get(nodeId);
    if (!nodeSet) {
      nodeSet = new Set();
      this.leasesByNode.set(nodeId, nodeSet);
    }
    for (const l of nodeSet) usedSlots.add(l.slotIndex);

    const maxNode = this.getNodeMaxConcurrency(nodeId);
    let slotIndex = 0;
    while (slotIndex < maxNode && usedSlots.has(slotIndex)) slotIndex++;
    if (slotIndex >= maxNode) return null;

    const lease: ExecutionLease = {
      executionId: createExecutionId(),
      taskId,
      nodeId,
      agentName,
      slotIndex,
      resourceLock,
      chatId,
      startedAt: Date.now(),
    };
    nodeSet.add(lease);
    this.leasesByExecId.set(lease.executionId, lease);
    this.leasesByTaskId.set(lease.taskId, lease);
    return lease;
  }

  releaseByExecutionId(executionId: string): ExecutionLease | undefined {
    const lease = this.leasesByExecId.get(executionId);
    if (!lease) return undefined;
    this.removeLease(lease);
    return lease;
  }

  releaseByTaskId(taskId: string): ExecutionLease | undefined {
    const lease = this.leasesByTaskId.get(taskId);
    if (!lease) return undefined;
    this.removeLease(lease);
    return lease;
  }

  releaseAllForNode(nodeId: string): ExecutionLease[] {
    const set = this.leasesByNode.get(nodeId);
    if (!set || set.size === 0) return [];
    const removed = [...set];
    for (const l of removed) {
      this.leasesByExecId.delete(l.executionId);
      this.leasesByTaskId.delete(l.taskId);
    }
    this.leasesByNode.delete(nodeId);
    return removed;
  }

  /**
   * Reconcile node leases after worker reconnect: drop any leases whose
   * executionId/taskId is not reported still active by the worker.
   */
  reconcileNode(
    nodeId: string,
    activeExecutions: ReadonlySet<string>,
    activeTaskIds: ReadonlySet<string>,
  ): ExecutionLease[] {
    const set = this.leasesByNode.get(nodeId);
    if (!set || set.size === 0) return [];
    const stale: ExecutionLease[] = [];
    for (const lease of [...set]) {
      const stillAlive =
        activeExecutions.has(lease.executionId) || activeTaskIds.has(lease.taskId);
      if (!stillAlive) {
        this.removeLease(lease);
        stale.push(lease);
      }
    }
    return stale;
  }

  reset(): void {
    this.leasesByExecId.clear();
    this.leasesByTaskId.clear();
    this.leasesByNode.clear();
    this.nodeMaxConcurrency.clear();
    this.paused = false;
  }

  private removeLease(lease: ExecutionLease): void {
    this.leasesByExecId.delete(lease.executionId);
    this.leasesByTaskId.delete(lease.taskId);
    const set = this.leasesByNode.get(lease.nodeId);
    if (set) {
      set.delete(lease);
      if (set.size === 0) this.leasesByNode.delete(lease.nodeId);
    }
  }
}

export const scheduler = new MultiSlotScheduler();
