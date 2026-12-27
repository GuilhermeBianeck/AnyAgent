/**
 * A2A v1.0+ surface (AR-8 + Phase 2 P2.2) — opt-in with A2A_ENABLED=1.
 *
 * Publishes:
 *   GET  /.well-known/agent-card.json   Ed25519 JWS-signed Agent Card (§8.4.1)
 *   GET  /.well-known/jwks.json         Hub Ed25519 public JWK for verification
 *   POST /a2a                           JSON-RPC binding:
 *     - SendMessage / message/send
 *     - SendStreamingMessage / message/stream (SSE text/event-stream)
 *     - SubscribeToTask / tasks/resubscribe   (SSE text/event-stream)
 *     - GetTask / tasks/get
 *     - CancelTask / tasks/cancel
 *     - CreateTaskPushNotificationConfig / tasks/pushNotificationConfig/set
 *     - GetTaskPushNotificationConfig    / tasks/pushNotificationConfig/get
 *     - ListTaskPushNotificationConfigs  / tasks/pushNotificationConfig/list
 *     - DeleteTaskPushNotificationConfig / tasks/pushNotificationConfig/delete
 */

import { randomBytes } from 'crypto';
import type { IncomingMessage, ServerResponse } from 'http';
import {
  getTask, insertTask, getAgentByNameAndAlias, getNodeById, nodeDisplayAlias,
  upsertA2aPushConfig, getA2aPushConfig, listA2aPushConfigsForTask, deleteA2aPushConfig,
  type A2aPushConfigRow,
} from './db.js';
import {
  createTaskId, findAgentByCapability, resolveShortFormAgent, startAgentForTask,
  cancelTask, waitForTerminal, getAgentList,
} from './manager.js';
import { scopeAllows, scopeAllowsAnyNode, taskOutOfScope, type TokenScope } from './tokens.js';
import { recordMcpCall } from './audit.js';
import { getBuildInfo } from './build-info.js';
import { notifyApprovalPending } from './mcp.js';
import { stripTerminalControl } from './output.js';
import { signJwsDetached, signJwsCompact } from './hub-identity.js';
import { eventBus } from './event-bus.js';
import { isTerminalStatus, type AgentRow, type TaskRow } from './types.js';

const LEGACY_METHOD_MAP: Record<string, string> = {
  'message/send': 'SendMessage',
  'message/stream': 'SendStreamingMessage',
  'tasks/get': 'GetTask',
  'tasks/cancel': 'CancelTask',
  'tasks/resubscribe': 'SubscribeToTask',
  'tasks/pushNotificationConfig/set': 'CreateTaskPushNotificationConfig',
  'tasks/pushNotificationConfig/get': 'GetTaskPushNotificationConfig',
  'tasks/pushNotificationConfig/list': 'ListTaskPushNotificationConfigs',
  'tasks/pushNotificationConfig/delete': 'DeleteTaskPushNotificationConfig',
};

const KNOWN_A2A_METHODS = new Set([
  'SendMessage',
  'SendStreamingMessage',
  'SubscribeToTask',
  'GetTask',
  'CancelTask',
  'CreateTaskPushNotificationConfig',
  'GetTaskPushNotificationConfig',
  'ListTaskPushNotificationConfigs',
  'DeleteTaskPushNotificationConfig',
]);

export const A2A_PROTOCOL_VERSION = '1.0';
export const AGENT_CARD_PATH = '/.well-known/agent-card.json';
export const JWKS_PATH = '/.well-known/jwks.json';
export const A2A_RPC_PATH = '/a2a';

export function a2aEnabled(): boolean {
  return process.env.A2A_ENABLED === '1';
}

/** How long a non-returnImmediately SendMessage or stream waits for the agent. */
function waitMs(): number {
  const v = parseInt(process.env.A2A_WAIT_MS ?? '', 10);
  return Number.isFinite(v) && v >= 0 && v <= 600_000 ? v : 60_000;
}

// A2A JSON-RPC error codes (from @a2a-js/sdk).
const ERR = {
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL: -32603,
  TASK_NOT_FOUND: -32001,
  TASK_NOT_CANCELABLE: -32002,
  UNSUPPORTED_OPERATION: -32004,
} as const;

// ---------------------------------------------------------------------------
// JCS (RFC 8785) Canonicalization & Ed25519 JWS-Signed Agent Card (§8.4.1)
// ---------------------------------------------------------------------------

function cleanEmptyForJcs(d: unknown): unknown {
  if (d === '' || d === null || d === undefined) return null;
  if (Array.isArray(d)) {
    const cleaned = d.map(cleanEmptyForJcs).filter(v => v !== null);
    return cleaned.length > 0 ? cleaned : null;
  }
  if (typeof d === 'object') {
    if (d instanceof Date) return d.toISOString();
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(d as Record<string, unknown>)) {
      const cv = cleanEmptyForJcs(v);
      if (cv !== null) out[k] = cv;
    }
    return Object.keys(out).length > 0 ? out : null;
  }
  return d;
}

export function jcsStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map(jcsStringify).join(',') + ']';
  }
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  return '{' + keys.map(k => `${JSON.stringify(k)}:${jcsStringify(rec[k])}`).join(',') + '}';
}

function aliasFor(nodeId: string | null): string {
  if (!nodeId) return '';
  const node = getNodeById(nodeId);
  return node ? nodeDisplayAlias(node) : nodeId.replace(/^node_/, '').slice(0, 8);
}

export function buildAgentCard(baseUrl: string): Record<string, unknown> {
  const agents = getAgentList(); // approved agents only (quarantined ones are excluded)
  const skills: Array<Record<string, unknown>> = [
    {
      id: 'route',
      name: 'Route to the best agent',
      description: 'The hub picks an agent by matching the request against agent capabilities.',
      tags: ['routing'],
    },
    ...agents.map(a => ({
      id: `${a.name}@${a.nodeAlias}`,
      name: `${a.name} on ${a.nodeAlias}`,
      description: a.description || a.name,
      ...(a.capabilities.length > 0 ? { tags: a.capabilities } : {}),
    })),
  ];

  const unsignedCard: Record<string, unknown> = {
    name: 'AnyAgent',
    description: 'A personal fleet of agents (Claude Code, Codex, Ollama, scripts, ...) across your machines. Pick one with metadata.skillId, or let the hub route.',
    version: getBuildInfo().version,
    supportedInterfaces: [
      { url: `${baseUrl}${A2A_RPC_PATH}`, protocolBinding: 'JSONRPC', protocolVersion: A2A_PROTOCOL_VERSION },
    ],
    capabilities: { streaming: true, pushNotifications: true },
    securitySchemes: {
      bearer: { httpAuthSecurityScheme: { scheme: 'bearer', description: 'MCP_TOKEN, scoped token, or OAuth 2.1 access token' } },
    },
    securityRequirements: [{ schemes: { bearer: {} } }],
    defaultInputModes: ['text/plain'],
    defaultOutputModes: ['text/plain'],
    skills,
  };

  // Produce RFC 8785 JCS canonical representation matching @a2a-js/sdk's canonicalizeAgentCard()
  // (drops empty arrays/objects/strings, excludes `signatures`, sorts keys lexicographically).
  const cleaned = cleanEmptyForJcs(unsignedCard) ?? {};
  const canonicalPayload = jcsStringify(cleaned);
  const sig = signJwsDetached(canonicalPayload, { jku: `${baseUrl}${JWKS_PATH}` });

  return {
    ...unsignedCard,
    signatures: [sig],
  };
}

// ---------------------------------------------------------------------------
// Task mapping
// ---------------------------------------------------------------------------

export function toA2aState(task: Pick<TaskRow, 'status' | 'error'>): string {
  switch (task.status) {
    case 'running': return 'TASK_STATE_WORKING';
    case 'complete': return 'TASK_STATE_COMPLETED';
    case 'cancelled': return 'TASK_STATE_CANCELED';
    case 'failed':
      return task.error === 'Denied by operator' ? 'TASK_STATE_REJECTED' : 'TASK_STATE_FAILED';
    case 'timeout': return 'TASK_STATE_FAILED';
    // Waiting on the hub operator, not on the A2A client, so this is not
    // INPUT_REQUIRED (which would invite the client to send input).
    default: return 'TASK_STATE_SUBMITTED'; // submitted | routed | queued | pending_approval
  }
}

function isoTime(sqlite: string): string {
  return sqlite.includes('T') ? sqlite : `${sqlite.replace(' ', 'T')}Z`;
}

export function toA2aTask(task: TaskRow): Record<string, unknown> {
  const contextId = task.conversation_session_id || task.task_id;
  const status: Record<string, unknown> = { state: toA2aState(task), timestamp: isoTime(task.updated_at) };
  const note = task.error
    ?? (task.status === 'pending_approval' ? 'Waiting for operator approval' : task.status === 'queued' ? 'Queued behind another task on this machine' : undefined);
  if (note) {
    status.message = { messageId: `${task.task_id}-status`, contextId, taskId: task.task_id, role: 'ROLE_AGENT', parts: [{ text: note }] };
  }
  const out: Record<string, unknown> = { id: task.task_id, contextId, status };
  if (task.result_summary) {
    out.artifacts = [{ artifactId: `${task.task_id}-result`, name: 'result', parts: [{ text: stripTerminalControl(task.result_summary) }] }];
  }
  out.metadata = { agent: task.agent_name ?? undefined, node: aliasFor(task.node_id) || undefined, anyagentStatus: task.status };
  return out;
}

// ---------------------------------------------------------------------------
// Signed Push Webhooks (Phase 2 — P2.2)
// ---------------------------------------------------------------------------

function parseIpv4(host: string): [number, number, number, number] | null {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const octets = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])] as [number, number, number, number];
  if (octets.some(o => o < 0 || o > 255)) return null;
  return octets;
}

function unwrapIpv6MappedIpv4(host: string): string {
  // Node URL normalizes ::ffff:169.254.169.254 into ::ffff:a9fe:a9fe in hostname!
  const hexMatch = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (hexMatch) {
    const hi = parseInt(hexMatch[1], 16);
    const lo = parseInt(hexMatch[2], 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  const dottedMatch = host.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i);
  if (dottedMatch) return dottedMatch[1];
  return host;
}

export function isWebhookUrlAllowed(rawUrl: string): boolean {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  if (u.username || u.password) return false;

  const rawHost = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!rawHost) return false;
  const host = unwrapIpv6MappedIpv4(rawHost);

  // Always block cloud metadata, unspecified, and link-local SSRF targets
  if (
    host === '0.0.0.0' ||
    host === '::' ||
    host === '169.254.169.254' ||
    host === '100.100.100.200' ||
    host === 'fd00:ec2::254' ||
    host.startsWith('169.254.') ||
    host.startsWith('fe80:') ||
    host === 'metadata.google.internal' ||
    host === 'metadata' ||
    host === 'instance-data'
  ) {
    return false;
  }

  const ipv4 = parseIpv4(host);
  const isLoopback =
    host === 'localhost' ||
    host === '::1' ||
    (ipv4 !== null && ipv4[0] === 127);

  if (process.env.AIRGAP === '1') {
    return isLoopback;
  }
  if (isLoopback) {
    return process.env.A2A_ALLOW_LOOPBACK_WEBHOOKS !== '0';
  }

  // Block RFC1918 / CGNAT / IPv6 ULA private networks unless explicitly opted in
  const allowPrivate = process.env.A2A_ALLOW_PRIVATE_WEBHOOKS === '1';
  if (!allowPrivate) {
    if (ipv4) {
      const [a, b] = ipv4;
      if (a === 0 || a === 10) return false;
      if (a === 172 && b >= 16 && b <= 31) return false;
      if (a === 192 && b === 168) return false;
      if (a === 169 && b === 254) return false;
      if (a === 100 && b >= 64 && b <= 127) return false;
    }
    if (/^f[cd][0-9a-f]{2}:/i.test(host)) {
      return false;
    }
  }
  return true;
}

function toPushConfigWire(row: A2aPushConfigRow): Record<string, unknown> {
  return {
    id: row.id,
    taskId: row.task_id,
    url: row.url,
    ...(row.token ? { token: row.token } : {}),
  };
}

function registerPushConfigForTask(
  scope: TokenScope,
  taskId: string,
  rawCfg: Record<string, unknown>,
): A2aPushConfigRow {
  const url = typeof rawCfg.url === 'string' ? rawCfg.url.trim() : '';
  if (!url || !isWebhookUrlAllowed(url)) {
    throw new RpcError(ERR.INVALID_PARAMS, 'Push notification url must be a valid allowed http(s) URL');
  }
  const id = typeof rawCfg.id === 'string' && rawCfg.id.trim()
    ? rawCfg.id.trim().slice(0, 64)
    : `push_${randomBytes(6).toString('hex')}`;
  const token = typeof rawCfg.token === 'string' ? rawCfg.token.slice(0, 256) : '';
  return upsertA2aPushConfig({ id, task_id: taskId, url, token, owner_token: scope.token });
}

async function deliverPushNotification(cfg: A2aPushConfigRow, task: TaskRow): Promise<void> {
  if (!isWebhookUrlAllowed(cfg.url)) return;
  const payload = JSON.stringify({
    event: 'task.terminal',
    task: toA2aTask(task),
    timestamp: new Date().toISOString(),
  });
  const signature = signJwsCompact(payload);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'A2A-Version': A2A_PROTOCOL_VERSION,
    'X-AnyAgent-Signature': signature,
  };
  if (cfg.token) {
    headers['X-A2A-Notification-Token'] = cfg.token;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  timer.unref?.();
  try {
    await fetch(cfg.url, {
      method: 'POST',
      headers,
      body: payload,
      redirect: 'error',
      signal: controller.signal,
    });
  } catch (err) {
    console.warn(`[a2a] Push webhook delivery failed for ${cfg.task_id} -> ${cfg.url}: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    clearTimeout(timer);
  }
}

// Fire signed push webhooks automatically on task terminal transitions.
eventBus.on('task.state_changed', (evt) => {
  if (!isTerminalStatus(evt.status)) return;
  const configs = listA2aPushConfigsForTask(evt.taskId);
  if (configs.length === 0) return;
  const task = getTask(evt.taskId);
  if (!task) return;
  for (const cfg of configs) {
    void deliverPushNotification(cfg, task);
  }
});

// ---------------------------------------------------------------------------
// JSON-RPC Core & Streaming
// ---------------------------------------------------------------------------

interface RpcRequest { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown }
type RpcResponse = { jsonrpc: '2.0'; id: string | number | null; result?: unknown; error?: { code: number; message: string } };

class RpcError extends Error {
  constructor(readonly code: number, message: string, readonly auditOutcome: 'error' | 'denied' = 'error') { super(message); }
}

function asObject(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
}

function normalizeMethod(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return LEGACY_METHOD_MAP[raw] ?? raw;
}

export function isA2aStreamingRequest(body: unknown): boolean {
  const req = asObject(body) as RpcRequest;
  const method = normalizeMethod(req.method);
  return method === 'SendStreamingMessage' || method === 'SubscribeToTask';
}

function textOf(message: Record<string, unknown>): string {
  const parts = Array.isArray(message.parts) ? message.parts : [];
  return parts
    .map(p => asObject(p).text)
    .filter((t): t is string => typeof t === 'string' && t.length > 0)
    .join('\n');
}

function pickAgent(scope: TokenScope, skillId: string, intent: string): { agent: AgentRow; method: 'matched' | 'explicit' } {
  if (skillId === 'route') {
    const r = findAgentByCapability(intent, a => scopeAllows(scope, a.name, aliasFor(a.node_id), a.node_id));
    const agent = r.agent ?? r.agents?.[0];
    if (!agent) throw new RpcError(ERR.UNSUPPORTED_OPERATION, 'No online agent available to this token');
    return { agent, method: 'matched' };
  }
  const [name, alias] = skillId.split('@');
  if (alias) {
    // Check token scope BEFORE querying DB so out-of-scope callers cannot
    // enumerate hidden agents/aliases via distinct error codes (SEC-18).
    if (!scopeAllows(scope, name, alias)) {
      throw new RpcError(ERR.UNSUPPORTED_OPERATION, `Token "${scope.token}" may not use ${skillId}`, 'denied');
    }
    const agent = getAgentByNameAndAlias(name, alias);
    if (!agent) throw new RpcError(ERR.INVALID_PARAMS, `Unknown skill "${skillId}"`);
    if (!scopeAllows(scope, name, alias, agent.node_id)) {
      throw new RpcError(ERR.UNSUPPORTED_OPERATION, `Token "${scope.token}" may not use ${skillId}`, 'denied');
    }
    return { agent, method: 'explicit' };
  }
  if (!scopeAllowsAnyNode(scope, name)) throw new RpcError(ERR.UNSUPPORTED_OPERATION, `Token "${scope.token}" may not use ${name} on any machine`, 'denied');
  const agent = resolveShortFormAgent(name);
  if (!agent) throw new RpcError(ERR.INVALID_PARAMS, `Unknown skill "${skillId}"`);
  return { agent, method: 'explicit' };
}

function visibleTask(scope: TokenScope, id: unknown): TaskRow {
  if (typeof id !== 'string' || !id) throw new RpcError(ERR.INVALID_PARAMS, 'params.id is required');
  const task = getTask(id);
  if (!task) throw new RpcError(ERR.TASK_NOT_FOUND, `Task ${id} not found`);
  if (taskOutOfScope(scope, task)) throw new RpcError(ERR.TASK_NOT_FOUND, `Task ${id} not found`, 'denied');
  return task;
}

function launchMessageTask(scope: TokenScope, params: Record<string, unknown>): { taskId: string; task: TaskRow } {
  if (scope.readonly) throw new RpcError(ERR.UNSUPPORTED_OPERATION, 'Read-only token cannot send messages', 'denied');
  const message = asObject(params.message);
  const intent = textOf(message);
  if (!intent) throw new RpcError(ERR.INVALID_PARAMS, 'params.message needs at least one text part');
  const skillRaw = asObject(params.metadata).skillId ?? asObject(message.metadata).skillId ?? 'route';
  if (typeof skillRaw !== 'string') throw new RpcError(ERR.INVALID_PARAMS, 'metadata.skillId must be a string');

  const rawContextId = typeof message.contextId === 'string' && message.contextId.trim()
    ? message.contextId.trim().slice(0, 128)
    : undefined;
  const rawCwd = typeof asObject(params.metadata).cwd === 'string'
    ? (asObject(params.metadata).cwd as string)
    : typeof asObject(message.metadata).cwd === 'string'
      ? (asObject(message.metadata).cwd as string)
      : undefined;

  const { agent, method } = pickAgent(scope, skillRaw, intent);
  const taskId = createTaskId();
  insertTask(taskId, 'a2a', intent, 0, 0, scope.token, {
    conversationSessionId: rawContextId,
  });

  // Optional inline push notification config in SendMessageConfiguration
  const cfg = asObject(params.configuration);
  const inlinePush = asObject(cfg.taskPushNotificationConfig ?? cfg.pushNotificationConfig);
  if (typeof inlinePush.url === 'string' && inlinePush.url.trim()) {
    registerPushConfigForTask(scope, taskId, inlinePush);
  }

  const started = startAgentForTask(agent, taskId, intent, 0, method, {
    tokenLabel: scope.token,
    allowContext: scope.allowContext === true,
    source: 'a2a',
    conversationSessionId: rawContextId,
    cwd: rawCwd,
  });
  if (started.outcome === 'pending_approval') {
    const pendingTask = getTask(taskId);
    if (pendingTask) notifyApprovalPending(pendingTask);
  }
  return { taskId, task: getTask(taskId)! };
}

async function sendMessage(scope: TokenScope, params: Record<string, unknown>): Promise<{ result: unknown; task: TaskRow }> {
  const { taskId } = launchMessageTask(scope, params);
  const returnImmediately = asObject(params.configuration).returnImmediately === true;
  if (!returnImmediately) await waitForTerminal(taskId, waitMs());
  const task = getTask(taskId)!;
  return { result: { task: toA2aTask(task) }, task };
}

/**
 * Handle SSE streaming A2A requests (`SendStreamingMessage` / `message/stream`
 * and `SubscribeToTask` / `tasks/resubscribe`).
 */
export async function handleA2aStreamRpc(
  scope: TokenScope,
  body: unknown,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const rpc = asObject(body) as RpcRequest;
  const id = typeof rpc.id === 'string' || typeof rpc.id === 'number' ? rpc.id : null;
  const method = normalizeMethod(rpc.method);
  const params = asObject(rpc.params);
  const started = Date.now();
  let task: TaskRow | undefined;

  try {
    if (rpc.jsonrpc !== '2.0' || !method) {
      throw new RpcError(ERR.INVALID_REQUEST, 'Invalid JSON-RPC 2.0 request');
    }
    if (method === 'SendStreamingMessage') {
      const launched = launchMessageTask(scope, params);
      task = launched.task;
    } else if (method === 'SubscribeToTask') {
      task = visibleTask(scope, params.id);
    } else {
      throw new RpcError(ERR.METHOD_NOT_FOUND, `Method ${method} does not support streaming`);
    }
  } catch (err) {
    const e = err instanceof RpcError ? err : new RpcError(ERR.INTERNAL, 'Internal error');
    recordMcpCall({
      tool: `a2a.${KNOWN_A2A_METHODS.has(method) ? method : 'unknown'}`,
      token: scope.token,
      args: { intent: method === 'SendStreamingMessage' ? textOf(asObject(params.message)) : undefined, task_id: params.id },
      result: { isError: true, structuredContent: {} },
      denied: e.auditOutcome === 'denied' ? e.message : undefined,
      durationMs: Date.now() - started,
    });
    res.writeHead(200, { 'Content-Type': 'application/json', 'A2A-Version': A2A_PROTOCOL_VERSION });
    res.end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: e.code, message: e.message } }));
    return;
  }

  const taskId = task.task_id;
  const contextId = task.conversation_session_id || taskId;

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    'A2A-Version': A2A_PROTOCOL_VERSION,
  });

  const writeSse = (resultPayload: Record<string, unknown>): void => {
    if (res.writableEnded || res.destroyed) return;
    res.write(`data: ${JSON.stringify({ jsonrpc: '2.0', id, result: resultPayload })}\n\n`);
  };

  // Emit initial Task snapshot first (per A2A v1.0 streaming spec)
  writeSse({ task: toA2aTask(task) });

  if (isTerminalStatus(task.status)) {
    res.end();
    recordMcpCall({
      tool: `a2a.${method}`,
      token: scope.token,
      args: { task_id: taskId },
      result: { isError: task.status !== 'complete', structuredContent: { taskId, status: task.status } },
      durationMs: Date.now() - started,
    });
    return;
  }

  await new Promise<void>((resolveStream) => {
    let closed = false;
    let chunkIndex = 0;
    let statusSeq = 0;

    const cleanup = (finalTask?: TaskRow): void => {
      if (closed) return;
      closed = true;
      unsubChunk();
      unsubProgress();
      unsubState();
      clearTimeout(timeoutTimer);
      req.off('close', onReqClose);
      if (!res.writableEnded && !res.destroyed) {
        res.end();
      }
      const latest = finalTask ?? getTask(taskId);
      recordMcpCall({
        tool: `a2a.${method}`,
        token: scope.token,
        args: { intent: method === 'SendStreamingMessage' ? textOf(asObject(params.message)) : undefined, task_id: taskId },
        result: {
          isError: latest ? latest.status !== 'complete' : false,
          structuredContent: latest
            ? { taskId: latest.task_id, status: latest.status, agent: latest.agent_name ?? undefined, node: aliasFor(latest.node_id) || undefined }
            : { taskId },
        },
        durationMs: Date.now() - started,
      });
      resolveStream();
    };

    const onReqClose = (): void => cleanup();
    req.on('close', onReqClose);

    const unsubChunk = eventBus.on('task.chunk', (evt) => {
      if (closed || evt.taskId !== taskId) return;
      const clean = stripTerminalControl(evt.text);
      if (!clean) return;
      writeSse({
        artifactUpdate: {
          taskId,
          contextId,
          artifact: {
            artifactId: `${taskId}-stream`,
            name: evt.stream,
            parts: [{ text: clean }],
          },
          append: chunkIndex > 0,
          lastChunk: false,
        },
      });
      chunkIndex++;
    });

    const unsubProgress = eventBus.on('task.progress', (evt) => {
      if (closed || evt.taskId !== taskId) return;
      const text = evt.statusText
        ?? (evt.current !== undefined ? `${evt.current}/${evt.total ?? '?'}${evt.label ? ` — ${evt.label}` : ''}` : undefined);
      if (!text) return;
      writeSse({
        statusUpdate: {
          taskId,
          contextId,
          status: {
            state: 'TASK_STATE_WORKING',
            timestamp: new Date().toISOString(),
            message: {
              messageId: `${taskId}-prog-${++statusSeq}`,
              contextId,
              taskId,
              role: 'ROLE_AGENT',
              parts: [{ text: stripTerminalControl(text) }],
            },
          },
        },
      });
    });

    const unsubState = eventBus.on('task.state_changed', (evt) => {
      if (closed || evt.taskId !== taskId) return;
      const latest = getTask(taskId);
      if (!latest) return;
      if (isTerminalStatus(latest.status)) {
        if (latest.result_summary) {
          writeSse({
            artifactUpdate: {
              taskId,
              contextId,
              artifact: {
                artifactId: `${taskId}-result`,
                name: 'result',
                parts: [{ text: stripTerminalControl(latest.result_summary) }],
              },
              append: false,
              lastChunk: true,
            },
          });
        }
        const finalStatus: Record<string, unknown> = {
          state: toA2aState(latest),
          timestamp: isoTime(latest.updated_at),
        };
        if (latest.error) {
          finalStatus.message = {
            messageId: `${taskId}-final`,
            contextId,
            taskId,
            role: 'ROLE_AGENT',
            parts: [{ text: stripTerminalControl(latest.error) }],
          };
        }
        writeSse({ statusUpdate: { taskId, contextId, status: finalStatus } });
        cleanup(latest);
        return;
      }

      writeSse({
        statusUpdate: {
          taskId,
          contextId,
          status: {
            state: toA2aState(latest),
            timestamp: isoTime(latest.updated_at),
          },
        },
      });
    });

    // Re-check DB after subscribing to close any race between spawn and listener registration
    const recheck = getTask(taskId);
    if (recheck && isTerminalStatus(recheck.status)) {
      if (recheck.result_summary) {
        writeSse({
          artifactUpdate: {
            taskId,
            contextId,
            artifact: {
              artifactId: `${taskId}-result`,
              name: 'result',
              parts: [{ text: stripTerminalControl(recheck.result_summary) }],
            },
            append: false,
            lastChunk: true,
          },
        });
      }
      writeSse({
        statusUpdate: {
          taskId,
          contextId,
          status: { state: toA2aState(recheck), timestamp: isoTime(recheck.updated_at) },
        },
      });
      cleanup(recheck);
      return;
    }

    const timeoutTimer = setTimeout(() => {
      cleanup();
    }, Math.max(1000, waitMs()));
    timeoutTimer.unref?.();
  });
}

/** Handle one non-streaming A2A JSON-RPC request for an authenticated caller. */
export async function handleA2aRpc(scope: TokenScope, body: unknown): Promise<RpcResponse> {
  const req = asObject(body) as RpcRequest;
  const id = typeof req.id === 'string' || typeof req.id === 'number' ? req.id : null;
  const method = normalizeMethod(req.method);
  const params = asObject(req.params);
  const started = Date.now();
  let task: TaskRow | undefined;
  let outcome: { isError: boolean; denied?: string } = { isError: false };

  try {
    if (req.jsonrpc !== '2.0' || !method) throw new RpcError(ERR.INVALID_REQUEST, 'Invalid JSON-RPC 2.0 request');
    let result: unknown;
    switch (method) {
      case 'SendMessage': {
        const r = await sendMessage(scope, params);
        task = r.task;
        result = r.result;
        break;
      }
      case 'GetTask': {
        task = visibleTask(scope, params.id);
        result = toA2aTask(task);
        break;
      }
      case 'CancelTask': {
        if (scope.readonly) throw new RpcError(ERR.UNSUPPORTED_OPERATION, 'Read-only token cannot cancel tasks', 'denied');
        task = visibleTask(scope, params.id);
        const res = cancelTask(task.task_id, `a2a:${scope.token}`);
        if (!res.ok) throw new RpcError(ERR.TASK_NOT_CANCELABLE, `Task ${task.task_id} is ${task.status}`);
        task = res.task ?? task;
        result = toA2aTask(task);
        break;
      }
      case 'CreateTaskPushNotificationConfig': {
        if (scope.readonly) throw new RpcError(ERR.UNSUPPORTED_OPERATION, 'Read-only token cannot configure push notifications', 'denied');
        const cfgObj = asObject(params.pushNotificationConfig ?? params);
        const taskId = typeof params.taskId === 'string' ? params.taskId : typeof cfgObj.taskId === 'string' ? cfgObj.taskId : params.id;
        task = visibleTask(scope, taskId);
        const saved = registerPushConfigForTask(scope, task.task_id, cfgObj);
        result = toPushConfigWire(saved);
        break;
      }
      case 'GetTaskPushNotificationConfig': {
        const taskId = typeof params.taskId === 'string' ? params.taskId : params.id;
        task = visibleTask(scope, taskId);
        const cfgId = typeof params.configId === 'string' ? params.configId : typeof params.id === 'string' && params.taskId ? params.id : '';
        const found = cfgId ? getA2aPushConfig(cfgId) : listA2aPushConfigsForTask(task.task_id)[0];
        if (!found || found.task_id !== task.task_id) {
          throw new RpcError(ERR.TASK_NOT_FOUND, `Push notification config not found for task ${task.task_id}`);
        }
        result = toPushConfigWire(found);
        break;
      }
      case 'ListTaskPushNotificationConfigs': {
        const taskId = typeof params.taskId === 'string' ? params.taskId : params.id;
        task = visibleTask(scope, taskId);
        result = { configs: listA2aPushConfigsForTask(task.task_id).map(toPushConfigWire) };
        break;
      }
      case 'DeleteTaskPushNotificationConfig': {
        if (scope.readonly) throw new RpcError(ERR.UNSUPPORTED_OPERATION, 'Read-only token cannot delete push notifications', 'denied');
        const taskId = typeof params.taskId === 'string' ? params.taskId : params.id;
        task = visibleTask(scope, taskId);
        const cfgId = typeof params.configId === 'string' ? params.configId : (typeof params.id === 'string' ? params.id : '');
        deleteA2aPushConfig(cfgId, task.task_id);
        result = {};
        break;
      }
      default:
        throw new RpcError(
          ERR.METHOD_NOT_FOUND,
          `Method ${method || '(none)'} not supported (supported: SendMessage, SendStreamingMessage, SubscribeToTask, GetTask, CancelTask, CreateTaskPushNotificationConfig, GetTaskPushNotificationConfig, ListTaskPushNotificationConfigs, DeleteTaskPushNotificationConfig)`,
        );
    }
    return { jsonrpc: '2.0', id, result };
  } catch (err) {
    const e = err instanceof RpcError ? err : new RpcError(ERR.INTERNAL, 'Internal error');
    if (!(err instanceof RpcError)) console.error('[a2a] handler error:', err);
    outcome = { isError: true, denied: e.auditOutcome === 'denied' ? e.message : undefined };
    return { jsonrpc: '2.0', id, error: { code: e.code, message: e.message } };
  } finally {
    const safeMethod = KNOWN_A2A_METHODS.has(method) ? method : 'unknown';
    recordMcpCall({
      tool: `a2a.${safeMethod}`,
      token: scope.token,
      args: { intent: method === 'SendMessage' ? textOf(asObject(params.message)) : undefined, task_id: params.id ?? params.taskId },
      result: {
        isError: outcome.isError,
        structuredContent: task ? { taskId: task.task_id, status: task.status, agent: task.agent_name ?? undefined, node: aliasFor(task.node_id) || undefined } : {},
      },
      denied: outcome.denied,
      durationMs: Date.now() - started,
    });
  }
}
