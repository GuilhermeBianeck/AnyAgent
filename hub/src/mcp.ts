import { createServer, IncomingMessage, ServerResponse, Server } from 'http';
import { createServer as createHttpsServer } from 'https';
import { readFileSync } from 'fs';
// MCP SDK v2: serves 2026-07-28 (stateless core) clients natively and older
// (2025-11-25 and earlier) clients through its stateless legacy fallback (AR-7).
import { McpServer, createMcpHandler, type ToolAnnotations, type ServerContext, type AuthInfo } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { z } from 'zod';
import { getTask, getNodeById, nodeDisplayAlias, insertTask, listRecentTasksPage } from './db.js';
import {
  ADMIN_SCOPE, resolveBearer, scopeAllows, scopeAllowsAnyNode, taskOutOfScope as taskOutOfScopeFor,
  type TokenScope,
} from './tokens.js';
import type { AgentRow, TaskRow, OutputParams } from './types.js';
import { isTerminalStatus } from './types.js';
import {
  findAgentByCapability, createTaskId, startAgentForTask,
  getAgentList, getWorkerList, resolveShortFormAgent, cancelTask, waitForTerminal,
  getTaskLiveOutput, sendTtyInput,
} from './manager.js';
import { getContext } from './context.js';
import { onStructuredOutput } from './gateway.js';
import { stripTerminalControl } from './output.js';
import { eventBus } from './event-bus.js';
import { getBuildInfo, uptimeSeconds } from './build-info.js';
import { metricsEnabled, renderMetrics, setWorkersOnline } from './metrics.js';
import { recordMcpCall } from './audit.js';
import {
  a2aEnabled, buildAgentCard, handleA2aRpc, handleA2aStreamRpc, isA2aStreamingRequest,
  AGENT_CARD_PATH, JWKS_PATH, A2A_RPC_PATH, A2A_PROTOCOL_VERSION,
} from './a2a.js';
import { getHubJwks } from './hub-identity.js';
import {
  MCP_SERVER_CARD_WELL_KNOWN_PATH, MCP_SERVER_CARD_PATH, AI_CATALOG_PATH,
  buildMcpServerCard, buildAiCatalog,
} from './mcp-cards.js';
import {
  MCP_APP_TASK_CARD_URI, MCP_APP_FLEET_URI, MCP_APP_MIME_TYPE,
  renderTaskCardHtml, renderFleetOverviewHtml,
} from './mcp-apps.js';
import { handleOAuthRequest, oauthEnabled, OAUTH_PROTECTED_RESOURCE_PATH } from './oauth.js';
import { runCouncil, runFallbackChain, runPipeline, type PipelineStepSpec } from './orchestrator.js';
import { listMemories, removeMemory, saveMemory, searchMemories } from './memory.js';
import {
  API_SECURITY_HEADERS, extractClientIp, mcpAuthFailLimiter, withTlsHeaders,
} from './http-security.js';
import type { PrivacyShieldMode } from './privacy-shield.js';

export type McpToolMode = 'smart' | 'compact' | 'explicit';

type ToolExtra = ServerContext;
type ProgressFn = (message: string) => void;

export const MAX_TIMEOUT_MS = 600_000;
const DEFAULT_BLOCKING_WAIT_MS = 60_000;

export function resolveConfiguredToolMode(override?: string | null): McpToolMode {
  const raw = (override ?? process.env.MCP_TOOL_MODE ?? 'smart').trim().toLowerCase();
  if (raw === 'compact' || raw === 'explicit' || raw === 'smart') return raw;
  return 'smart';
}

function defaultWaitMs(serverOverride?: number): number {
  if (typeof serverOverride === 'number' && Number.isFinite(serverOverride) && serverOverride >= 0 && serverOverride <= MAX_TIMEOUT_MS) {
    return serverOverride;
  }
  const raw = process.env.MCP_DEFAULT_WAIT_MS;
  if (raw === undefined || raw.trim() === '') return DEFAULT_BLOCKING_WAIT_MS;
  const parsed = parseInt(raw, 10);
  if (Number.isFinite(parsed) && parsed >= 0 && parsed <= MAX_TIMEOUT_MS) return parsed;
  return DEFAULT_BLOCKING_WAIT_MS;
}

function resolveEffectiveWaitMs(timeoutMs?: number, isAsync?: boolean, serverDefaultWaitMs?: number): number {
  if (isAsync === true || timeoutMs === 0) return 0;
  if (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    return Math.min(timeoutMs, MAX_TIMEOUT_MS);
  }
  return defaultWaitMs(serverDefaultWaitMs);
}

/**
 * MCP progress notifications for a call, if the client asked for them by
 * sending a progressToken. The spec requires `progress` to strictly increase,
 * so it counts updates; the human-readable state goes in `message`.
 */
/**
 * Stream/progress reporter for a call. Active when the client sent either a
 * `progressToken` in `_meta` (emits `notifications/progress`) OR explicitly
 * requested SSE streaming via `Accept: text/event-stream` (without
 * `application/json`) or `x-anyagent-stream: 1` (emits `notifications/message`
 * log frames). Never emits unsolicited SSE frames for JSON-only callers.
 */
interface StreamReporter {
  notify(message: string, opts?: { progress?: number; total?: number; stream?: string }): void;
  attachTask(taskId: string): () => void;
}

function createStreamReporter(ctx: ToolExtra | undefined, streamRequested?: boolean): StreamReporter | undefined {
  if (!ctx) return undefined;
  const token = ctx.mcpReq._meta?.progressToken;
  const useProgress = token !== undefined;
  const useLogStream = !useProgress && streamRequested === true;
  if (!useProgress && !useLogStream) return undefined;

  let seq = 0;
  const notify = (message: string, opts?: { progress?: number; total?: number; stream?: string }): void => {
    const clean = message.trimEnd();
    if (!clean) return;
    if (useProgress) {
      seq = Math.max(seq + 1, typeof opts?.progress === 'number' && opts.progress > seq ? opts.progress : seq + 1);
      ctx.mcpReq.notify({
        method: 'notifications/progress',
        params: {
          progressToken: token,
          progress: seq,
          ...(typeof opts?.total === 'number' ? { total: opts.total } : {}),
          message: clean.slice(0, 1024),
        },
      }).catch(() => { /* client went away */ });
    } else {
      ctx.mcpReq.notify({
        method: 'notifications/message',
        params: {
          level: 'info',
          logger: 'anyagent',
          data: {
            seq: ++seq,
            stream: opts?.stream ?? 'status',
            message: clean.slice(0, 1024),
          },
        },
      }).catch(() => { /* client went away */ });
    }
  };

  const attachTask = (taskId: string): (() => void) => {
    let chunkBuf = '';
    let chunkStream = 'stdout';
    let flushTimer: ReturnType<typeof setTimeout> | null = null;

    const flushChunk = (): void => {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      if (!chunkBuf) return;
      const text = chunkBuf;
      chunkBuf = '';
      for (let i = 0; i < text.length; i += 512) {
        notify(text.slice(i, i + 512), { stream: chunkStream });
      }
    };

    const unsubOutput = onStructuredOutput((_nodeId, p) => {
      if (p.taskId !== taskId) return;
      const msg = describeOutput(p);
      if (msg) {
        const progPayload = p.type === 'progress' ? (p.payload as { current?: number; total?: number }) : undefined;
        notify(msg, {
          stream: p.type,
          progress: progPayload?.current,
          total: progPayload?.total,
        });
      }
    });

    const unsubChunk = eventBus.on('task.chunk', (evt) => {
      if (evt.taskId !== taskId || !evt.text) return;
      const stripped = stripTerminalControl(evt.text);
      if (!stripped) return;
      if (chunkBuf && chunkStream !== evt.stream) {
        flushChunk();
      }
      chunkStream = evt.stream;
      chunkBuf += stripped;
      if (chunkBuf.includes('\n') || chunkBuf.length >= 512) {
        flushChunk();
      } else if (!flushTimer) {
        flushTimer = setTimeout(flushChunk, 120);
        flushTimer.unref?.();
      }
    });

    return () => {
      unsubOutput();
      unsubChunk();
      flushChunk();
    };
  };

  return { notify, attachTask };
}

/**
 * Recursively normalize an upstream `mcp-proxy` JSON Schema so strict clients
 * (OpenAI / Gemini / Anthropic) accept it cleanly (root object + array items).
 */
function normalizeSchemaNode(node: unknown, depth = 0): unknown {
  if (depth > 8 || node === null || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.slice(0, 64).map(v => normalizeSchemaNode(v, depth + 1));
  const src = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (k === 'properties' && v && typeof v === 'object' && !Array.isArray(v)) {
      const propsOut: Record<string, unknown> = {};
      for (const [pk, pv] of Object.entries(v as Record<string, unknown>)) {
        if (pk === '__proto__' || pk === 'constructor' || pk === 'prototype') continue;
        propsOut[pk] = normalizeSchemaNode(pv, depth + 1);
      }
      out.properties = propsOut;
    } else if (k === 'items') {
      out.items = normalizeSchemaNode(v, depth + 1);
    } else {
      out[k] = v;
    }
  }
  if (out.type === 'array' && out.items === undefined) {
    out.items = {};
  }
  return out;
}

export function normalizeUpstreamJsonSchema(rawJson: string | undefined): Record<string, unknown> {
  if (!rawJson || !rawJson.trim()) {
    return { type: 'object', properties: {} };
  }
  try {
    const parsed = JSON.parse(rawJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { type: 'object', properties: {} };
    }
    const normalized = normalizeSchemaNode(parsed, 0) as Record<string, unknown>;
    if (normalized.type !== 'object') normalized.type = 'object';
    if (!normalized.properties || typeof normalized.properties !== 'object' || Array.isArray(normalized.properties)) {
      normalized.properties = {};
    }
    return normalized;
  } catch {
    return { type: 'object', properties: {} };
  }
}

export function jsonSchemaToZodObject(schema: Record<string, unknown>): z.ZodObject<Record<string, z.ZodTypeAny>> {
  const props = (schema.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties))
    ? (schema.properties as Record<string, Record<string, unknown>>)
    : {};
  const required = new Set<string>(
    Array.isArray(schema.required) ? schema.required.filter((k): k is string => typeof k === 'string') : [],
  );
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const [key, def] of Object.entries(props)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    const p = def && typeof def === 'object' ? def : {};
    let field: z.ZodTypeAny;
    if (Array.isArray(p.enum) && p.enum.length > 0 && p.enum.every(v => typeof v === 'string')) {
      field = z.enum(p.enum as [string, ...string[]]);
    } else if (p.type === 'string') {
      field = z.string();
    } else if (p.type === 'integer') {
      field = z.number().int();
    } else if (p.type === 'number') {
      field = z.number();
    } else if (p.type === 'boolean') {
      field = z.boolean();
    } else if (p.type === 'array') {
      field = z.array(z.unknown());
    } else if (p.type === 'object') {
      field = z.record(z.string(), z.unknown());
    } else {
      field = z.unknown();
    }
    if (typeof p.description === 'string' && p.description.trim()) {
      field = field.describe(p.description.trim());
    }
    // Keep Zod runtime fields optional so legacy `{ intent, arguments }` wrappers
    // can reach `extractMcpProxyCallArgs` and be unwrapped; `required` is strictly
    // enforced both on `tools/list` JSON Schema and inside the handler after unwrap.
    void required;
    field = field.optional();
    shape[key] = field;
  }
  // `z.looseObject` validates known upstream fields while allowing extra properties
  // (including optional `_anyagent_timeout_ms` / `_anyagent_async` control overrides
  // and legacy `{ intent, arguments }` wrapper payloads).
  return z.looseObject(shape);
}

const LEGACY_WRAPPER_KEYS = new Set(['intent', 'arguments', 'timeout_ms', 'async', 'session_id', 'cwd']);

function extractMcpProxyCallArgs(
  rawArgs: Record<string, unknown>,
  nativeSchema: Record<string, unknown>,
): {
  toolArgs: Record<string, unknown>;
  timeoutMs?: number;
  isAsync?: boolean;
  cwd?: string;
  sessionId?: string;
} {
  const copy: Record<string, unknown> = { ...rawArgs };
  let timeoutMs: number | undefined;
  let isAsync: boolean | undefined;
  let cwd: string | undefined;
  let sessionId: string | undefined;

  if (typeof copy._anyagent_timeout_ms === 'number' && Number.isFinite(copy._anyagent_timeout_ms)) {
    timeoutMs = copy._anyagent_timeout_ms;
  }
  delete copy._anyagent_timeout_ms;
  if (typeof copy._anyagent_async === 'boolean') {
    isAsync = copy._anyagent_async;
  }
  delete copy._anyagent_async;

  const props = (nativeSchema.properties && typeof nativeSchema.properties === 'object' && !Array.isArray(nativeSchema.properties))
    ? (nativeSchema.properties as Record<string, unknown>)
    : {};
  const keys = Object.keys(copy);
  const schemaHasIntent = Object.prototype.hasOwnProperty.call(props, 'intent');

  // Backward compatibility for legacy `{ intent, arguments }` callers on tools whose
  // native schema doesn't define `intent`.
  if (
    !schemaHasIntent &&
    keys.length > 0 &&
    keys.every(k => LEGACY_WRAPPER_KEYS.has(k)) &&
    typeof copy.intent === 'string'
  ) {
    if (typeof copy.timeout_ms === 'number' && timeoutMs === undefined) timeoutMs = copy.timeout_ms;
    if (typeof copy.async === 'boolean' && isAsync === undefined) isAsync = copy.async;
    if (typeof copy.cwd === 'string') cwd = copy.cwd;
    if (typeof copy.session_id === 'string') sessionId = copy.session_id;

    if (copy.arguments && typeof copy.arguments === 'object' && !Array.isArray(copy.arguments)) {
      return { toolArgs: copy.arguments as Record<string, unknown>, timeoutMs, isAsync, cwd, sessionId };
    }
    const trimmed = copy.intent.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return { toolArgs: parsed as Record<string, unknown>, timeoutMs, isAsync, cwd, sessionId };
        }
      } catch { /* fall through */ }
    }
    return { toolArgs: { input: copy.intent }, timeoutMs, isAsync, cwd, sessionId };
  }

  return { toolArgs: copy, timeoutMs, isAsync, cwd, sessionId };
}

function describeOutput(p: OutputParams): string | undefined {
  if (p.type === 'status') {
    const text = (p.payload as { text?: string }).text;
    return text || undefined;
  }
  if (p.type === 'progress') {
    const { current = 0, total, label } = p.payload as { current?: number; total?: number; label?: string };
    const pct = total ? ` (${Math.round((current / total) * 100)}%)` : '';
    return `${current}/${total ?? '?'}${pct}${label ? ` — ${label}` : ''}`;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Tool metadata (AR-1) & Hoisted Schemas (zero per-request Zod allocation)
// ---------------------------------------------------------------------------

const READ_ONLY: ToolAnnotations = {
  readOnlyHint: true,
  openWorldHint: false,
};

const RUNS_AGENT: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: true,
};

const CANCELS_TASK: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: false,
};

const SENDS_TASK_INPUT: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: false,
};

const TASK_CARD_META = { ui: { resourceUri: MCP_APP_TASK_CARD_URI } } as const;
const FLEET_CARD_META = { ui: { resourceUri: MCP_APP_FLEET_URI } } as const;

export const MAX_LONG_POLL_WAIT_MS = 120_000;

const timeoutParam = z.number().int().min(0).max(MAX_TIMEOUT_MS).optional()
  .describe('Wait ms (default 60000, max 600000; 0=async)');
const asyncParam = z.boolean().optional().describe('Return task handle immediately');
const sessionIdParam = z.string().max(128).optional().describe('Multi-turn session ID');
const cwdParam = z.string().max(512).optional().describe('Scoped working directory');
const worktreeParam = z.boolean().optional().describe('Isolated ephemeral Git worktree');
const verifyCmdParam = z.array(z.string()).optional().describe('Worktree verify command argv');
const basePatchParam = z.string().optional().describe('Uncommitted local git diff synced to worktree');
const waitMsParam = z.number().int().min(0).max(MAX_LONG_POLL_WAIT_MS).optional()
  .describe('Long-poll wait ms (0..120000)');

// Hoisted static input schemas so buildMcpServer allocates ZERO new Zod ASTs per request.
const ROUTE_INPUT_SCHEMA = {
  intent: z.string().describe('Task prompt'),
  session_id: sessionIdParam,
  cwd: cwdParam,
  worktree: worktreeParam,
  verify_cmd: verifyCmdParam,
  base_patch: basePatchParam,
  timeout_ms: timeoutParam,
  async: asyncParam,
};

const AGENT_INPUT_SCHEMA = {
  intent: z.string().describe('Task prompt'),
  arguments: z.record(z.string(), z.unknown()).optional().describe('Structured JSON args'),
  session_id: sessionIdParam,
  cwd: cwdParam,
  worktree: worktreeParam,
  verify_cmd: verifyCmdParam,
  base_patch: basePatchParam,
  timeout_ms: timeoutParam,
  async: asyncParam,
};

const COMPACT_RUN_INPUT_SCHEMA = {
  agent: z.string().describe('Agent name or name@node'),
  intent: z.string().describe('Task prompt'),
  arguments: z.record(z.string(), z.unknown()).optional().describe('Structured JSON args'),
  session_id: sessionIdParam,
  cwd: cwdParam,
  worktree: worktreeParam,
  verify_cmd: verifyCmdParam,
  base_patch: basePatchParam,
  timeout_ms: timeoutParam,
  async: asyncParam,
};

const COMPACT_TASK_INPUT_SCHEMA = {
  action: z.enum(['status', 'cancel', 'input', 'diff']).describe('status | cancel | input | diff'),
  task_id: z.string().describe('Task ID'),
  wait_ms: waitMsParam,
  data: z.string().optional().describe('PTY stdin text when action="input"'),
};

const TASK_ID_INPUT_SCHEMA = {
  task_id: z.string().describe('Task ID'),
};

const TASK_STATUS_INPUT_SCHEMA = {
  task_id: z.string().describe('Task ID'),
  wait_ms: waitMsParam,
};

const TASK_INPUT_TOOL_SCHEMA = {
  task_id: z.string().describe('Running task ID'),
  data: z.string().describe('Stdin text to write to task PTY'),
};

// Task lifecycle in the MCP Tasks extension's vocabulary (SEP-2663)
export type McpTaskStatus = 'working' | 'input_required' | 'completed' | 'failed' | 'cancelled';

export function toMcpTaskStatus(status: string): McpTaskStatus {
  switch (status) {
    case 'complete': return 'completed';
    case 'failed':
    case 'timeout': return 'failed';
    case 'cancelled': return 'cancelled';
    case 'pending_approval': return 'input_required';
    default: return 'working';
  }
}

export const POLL_INTERVAL_MS = 2_000;
export const TASK_TTL_MS = 30 * 24 * 60 * 60 * 1000;

// Hoisted output schemas (attached in `explicit` mode; omitted from tools/list in `smart`/`compact`
// to cut 75%+ token bloat while still returning complete `structuredContent` on every call).
const TASK_OUTPUT_SHAPE = {
  taskId: z.string(),
  status: z.string(),
  taskStatus: z.enum(['working', 'input_required', 'completed', 'failed', 'cancelled']),
  pollIntervalMs: z.number().optional(),
  ttlMs: z.number(),
  agent: z.string().optional(),
  node: z.string().optional(),
  intent: z.string().optional(),
  result: z.string().optional(),
  liveOutput: z.string().optional(),
  worktreeDiff: z.string().optional(),
  error: z.string().optional(),
  queuePosition: z.number().optional(),
  sessionId: z.string().optional(),
  routingDecision: z.record(z.string(), z.unknown()).optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
};

const LIST_AGENTS_OUTPUT_SCHEMA = z.object({
  agents: z.array(z.object({
    name: z.string(),
    node: z.string(),
    nodeName: z.string(),
    online: z.boolean(),
    description: z.string(),
    capabilities: z.array(z.string()),
    tool: z.string(),
    explicitTool: z.string(),
  })),
});

const CONTEXT_OUTPUT_SCHEMA = z.object({ context: z.string() });

// Pre-built static JSON Schemas for zero-allocation cached `tools/list` responses.
// Every `type: 'array'` MUST define `items` for strict OpenAI / Gemini JSON Schema validation.
const JSON_SCHEMA_EMPTY = { type: 'object', properties: {} } as const;
const JSON_SCHEMA_TASK_ID = {
  type: 'object',
  properties: { task_id: { type: 'string' } },
  required: ['task_id'],
} as const;
const JSON_SCHEMA_TASK_STATUS = {
  type: 'object',
  properties: {
    task_id: { type: 'string' },
    wait_ms: { type: 'integer' },
  },
  required: ['task_id'],
} as const;
const JSON_SCHEMA_TASK_INPUT = {
  type: 'object',
  properties: {
    task_id: { type: 'string' },
    data: { type: 'string' },
  },
  required: ['task_id', 'data'],
} as const;
const JSON_SCHEMA_COMPACT_TASK = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['status', 'cancel', 'input', 'diff'] },
    task_id: { type: 'string' },
    wait_ms: { type: 'integer' },
    data: { type: 'string' },
  },
  required: ['action', 'task_id'],
} as const;
const JSON_SCHEMA_ROUTE = {
  type: 'object',
  properties: {
    intent: { type: 'string' },
    session_id: { type: 'string' },
    cwd: { type: 'string' },
    timeout_ms: { type: 'integer' },
    async: { type: 'boolean' },
  },
  required: ['intent'],
} as const;
const JSON_SCHEMA_AGENT_LEAN = {
  type: 'object',
  properties: {
    intent: { type: 'string' },
    arguments: { type: 'object' },
    session_id: { type: 'string' },
    cwd: { type: 'string' },
    timeout_ms: { type: 'integer' },
    async: { type: 'boolean' },
  },
  required: ['intent'],
} as const;
const JSON_SCHEMA_COMPACT_RUN = {
  type: 'object',
  properties: {
    agent: { type: 'string' },
    intent: { type: 'string' },
    arguments: { type: 'object' },
    session_id: { type: 'string' },
    cwd: { type: 'string' },
    worktree: { type: 'boolean' },
    verify_cmd: { type: 'array', items: { type: 'string' } },
    base_patch: { type: 'string' },
    timeout_ms: { type: 'integer' },
    async: { type: 'boolean' },
  },
  required: ['agent', 'intent'],
} as const;
const JSON_SCHEMA_ORCHESTRATE = {
  type: 'object',
  properties: {
    mode: {
      type: 'string',
      enum: ['council', 'pipeline', 'fallback', 'failover'],
      description: 'council | pipeline | fallback (alias: failover)',
    },
    prompt: { type: 'string' },
    agents: { type: 'array', items: { type: 'string' } },
    judge: { type: 'string' },
    steps: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          agent: { type: 'string' },
          prompt: { type: 'string' },
        },
        required: ['agent'],
      },
    },
    project: { type: 'string' },
    privacy: { type: 'string', enum: ['off', 'warn', 'redact', 'pseudonymize', 'local_only', 'block'] },
    cwd: { type: 'string' },
    worktree: { type: 'boolean' },
    verify_cmd: { type: 'array', items: { type: 'string' } },
    base_patch: { type: 'string' },
    timeout_ms: {
      type: 'number',
      description: 'Wait ms (default 60000, max 600000)',
    },
  },
  required: ['mode', 'prompt'],
} as const;
const JSON_SCHEMA_MEMORY = {
  type: 'object',
  properties: {
    action: {
      type: 'string',
      enum: ['save', 'search', 'list', 'delete'],
      description: 'save | search | list | delete',
    },
    project: { type: 'string' },
    key: { type: 'string' },
    value: { type: 'string' },
    query: { type: 'string' },
    tags: { type: 'array', items: { type: 'string' } },
  },
  required: ['action'],
} as const;
const JSON_SCHEMA_TASK_OUTPUT = {
  type: 'object',
  properties: {
    taskId: { type: 'string' },
    status: { type: 'string' },
    taskStatus: { type: 'string', enum: ['working', 'input_required', 'completed', 'failed', 'cancelled'] },
    pollIntervalMs: { type: 'number' },
    ttlMs: { type: 'number' },
    agent: { type: 'string' },
    node: { type: 'string' },
    intent: { type: 'string' },
    result: { type: 'string' },
    liveOutput: { type: 'string' },
    worktreeDiff: { type: 'string' },
    error: { type: 'string' },
    queuePosition: { type: 'number' },
    sessionId: { type: 'string' },
    createdAt: { type: 'string' },
    updatedAt: { type: 'string' },
  },
  required: ['taskId', 'status', 'taskStatus', 'ttlMs'],
} as const;

type TaskOutput = {
  taskId: string;
  status: string;
  taskStatus: McpTaskStatus;
  pollIntervalMs?: number;
  ttlMs: number;
  agent?: string;
  node?: string;
  intent?: string;
  result?: string;
  liveOutput?: string;
  worktreeDiff?: string;
  error?: string;
  queuePosition?: number;
  sessionId?: string;
  routingDecision?: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
};

type ToolResult = {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

function nodeAliasFor(nodeId: string | null | undefined): string | undefined {
  if (!nodeId) return undefined;
  const node = getNodeById(nodeId);
  return node ? nodeDisplayAlias(node) : undefined;
}

function compact<T extends Record<string, unknown>>(obj: T): T {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as T;
}

function handle(taskId: string, status: string): Pick<TaskOutput, 'taskId' | 'status' | 'taskStatus' | 'pollIntervalMs' | 'ttlMs'> {
  return {
    taskId,
    status,
    taskStatus: toMcpTaskStatus(status),
    pollIntervalMs: isTerminalStatus(status) ? undefined : POLL_INTERVAL_MS,
    ttlMs: TASK_TTL_MS,
  };
}

export function taskToOutput(task: TaskRow): TaskOutput {
  const live = !isTerminalStatus(task.status) ? getTaskLiveOutput(task.task_id) : '';
  return compact({
    ...handle(task.task_id, task.status),
    agent: task.agent_name ?? undefined,
    node: nodeAliasFor(task.node_id),
    intent: task.intent,
    result: task.result_summary ?? undefined,
    liveOutput: live ? live : undefined,
    worktreeDiff: task.worktree_diff ? task.worktree_diff : undefined,
    error: task.error ?? undefined,
    sessionId: task.conversation_session_id ?? undefined,
    createdAt: task.created_at,
    updatedAt: task.updated_at,
  });
}

function isoTime(sqlite: string): string {
  return sqlite.includes('T') ? sqlite : `${sqlite.replace(' ', 'T')}Z`;
}

/** Format a TaskRow as a native SEP-2663 `io.modelcontextprotocol/tasks` Task object. */
export function toMcpNativeTask(task: TaskRow): Record<string, unknown> {
  const status = toMcpTaskStatus(task.status);
  const terminal = isTerminalStatus(task.status);
  const statusMessage = task.error
    ? stripTerminalControl(task.error)
    : task.status === 'pending_approval'
      ? 'Waiting for operator approval'
      : task.status === 'queued'
        ? 'Queued on worker'
        : task.status === 'complete'
          ? 'Completed'
          : `Running (${task.status})`;
  return compact({
    taskId: task.task_id,
    status,
    statusMessage,
    createdAt: isoTime(task.created_at),
    lastUpdatedAt: isoTime(task.updated_at),
    ttl: TASK_TTL_MS,
    pollInterval: terminal ? undefined : POLL_INTERVAL_MS,
    metadata: compact({
      anyagentStatus: task.status,
      agent: task.agent_name ?? undefined,
      node: nodeAliasFor(task.node_id),
      sessionId: task.conversation_session_id ?? undefined,
    }),
  });
}

function textResult(text: string, structured?: Record<string, unknown>, isError?: boolean): ToolResult {
  const r: ToolResult = { content: [{ type: 'text', text }] };
  if (structured) r.structuredContent = structured;
  if (isError) r.isError = true;
  return r;
}

type McpTaskCallback = (task: TaskRow) => void;
let onMcpTaskCallback: McpTaskCallback | null = null;
const approvalPendingCallbacks: McpTaskCallback[] = [];

export function onMcpTask(callback: McpTaskCallback): void {
  onMcpTaskCallback = callback;
}

export function onApprovalPending(callback: McpTaskCallback): void {
  approvalPendingCallbacks.push(callback);
}

export function notifyApprovalPending(task: TaskRow): void {
  for (const cb of approvalPendingCallbacks) {
    try { cb(task); } catch { /* isolate */ }
  }
}

const waitForTask = waitForTerminal;
const deniedResults = new WeakMap<ToolResult, string>();

function deniedResult(text: string, reason: string): ToolResult {
  const r = textResult(text, undefined, true);
  deniedResults.set(r, reason);
  return r;
}

function aliasOf(agent: AgentRow): string {
  return nodeAliasFor(agent.node_id) ?? agent.node_id.replace(/^node_/, '').slice(0, 8);
}

const taskOutOfScope = taskOutOfScopeFor;

interface HandleCallOptions {
  explicitAlias?: string;
  progress?: ProgressFn;
  stream?: StreamReporter;
  toolArgs?: Record<string, unknown>;
  sessionId?: string;
  cwd?: string;
  worktree?: boolean;
  verifyCmd?: string[];
  basePatch?: string;
  isAsync?: boolean;
  defaultWaitMs?: number;
  mode?: McpToolMode;
  routingDecision?: Record<string, unknown>;
}

async function handleToolCall(
  scope: TokenScope,
  agentName: string,
  intent: string,
  timeoutMs: number | undefined,
  routingMethod: 'matched' | 'explicit',
  options?: HandleCallOptions,
): Promise<ToolResult> {
  const sessionId = options?.sessionId?.trim() ? options.sessionId.trim().slice(0, 128) : undefined;
  const { getAgentByNameAndAlias } = await import('./db.js');
  const agent = options?.explicitAlias
    ? getAgentByNameAndAlias(agentName, options.explicitAlias)
    : resolveShortFormAgent(agentName, { cwd: options?.cwd, sessionId });
  if (!agent) {
    const hint = options?.explicitAlias
      ? `Agent "${agentName}@${options.explicitAlias}" not found (alias may be stale — try anyagent_list_agents).`
      : `Agent "${agentName}" not found.`;
    return textResult(hint, undefined, true);
  }
  if (!scopeAllows(scope, agent.name, aliasOf(agent), agent.node_id)) {
    return deniedResult(`Token "${scope.token}" may not call ${agent.name}@${aliasOf(agent)}.`, `out of scope: ${agent.name}@${aliasOf(agent)}`);
  }

  const taskId = createTaskId();
  insertTask(taskId, 'mcp', intent, 0, 0, scope.token, {
    conversationSessionId: sessionId,
  });

  const result = startAgentForTask(agent, taskId, intent, 0, routingMethod, {
    tokenLabel: scope.token,
    allowContext: scope.allowContext === true,
    source: 'mcp',
    conversationSessionId: sessionId,
    toolArgs: options?.toolArgs,
    cwd: options?.cwd,
    worktree: options?.worktree,
    verifyCmd: options?.verifyCmd,
    basePatch: options?.basePatch,
  });

  if (result.outcome !== 'offline' && result.outcome !== 'queue_full') {
    const task = getTask(taskId);
    if (task) {
      if (result.outcome === 'pending_approval') notifyApprovalPending(task);
      if (onMcpTaskCallback) onMcpTaskCallback(task);
    }
  }

  const attachDecision = (out: TaskOutput): TaskOutput => {
    if (options?.routingDecision) out.routingDecision = options.routingDecision;
    return out;
  };

  const current = (): TaskOutput => {
    const t = getTask(taskId);
    return attachDecision(
      t
        ? taskToOutput(t)
        : compact({ ...handle(taskId, 'failed'), agent: result.agentName, node: result.nodeAlias, sessionId }),
    );
  };

  if (result.outcome === 'failed' || result.outcome === 'offline' || result.outcome === 'queue_full') {
    return textResult(`Failed: ${result.error ?? result.outcome}`, current(), true);
  }

  const effectiveWaitMs = resolveEffectiveWaitMs(timeoutMs, options?.isAsync, options?.defaultWaitMs);

  const statusToolHint = options?.mode === 'compact'
    ? 'anyagent_task (action: "status")'
    : 'anyagent_task_status';

  // Blocking mode (default 60s unless async=true or timeout_ms=0 or MCP_DEFAULT_WAIT_MS=0)
  if (effectiveWaitMs > 0) {
    const ranOn = result.nodeAlias ? ` (${result.agentName}@${result.nodeAlias})` : '';
    const stream = options?.stream;
    const progress = options?.progress;
    let detachStream: (() => void) | undefined;
    if (stream) {
      stream.notify(result.outcome === 'queued'
        ? `Queued on ${result.agentName}@${result.nodeAlias} (position ${result.queuePosition ?? '?'})`
        : result.outcome === 'pending_approval'
        ? `Waiting for operator approval for ${result.agentName}@${result.nodeAlias}`
        : `Started on ${result.agentName}@${result.nodeAlias}`);
      detachStream = stream.attachTask(taskId);
    } else if (progress) {
      progress(result.outcome === 'queued'
        ? `Queued on ${result.agentName}@${result.nodeAlias} (position ${result.queuePosition ?? '?'})`
        : result.outcome === 'pending_approval'
        ? `Waiting for operator approval for ${result.agentName}@${result.nodeAlias}`
        : `Started on ${result.agentName}@${result.nodeAlias}`);
      detachStream = onStructuredOutput((_nodeId, p) => {
        if (p.taskId !== taskId) return;
        const msg = describeOutput(p);
        if (msg) progress(msg);
      });
    }
    let completed: TaskRow | null;
    try {
      completed = await waitForTask(taskId, effectiveWaitMs);
    } finally {
      detachStream?.();
    }
    if (completed) {
      const out = attachDecision(taskToOutput(completed));
      if (completed.status === 'complete') {
        const cleanRes = completed.result_summary ? stripTerminalControl(completed.result_summary) : undefined;
        if (cleanRes !== undefined) out.result = cleanRes;
        return textResult(cleanRes || `Task completed${ranOn}.`, out);
      }
      if (completed.status === 'cancelled') {
        return textResult(`Task cancelled${ranOn}.`, out, true);
      }
      return textResult(`Task failed${ranOn}: ${stripTerminalControl(completed.error ?? 'unknown')}`, out, true);
    }
    const curOut = current();
    const liveSnippet = curOut.liveOutput ? `\nLatest output:\n${curOut.liveOutput}` : '';
    return textResult(
      `Task ${taskId}${ranOn} still running after ${effectiveWaitMs}ms. Use ${statusToolHint} or tasks/get to check.${liveSnippet}`,
      curOut,
    );
  }

  // Async mode
  const target = result.nodeAlias ? `${result.agentName}@${result.nodeAlias}` : result.agentName;
  const statusMsg = result.outcome === 'queued'
    ? `Agent ${target} busy. Task ${taskId} queued.`
    : result.outcome === 'pending_approval'
    ? `Task ${taskId} pending approval for ${target}.`
    : `Task ${taskId} started on ${target}.`;
  const out = current();
  if (result.queuePosition !== undefined) out.queuePosition = result.queuePosition;
  return textResult(`${statusMsg} Use ${statusToolHint} to check.`, out);
}

// --- Tool naming & registry ---

function mcpSafe(s: string): string {
  return s.replace(/[^a-zA-Z0-9_-]/g, '_');
}

export function shortToolName(agentName: string): string {
  return `anyagent_${mcpSafe(agentName)}`;
}

export function explicitToolName(agentName: string, nodeAlias: string): string {
  return `anyagent_${mcpSafe(agentName)}_${mcpSafe(nodeAlias)}`;
}

class ToolRegistry {
  private readonly names = new Set<string>();
  constructor(
    readonly server: McpServer,
    readonly ctx: TokenScope,
    readonly mode: McpToolMode,
    readonly defaultWaitMsOverride?: number,
    readonly streamRequested?: boolean,
  ) {}

  claim(name: string): boolean {
    if (this.names.has(name)) {
      console.warn(`[mcp] Tool name "${name}" is already registered — skipping duplicate`);
      return false;
    }
    this.names.add(name);
    return true;
  }

  handler<A>(tool: string, fn: (args: A, extra: ToolExtra) => Promise<ToolResult>): (args: A, extra: ToolExtra) => Promise<ToolResult> {
    return async (args: A, extra: ToolExtra) => this.audited(tool, args, () => fn(args, extra));
  }

  handlerNoArgs(tool: string, fn: (extra: ToolExtra) => Promise<ToolResult>): (extra: ToolExtra) => Promise<ToolResult> {
    return async (extra: ToolExtra) => this.audited(tool, {}, () => fn(extra));
  }

  private async audited(tool: string, args: unknown, run: () => Promise<ToolResult>): Promise<ToolResult> {
    const started = Date.now();
    let result: ToolResult | undefined;
    try {
      result = await run();
      return result;
    } finally {
      recordMcpCall({
        tool, token: this.ctx.token, args, result, threw: result === undefined,
        denied: result ? deniedResults.get(result) : undefined,
        durationMs: Date.now() - started,
      });
    }
  }
}

async function runTaskStatus(scope: TokenScope, taskId: string, waitMs?: number): Promise<ToolResult> {
  let task = getTask(taskId);
  if (!task) return textResult(`Task ${taskId} not found.`, undefined, true);
  const outOfScope = taskOutOfScope(scope, task);
  if (outOfScope) return deniedResult(`Task ${taskId} not found.`, outOfScope);

  if (typeof waitMs === 'number' && Number.isFinite(waitMs) && waitMs > 0 && !isTerminalStatus(task.status)) {
    const clampedWait = Math.min(MAX_LONG_POLL_WAIT_MS, Math.max(0, Math.floor(waitMs)));
    const finished = await waitForTask(taskId, clampedWait);
    task = finished ?? getTask(taskId) ?? task;
  }

  const out = taskToOutput(task);
  const onNode = out.node ? `@${out.node}` : '';
  let text = `Task: ${task.task_id}\nStatus: ${task.status}\nAgent: ${task.agent_name ? task.agent_name + onNode : 'none'}\nIntent: ${task.intent}`;
  if (out.liveOutput && !task.result_summary) {
    text += `\nLive Output:\n${out.liveOutput}`;
  }
  if (task.result_summary) text += `\nResult: ${task.result_summary}`;
  if (task.worktree_diff) text += `\nWorktree Diff (${task.worktree_diff.length} chars):\n${task.worktree_diff}`;
  if (task.error) text += `\nError: ${task.error}`;
  return textResult(text, out);
}

async function runTaskDiff(scope: TokenScope, taskId: string): Promise<ToolResult> {
  const task = getTask(taskId);
  if (!task) return textResult(`Task ${taskId} not found.`, undefined, true);
  const outOfScope = taskOutOfScope(scope, task);
  if (outOfScope) return deniedResult(`Task ${taskId} not found.`, outOfScope);
  const diff = task.worktree_diff ?? '';
  const out = { ...taskToOutput(task), worktreeDiff: diff };
  return textResult(diff || `No worktree diff captured for task ${taskId}.`, out);
}

async function runTaskInput(scope: TokenScope, taskId: string, data?: string): Promise<ToolResult> {
  if (scope.readonly) return deniedResult('Read-only token cannot send input to tasks.', 'readonly token');
  const task = getTask(taskId);
  if (!task) return textResult(`Task ${taskId} not found.`, undefined, true);
  const outOfScope = taskOutOfScope(scope, task);
  if (outOfScope) return deniedResult(`Task ${taskId} not found.`, outOfScope);
  const out = taskToOutput(task);
  if (typeof data !== 'string' || data.length === 0) {
    return textResult(`Missing non-empty "data" string for task ${taskId} input.`, out, true);
  }
  if (task.status !== 'running' || !task.node_id) {
    return textResult(`Task ${taskId} is not currently running (status: ${task.status}).`, out, true);
  }
  const ok = sendTtyInput(task.node_id, data, task.task_id);
  if (!ok) {
    return textResult(`Failed to send input to ${taskId}: worker is offline.`, out, true);
  }
  return textResult(`Sent ${Buffer.byteLength(data, 'utf-8')} byte(s) of stdin to task ${taskId}.`, out);
}

async function runTaskCancel(scope: TokenScope, taskId: string): Promise<ToolResult> {
  if (scope.readonly) return deniedResult('Read-only token cannot cancel tasks.', 'readonly token');
  const task = getTask(taskId);
  if (!task) return textResult(`Task ${taskId} not found.`, undefined, true);
  const outOfScope = taskOutOfScope(scope, task);
  if (outOfScope) return deniedResult(`Task ${taskId} not found.`, outOfScope);
  const res = cancelTask(taskId, `mcp:${scope.token}`);
  const out = taskToOutput(res.task ?? task);
  if (!res.ok) return textResult(`Cannot cancel ${taskId}: ${res.reason}.`, out, true);
  return textResult(`Task ${taskId} cancelled${res.killed ? '; its process was stopped' : ''}.`, out);
}

async function runListAgents(scope: TokenScope, mode: McpToolMode): Promise<ToolResult> {
  const agents = getAgentList().filter(a => scopeAllows(scope, a.name, a.nodeAlias, a.nodeId));
  const nameCounts = new Map<string, number>();
  for (const a of agents) nameCounts.set(a.name, (nameCounts.get(a.name) ?? 0) + 1);

  const structured = {
    agents: agents.map(a => {
      const collides = (nameCounts.get(a.name) ?? 0) > 1;
      const canShort = scopeAllowsAnyNode(scope, a.name);
      const preferredTool = mode === 'compact'
        ? 'anyagent_run'
        : (canShort && (!collides || mode === 'explicit') ? shortToolName(a.name) : explicitToolName(a.name, a.nodeAlias));
      return {
        name: a.name,
        node: a.nodeAlias,
        nodeName: a.nodeName,
        online: a.online,
        description: a.description,
        capabilities: a.capabilities,
        tool: preferredTool,
        explicitTool: explicitToolName(a.name, a.nodeAlias),
      };
    }),
  };
  if (agents.length === 0) {
    return textResult('No agents registered.', structured);
  }

  const byNode = new Map<string, { nodeName: string; online: boolean; items: typeof agents }>();
  for (const a of agents) {
    const key = a.nodeAlias;
    if (!byNode.has(key)) byNode.set(key, { nodeName: a.nodeName, online: a.online, items: [] });
    const group = byNode.get(key)!;
    group.items.push(a);
    if (a.online) group.online = true;
  }

  const lines: string[] = [];
  for (const alias of [...byNode.keys()].sort()) {
    const group = byNode.get(alias)!;
    const header = `${group.online ? '🟢' : '🔴'} ${alias}${group.nodeName && group.nodeName !== alias ? ` (${group.nodeName})` : ''}`;
    lines.push(header);
    for (const a of group.items) {
      const caps = a.capabilities.length > 0 ? ` [${a.capabilities.join(', ')}]` : '';
      const desc = a.description ? ` — ${a.description}` : '';
      lines.push(`   ${a.online ? '🟢' : '🔴'} ${a.name}${desc}${caps}`);
    }
  }
  lines.push('');
  if (mode === 'compact') {
    lines.push('Run an agent: anyagent_run(agent: "<name>" or "<name>@<alias>", intent: "...")');
  } else {
    lines.push('Call short form (hub picks the node):  anyagent_<name>');
    lines.push('Call a specific machine:               anyagent_<name>_<alias>');
  }
  return textResult(lines.join('\n'), structured);
}

function registerStaticTools(reg: ToolRegistry): void {
  const { server, ctx: scope, mode } = reg;
  const includeOutputSchema = mode === 'explicit';

  reg.claim('anyagent_list_agents');
  server.registerTool(
    'anyagent_list_agents',
    {
      title: 'List agents',
      description: 'List agents by machine with status and tool names.',
      annotations: READ_ONLY,
      ...(includeOutputSchema ? { outputSchema: LIST_AGENTS_OUTPUT_SCHEMA } : {}),
      _meta: FLEET_CARD_META,
    },
    reg.handlerNoArgs('anyagent_list_agents', () => runListAgents(scope, mode)),
  );

  if (mode === 'compact') {
    if (!scope.readonly) {
      reg.claim('anyagent_run');
      server.registerTool(
        'anyagent_run',
        {
          title: 'Run agent',
          description: 'Run a named agent ("name" or "name@node") on a worker.',
          annotations: RUNS_AGENT,
          inputSchema: COMPACT_RUN_INPUT_SCHEMA,
          _meta: TASK_CARD_META,
        },
        reg.handler('anyagent_run', async (args: {
          agent: string; intent: string; arguments?: Record<string, unknown>;
          session_id?: string; cwd?: string; worktree?: boolean; verify_cmd?: string[]; base_patch?: string;
          timeout_ms?: number; async?: boolean;
        }, extra) => {
          const atIdx = args.agent.lastIndexOf('@');
          const agentName = atIdx > 0 ? args.agent.slice(0, atIdx) : args.agent;
          const explicitAlias = atIdx > 0 ? args.agent.slice(atIdx + 1) : undefined;
          return handleToolCall(scope, agentName, args.intent, args.timeout_ms, 'explicit', {
            explicitAlias,
            stream: createStreamReporter(extra, reg.streamRequested),
            toolArgs: args.arguments,
            sessionId: args.session_id,
            cwd: args.cwd,
            worktree: args.worktree,
            verifyCmd: args.verify_cmd,
            basePatch: args.base_patch,
            isAsync: args.async,
            defaultWaitMs: reg.defaultWaitMsOverride,
            mode: reg.mode,
          });
        }),
      );

      reg.claim('anyagent_route');
      server.registerTool(
        'anyagent_route',
        {
          title: 'Route task',
          description: 'Route task to best online agent by capabilities and load.',
          annotations: RUNS_AGENT,
          inputSchema: ROUTE_INPUT_SCHEMA,
          _meta: TASK_CARD_META,
        },
        reg.handler('anyagent_route', async (args: {
          intent: string; session_id?: string; cwd?: string;
          worktree?: boolean; verify_cmd?: string[]; base_patch?: string;
          timeout_ms?: number; async?: boolean;
        }, extra) => {
          const routing = findAgentByCapability(args.intent, a => scopeAllows(scope, a.name, aliasOf(a), a.node_id), { cwd: args.cwd, sessionId: args.session_id });
          if (routing.type === 'none') return textResult('No online agents available.', undefined, true);
          const agent = routing.agent ?? routing.agents?.[0];
          if (!agent) return textResult('No matching agent found.', undefined, true);
          return handleToolCall(scope, agent.name, args.intent, args.timeout_ms, 'matched', {
            explicitAlias: aliasOf(agent),
            stream: createStreamReporter(extra, reg.streamRequested),
            sessionId: args.session_id,
            cwd: args.cwd,
            worktree: args.worktree,
            verifyCmd: args.verify_cmd,
            basePatch: args.base_patch,
            isAsync: args.async,
            defaultWaitMs: reg.defaultWaitMsOverride,
            mode: reg.mode,
            routingDecision: routing.decision as unknown as Record<string, unknown> | undefined,
          });
        }),
      );
    }

    reg.claim('anyagent_task');
    server.registerTool(
      'anyagent_task',
      {
        title: 'Task status / cancel / input / diff',
        description: scope.readonly ? 'Check status or diff of a task.' : 'Check status/diff, send PTY input, or cancel a task.',
        annotations: scope.readonly ? READ_ONLY : CANCELS_TASK,
        inputSchema: COMPACT_TASK_INPUT_SCHEMA,
        _meta: TASK_CARD_META,
      },
      reg.handler('anyagent_task', async ({
        action, task_id, wait_ms, data,
      }: {
        action: 'status' | 'cancel' | 'input' | 'diff';
        task_id: string;
        wait_ms?: number;
        data?: string;
      }) => {
        if (action === 'cancel') return runTaskCancel(scope, task_id);
        if (action === 'input') return runTaskInput(scope, task_id, data);
        if (action === 'diff') return runTaskDiff(scope, task_id);
        return runTaskStatus(scope, task_id, wait_ms);
      }),
    );
  } else {
    if (!scope.readonly) {
      reg.claim('anyagent_route');
      server.registerTool(
        'anyagent_route',
        {
          title: 'Route task to best agent',
          description: 'Route task to best online agent by capabilities and load.',
          annotations: RUNS_AGENT,
          inputSchema: ROUTE_INPUT_SCHEMA,
          ...(includeOutputSchema ? { outputSchema: TASK_OUTPUT_SHAPE } : {}),
          _meta: TASK_CARD_META,
        },
        reg.handler('anyagent_route', async (args: {
          intent: string; session_id?: string; cwd?: string;
          worktree?: boolean; verify_cmd?: string[]; base_patch?: string;
          timeout_ms?: number; async?: boolean;
        }, extra) => {
          const routing = findAgentByCapability(args.intent, a => scopeAllows(scope, a.name, aliasOf(a), a.node_id), { cwd: args.cwd, sessionId: args.session_id });
          if (routing.type === 'none') return textResult('No online agents available.', undefined, true);
          const agent = routing.agent ?? routing.agents?.[0];
          if (!agent) return textResult('No matching agent found.', undefined, true);
          return handleToolCall(scope, agent.name, args.intent, args.timeout_ms, 'matched', {
            explicitAlias: aliasOf(agent),
            stream: createStreamReporter(extra, reg.streamRequested),
            sessionId: args.session_id,
            cwd: args.cwd,
            worktree: args.worktree,
            verifyCmd: args.verify_cmd,
            basePatch: args.base_patch,
            isAsync: args.async,
            defaultWaitMs: reg.defaultWaitMsOverride,
            mode: reg.mode,
            routingDecision: routing.decision as unknown as Record<string, unknown> | undefined,
          });
        }),
      );
    }

    reg.claim('anyagent_task_status');
    server.registerTool(
      'anyagent_task_status',
      {
        title: 'Task status',
        description: 'Check status, live output, diff, and result of a task (supports wait_ms long-poll).',
        annotations: READ_ONLY,
        inputSchema: TASK_STATUS_INPUT_SCHEMA,
        ...(includeOutputSchema ? { outputSchema: TASK_OUTPUT_SHAPE } : {}),
        _meta: TASK_CARD_META,
      },
      reg.handler('anyagent_task_status', ({ task_id, wait_ms }: { task_id: string; wait_ms?: number }) =>
        runTaskStatus(scope, task_id, wait_ms)),
    );

    if (!scope.readonly) {
      reg.claim('anyagent_task_cancel');
      server.registerTool(
        'anyagent_task_cancel',
        {
          title: 'Cancel task',
          description: 'Cancel a queued, pending, or running task.',
          annotations: CANCELS_TASK,
          inputSchema: TASK_ID_INPUT_SCHEMA,
          ...(includeOutputSchema ? { outputSchema: TASK_OUTPUT_SHAPE } : {}),
          _meta: TASK_CARD_META,
        },
        reg.handler('anyagent_task_cancel', ({ task_id }: { task_id: string }) => runTaskCancel(scope, task_id)),
      );

      reg.claim('anyagent_task_input');
      server.registerTool(
        'anyagent_task_input',
        {
          title: 'Send task PTY input',
          description: 'Send stdin input to a running interactive PTY task.',
          annotations: SENDS_TASK_INPUT,
          inputSchema: TASK_INPUT_TOOL_SCHEMA,
          ...(includeOutputSchema ? { outputSchema: TASK_OUTPUT_SHAPE } : {}),
          _meta: TASK_CARD_META,
        },
        reg.handler('anyagent_task_input', ({ task_id, data }: { task_id: string; data: string }) =>
          runTaskInput(scope, task_id, data)),
      );
    }
  }

  if (scope.allowContext) {
    reg.claim('anyagent_context');
    server.registerTool(
      'anyagent_context',
      {
        title: 'Operator context',
        description: 'Read operator context notes.',
        annotations: READ_ONLY,
        ...(includeOutputSchema ? { outputSchema: CONTEXT_OUTPUT_SCHEMA } : {}),
      },
      reg.handlerNoArgs('anyagent_context', async () => {
        const ctx = getContext();
        return textResult(ctx || 'No operator context set.', { context: ctx ?? '' });
      }),
    );
  }

  if (!scope.readonly) {
    reg.claim('anyagent_orchestrate');
    server.registerTool(
      'anyagent_orchestrate',
      {
        title: 'Multi-model council, pipeline & failover',
        description: 'Run council (parallel multi-model + judge), pipeline, or failover chain.',
        annotations: RUNS_AGENT,
        inputSchema: {
          mode: z.enum(['council', 'pipeline', 'fallback', 'failover'])
            .describe('council (parallel+judge), pipeline (sequential), or fallback/failover'),
          prompt: z.string().describe('Prompt or pipeline input'),
          agents: z.array(z.string()).optional().describe('Target agents (name or name@node)'),
          judge: z.string().optional().describe('Optional consensus judge agent'),
          steps: z.array(z.object({
            name: z.string().optional(),
            agent: z.string(),
            prompt: z.string().optional(),
          })).optional().describe('Pipeline steps'),
          project: z.string().optional(),
          privacy: z.enum(['off', 'warn', 'redact', 'pseudonymize', 'local_only', 'block']).optional(),
          cwd: cwdParam,
          worktree: worktreeParam,
          verify_cmd: verifyCmdParam,
          base_patch: basePatchParam,
          timeout_ms: z.number().int().min(1000).max(MAX_TIMEOUT_MS).optional()
            .describe('Per-step/member wait ms (default 60000, max 600000)'),
        },
      },
      reg.handler('anyagent_orchestrate', async (args: {
        mode: 'council' | 'pipeline' | 'fallback' | 'failover';
        prompt: string;
        agents?: string[];
        judge?: string;
        steps?: PipelineStepSpec[];
        project?: string;
        privacy?: PrivacyShieldMode;
        cwd?: string;
        worktree?: boolean;
        verify_cmd?: string[];
        base_patch?: string;
        timeout_ms?: number;
      }, extra) => {
        const stream = createStreamReporter(extra, reg.streamRequested);
        const allowAgent = (a: AgentRow): boolean => {
          const n = getNodeById(a.node_id);
          const alias = n ? nodeDisplayAlias(n) : a.node_id.slice(0, 8);
          return scopeAllows(scope, a.name, alias, a.node_id);
        };
        const meta = {
          source: 'mcp' as const,
          tokenLabel: scope.token,
          principalId: `token:${scope.token}`,
          project: args.project,
          privacyMode: args.privacy,
          allowAgent,
          onProgress: stream ? (msg: string) => stream.notify(msg) : undefined,
        };
        const normalizedMode = args.mode === 'failover' ? 'fallback' : args.mode;
        if (normalizedMode === 'council') {
          const res = await runCouncil({
            prompt: args.prompt,
            agents: args.agents,
            judge: args.judge,
            timeoutMs: args.timeout_ms,
            cwd: args.cwd,
            worktree: args.worktree,
            verifyCmd: args.verify_cmd,
            basePatch: args.base_patch,
            meta,
          });
          const perMember = res.responses
            .map(r => `[${r.agent} · ${r.status} · ${r.durationMs}ms]\n${r.output || r.error || 'failed'}`)
            .join('\n\n');
          const summary = res.synthesis?.output
            ? `[Consensus Verdict — ${res.synthesis.agent}]\n${res.synthesis.output}\n\n${perMember}`
            : perMember || 'Council failed: no eligible online agents matched.';
          return textResult(summary, res as unknown as Record<string, unknown>, res.status === 'failed');
        }
        if (normalizedMode === 'pipeline') {
          const res = await runPipeline({
            input: args.prompt,
            steps: args.steps ?? [],
            timeoutMs: args.timeout_ms,
            cwd: args.cwd,
            worktree: args.worktree,
            verifyCmd: args.verify_cmd,
            basePatch: args.base_patch,
            meta,
          });
          if (res.status === 'failed') {
            const stepErrors = res.steps
              .filter(s => s.status !== 'complete')
              .map(s => `Step ${s.step} (${s.name} — ${s.agent}): ${s.error || s.status}`)
              .join('\n');
            const detail = stepErrors
              ? `Pipeline failed:\n${stepErrors}`
              : (res.steps.length === 0 ? 'Pipeline failed: steps[] must contain at least one step.' : 'Pipeline failed.');
            return textResult(detail, res as unknown as Record<string, unknown>, true);
          }
          if (res.status === 'pending_approval') {
            const pendingStep = res.steps.find(s => s.status === 'pending_approval');
            return textResult(
              `Pipeline pending approval${pendingStep ? ` at Step ${pendingStep.step} (${pendingStep.agent}, task ${pendingStep.taskId})` : ''}.`,
              res as unknown as Record<string, unknown>,
            );
          }
          return textResult(res.finalOutput || 'Pipeline complete.', res as unknown as Record<string, unknown>);
        }
        const res = await runFallbackChain({
          prompt: args.prompt,
          agents: args.agents,
          timeoutMs: args.timeout_ms,
          cwd: args.cwd,
          worktree: args.worktree,
          verifyCmd: args.verify_cmd,
          basePatch: args.base_patch,
          meta,
        });
        if (res.status === 'failed') {
          const attemptDetails = res.attempts
            .map(a => `- ${a.agent} (${a.status}): ${a.error || 'failed'}`)
            .join('\n');
          const msg = attemptDetails
            ? `Failover chain failed across ${res.attempts.length} agent(s):\n${attemptDetails}`
            : 'Failover chain failed: no eligible agents matched.';
          return textResult(msg, res as unknown as Record<string, unknown>, true);
        }
        return textResult(res.output, res as unknown as Record<string, unknown>);
      }),
    );
  }

  if (scope.allowContext) {
    reg.claim('anyagent_memory');
    server.registerTool(
      'anyagent_memory',
      {
        title: 'Shared local memory vault',
        description: 'Save, search, list, or delete local project memory shared across all models.',
        annotations: scope.readonly ? READ_ONLY : { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
        inputSchema: {
          action: z.enum(['save', 'search', 'list', 'delete']).describe('Memory vault action: save | search | list | delete'),
          project: z.string().optional(),
          key: z.string().optional(),
          value: z.string().optional(),
          query: z.string().optional(),
          tags: z.array(z.string()).optional(),
        },
      },
      reg.handler('anyagent_memory', async (args: {
        action: 'save' | 'search' | 'list' | 'delete';
        project?: string;
        key?: string;
        value?: string;
        query?: string;
        tags?: string[];
      }) => {
        if ((args.action === 'save' || args.action === 'delete') && scope.readonly) {
          return textResult('Read-only token cannot modify shared memory.', { error: 'readonly' });
        }
        if (args.action === 'save') {
          const saved = saveMemory({ project: args.project, key: args.key ?? '', value: args.value ?? '', tags: args.tags, source: `mcp:${scope.token}` });
          return textResult(`Saved memory [${saved.project}/${saved.key}]`, { item: saved });
        }
        if (args.action === 'delete') {
          const deleted = removeMemory(args.project, args.key ?? '');
          return textResult(deleted ? 'Memory deleted.' : 'Memory entry not found.', { deleted });
        }
        if (args.action === 'search') {
          const items = searchMemories(args.query ?? '', { project: args.project, limit: 15 });
          const txt = items.length ? items.map(m => `[${m.project}/${m.key}] ${m.value}`).join('\n') : 'No matching memories.';
          return textResult(txt, { items });
        }
        const items = listMemories(args.project, 30);
        const txt = items.length ? items.map(m => `[${m.project}/${m.key}] ${m.value}`).join('\n') : 'Memory vault is empty.';
        return textResult(txt, { items });
      }),
    );
  }
}

function registerDynamicAgentTools(reg: ToolRegistry): void {
  const { server, ctx: scope, mode } = reg;
  if (scope.readonly || mode === 'compact') return;

  const agents = getAgentList().filter(a => scopeAllows(scope, a.name, a.nodeAlias, a.nodeId));
  const byName = new Map<string, typeof agents>();
  for (const a of agents) {
    if (!byName.has(a.name)) byName.set(a.name, []);
    byName.get(a.name)!.push(a);
  }
  const includeOutputSchema = mode === 'explicit';

  type AgentArgs = {
    intent: string; arguments?: Record<string, unknown>;
    session_id?: string; cwd?: string; worktree?: boolean; verify_cmd?: string[]; base_patch?: string;
    timeout_ms?: number; async?: boolean;
  };

  const registerSingleAgent = (
    a: ReturnType<typeof getAgentList>[number],
    toolName: string,
    title: string,
    description: string,
    explicitAlias?: string,
  ): void => {
    if (!reg.claim(toolName)) return;
    if (a.driver === 'mcp-proxy') {
      const nativeSchema = normalizeUpstreamJsonSchema(a.inputSchemaJson);
      server.registerTool(
        toolName,
        {
          title,
          description,
          annotations: RUNS_AGENT,
          inputSchema: jsonSchemaToZodObject(nativeSchema),
          ...(includeOutputSchema ? { outputSchema: z.object(TASK_OUTPUT_SHAPE) } : {}),
          _meta: TASK_CARD_META,
        },
        reg.handler(toolName, async (rawArgs: Record<string, unknown>, extra) => {
          const extracted = extractMcpProxyCallArgs(rawArgs ?? {}, nativeSchema);
          if (Array.isArray(nativeSchema.required)) {
            const missing = nativeSchema.required.filter(
              (k): k is string => typeof k === 'string' && (extracted.toolArgs[k] === undefined || extracted.toolArgs[k] === null),
            );
            if (missing.length > 0) {
              return textResult(`Missing required argument(s) for ${a.name}: ${missing.join(', ')}`, undefined, true);
            }
          }
          const summaryIntent = `mcp-proxy ${a.name} ${JSON.stringify(extracted.toolArgs)}`.slice(0, 500);
          return handleToolCall(scope, a.name, summaryIntent, extracted.timeoutMs, 'explicit', {
            explicitAlias,
            stream: createStreamReporter(extra, reg.streamRequested),
            toolArgs: extracted.toolArgs,
            sessionId: extracted.sessionId,
            cwd: extracted.cwd,
            isAsync: extracted.isAsync,
            defaultWaitMs: reg.defaultWaitMsOverride,
            mode: reg.mode,
          });
        }),
      );
      return;
    }

    server.registerTool(
      toolName,
      {
        title,
        description,
        annotations: RUNS_AGENT,
        inputSchema: AGENT_INPUT_SCHEMA,
        ...(includeOutputSchema ? { outputSchema: TASK_OUTPUT_SHAPE } : {}),
        _meta: TASK_CARD_META,
      },
      reg.handler(toolName, async (args: AgentArgs, extra) =>
        handleToolCall(scope, a.name, args.intent, args.timeout_ms, 'explicit', {
          explicitAlias,
          stream: createStreamReporter(extra, reg.streamRequested),
          toolArgs: args.arguments,
          sessionId: args.session_id,
          cwd: args.cwd,
          worktree: args.worktree,
          verifyCmd: args.verify_cmd,
          basePatch: args.base_patch,
          isAsync: args.async,
          defaultWaitMs: reg.defaultWaitMsOverride,
          mode: reg.mode,
        }),
      ),
    );
  };

  if (mode === 'smart') {
    // Smart mode: emit `anyagent_<name>` when unique across fleet; emit `anyagent_<name>_<alias>`
    // ONLY on collision (>1 machine) or when the token is pinned to `name@alias`.
    for (const [name, variants] of byName.entries()) {
      const collides = variants.length > 1;
      const canShort = scopeAllowsAnyNode(scope, name);

      if (!collides && canShort) {
        const a = variants[0];
        const caps = a.capabilities.length > 0 ? ` [${a.capabilities.join(', ')}]` : '';
        registerSingleAgent(a, shortToolName(name), name, `${a.description || name}${caps}`);
      } else {
        for (const a of variants) {
          const caps = a.capabilities.length > 0 ? ` [${a.capabilities.join(', ')}]` : '';
          registerSingleAgent(
            a,
            explicitToolName(a.name, a.nodeAlias),
            `${a.name}@${a.nodeAlias}`,
            `${a.description || a.name} (${a.nodeAlias})${caps}`,
            a.nodeAlias,
          );
        }
      }
    }
    return;
  }

  // Explicit mode: full legacy surface (both short-form and per-machine tools)
  for (const [name, variants] of byName.entries()) {
    if (!scopeAllowsAnyNode(scope, name)) continue;
    const a = variants[0];
    const caps = a.capabilities.length > 0 ? ` [${a.capabilities.join(', ')}]` : '';
    const nodeCount = variants.length;
    const nodeHint = nodeCount > 1
      ? ` (${nodeCount} machines: ${variants.map(v => v.nodeAlias).sort().join(', ')})`
      : '';
    registerSingleAgent(a, shortToolName(name), name, `${a.description || name}${caps}${nodeHint}`);
  }

  for (const a of agents) {
    const caps = a.capabilities.length > 0 ? ` [${a.capabilities.join(', ')}]` : '';
    registerSingleAgent(
      a,
      explicitToolName(a.name, a.nodeAlias),
      `${a.name} on ${a.nodeAlias}`,
      `${a.description || a.name} on ${a.nodeAlias}${caps}`,
      a.nodeAlias,
    );
  }
}

function registerMcpAppResources(server: McpServer, mode: McpToolMode = 'smart'): void {
  server.registerResource(
    'anyagent-task-card',
    MCP_APP_TASK_CARD_URI,
    {
      title: 'AnyAgent Task Card',
      description: 'Interactive task status, output, and cancellation card.',
      mimeType: MCP_APP_MIME_TYPE,
    },
    async () => ({
      contents: [{ uri: MCP_APP_TASK_CARD_URI, mimeType: MCP_APP_MIME_TYPE, text: renderTaskCardHtml(mode) }],
    }),
  );

  server.registerResource(
    'anyagent-fleet-overview',
    MCP_APP_FLEET_URI,
    {
      title: 'AnyAgent Fleet Overview',
      description: 'Interactive fleet status overview card.',
      mimeType: MCP_APP_MIME_TYPE,
    },
    async () => ({
      contents: [{ uri: MCP_APP_FLEET_URI, mimeType: MCP_APP_MIME_TYPE, text: renderFleetOverviewHtml() }],
    }),
  );
}

/** Build a fully-registered MCP server instance for a request scope & exposure mode. */
export function buildMcpServer(
  ctx: TokenScope = ADMIN_SCOPE,
  mode: McpToolMode = resolveConfiguredToolMode(),
  defaultWaitMsOverride?: number,
  streamRequested?: boolean,
): McpServer {
  const server = new McpServer(
    { name: 'anyagent-hub', title: 'AnyAgent', version: getBuildInfo().version },
    { capabilities: { tools: {}, resources: {}, logging: {} } },
  );
  const reg = new ToolRegistry(server, ctx, mode, defaultWaitMsOverride, streamRequested);
  registerStaticTools(reg);
  registerDynamicAgentTools(reg);
  registerMcpAppResources(server, mode);
  return server;
}

// ---------------------------------------------------------------------------
// Fleet-Revision-Keyed `tools/list` LRU Cache (Fixes +146 MB RSS Churn — P2.1)
// ---------------------------------------------------------------------------

interface CachedToolDescriptor {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations: ToolAnnotations;
  _meta?: Record<string, unknown>;
}

interface CachedToolsEntry {
  tools: CachedToolDescriptor[];
  /** Pre-encoded UTF-8 Buffers so tools/list serves zero-copy with zero string/JSON churn. */
  modernSuffix: Buffer;
  legacySuffix: Buffer;
}

const TOOLS_LIST_CACHE_MAX = 64;
const toolsListCache = new Map<string, CachedToolsEntry>();

function scopeCacheKey(scope: TokenScope, mode: McpToolMode): string {
  const rev = eventBus.getFleetRevision();
  const agentsKey = scope.agents === '*' ? '*' : scope.agents.join(',');
  const bindKey = scope.nodeBindings ? Object.entries(scope.nodeBindings).map(([k, v]) => `${k}=${v}`).join(',') : '';
  return `${rev}|${mode}|${scope.token}|${scope.readonly ? 1 : 0}|${scope.allowContext ? 1 : 0}|${agentsKey}|${bindKey}`;
}

export function clearToolsListCache(): void {
  toolsListCache.clear();
}

function getCachedToolsEntry(scope: TokenScope, mode: McpToolMode): CachedToolsEntry {
  const key = scopeCacheKey(scope, mode);
  const hit = toolsListCache.get(key);
  if (hit) {
    toolsListCache.delete(key);
    toolsListCache.set(key, hit);
    return hit;
  }

  const tools: CachedToolDescriptor[] = [];
  const claimed = new Set<string>();
  const add = (t: CachedToolDescriptor): void => {
    if (claimed.has(t.name)) return;
    claimed.add(t.name);
    tools.push(t);
  };
  const explicitOut = mode === 'explicit';

  add({
    name: 'anyagent_list_agents',
    title: 'List agents',
    description: 'List agents by machine with status.',
    inputSchema: JSON_SCHEMA_EMPTY,
    annotations: READ_ONLY,
    ...(explicitOut ? { _meta: FLEET_CARD_META } : {}),
  });

  if (mode === 'compact') {
    if (!scope.readonly) {
      add({
        name: 'anyagent_run',
        title: 'Run agent',
        description: 'Run agent ("name" or "name@node").',
        inputSchema: JSON_SCHEMA_COMPACT_RUN,
        annotations: RUNS_AGENT,
      });
      add({
        name: 'anyagent_route',
        title: 'Route task',
        description: 'Route task by capabilities and load.',
        inputSchema: JSON_SCHEMA_ROUTE,
        annotations: RUNS_AGENT,
      });
    }
    add({
      name: 'anyagent_task',
      title: 'Task control',
      description: scope.readonly ? 'Check task status or diff.' : 'Status, diff, stdin input, or cancel.',
      inputSchema: JSON_SCHEMA_COMPACT_TASK,
      annotations: scope.readonly ? READ_ONLY : CANCELS_TASK,
    });
  } else {
    if (!scope.readonly) {
      add({
        name: 'anyagent_route',
        title: 'Route task',
        description: 'Route task by capabilities and load.',
        inputSchema: JSON_SCHEMA_ROUTE,
        ...(explicitOut ? { outputSchema: JSON_SCHEMA_TASK_OUTPUT, _meta: TASK_CARD_META } : {}),
        annotations: RUNS_AGENT,
      });
    }
    add({
      name: 'anyagent_task_status',
      title: 'Task status',
      description: 'Check task status, live output, or diff.',
      inputSchema: JSON_SCHEMA_TASK_STATUS,
      ...(explicitOut ? { outputSchema: JSON_SCHEMA_TASK_OUTPUT, _meta: TASK_CARD_META } : {}),
      annotations: READ_ONLY,
    });
    if (!scope.readonly) {
      add({
        name: 'anyagent_task_cancel',
        title: 'Cancel task',
        description: 'Cancel a task.',
        inputSchema: JSON_SCHEMA_TASK_ID,
        ...(explicitOut ? { outputSchema: JSON_SCHEMA_TASK_OUTPUT, _meta: TASK_CARD_META } : {}),
        annotations: CANCELS_TASK,
      });
      add({
        name: 'anyagent_task_input',
        title: 'Task input',
        description: 'Send stdin to a running PTY task.',
        inputSchema: JSON_SCHEMA_TASK_INPUT,
        ...(explicitOut ? { outputSchema: JSON_SCHEMA_TASK_OUTPUT, _meta: TASK_CARD_META } : {}),
        annotations: SENDS_TASK_INPUT,
      });
    }
  }

  if (scope.allowContext) {
    add({
      name: 'anyagent_context',
      title: 'Context',
      description: 'Read operator context.',
      inputSchema: JSON_SCHEMA_EMPTY,
      annotations: READ_ONLY,
    });
  }

  if (!scope.readonly) {
    add({
      name: 'anyagent_orchestrate',
      title: 'Orchestrate',
      description: 'Council, pipeline, or failover.',
      inputSchema: JSON_SCHEMA_ORCHESTRATE,
      annotations: RUNS_AGENT,
    });
  }

  if (scope.allowContext) {
    add({
      name: 'anyagent_memory',
      title: 'Memory',
      description: 'Shared memory vault.',
      inputSchema: JSON_SCHEMA_MEMORY,
      annotations: scope.readonly ? READ_ONLY : { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    });
  }

  if (!scope.readonly && mode !== 'compact') {
    const agents = getAgentList().filter(a => scopeAllows(scope, a.name, a.nodeAlias, a.nodeId));
    const byName = new Map<string, typeof agents>();
    for (const a of agents) {
      if (!byName.has(a.name)) byName.set(a.name, []);
      byName.get(a.name)!.push(a);
    }

    if (mode === 'smart') {
      for (const [name, variants] of byName.entries()) {
        const collides = variants.length > 1;
        const canShort = scopeAllowsAnyNode(scope, name);
        if (!collides && canShort) {
          const a = variants[0];
          const caps = a.capabilities.length > 0 ? ` [${a.capabilities.join(', ')}]` : '';
          const schema = a.driver === 'mcp-proxy'
            ? normalizeUpstreamJsonSchema(a.inputSchemaJson)
            : JSON_SCHEMA_AGENT_LEAN;
          add({
            name: shortToolName(name),
            title: name,
            description: `${a.description || name}${caps}`,
            inputSchema: schema,
            annotations: RUNS_AGENT,
          });
        } else {
          for (const a of variants) {
            const caps = a.capabilities.length > 0 ? ` [${a.capabilities.join(', ')}]` : '';
            const schema = a.driver === 'mcp-proxy'
              ? normalizeUpstreamJsonSchema(a.inputSchemaJson)
              : JSON_SCHEMA_AGENT_LEAN;
            add({
              name: explicitToolName(a.name, a.nodeAlias),
              title: `${a.name}@${a.nodeAlias}`,
              description: `${a.description || a.name} (${a.nodeAlias})${caps}`,
              inputSchema: schema,
              annotations: RUNS_AGENT,
            });
          }
        }
      }
    } else {
      for (const [name, variants] of byName.entries()) {
        if (!scopeAllowsAnyNode(scope, name)) continue;
        const a = variants[0];
        const caps = a.capabilities.length > 0 ? ` [${a.capabilities.join(', ')}]` : '';
        const nodeHint = variants.length > 1
          ? ` (${variants.length} machines: ${variants.map(v => v.nodeAlias).sort().join(', ')})`
          : '';
        const schema = a.driver === 'mcp-proxy'
          ? normalizeUpstreamJsonSchema(a.inputSchemaJson)
          : JSON_SCHEMA_AGENT_LEAN;
        add({
          name: shortToolName(name),
          title: name,
          description: `${a.description || name}${caps}${nodeHint}`,
          inputSchema: schema,
          outputSchema: JSON_SCHEMA_TASK_OUTPUT,
          annotations: RUNS_AGENT,
          _meta: TASK_CARD_META,
        });
      }
      for (const a of agents) {
        const caps = a.capabilities.length > 0 ? ` [${a.capabilities.join(', ')}]` : '';
        const schema = a.driver === 'mcp-proxy'
          ? normalizeUpstreamJsonSchema(a.inputSchemaJson)
          : JSON_SCHEMA_AGENT_LEAN;
        add({
          name: explicitToolName(a.name, a.nodeAlias),
          title: `${a.name} on ${a.nodeAlias}`,
          description: `${a.description || a.name} on ${a.nodeAlias}${caps}`,
          inputSchema: schema,
          outputSchema: JSON_SCHEMA_TASK_OUTPUT,
          annotations: RUNS_AGENT,
          _meta: TASK_CARD_META,
        });
      }
    }
  }

  const toolsJson = JSON.stringify(tools);
  const entry: CachedToolsEntry = {
    tools,
    modernSuffix: Buffer.from(`,"result":{"resultType":"complete","ttlMs":0,"cacheScope":"private","tools":${toolsJson}}}`, 'utf-8'),
    legacySuffix: Buffer.from(`,"result":{"tools":${toolsJson}}}`, 'utf-8'),
  };
  if (toolsListCache.size >= TOOLS_LIST_CACHE_MAX) {
    const oldest = toolsListCache.keys().next().value;
    if (oldest !== undefined) toolsListCache.delete(oldest);
  }
  toolsListCache.set(key, entry);
  return entry;
}

/** Compute & cache the exact `tools/list` descriptor array for (fleetRev, mode, scope). */
export function getCachedToolsList(scope: TokenScope, mode: McpToolMode): CachedToolDescriptor[] {
  return getCachedToolsEntry(scope, mode).tools;
}

// ---------------------------------------------------------------------------
// Native MCP Tasks Protocol (`io.modelcontextprotocol/tasks`, SEP-2663)
// ---------------------------------------------------------------------------

const NATIVE_TASK_METHODS = new Set(['tasks/get', 'tasks/list', 'tasks/cancel', 'tasks/result', 'tasks/update']);

async function handleNativeMcpTaskRpc(
  scope: TokenScope,
  rpc: { id?: string | number | null; method: string; params?: Record<string, unknown> },
): Promise<{ jsonrpc: '2.0'; id: string | number | null; result?: unknown; error?: { code: number; message: string } }> {
  const id = rpc.id ?? null;
  const params = rpc.params ?? {};
  const started = Date.now();
  let isError = false;
  let denied: string | undefined;
  const taskIdArg = typeof params.taskId === 'string' ? params.taskId : typeof params.task_id === 'string' ? params.task_id : '';

  const finishAudit = (structured: Record<string, unknown>) => {
    recordMcpCall({
      tool: rpc.method,
      token: scope.token,
      args: taskIdArg ? { task_id: taskIdArg } : params,
      result: { isError, structuredContent: structured },
      denied,
      durationMs: Date.now() - started,
    });
  };

  try {
    if (rpc.method === 'tasks/list') {
      const limitRaw = typeof params.limit === 'number' ? params.limit : 25;
      const limit = Math.max(1, Math.min(100, Math.floor(limitRaw)));
      const offsetRaw = typeof params.cursor === 'string' ? parseInt(params.cursor, 10) : 0;
      const offset = Number.isFinite(offsetRaw) && offsetRaw >= 0 ? offsetRaw : 0;
      const batch = listRecentTasksPage(limit * 3, offset);
      const visible = batch.filter(t => !taskOutOfScope(scope, t)).slice(0, limit);
      const nextCursor = batch.length === limit * 3 ? String(offset + batch.length) : undefined;
      const result = compact({
        tasks: visible.map(toMcpNativeTask),
        nextCursor,
      });
      finishAudit({ count: visible.length });
      return { jsonrpc: '2.0', id, result };
    }

    if (!taskIdArg) {
      isError = true;
      finishAudit({});
      return { jsonrpc: '2.0', id, error: { code: -32602, message: 'params.taskId is required' } };
    }

    const task = getTask(taskIdArg);
    if (!task) {
      isError = true;
      finishAudit({});
      return { jsonrpc: '2.0', id, error: { code: -32001, message: `Task ${taskIdArg} not found` } };
    }
    const oos = taskOutOfScope(scope, task);
    if (oos) {
      isError = true;
      denied = oos;
      finishAudit({});
      return { jsonrpc: '2.0', id, error: { code: -32001, message: `Task ${taskIdArg} not found` } };
    }

    if (rpc.method === 'tasks/get') {
      const res = toMcpNativeTask(task);
      finishAudit({ taskId: task.task_id, status: task.status });
      return { jsonrpc: '2.0', id, result: res };
    }

    if (rpc.method === 'tasks/cancel' || (rpc.method === 'tasks/update' && params.action === 'cancel')) {
      if (scope.readonly) {
        isError = true;
        denied = 'readonly token';
        finishAudit({ taskId: task.task_id });
        return { jsonrpc: '2.0', id, error: { code: -32003, message: 'Read-only token cannot cancel tasks' } };
      }
      const cancelled = cancelTask(task.task_id, `mcp:${scope.token}`);
      if (!cancelled.ok) {
        isError = true;
        finishAudit({ taskId: task.task_id, status: task.status });
        return { jsonrpc: '2.0', id, error: { code: -32002, message: `Cannot cancel task ${task.task_id}: ${cancelled.reason}` } };
      }
      const updated = cancelled.task ?? getTask(task.task_id) ?? task;
      finishAudit({ taskId: updated.task_id, status: updated.status });
      return { jsonrpc: '2.0', id, result: toMcpNativeTask(updated) };
    }

    if (rpc.method === 'tasks/update') {
      finishAudit({ taskId: task.task_id, status: task.status });
      return { jsonrpc: '2.0', id, result: toMcpNativeTask(task) };
    }

    if (rpc.method === 'tasks/result') {
      const wait = typeof params.timeoutMs === 'number' && params.timeoutMs >= 0
        ? Math.min(params.timeoutMs, MAX_TIMEOUT_MS)
        : 30_000;
      const latest = isTerminalStatus(task.status)
        ? task
        : (await waitForTask(task.task_id, wait)) ?? getTask(task.task_id) ?? task;
      const out = taskToOutput(latest);
      if (latest.result_summary) out.result = stripTerminalControl(latest.result_summary);
      const isErr = latest.status === 'failed' || latest.status === 'timeout' || latest.status === 'cancelled';
      const text = latest.status === 'complete'
        ? (out.result ?? `Task ${latest.task_id} completed.`)
        : isErr
          ? `Task ${latest.task_id} ${latest.status}: ${stripTerminalControl(latest.error ?? 'unknown')}`
          : `Task ${latest.task_id} is ${latest.status}.`;
      finishAudit({ taskId: latest.task_id, status: latest.status });
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text }],
          structuredContent: out,
          ...(isErr ? { isError: true } : {}),
        },
      };
    }

    isError = true;
    finishAudit({});
    return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unsupported tasks method: ${rpc.method}` } };
  } catch (err) {
    isError = true;
    finishAudit({});
    return { jsonrpc: '2.0', id, error: { code: -32603, message: err instanceof Error ? err.message : 'Internal error' } };
  }
}

// --- HTTP Server ---

let running = false;

const DENY_ALL: TokenScope = { token: 'unknown', agents: [], readonly: true };

function scopeFromAuth(authInfo: AuthInfo | undefined): TokenScope {
  return (authInfo?.extra?.anyagentScope as TokenScope | undefined) ?? DENY_ALL;
}

function modeFromAuth(authInfo: AuthInfo | undefined): McpToolMode {
  return (authInfo?.extra?.anyagentMode as McpToolMode | undefined) ?? resolveConfiguredToolMode();
}

function streamRequestedFromAuth(authInfo: AuthInfo | undefined): boolean {
  return authInfo?.extra?.anyagentStream === true;
}

export function mcpServerRunning(): boolean {
  return running;
}

const LOOPBACK_HOST_RE = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i;

function isOriginAllowed(origin: string | undefined, hostHeader?: string): boolean {
  if (!origin) return true;
  if (hostHeader) {
    try {
      if (new URL(origin).host.toLowerCase() === hostHeader.trim().toLowerCase()) {
        return true;
      }
    } catch {
      return false;
    }
  }
  const allowed = (process.env.MCP_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  return allowed.includes(origin);
}

function resolvePublicBaseUrl(req: IncomingMessage, boundPort: number, useTls = false): string {
  const configured = (process.env.MCP_PUBLIC_URL ?? process.env.A2A_PUBLIC_URL)?.trim();
  if (configured) return configured.replace(/\/+$/, '');
  const scheme = useTls ? 'https' : 'http';
  // Never reflect arbitrary attacker Host headers into discovery documents (SEC-10).
  const host = req.headers.host?.trim();
  if (host && LOOPBACK_HOST_RE.test(host)) {
    return `${scheme}://${host}`;
  }
  return `${scheme}://127.0.0.1:${boundPort}`;
}

function extractRequestMode(req: IncomingMessage, fallbackMode?: McpToolMode): McpToolMode {
  const headerMode = typeof req.headers['x-anyagent-tool-mode'] === 'string'
    ? req.headers['x-anyagent-tool-mode']
    : undefined;
  let queryMode: string | null = null;
  if (req.url && req.url.includes('?')) {
    try {
      queryMode = new URL(req.url, 'http://localhost').searchParams.get('mode');
    } catch { /* ignore */ }
  }
  return resolveConfiguredToolMode(queryMode ?? headerMode ?? fallbackMode ?? undefined);
}

export function createMcpServer(
  mcpPort: number,
  adminToken?: string,
  opts?: { tlsCertFile?: string; tlsKeyFile?: string; defaultMode?: McpToolMode; defaultWaitMs?: number },
): Server {
  const MAX_BODY_SIZE = 1_048_576;
  running = true;
  let actualPort = mcpPort;
  const tlsCertFile = opts?.tlsCertFile ?? process.env.TLS_CERT_FILE;
  const tlsKeyFile = opts?.tlsKeyFile ?? process.env.TLS_KEY_FILE;
  const useTls = Boolean(tlsCertFile && tlsKeyFile);

  const mcpHandler = createMcpHandler(
    (ctx) => buildMcpServer(
      scopeFromAuth(ctx.authInfo),
      modeFromAuth(ctx.authInfo),
      opts?.defaultWaitMs,
      streamRequestedFromAuth(ctx.authInfo),
    ),
    { legacy: 'stateless', maxRequestBodySize: MAX_BODY_SIZE, onerror: (e) => console.error('[mcp]', e.message) },
  );
  const nodeHandler = toNodeHandler(mcpHandler, { maxRequestBodySize: MAX_BODY_SIZE });

  const requestHandler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const secHeaders = withTlsHeaders(API_SECURITY_HEADERS, useTls);
    for (const [hk, hv] of Object.entries(secHeaders)) {
      res.setHeader(hk, hv);
    }

    if (!isOriginAllowed(req.headers.origin, req.headers.host)) {
      res.writeHead(403, { ...secHeaders, 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Origin not allowed' }));
      return;
    }

    const url = req.url ?? '/';
    const path = url.split('?')[0];
    const method = req.method ?? 'GET';
    const baseUrl = resolvePublicBaseUrl(req, actualPort, useTls);

    // ---- Unauthenticated health / readiness / metrics / discovery / OAuth ----
    if (method === 'GET' && path === '/health') {
      const workers = getWorkerList();
      const onlineCount = workers.filter(w => w.online).length;
      setWorkersOnline(onlineCount);
      const info = getBuildInfo();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        version: info.version,
        node: info.node,
        uptime_s: uptimeSeconds(),
        workers: { total: workers.length, online: onlineCount },
      }));
      return;
    }

    if (method === 'GET' && path === '/ready') {
      const workers = getWorkerList();
      const onlineCount = workers.filter(w => w.online).length;
      const allowEmpty = process.env.READY_ALLOW_EMPTY === '1';
      const ready = onlineCount > 0 || allowEmpty;
      res.writeHead(ready ? 200 : 503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ready, workers_online: onlineCount }));
      return;
    }

    // SEP-2127 MCP Server Cards, AI Catalog & ChatGPT-compatible OpenAPI 3.1 schema
    if (method === 'GET' && (path === MCP_SERVER_CARD_WELL_KNOWN_PATH || path === MCP_SERVER_CARD_PATH)) {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' });
      res.end(JSON.stringify(buildMcpServerCard(baseUrl)));
      return;
    }
    if (method === 'GET' && path === '/openapi.json') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' });
      res.end(JSON.stringify({
        openapi: '3.1.0',
        info: {
          title: 'AnyAgent Multi-Model Sovereign Bridge API',
          version: getBuildInfo().version,
          description: 'Connect ChatGPT, Claude, or any HTTP client to your local multi-machine AI fleet, Multi-Model Council, Pipelines, Failover Chains, and Shared Memory Vault.',
        },
        servers: [{ url: baseUrl }],
        components: {
          securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } },
        },
        security: [{ bearerAuth: [] }],
        paths: {
          '/api/v1/agents': {
            get: {
              operationId: 'listAnyAgentFleet',
              summary: 'List online agents across all paired machines',
              responses: { '200': { description: 'Agent list' } },
            },
          },
          '/api/v1/orchestrate': {
            post: {
              operationId: 'orchestrateMultiModel',
              summary: 'Run Multi-Model Council (+ Judge), Cross-Model Pipeline, or Automatic Failover Chain',
              requestBody: {
                required: true,
                content: { 'application/json': { schema: JSON_SCHEMA_ORCHESTRATE } },
              },
              responses: { '200': { description: 'Orchestration result' } },
            },
          },
          '/api/v1/memory': {
            post: {
              operationId: 'useSharedMemoryVault',
              summary: 'Save, search, list, or delete local project memory shared across Claude, ChatGPT, Cursor, and Ollama',
              requestBody: {
                required: true,
                content: { 'application/json': { schema: JSON_SCHEMA_MEMORY } },
              },
              responses: { '200': { description: 'Memory vault result' } },
            },
          },
        },
      }));
      return;
    }
    if (method === 'GET' && path === AI_CATALOG_PATH) {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' });
      res.end(JSON.stringify(buildAiCatalog(baseUrl)));
      return;
    }

    // Hub Ed25519 JWKS for A2A Agent Card & webhook JWS verification
    if (method === 'GET' && path === JWKS_PATH) {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' });
      res.end(JSON.stringify(getHubJwks()));
      return;
    }

    // A2A v1.0+ Ed25519 JWS-signed Agent Card (opt-in)
    if (a2aEnabled() && method === 'GET' && path === AGENT_CARD_PATH) {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' });
      res.end(JSON.stringify(buildAgentCard(baseUrl)));
      return;
    }

    // Self-hosted OAuth 2.1 + PKCE metadata & endpoints
    if (await handleOAuthRequest(req, res, baseUrl, adminToken)) {
      return;
    }

    if (method === 'GET' && path === '/metrics') {
      if (!metricsEnabled()) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('metrics disabled (set ENABLE_METRICS=1)\n');
        return;
      }
      const workers = getWorkerList();
      setWorkersOnline(workers.filter(w => w.online).length);
      res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4' });
      res.end(renderMetrics());
      return;
    }

    // ---- Authenticated MCP & A2A endpoints (Bearer: admin, scoped, or OAuth 2.1) ----
    const clientIp = extractClientIp(req);
    const authRl = mcpAuthFailLimiter.isBlocked(clientIp);
    if (authRl.blocked) {
      res.writeHead(429, {
        ...secHeaders,
        'Content-Type': 'application/json',
        'Retry-After': String(authRl.retryAfterSec),
      });
      res.end(JSON.stringify({ error: 'Too many failed authentication attempts', retryAfterSec: authRl.retryAfterSec }));
      return;
    }

    const scope = resolveBearer(req.headers.authorization, adminToken);
    if (!scope) {
      // Only penalize invalid non-empty Authorization headers (unauthenticated discovery probes without Authorization don't lock out the IP)
      if (req.headers.authorization) {
        mcpAuthFailLimiter.record(clientIp);
      }
      const headers: Record<string, string> = { ...secHeaders, 'Content-Type': 'application/json' };
      if (oauthEnabled()) {
        headers['WWW-Authenticate'] = `Bearer resource_metadata="${baseUrl}${OAUTH_PROTECTED_RESOURCE_PATH}"`;
      }
      res.writeHead(401, headers);
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }

    let body: string | undefined;
    if (req.method === 'POST') {
      body = await new Promise<string>((resolve, reject) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let overflow = false;
        req.on('data', (chunk: Buffer) => {
          if (overflow) return;
          size += chunk.length;
          if (size > MAX_BODY_SIZE) {
            overflow = true;
            reject(new Error('Body too large'));
            req.resume();
            return;
          }
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        req.on('end', () => { if (!overflow) resolve(Buffer.concat(chunks).toString('utf-8')); });
        req.on('error', reject);
      }).catch(() => undefined);
      if (body === undefined) {
        if (!res.headersSent && !res.destroyed) {
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Request body too large' }));
        }
        return;
      }
    }

    let parsed: unknown;
    if (body) {
      try { parsed = JSON.parse(body); } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid JSON' }));
        return;
      }
    }

    // ---- OpenAPI / ChatGPT Actions Direct REST Bridge (Bearer-scoped) ----
    if (method === 'GET' && path === '/api/v1/agents') {
      const agents = getAgentList().filter(a => scopeAllows(scope, a.name, a.nodeAlias, a.nodeId));
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ agents }));
      return;
    }

    if (method === 'POST' && path === '/api/v1/orchestrate') {
      if (scope.readonly) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Read-only token cannot run orchestration' }));
        return;
      }
      const p = (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>;
      const rawMode = String(p.mode ?? 'council');
      const mode = rawMode === 'failover' ? 'fallback' : rawMode;
      const prompt = String(p.prompt ?? '').trim();
      if (!prompt) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'prompt is required' }));
        return;
      }
      const allowAgent = (a: AgentRow): boolean => {
        const n = getNodeById(a.node_id);
        const alias = n ? nodeDisplayAlias(n) : a.node_id.slice(0, 8);
        return scopeAllows(scope, a.name, alias, a.node_id);
      };
      const meta = {
        source: 'mcp' as const,
        tokenLabel: scope.token,
        principalId: `token:${scope.token}`,
        project: typeof p.project === 'string' ? p.project : undefined,
        privacyMode: typeof p.privacy === 'string' ? (p.privacy as PrivacyShieldMode) : undefined,
        allowAgent,
      };
      const cwd = typeof p.cwd === 'string' && p.cwd.trim() ? p.cwd.trim() : undefined;
      const worktree = p.worktree === true;
      const verifyCmd = Array.isArray(p.verify_cmd)
        ? p.verify_cmd.map(String)
        : Array.isArray(p.verifyCmd)
          ? p.verifyCmd.map(String)
          : typeof p.verifyCmd === 'string'
            ? p.verifyCmd
            : undefined;
      const basePatch = typeof p.base_patch === 'string'
        ? p.base_patch
        : typeof p.basePatch === 'string'
          ? p.basePatch
          : undefined;
      const timeoutMs = typeof p.timeout_ms === 'number'
        ? p.timeout_ms
        : typeof p.timeoutMs === 'number'
          ? p.timeoutMs
          : undefined;
      const out = mode === 'pipeline'
        ? await runPipeline({
            input: prompt,
            steps: Array.isArray(p.steps) ? (p.steps as PipelineStepSpec[]) : [],
            timeoutMs,
            cwd,
            worktree,
            verifyCmd,
            basePatch,
            meta,
          })
        : mode === 'fallback'
          ? await runFallbackChain({
              prompt,
              agents: Array.isArray(p.agents) ? p.agents.map(String) : undefined,
              timeoutMs,
              cwd,
              worktree,
              verifyCmd,
              basePatch,
              meta,
            })
          : await runCouncil({
              prompt,
              agents: Array.isArray(p.agents) ? p.agents.map(String) : undefined,
              judge: typeof p.judge === 'string' ? p.judge : undefined,
              timeoutMs,
              cwd,
              worktree,
              verifyCmd,
              basePatch,
              meta,
            });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(out));
      return;
    }

    if (method === 'POST' && path === '/api/v1/memory') {
      if (!scope.allowContext) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Token does not allow context/memory access' }));
        return;
      }
      const p = (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>;
      const action = String(p.action ?? 'list');
      if ((action === 'save' || action === 'delete') && scope.readonly) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Read-only token cannot modify memory' }));
        return;
      }
      try {
        let out: unknown;
        if (action === 'save') {
          out = { item: saveMemory({ project: typeof p.project === 'string' ? p.project : undefined, key: String(p.key ?? ''), value: String(p.value ?? ''), tags: Array.isArray(p.tags) ? p.tags.map(String) : undefined, source: `api:${scope.token}` }) };
        } else if (action === 'delete') {
          out = { deleted: removeMemory(typeof p.project === 'string' ? p.project : undefined, String(p.key ?? '')) };
        } else if (action === 'search') {
          out = { items: searchMemories(String(p.query ?? ''), { project: typeof p.project === 'string' ? p.project : undefined, limit: 20 }) };
        } else {
          out = { items: listMemories(typeof p.project === 'string' ? p.project : undefined, 50) };
        }
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(out));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
      }
      return;
    }

    // ---- A2A v1.0+ JSON-RPC + SSE Streaming ----
    if (a2aEnabled() && path === A2A_RPC_PATH) {
      if (method !== 'POST') {
        res.writeHead(405, { Allow: 'POST', 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Method not allowed' }));
        return;
      }
      if (isA2aStreamingRequest(parsed)) {
        await handleA2aStreamRpc(scope, parsed, req, res);
        return;
      }
      const reply = await handleA2aRpc(scope, parsed);
      res.writeHead(200, { 'Content-Type': 'application/json', 'A2A-Version': A2A_PROTOCOL_VERSION });
      res.end(JSON.stringify(reply));
      return;
    }

    const reqMode = extractRequestMode(req, opts?.defaultMode);

    // ---- Fast-path cached `tools/list` & native MCP Tasks (`tasks/*`) ----
    if (method === 'POST' && parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const rpc = parsed as { jsonrpc?: unknown; id?: string | number | null; method?: unknown; params?: Record<string, unknown> };
      const protoVer = typeof req.headers['mcp-protocol-version'] === 'string' ? req.headers['mcp-protocol-version'] : undefined;

      if (rpc.jsonrpc === '2.0' && rpc.method === 'tools/list') {
        const entry = getCachedToolsEntry(scope, reqMode);
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (protoVer) headers['MCP-Protocol-Version'] = protoVer;
        const prefix = Buffer.from(`{"jsonrpc":"2.0","id":${JSON.stringify(rpc.id ?? null)}`, 'utf-8');
        const suffix = protoVer && protoVer >= '2026-07-28' ? entry.modernSuffix : entry.legacySuffix;
        headers['Content-Length'] = String(prefix.length + suffix.length);
        res.writeHead(200, headers);
        res.write(prefix);
        res.end(suffix);
        return;
      }

      if (rpc.jsonrpc === '2.0' && typeof rpc.method === 'string' && NATIVE_TASK_METHODS.has(rpc.method)) {
        const reply = await handleNativeMcpTaskRpc(scope, { id: rpc.id, method: rpc.method, params: rpc.params });
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (protoVer) headers['MCP-Protocol-Version'] = protoVer;
        res.writeHead(200, headers);
        res.end(JSON.stringify(reply));
        return;
      }
    }

    const accept = (req.headers.accept ?? '').toLowerCase();
    const streamRequested =
      (accept.includes('text/event-stream') && !accept.includes('application/json')) ||
      req.headers['x-anyagent-stream'] === '1';

    const auth: AuthInfo = {
      token: '', // never forwarded; the scope below is what the factory needs
      clientId: scope.token,
      scopes: scope.readonly ? ['read'] : ['read', 'run'],
      extra: { anyagentScope: scope, anyagentMode: reqMode, anyagentStream: streamRequested },
    };
    (req as IncomingMessage & { auth?: AuthInfo }).auth = auth;

    try {
      await nodeHandler(req, res, parsed);
    } catch (err) {
      console.error('[mcp] Request error:', err);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Internal server error' }));
      }
    }
  };

  const server: Server = useTls
    ? (createHttpsServer({
        cert: readFileSync(tlsCertFile!),
        key: readFileSync(tlsKeyFile!),
      }, requestHandler) as unknown as Server)
    : createServer(requestHandler);

  const mcpHost = process.env.MCP_HOST || '127.0.0.1';
  server.listen(mcpPort, mcpHost, () => {
    const addr = server.address();
    if (addr && typeof addr === 'object') actualPort = addr.port;
    const proto = useTls ? 'https' : 'http';
    console.log(`[mcp] Server listening on ${proto}://${mcpHost}:${actualPort}/mcp (mode=${resolveConfiguredToolMode()})`);
    if (a2aEnabled()) {
      console.log(`[a2a] Enabled at ${proto}://${mcpHost}:${actualPort}${A2A_RPC_PATH} (signed card: ${AGENT_CARD_PATH})`);
    }
  });

  server.on('close', () => { running = false; });

  return server;
}
