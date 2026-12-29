/**
 * Unified Audit Trail (AR-4). Every MCP tool call, Admin Socket action, and
 * Operator Console task launch / mutation is recorded to logs/audit.log
 * (JSON lines, rotated) and to an in-memory ring buffer for CLI, Admin API,
 * and Console Searchable Audit Explorer.
 *
 * Privacy-first: intent text is NOT stored by default — only a SHA-256 prefix,
 * enough to correlate repeated calls without persisting raw prompt contents.
 * Set AUDIT_LOG_INTENT=1 to opt in to storing scrubbed intent text.
 */

import { createHash } from 'crypto';
import { join } from 'path';
import { logsDir } from './paths.js';
import { createJsonlWriter } from './jsonl.js';
import { incMcpCall } from './metrics.js';

export type AuditOutcome = 'ok' | 'error' | 'exception' | 'denied';

export interface AuditRecord {
  t: string;
  type: 'mcp.call' | 'admin.action' | 'console.action' | string;
  tool: string;
  /** Label of the token or principal that made the call ("admin" = MCP_TOKEN). */
  token: string;
  outcome: AuditOutcome;
  duration_ms: number;
  surface?: string;
  task_id?: string;
  agent?: string;
  node?: string;
  status?: string;
  intent_sha256?: string;
  intent?: string;
  detail?: string;
}

export type McpCallRecord = AuditRecord;

export interface AuditEntryInput {
  type?: string;
  /** Action, route, or tool identifier (accepts `tool`, `action`, or `event`). */
  tool?: string;
  action?: string;
  event?: string;
  /** Actor, token label, or principal ID (accepts `token`, `principal`, or `actor`). */
  token?: string;
  principal?: string;
  actor?: string;
  surface?: string;
  outcome?: AuditOutcome;
  durationMs?: number;
  duration_ms?: number;
  taskId?: string;
  task_id?: string;
  agent?: string;
  node?: string;
  status?: string;
  intent?: string;
  detail?: string;
  target?: string;
}

const writer = createJsonlWriter(join(logsDir(), 'audit.log'), 10 * 1024 * 1024, 5);
const recent: AuditRecord[] = [];
const MAX_RECENT = 250;

export function auditLogPath(): string {
  return writer.path;
}

export function recentAudit(limit = 20): AuditRecord[] {
  return recent.slice(-limit);
}

export function intentDigest(intent: string): string {
  return createHash('sha256').update(intent).digest('hex').slice(0, 16);
}

function appendAuditRecord(rec: AuditRecord): AuditRecord {
  writer.append(rec);
  recent.push(rec);
  if (recent.length > MAX_RECENT) recent.shift();
  return rec;
}

/**
 * Record an administrative action, Console operation, or task launch into the
 * unified audit trail. Accepts either a structured object or `(action, extra)`.
 */
export function recordAudit(
  inputOrAction: AuditEntryInput | string,
  extra?: Omit<AuditEntryInput, 'action'>,
): AuditRecord {
  const input: AuditEntryInput = typeof inputOrAction === 'string'
    ? { action: inputOrAction, ...(extra ?? {}) }
    : inputOrAction;

  const surface = input.surface?.trim() || undefined;
  const tool = (input.tool ?? input.action ?? input.event ?? 'admin.action').trim() || 'admin.action';
  const token = (input.token ?? input.principal ?? input.actor ?? surface ?? 'admin').trim() || 'admin';
  const outcome: AuditOutcome = input.outcome ?? 'ok';
  const durationMs = typeof input.durationMs === 'number'
    ? input.durationMs
    : (typeof input.duration_ms === 'number' ? input.duration_ms : 0);

  const rec: AuditRecord = {
    t: new Date().toISOString(),
    type: input.type ?? (surface === 'console' ? 'console.action' : 'admin.action'),
    tool,
    token,
    outcome,
    duration_ms: Math.max(0, Math.round(durationMs)),
  };
  if (surface) rec.surface = surface;
  const taskId = input.taskId ?? input.task_id;
  if (taskId) rec.task_id = taskId;
  if (input.agent) rec.agent = input.agent;
  else if (input.target) rec.agent = input.target;
  if (input.node) rec.node = input.node;
  if (input.status) rec.status = input.status;
  if (typeof input.intent === 'string' && input.intent) {
    rec.intent_sha256 = intentDigest(input.intent);
    if (process.env.AUDIT_LOG_INTENT === '1') rec.intent = input.intent;
  }
  if (input.detail) rec.detail = input.detail;

  return appendAuditRecord(rec);
}

interface CallInput {
  tool: string;
  token: string;
  args: unknown;
  result?: { isError?: boolean; structuredContent?: Record<string, unknown> };
  threw?: boolean;
  denied?: string;
  durationMs: number;
}

export function recordMcpCall(input: CallInput): McpCallRecord {
  const args = (input.args && typeof input.args === 'object' ? input.args : {}) as Record<string, unknown>;
  const sc = input.result?.structuredContent ?? {};
  const outcome: AuditOutcome = input.denied ? 'denied' : input.threw ? 'exception' : input.result?.isError ? 'error' : 'ok';
  const rec: AuditRecord = {
    t: new Date().toISOString(),
    type: 'mcp.call',
    tool: input.tool,
    token: input.token,
    outcome,
    duration_ms: input.durationMs,
  };
  const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
  const taskId = str(sc.taskId) ?? str(args.task_id);
  if (taskId) rec.task_id = taskId;
  if (str(sc.agent)) rec.agent = sc.agent as string;
  if (str(sc.node)) rec.node = sc.node as string;
  if (str(sc.status)) rec.status = sc.status as string;
  if (typeof args.intent === 'string') {
    rec.intent_sha256 = intentDigest(args.intent);
    if (process.env.AUDIT_LOG_INTENT === '1') rec.intent = args.intent;
  }
  if (input.denied) rec.detail = input.denied;

  appendAuditRecord(rec);
  incMcpCall(input.tool, outcome);
  return rec;
}
