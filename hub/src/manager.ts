/**
 * Manager — Pure business logic for AnyAgent hub.
 * No UI dependencies (no grammy, no readline). Frontends (bot.ts, cli.ts) call these
 * functions and render the results in their own way.
 */

import { randomBytes } from 'crypto';
import {
  getAllNodes, getNodeById, getAgentByName, getAgentByNameAndNode, getAllAgents,
  getAgentSession,
  nodeDisplayAlias,
  insertPairCode, insertTask, updateTaskStatus, getTask,
  getQueuedTasksByNodeId, getRecentTasksByChatId, getRecentTasks as dbGetAllRecentTasks,
  getRunningTasksByNodeId, getPendingApprovalTasks, expireStaleApprovals,
  purgeTasksByChatId, purgeAllTasks, revokeNode as dbRevokeNode,
  getApprovalMode as dbGetApprovalMode, setApprovalMode as dbSetApprovalMode,
  isAgentTrusted as dbIsAgentTrusted, setAgentTrusted as dbSetAgentTrusted,
  listApprovalPolicies, insertApprovalPolicy, deleteApprovalPolicy,
  derivePrincipalId,
} from './db.js';
import {
  isNodeOnline,
  sendSpawn,
  disconnectNode,
  approvePair as gwApprovePair,
  rejectPair as gwRejectPair,
  listPendingPairings,
  decidePendingPairing,
  setActiveSession,
  getActiveSession,
  getActiveSessionByChatId,
  clearActiveSession,
  sendTtyInput,
  setDefaultAgent,
  getDefaultAgent,
  clearDefaultAgent,
  killForCancel,
} from './gateway.js';
import { isTerminalStatus } from './types.js';
import { buildSpawnContext } from './context.js';
import { waitForTaskTerminalEvent, eventBus } from './event-bus.js';
import { scheduler } from './scheduler.js';
import { evaluateApprovalPolicy } from './policy.js';
import { evaluateActiveCedar } from './cedar.js';
import { resolvePrincipalRole } from './enterprise-auth.js';
import {
  applyPrivacyShield,
  clearStashedRawIntent,
  getStashedRawIntent,
  type PrivacyShieldMode,
} from './privacy-shield.js';
import { issueExecutionReceipt } from './receipts.js';
import { scanTextForInjection, getInjectionGuardMode } from './injection-guard.js';
import { evaluateCwdCompatibility, resolveNodeCwd, routeIntent, type RoutingDecision } from './router.js';
import { stripTerminalControl } from './output.js';
import type { AgentRow, RoutingMethod, TaskRow, TaskSource } from './types.js';

const MAX_QUEUE_DEPTH = parseInt(process.env.MAX_QUEUE_DEPTH ?? '3', 10);
const APPROVAL_TIMEOUT_MS = (parseInt(process.env.APPROVAL_TIMEOUT_MINUTES ?? '15', 10) || 15) * 60 * 1000;

// Rolling live stdout/progress tail buffer per task so long-running (>60s)
// MCP status calls return partial live output instead of bare "Status: running"!
const MAX_LIVE_TAIL_BYTES = 16_384;
const MAX_LIVE_TAIL_TASKS = 200;
const liveTaskOutputTail = new Map<string, string>();

function appendLiveTail(taskId: string, chunkText: string): void {
  const clean = stripTerminalControl(chunkText);
  if (!clean) return;
  const prev = liveTaskOutputTail.get(taskId) ?? '';
  let next = prev + clean;
  if (next.length > MAX_LIVE_TAIL_BYTES) {
    next = next.slice(next.length - MAX_LIVE_TAIL_BYTES);
  }
  liveTaskOutputTail.delete(taskId);
  liveTaskOutputTail.set(taskId, next);
  if (liveTaskOutputTail.size > MAX_LIVE_TAIL_TASKS) {
    const oldest = liveTaskOutputTail.keys().next().value;
    if (oldest) liveTaskOutputTail.delete(oldest);
  }
}

eventBus.on('task.chunk', (evt) => {
  if (evt.taskId && evt.text) {
    appendLiveTail(evt.taskId, evt.text);
  }
});

eventBus.on('task.progress', (evt) => {
  if (!evt.taskId) return;
  if (evt.statusText) {
    appendLiveTail(evt.taskId, `[status] ${evt.statusText}\n`);
  } else if (typeof evt.current === 'number') {
    const totalStr = typeof evt.total === 'number' ? `/${evt.total}` : '';
    const labelStr = evt.label ? ` — ${evt.label}` : '';
    appendLiveTail(evt.taskId, `[progress] ${evt.current}${totalStr}${labelStr}\n`);
  }
});

export function getTaskLiveOutput(taskId: string): string {
  return (liveTaskOutputTail.get(taskId) ?? '').trim();
}

// --- Result types (UI-agnostic, frontends render these) ---

export interface TaskStartResult {
  outcome: 'started' | 'queued' | 'failed' | 'pending_approval' | 'offline' | 'queue_full';
  taskId: string;
  agentName: string;
  /**
   * Alias of the node the task was dispatched to (or would have been). Lets
   * the UI render "Started claude@spot" instead of just "Started claude" so
   * operators see WHICH machine picked up a short-form call.
   */
  nodeAlias?: string;
  error?: string;
  queuePosition?: number;
}

export interface RoutingResult {
  type: 'matched' | 'single' | 'ambiguous' | 'none';
  agent?: AgentRow;
  agents?: AgentRow[];
  method: RoutingMethod;
  decision?: RoutingDecision;
}

export interface QueueProcessResult {
  outcome: 'started' | 'failed' | 'empty';
  taskId?: string;
  agentName?: string;
  chatId?: number;
  error?: string;
}

// --- Utility ---

export function createTaskId(): string {
  return `task_${randomBytes(6).toString('hex')}`;
}

// --- Agent routing (shared by bot.ts, cli.ts, mcp.ts) ---

/**
 * Pick an agent using the 3-stage deterministic hybrid load-aware router
 * (hard eligibility -> exact mention/capabilities/BM25/local semantic ->
 * free scheduler slots & EWMA health tie-breaker). `allow` restricts the
 * candidate set (e.g. to the agents a scoped MCP token may call).
 */
export function findAgentByCapability(
  intent: string,
  allow?: (agent: AgentRow) => boolean,
  opts?: { cwd?: string; project?: string; sessionId?: string },
): RoutingResult {
  return routeIntent(intent, allow, opts);
}

/**
 * Pick an agent when the caller supplied only a short name like "claude" —
 * e.g. via the MCP tool `anyagent_claude`. Deterministic so the same input
 * always picks the same node on a given fleet state:
 *   1. Online agents win over offline.
 *   2. `cwd`-compatible nodes win over incompatible nodes (e.g. `/Users/...` Mac path -> Mac node).
 *   3. Tie-break by oldest pairing (ORDER BY agents.created_at ASC).
 *   4. Log the decision so operators can see *why* their task landed on
 *      a specific machine when they didn't pick one.
 *
 * Returns undefined when no agent with that name exists. Callers who want
 * to address a specific node should use getAgentByNameAndAlias directly.
 */
export function resolveShortFormAgent(
  name: string,
  opts?: { cwd?: string; project?: string; sessionId?: string },
): AgentRow | undefined {
  const candidates = getAllAgents().filter(a => a.name === name);
  if (candidates.length === 0) return undefined;

  const affinityNodeId = opts?.sessionId?.trim()
    ? getAgentSession(opts.sessionId.trim(), name)?.node_id
    : undefined;

  candidates.sort((a, b) => {
    const aOnline = isNodeOnline(a.node_id) ? 0 : 1;
    const bOnline = isNodeOnline(b.node_id) ? 0 : 1;
    if (aOnline !== bOnline) return aOnline - bOnline;
    if (affinityNodeId) {
      const aAff = a.node_id === affinityNodeId ? 0 : 1;
      const bAff = b.node_id === affinityNodeId ? 0 : 1;
      if (aAff !== bAff) return aAff - bAff;
    }
    if (opts?.cwd || opts?.project) {
      const aCompat = evaluateCwdCompatibility(a.node_id, opts.cwd, opts.project);
      const bCompat = evaluateCwdCompatibility(b.node_id, opts.cwd, opts.project);
      if (aCompat.compatible !== bCompat.compatible) return aCompat.compatible ? -1 : 1;
      if (aCompat.scoreDelta !== bCompat.scoreDelta) return bCompat.scoreDelta - aCompat.scoreDelta;
    }
    // created_at is ISO-8601 from SQLite's datetime('now'); string compare works.
    return a.created_at.localeCompare(b.created_at);
  });

  const picked = candidates[0];
  if (candidates.length > 1) {
    // The alternates are useful when diagnosing "why didn't it pick Beacon?"
    const alternates = candidates.slice(1).map(c => `${c.name}@${c.node_id.slice(0, 12)}`).join(', ');
    console.log(`[router] anyagent_${name} → ${name}@${picked.node_id} (online=${isNodeOnline(picked.node_id)}, skipped: ${alternates})`);
  }
  return picked;
}

// --- Task lifecycle ---

export interface StartTaskOptions {
  tokenLabel?: string | null;
  allowContext?: boolean;
  interactive?: boolean;
  source?: TaskSource;
  principalId?: string;
  conversationSessionId?: string | null;
  toolArgs?: Record<string, unknown>;
  cwd?: string;
  project?: string;
  privacyMode?: PrivacyShieldMode;
  worktree?: boolean;
  verifyCmd?: string | string[];
  basePatch?: string;
}

export function startAgentForTask(
  agent: AgentRow,
  taskId: string,
  intent: string,
  chatId: number,
  routingMethod: RoutingMethod,
  opts?: StartTaskOptions,
): TaskStartResult {
  const node = getNodeById(agent.node_id);
  const nodeAlias = node ? nodeDisplayAlias(node) : agent.node_id.replace(/^node_/, '').slice(0, 8);
  const result: TaskStartResult = { outcome: 'failed', taskId, agentName: agent.name, nodeAlias };

  if (!isNodeOnline(agent.node_id)) {
    clearStashedRawIntent(taskId);
    updateTaskStatus(taskId, 'failed', { error: 'Worker offline', agent_name: agent.name, node_id: agent.node_id, routing_method: routingMethod });
    result.outcome = 'offline';
    return result;
  }

  const currentTask = getTask(taskId);
  const source = opts?.source ?? currentTask?.source ?? 'cli';
  const surface = currentTask?.surface ?? source;
  const tokenLabel = opts?.tokenLabel !== undefined ? opts.tokenLabel : (currentTask?.token_label ?? null);
  const principalId = opts?.principalId ?? currentTask?.principal_id ?? derivePrincipalId(source, chatId, tokenLabel);
  const wasAlreadyApproved = currentTask?.status === 'submitted' && currentTask?.routing_method !== null;

  // Recover RAM-only raw intent if `intent` came back from scrubbed SQLite `tasks.intent` (e.g. after approval)
  const rawIntent = getStashedRawIntent(taskId, false) ?? intent;

  // Privacy & Secret Shield: detect secrets before dispatching to cloud agents.
  const shield = applyPrivacyShield(rawIntent, agent, opts?.privacyMode, taskId);
  if (!shield.allowed) {
    clearStashedRawIntent(taskId);
    updateTaskStatus(taskId, 'failed', {
      error: shield.error ?? 'Blocked by Privacy Shield',
      agent_name: agent.name,
      node_id: agent.node_id,
      routing_method: routingMethod,
    });
    try {
      issueExecutionReceipt({
        taskId, phase: 'denied', principalId, surface,
        agentName: agent.name, nodeId: agent.node_id, agentDefinitionHash: agent.definition_hash,
        intent: shield.sanitizedIntent, policyEngine: 'privacy-shield', policyAction: 'deny',
        privacyMode: shield.mode, secretsProtectedCount: shield.findings.length, status: 'failed',
      });
    } catch { /* ignore */ }
    result.outcome = 'failed';
    result.error = shield.error ?? 'Blocked by Privacy Shield';
    return result;
  }
  const effectiveIntent = shield.sanitizedIntent;

  // Wave 6.1: Inspect structured `toolArgs` (for direct `mcp-proxy` native calls)
  // through both Privacy Shield and Prompt Injection Firewall so secrets or
  // adversarial payloads inside structured arguments cannot bypass security gates.
  let effectiveToolArgs = opts?.toolArgs;
  let toolArgsJson = '';
  if (opts?.toolArgs !== undefined) {
    try {
      toolArgsJson = JSON.stringify(opts.toolArgs);
    } catch {
      toolArgsJson = '';
    }
    if (toolArgsJson) {
      const argsShield = applyPrivacyShield(toolArgsJson, agent, opts?.privacyMode, `${taskId}:args`);
      if (!argsShield.allowed) {
        clearStashedRawIntent(taskId);
        clearStashedRawIntent(`${taskId}:args`);
        updateTaskStatus(taskId, 'failed', {
          error: argsShield.error ?? 'Tool arguments blocked by Privacy Shield',
          agent_name: agent.name,
          node_id: agent.node_id,
          routing_method: routingMethod,
        });
        try {
          issueExecutionReceipt({
            taskId, phase: 'denied', principalId, surface,
            agentName: agent.name, nodeId: agent.node_id, agentDefinitionHash: agent.definition_hash,
            intent: shield.sanitizedIntent, policyEngine: 'privacy-shield', policyAction: 'deny',
            privacyMode: argsShield.mode, secretsProtectedCount: argsShield.findings.length, status: 'failed',
          });
        } catch { /* ignore */ }
        result.outcome = 'failed';
        result.error = argsShield.error ?? 'Tool arguments blocked by Privacy Shield';
        return result;
      }
      if (argsShield.sanitizedIntent !== toolArgsJson) {
        try {
          effectiveToolArgs = JSON.parse(argsShield.sanitizedIntent) as Record<string, unknown>;
        } catch {
          effectiveToolArgs = opts.toolArgs;
        }
      }
      clearStashedRawIntent(`${taskId}:args`);
    }
  }

  // Prompt Injection Firewall: fail-closed block + Ed25519 denial receipt when mode === 'block'
  const injMode = getInjectionGuardMode();
  const injScan = injMode !== 'off'
    ? scanTextForInjection(toolArgsJson ? `${rawIntent}\n${toolArgsJson}` : rawIntent)
    : { risk: 'clean' as const, findings: [], sanitizedText: effectiveIntent };

  if (injMode === 'block' && injScan.risk === 'high') {
    clearStashedRawIntent(taskId);
    const codes = injScan.findings.filter(f => f.severity === 'high').map(f => f.code).join(', ');
    const errMsg = `Blocked by Prompt Injection Firewall [${codes}]: adversarial instruction override or exfiltration directive detected.`;
    updateTaskStatus(taskId, 'failed', {
      error: errMsg,
      agent_name: agent.name,
      node_id: agent.node_id,
      routing_method: routingMethod,
    });
    try {
      issueExecutionReceipt({
        taskId, phase: 'denied', principalId, surface,
        agentName: agent.name, nodeId: agent.node_id, agentDefinitionHash: agent.definition_hash,
        intent: scrubForReceipt(effectiveIntent, rawIntent),
        policyEngine: 'injection-guard', policyAction: 'deny',
        privacyMode: shield.mode, secretsProtectedCount: shield.findings.length,
        injectionRisk: injScan.risk, status: 'failed',
      });
    } catch { /* ignore */ }
    result.outcome = 'failed';
    result.error = errMsg;
    return result;
  }

  if (!wasAlreadyApproved) {
    // Opt-in Cedar Policy-as-Code evaluation (no-op when no Cedar policies loaded)
    const cedarDecision = evaluateActiveCedar({
      principal: {
        id: principalId,
        role: resolvePrincipalRole(principalId.replace(/^console:/, ''), 'admin'),
      },
      action: 'run',
      resource: {
        name: agent.name,
        nodeAlias,
        driver: agent.driver ?? 'exec',
        sandbox: agent.sandbox ?? 'standard',
      },
      context: {
        surface,
        source,
        intent,
        tokenLabel: tokenLabel ?? '',
        cwd: opts?.cwd ?? '',
      },
    });

    if (cedarDecision.decision === 'forbid') {
      clearStashedRawIntent(taskId);
      updateTaskStatus(taskId, 'failed', {
        error: `Denied by Cedar policy: ${cedarDecision.reason}`,
        agent_name: agent.name,
        node_id: agent.node_id,
        routing_method: routingMethod,
      });
      try {
        issueExecutionReceipt({
          taskId, phase: 'denied', principalId, surface,
          agentName: agent.name, nodeId: agent.node_id, agentDefinitionHash: agent.definition_hash,
          intent: scrubForReceipt(effectiveIntent, rawIntent), policyEngine: 'cedar', policyAction: 'forbid',
          privacyMode: shield.mode, secretsProtectedCount: shield.findings.length,
          injectionRisk: injScan.risk, status: 'failed',
        });
      } catch { /* ignore */ }
      result.outcome = 'failed';
      result.error = cedarDecision.reason;
      return result;
    }

    if (cedarDecision.decision === 'require_approval') {
      const expiresAt = new Date(Date.now() + APPROVAL_TIMEOUT_MS).toISOString();
      updateTaskStatus(taskId, 'pending_approval', {
        agent_name: agent.name,
        node_id: agent.node_id,
        routing_method: routingMethod,
        approval_expires_at: expiresAt,
      });
      const timer = setTimeout(() => {
        const t = getTask(taskId);
        if (t && t.status === 'pending_approval') {
          clearStashedRawIntent(taskId);
          updateTaskStatus(taskId, 'failed', { error: 'Approval timed out' });
        }
      }, APPROVAL_TIMEOUT_MS);
      timer.unref();
      result.outcome = 'pending_approval';
      return result;
    }

    const decision = evaluateApprovalPolicy({
      surface,
      agentName: agent.name,
      nodeAlias,
      principalId,
      isTrusted: dbIsAgentTrusted(agent.name, agent.node_id),
      globalMode: dbGetApprovalMode(chatId),
      policies: listApprovalPolicies(),
    });

    if (decision.action === 'deny') {
      updateTaskStatus(taskId, 'failed', {
        error: `Denied by policy: ${decision.reason}`,
        agent_name: agent.name,
        node_id: agent.node_id,
        routing_method: routingMethod,
      });
      result.outcome = 'failed';
      result.error = decision.reason;
      return result;
    }

    if (decision.action === 'require_approval') {
      const expiresAt = new Date(Date.now() + APPROVAL_TIMEOUT_MS).toISOString();
      updateTaskStatus(taskId, 'pending_approval', {
        agent_name: agent.name,
        node_id: agent.node_id,
        routing_method: routingMethod,
        approval_expires_at: expiresAt,
      });
      const timer = setTimeout(() => {
        const t = getTask(taskId);
        if (t && t.status === 'pending_approval') {
          updateTaskStatus(taskId, 'failed', { error: 'Approval timed out' });
        }
      }, APPROVAL_TIMEOUT_MS);
      timer.unref();
      result.outcome = 'pending_approval';
      return result;
    }
  }

  // Sync persisted node max_concurrency into scheduler (if declared > 1).
  if (node?.max_concurrency && node.max_concurrency > 1 && scheduler.getNodeMaxConcurrency(agent.node_id) === 1) {
    scheduler.setNodeMaxConcurrency(agent.node_id, node.max_concurrency);
  }

  // Multi-slot & global pause check (P1.1).
  // Respect legacy direct setActiveSession() when node has maxConcurrency=1 and no scheduler lease.
  const legacyBusy =
    scheduler.getNodeMaxConcurrency(agent.node_id) <= 1 &&
    scheduler.getActiveSlotCount(agent.node_id) === 0 &&
    Boolean(getActiveSession(agent.node_id));

  const lease = (scheduler.isPaused() || legacyBusy)
    ? null
    : scheduler.tryAcquireSlot({
        taskId,
        nodeId: agent.node_id,
        agentName: agent.name,
        chatId,
        agentConcurrency: agent.concurrency ?? 1,
        resourceLock: agent.resource_lock || undefined,
      });

  if (!lease) {
    const queued = getQueuedTasksByNodeId(agent.node_id);
    if (queued.length >= MAX_QUEUE_DEPTH) {
      updateTaskStatus(taskId, 'failed', { error: `Queue full (${MAX_QUEUE_DEPTH})`, agent_name: agent.name, node_id: agent.node_id, routing_method: routingMethod });
      result.outcome = 'queue_full';
      return result;
    }
    updateTaskStatus(taskId, 'queued', { agent_name: agent.name, node_id: agent.node_id, routing_method: routingMethod });
    result.outcome = 'queued';
    result.queuePosition = queued.length + 1;
    return result;
  }

  // Spawn with unique executionId correlation
  const agentArgs: string[] = JSON.parse(agent.args_json);
  const isContextAware = agent.context_aware !== 0;
  const sessionId = opts?.conversationSessionId !== undefined
    ? opts.conversationSessionId
    : (currentTask?.conversation_session_id ?? null);
  const cleanSessionId = typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : undefined;
  const existingSession = cleanSessionId ? getAgentSession(cleanSessionId, agent.name) : undefined;
  const resumeSessionId =
    existingSession &&
    existingSession.node_id === agent.node_id &&
    /^[A-Za-z0-9_.-]{4,128}$/.test(existingSession.worker_session_id)
      ? existingSession.worker_session_id
      : undefined;
  const spawnContext = opts?.interactive
    ? undefined
    : isContextAware
      ? buildSpawnContext(chatId, effectiveIntent, {
          tokenLabel,
          allowContext: opts?.allowContext,
          conversationSessionId: resumeSessionId ? null : sessionId,
        })
      : effectiveIntent;
  const resolvedCwd = resolveNodeCwd(opts?.cwd, agent.node_id, opts?.project);
  const ok = sendSpawn(agent.node_id, agent.binary, agentArgs, taskId, spawnContext, {
    agentName: agent.name,
    interactive: opts?.interactive,
    executionId: lease.executionId,
    toolArgs: effectiveToolArgs,
    cwd: resolvedCwd,
    worktree: opts?.worktree,
    verifyCmd: opts?.verifyCmd,
    basePatch: opts?.basePatch,
    sessionId: cleanSessionId,
    resumeSessionId,
  });
  clearStashedRawIntent(taskId);
  if (!ok) {
    scheduler.releaseByExecutionId(lease.executionId);
    updateTaskStatus(taskId, 'failed', { error: 'Failed to spawn', agent_name: agent.name, node_id: agent.node_id, routing_method: routingMethod });
    result.outcome = 'failed';
    result.error = 'Failed to spawn';
    return result;
  }

  if (scheduler.getActiveSlotCount(agent.node_id) === 1) {
    setActiveSession(agent.node_id, chatId, agent.name);
  }
  updateTaskStatus(taskId, 'running', {
    agent_name: agent.name,
    node_id: agent.node_id,
    routing_method: routingMethod,
    execution_id: lease.executionId,
    slot_index: lease.slotIndex,
  });
  try {
    issueExecutionReceipt({
      taskId, phase: 'dispatched', principalId, surface,
      agentName: agent.name, nodeId: agent.node_id, agentDefinitionHash: agent.definition_hash,
      intent: scrubForReceipt(effectiveIntent, rawIntent), policyEngine: 'hub', policyAction: 'allow',
      privacyMode: shield.mode, secretsProtectedCount: shield.findings.length,
      injectionRisk: injScan.risk, status: 'running',
    });
  } catch { /* ignore */ }
  result.outcome = 'started';
  return result;
}

function scrubForReceipt(effectiveIntent: string, rawIntent: string): string {
  // Never hash or commit raw unredacted secrets on local agents into disk receipts
  if (effectiveIntent !== rawIntent) return effectiveIntent;
  return applyPrivacyShield(rawIntent, undefined, 'redact').sanitizedIntent;
}

/**
 * The agent a task is bound to. Once a task has a node_id it must stay on that
 * machine — resolving by name alone could hand a task that was queued for, or
 * approved on, claude@laptop to claude@gpu. Returns undefined if that agent is
 * gone or quarantined.
 */
export function resolveTaskAgent(task: Pick<TaskRow, 'agent_name' | 'node_id'>): AgentRow | undefined {
  if (!task.agent_name) return undefined;
  if (task.node_id) return getAgentByNameAndNode(task.agent_name, task.node_id);
  return getAgentByName(task.agent_name);
}

// --- Queue processing ---

export function processNextQueued(nodeId: string): QueueProcessResult {
  if (scheduler.isPaused()) return { outcome: 'empty' };
  if (!isNodeOnline(nodeId)) return { outcome: 'empty' };
  const legacyBusy =
    scheduler.getNodeMaxConcurrency(nodeId) <= 1 &&
    scheduler.getActiveSlotCount(nodeId) === 0 &&
    Boolean(getActiveSession(nodeId));
  if (legacyBusy) return { outcome: 'empty' };

  let firstStarted: QueueProcessResult | null = null;
  const queued = getQueuedTasksByNodeId(nodeId);
  for (const next of queued) {
    const agent = resolveTaskAgent({ agent_name: next.agent_name, node_id: nodeId });
    if (!agent) {
      updateTaskStatus(next.task_id, 'failed', { error: 'Agent no longer available' });
      continue;
    }

    const lease = scheduler.tryAcquireSlot({
      taskId: next.task_id,
      nodeId: agent.node_id,
      agentName: agent.name,
      chatId: next.chat_id ?? 0,
      agentConcurrency: agent.concurrency ?? 1,
      resourceLock: agent.resource_lock || undefined,
    });
    if (!lease) {
      // Slot or resourceLock busy for this agent; check if another queued task can run.
      continue;
    }

    const agentArgs: string[] = JSON.parse(agent.args_json);
    const isContextAware = agent.context_aware !== 0;
    const allowContext = !next.token_label || next.token_label === 'admin';
    const rawQueuedIntent = getStashedRawIntent(next.task_id, true) ?? next.intent;
    const queuedShield = applyPrivacyShield(rawQueuedIntent, agent, undefined, next.task_id);
    const effectiveQueuedIntent = queuedShield.allowed ? queuedShield.sanitizedIntent : next.intent;
    const spawnIntent = isContextAware
      ? buildSpawnContext(next.chat_id, effectiveQueuedIntent, {
          tokenLabel: next.token_label,
          allowContext,
          conversationSessionId: next.conversation_session_id,
        })
      : effectiveQueuedIntent;
    const ok = sendSpawn(agent.node_id, agent.binary, agentArgs, next.task_id, spawnIntent, {
      agentName: agent.name,
      executionId: lease.executionId,
    });
    if (!ok) {
      scheduler.releaseByExecutionId(lease.executionId);
      updateTaskStatus(next.task_id, 'failed', { error: 'Failed to spawn from queue' });
      continue;
    }

    if (scheduler.getActiveSlotCount(agent.node_id) === 1) {
      setActiveSession(agent.node_id, next.chat_id ?? 0, agent.name);
    }
    updateTaskStatus(next.task_id, 'running', {
      execution_id: lease.executionId,
      slot_index: lease.slotIndex,
    });
    if (!firstStarted) {
      firstStarted = { outcome: 'started', taskId: next.task_id, agentName: agent.name, chatId: next.chat_id ?? undefined };
    }
  }
  return firstStarted ?? { outcome: 'empty' };
}

/**
 * Stop an active session cleanly: cancel any running task on `nodeId` AND kill
 * the remote process so `stop`/`call`/`switch` never orphan worker processes (V7).
 */
export function stopActiveSession(nodeId: string, by: string = 'operator'): { killed: boolean } {
  const running = getRunningTasksByNodeId(nodeId);
  let killed = false;
  for (const t of running) {
    const res = cancelTask(t.task_id, by);
    if (res.killed) killed = true;
  }
  if (!killed) {
    killed = killForCancel(nodeId);
    if (!killed) {
      scheduler.releaseAllForNode(nodeId);
      clearActiveSession(nodeId);
    }
  }
  return { killed };
}

/**
 * Wait until a task reaches a terminal state via EventBus push wakeup (<1ms
 * latency instead of 250ms SQLite busy-polling, P1.1), or return null on timeout.
 */
export async function waitForTerminal(taskId: string, timeoutMs: number): Promise<TaskRow | null> {
  return waitForTaskTerminalEvent(taskId, timeoutMs, getTask);
}

/** Pause/resume task dispatching globally (used by admin.sock / ctl / Console). */
export function isHubPaused(): boolean {
  return scheduler.isPaused();
}

export function setHubPaused(paused: boolean): void {
  scheduler.setPaused(paused);
  if (!paused) {
    for (const node of getAllNodes()) {
      if (isNodeOnline(node.node_id)) {
        processNextQueued(node.node_id);
      }
    }
  }
}

/** Emergency panic stop: pause dispatching and cancel/kill every running task. */
export function panicStopAll(by: string = 'operator'): { cancelled: number; killed: number } {
  scheduler.setPaused(true);
  let cancelled = 0;
  let killed = 0;
  for (const node of getAllNodes()) {
    const running = getRunningTasksByNodeId(node.node_id);
    for (const t of running) {
      const res = cancelTask(t.task_id, `panic:${by}`);
      if (res.ok) cancelled++;
      if (res.killed) killed++;
    }
  }
  return { cancelled, killed };
}

// Re-export declarative policy helpers for Admin API / CLI / Chat Plugins
export { listApprovalPolicies, insertApprovalPolicy, deleteApprovalPolicy };

// --- Cancellation (AR-6) ---

export interface CancelResult {
  ok: boolean;
  task?: TaskRow;
  reason?: string;
  /** True if a running process was asked to stop. */
  killed?: boolean;
}

/**
 * Cancel any non-terminal task. Queued / pending-approval / routed tasks are
 * simply marked cancelled; a running task's process is killed on its worker
 * (gateway.killForCancel handles the exit that follows).
 */
export function cancelTask(taskId: string, by: string = 'user'): CancelResult {
  const task = getTask(taskId);
  if (!task) return { ok: false, reason: 'not found' };
  if (isTerminalStatus(task.status)) return { ok: false, task, reason: `already ${task.status}` };

  clearStashedRawIntent(taskId);
  const wasRunning = task.status === 'running';
  updateTaskStatus(taskId, 'cancelled', { error: `Cancelled by ${by}` });
  let killed = false;
  if (wasRunning && task.node_id) {
    killed = killForCancel(task.node_id, task.execution_id ?? undefined);
    // Worker offline: nothing to kill. Free the lease/slot; queue resumes on reconnect.
    if (!killed) {
      scheduler.releaseByTaskId(taskId);
      if (scheduler.getActiveSlotCount(task.node_id) === 0) {
        clearActiveSession(task.node_id);
      }
    }
  }
  return { ok: true, task: getTask(taskId), killed };
}

// --- Approval ---

export function handleApprovalDecision(taskId: string, decision: 'approve' | 'deny' | 'trust'): { ok: boolean; task?: TaskRow; agentName?: string; agent?: AgentRow } {
  const task = getTask(taskId);
  if (!task || task.status !== 'pending_approval') return { ok: false };

  if (decision === 'deny') {
    updateTaskStatus(taskId, 'failed', { error: 'Denied by operator' });
    return { ok: true, task };
  }

  if (decision === 'trust' && task.agent_name && task.node_id) {
    dbSetAgentTrusted(task.agent_name, task.node_id, true);
  }

  // Reset to submitted so startAgentForTask can proceed past approval gate
  updateTaskStatus(taskId, 'submitted');
  // The operator approved THIS machine's agent — never re-resolve by name.
  return { ok: true, task, agentName: task.agent_name ?? undefined, agent: resolveTaskAgent(task) };
}

// --- Pairing ---

export function generatePairCode(): { code: string; expiresAt: Date } {
  const code = randomBytes(16).toString('hex').toUpperCase();
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
  insertPairCode(code, expiresAt, '');
  return { code, expiresAt };
}

export function approveWorkerPairing(connId: string): string | null {
  return gwApprovePair(connId);
}

export function rejectWorkerPairing(connId: string): void {
  gwRejectPair(connId);
}

export { listPendingPairings, decidePendingPairing };

// --- Worker management ---

export function revokeWorker(nodeId: string): boolean {
  // Synchronously disconnect the live WebSocket BEFORE/WITH deleting DB rows (V8 / SEC-02).
  disconnectNode(nodeId, 'Node revoked');
  return dbRevokeNode(nodeId);
}

export function getWorkerList(): Array<{ nodeId: string; name: string; alias: string; description: string; online: boolean }> {
  return getAllNodes().map(n => ({
    nodeId: n.node_id,
    name: n.name || n.node_id,
    alias: nodeDisplayAlias(n),
    description: n.description,
    online: isNodeOnline(n.node_id),
  }));
}

export function getAgentList(): Array<{
  name: string;
  description: string;
  capabilities: string[];
  nodeId: string;
  nodeAlias: string;
  nodeName: string;
  online: boolean;
  contextAware: boolean;
  driver: string;
  inputSchemaJson?: string;
}> {
  // Pre-load nodes into a map so we don't N+1 across agent rows.
  const nodesByIdMap = new Map<string, { alias: string; name: string }>();
  for (const n of getAllNodes()) {
    nodesByIdMap.set(n.node_id, { alias: nodeDisplayAlias(n), name: n.name || n.node_id });
  }
  return getAllAgents().map(a => {
    const n = nodesByIdMap.get(a.node_id);
    // Fallback if the node row was somehow deleted but the agent wasn't — use a
    // single DB call rather than silently drop the agent from the UI.
    let alias = n?.alias;
    let nodeName = n?.name;
    if (alias === undefined) {
      const row = getNodeById(a.node_id);
      alias = row ? nodeDisplayAlias(row) : a.node_id.replace(/^node_/, '').slice(0, 8);
      nodeName = row?.name || a.node_id;
    }
    return {
      name: a.name,
      description: a.description,
      capabilities: JSON.parse(a.capabilities || '[]'),
      nodeId: a.node_id,
      nodeAlias: alias,
      nodeName: nodeName ?? a.node_id,
      online: isNodeOnline(a.node_id),
      contextAware: a.context_aware !== 0,
      driver: a.driver ?? 'exec',
      ...(a.input_schema_json ? { inputSchemaJson: a.input_schema_json } : {}),
    };
  });
}

// --- Session ---

export { getActiveSession, getActiveSessionByChatId, clearActiveSession, sendTtyInput };
export { setDefaultAgent, getDefaultAgent, clearDefaultAgent };

// --- Task queries ---

export function getRecentTasks(chatId: number, limit: number = 10): TaskRow[] {
  return getRecentTasksByChatId(chatId, limit);
}

export function getAllRecentTasks(limit: number = 10): TaskRow[] {
  return dbGetAllRecentTasks(limit);
}

export { getTask, purgeTasksByChatId, purgeAllTasks, getPendingApprovalTasks, expireStaleApprovals };

// --- Approval config ---

export function getApprovalMode(chatId: number): string {
  return dbGetApprovalMode(chatId);
}

export function setApprovalMode(chatId: number, mode: 'off' | 'mcp' | 'always'): void {
  dbSetApprovalMode(chatId, mode);
}

export { dbIsAgentTrusted as isAgentTrusted };

// --- Agent definition review (AR-3) ---

export { listPendingReviews, getPendingReview, approvePendingAgent, rejectPendingAgent, reviewMode, type PendingReview } from './declare.js';
