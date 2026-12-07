/**
 * Scoped MCP tokens (AR-5).
 *
 * MCP_TOKEN remains the full-access "admin" token. Additional named tokens
 * can be limited to specific agents and/or made read-only, so e.g. Cursor on
 * a laptop can call `claude@laptop` but not the shell agent on the GPU box.
 *
 * Allowlist entries:
 *   "*"              every agent
 *   "claude"         agent "claude" on any machine (enables the short-form tool)
 *   "claude@laptop"  only that machine's "claude" (explicit tool only)
 *
 * Tokens are 256-bit random values; only their SHA-256 is stored, and the
 * plaintext is shown once at creation.
 */

import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import {
  insertMcpToken, getMcpTokenByHash, getMcpTokenByLabel, listMcpTokens, deleteMcpToken, touchMcpToken,
  getNodeById, getNodeByAlias, nodeDisplayAlias,
  type McpTokenRow,
} from './db.js';
import { resolveOAuthAccessToken } from './oauth.js';
import type { TaskRow } from './types.js';

export interface TokenScope {
  /** Label for the audit trail; "admin" is MCP_TOKEN. */
  token: string;
  agents: '*' | string[];
  readonly: boolean;
  /** Whether the token may read operator context.md via anyagent_context (SEC-08). */
  allowContext?: boolean;
  /** Immutable alias -> node_id bindings captured at token mint time (SEC-06). */
  nodeBindings?: Record<string, string>;
}

export const ADMIN_SCOPE: TokenScope = { token: 'admin', agents: '*', readonly: false, allowContext: true };

const LABEL_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;
const ENTRY_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}(@[a-z0-9][a-z0-9_-]{0,63})?$/;

function sha256(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

function safeTokenEqual(presented: string, expected: string): boolean {
  const a = createHash('sha256').update(presented).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

function rowScope(row: McpTokenRow): TokenScope {
  let agents: TokenScope['agents'] = '*';
  if (row.agents !== '*') {
    try { agents = JSON.parse(row.agents) as string[]; } catch { agents = []; }
  }
  let nodeBindings: Record<string, string> | undefined;
  if (row.node_bindings && row.node_bindings !== '{}') {
    try {
      const parsed = JSON.parse(row.node_bindings) as Record<string, string>;
      if (parsed && typeof parsed === 'object' && Object.keys(parsed).length > 0) nodeBindings = parsed;
    } catch { /* ignore */ }
  }
  const scope: TokenScope = {
    token: row.label,
    agents,
    readonly: row.readonly === 1,
    allowContext: row.allow_context === 1,
  };
  if (nodeBindings) scope.nodeBindings = nodeBindings;
  return scope;
}

export class TokenError extends Error {}

export function createToken(
  label: string,
  opts: { agents?: string[]; readonly?: boolean; allowContext?: boolean } = {},
): { token: string; scope: TokenScope } {
  if (!LABEL_RE.test(label)) throw new TokenError('Label must be 1-32 chars: letters, digits, _ or -, starting alphanumeric.');
  if (label.toLowerCase() === 'admin') throw new TokenError('"admin" is reserved for MCP_TOKEN.');
  if (getMcpTokenByLabel(label)) throw new TokenError(`A token labelled "${label}" already exists.`);
  const agents = opts.agents && opts.agents.length > 0 && !opts.agents.includes('*') ? opts.agents : '*';
  const nodeBindings: Record<string, string> = {};
  if (agents !== '*') {
    for (const e of agents) {
      if (!ENTRY_RE.test(e)) throw new TokenError(`Invalid agent entry "${e}" (use name or name@alias).`);
      const atIdx = e.lastIndexOf('@');
      if (atIdx >= 0) {
        const alias = e.slice(atIdx + 1);
        const node = getNodeByAlias(alias);
        if (node) nodeBindings[alias] = node.node_id;
      }
    }
  }
  const allowContext = opts.allowContext === true;
  const token = `aat_${randomBytes(32).toString('base64url')}`;
  insertMcpToken(label, sha256(token), agents === '*' ? '*' : JSON.stringify(agents), opts.readonly === true, {
    allowContext,
    nodeBindings,
  });
  const scope: TokenScope = { token: label, agents, readonly: opts.readonly === true, allowContext };
  if (Object.keys(nodeBindings).length > 0) scope.nodeBindings = nodeBindings;
  return { token, scope };
}

export function listTokens(): Array<TokenScope & { createdAt: string; lastUsedAt: string | null }> {
  return listMcpTokens().map(r => ({
    ...rowScope(r),
    createdAt: r.created_at,
    lastUsedAt: pendingTokenTouches.get(r.id) ?? r.last_used_at,
  }));
}

export function revokeToken(label: string): boolean {
  return deleteMcpToken(label);
}

export function hasScopedTokens(): boolean {
  return listMcpTokens().length > 0;
}

// Debounce mcp_tokens.last_used_at updates (60s RAM flush) so read-only MCP
// traffic doesn't issue a synchronous SQLite write on every HTTP request (P1.1).
const pendingTokenTouches = new Map<number, string>();
let touchFlushTimer: ReturnType<typeof setTimeout> | null = null;

export function flushTokenTouches(): void {
  if (touchFlushTimer) {
    clearTimeout(touchFlushTimer);
    touchFlushTimer = null;
  }
  if (pendingTokenTouches.size === 0) return;
  for (const [id] of [...pendingTokenTouches]) {
    pendingTokenTouches.delete(id);
    try { touchMcpToken(id); } catch { /* token may have been revoked */ }
  }
}

function scheduleTokenTouch(id: number): void {
  pendingTokenTouches.set(id, new Date().toISOString().replace('T', ' ').slice(0, 19));
  if (!touchFlushTimer) {
    touchFlushTimer = setTimeout(flushTokenTouches, 60_000);
    touchFlushTimer.unref?.();
  }
}

/**
 * Resolve an `Authorization` header to a scope, or null if it is not a valid
 * token. The admin token is compared via SHA-256 + timingSafeEqual so its
 * length is never leaked; scoped tokens are looked up by hash.
 */
export function resolveBearer(header: string | undefined, adminToken?: string): TokenScope | null {
  if (!header || !header.startsWith('Bearer ')) return null;
  const presented = header.slice('Bearer '.length).trim();
  if (!presented) return null;
  if (adminToken && safeTokenEqual(presented, adminToken)) return ADMIN_SCOPE;
  const row = getMcpTokenByHash(sha256(presented));
  if (row) {
    scheduleTokenTouch(row.id);
    return rowScope(row);
  }
  return resolveOAuthAccessToken(presented);
}

/** May this scope call agent `name` on node `alias` (verified against bound `nodeId` if pinned)? */
export function scopeAllows(scope: TokenScope, name: string, alias: string, nodeId?: string): boolean {
  if (scope.agents === '*') return true;
  if (scope.agents.includes(name)) return true;
  if (!scope.agents.includes(`${name}@${alias}`)) return false;
  const boundNodeId = scope.nodeBindings?.[alias];
  if (boundNodeId && nodeId && boundNodeId !== nodeId) return false;
  return true;
}

/** May this scope use the short-form tool, where the hub picks the machine? */
export function scopeAllowsAnyNode(scope: TokenScope, name: string): boolean {
  return scope.agents === '*' || scope.agents.includes(name);
}

/**
 * Why a scoped token may not see or act on this task (for the audit log), or
 * undefined if it may. Callers answer "not found" rather than confirm the
 * task exists.
 */
export function taskOutOfScope(scope: TokenScope, task: Pick<TaskRow, 'agent_name' | 'node_id'>): string | undefined {
  if (scope.agents === '*') return undefined;
  const node = task.node_id ? getNodeById(task.node_id) : undefined;
  const alias = node ? nodeDisplayAlias(node) : '';
  if (task.agent_name && scopeAllows(scope, task.agent_name, alias, task.node_id ?? undefined)) return undefined;
  return `out of scope: ${task.agent_name ?? 'unrouted'}@${alias}`;
}
