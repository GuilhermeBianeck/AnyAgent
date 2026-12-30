// Uses Node's built-in node:sqlite (stable since Node 22.5). No native module,
// no node-gyp, no Python/compiler prereqs — the #1 source of install failures
// for AnyAgent users was better-sqlite3's native build.
//
// Runtime API (prepare/run/get/all/exec) is a drop-in match. The one thing that
// differs is TypeScript: node:sqlite's `.all()` returns Record<string, SQLOutputValue>[]
// rather than `unknown[]`, and `.run().changes` is `number | bigint`. The `prep()`
// helper below re-narrows both to the shapes our call sites were already using.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync, existsSync } from 'fs';
import { join } from 'path';
import { createHash } from 'crypto';
import type {
  NodeRow, PairCodeRow, AgentRow, SessionRow, DefaultAgentRow, TaskRow, TaskStatus, TaskSource, RoutingMethod,
  AgentDriver, SandboxLevel, ApprovalPolicyRow, PolicyAction,
} from './types.js';
import { TERMINAL_TASK_STATUSES } from './types.js';
import { incTask } from './metrics.js';
import { emit as emitEvent } from './events.js';
import { eventBus } from './event-bus.js';
import { dataDir as resolveDataDir } from './paths.js';
import { scrubIntentForStorage } from './privacy-shield.js';

const resolvedDataDir = resolveDataDir();
mkdirSync(resolvedDataDir, { recursive: true, mode: 0o700 });

const dbPath = join(resolvedDataDir, 'anyagent.db');
const rawDb = new DatabaseSync(dbPath);
// Harden SQLite mode explicitly (SEC-02, SEC-16, RT-11):
// - foreign_keys: enforce node ownership at DB level
// - WAL + busy_timeout: avoid SQLITE_BUSY across hub + CLI tools / backups
// - secure_delete: overwrite deleted task intents/secrets on disk
rawDb.exec(`
  PRAGMA foreign_keys = ON;
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  PRAGMA secure_delete = ON;
`);
try { if (existsSync(dbPath)) chmodSync(dbPath, 0o600); } catch { /* best effort */ }

// Thin adapter — isomorphic to the API every call site in this file already uses.
// Centralizing the `as unknown` casts + BigInt→number narrowing here keeps the
// rest of the file readable.
interface PreparedStmt {
  run(...args: unknown[]): { changes: number; lastInsertRowid: number };
  get<T>(...args: unknown[]): T | undefined;
  all<T>(...args: unknown[]): T[];
}
const db = {
  exec(sql: string): void { rawDb.exec(sql); },
  prepare(sql: string): PreparedStmt {
    const stmt = rawDb.prepare(sql);
    return {
      run(...args: unknown[]) {
        // node:sqlite accepts null|number|bigint|string|Uint8Array for binds; all
        // our call sites pass those, so the cast is sound.
        const r = stmt.run(...(args as (null | number | bigint | string | Uint8Array)[]));
        return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
      },
      get<T>(...args: unknown[]): T | undefined {
        const row = stmt.get(...(args as (null | number | bigint | string | Uint8Array)[]));
        return (row ?? undefined) as T | undefined;
      },
      all<T>(...args: unknown[]): T[] {
        return stmt.all(...(args as (null | number | bigint | string | Uint8Array)[])) as unknown as T[];
      },
    };
  },
};

db.exec(`
  CREATE TABLE IF NOT EXISTS nodes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    node_id TEXT UNIQUE NOT NULL,
    public_key TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    approved INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS pair_codes (
    code TEXT PRIMARY KEY,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL,
    ws_id TEXT NOT NULL
  );

  -- Agent names are unique per node, not globally (idx_agents_name_node below),
  -- so the same agent (e.g. "claude") can run on several machines.
  CREATE TABLE IF NOT EXISTS agents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    node_id TEXT NOT NULL,
    binary TEXT NOT NULL,
    args_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (node_id) REFERENCES nodes(node_id)
  );
`);

// Idempotent migrations
try { db.exec(`ALTER TABLE nodes ADD COLUMN description TEXT NOT NULL DEFAULT ''`); } catch { /* already exists */ }
try { db.exec(`ALTER TABLE nodes ADD COLUMN alias TEXT NOT NULL DEFAULT ''`); } catch { /* already exists */ }
try { db.exec(`ALTER TABLE agents ADD COLUMN description TEXT NOT NULL DEFAULT ''`); } catch { /* already exists */ }
try { db.exec(`ALTER TABLE agents ADD COLUMN capabilities TEXT NOT NULL DEFAULT '[]'`); } catch { /* already exists */ }
try { db.exec(`ALTER TABLE agents ADD COLUMN context_aware INTEGER NOT NULL DEFAULT 1`); } catch { /* already exists */ }
try { db.exec(`ALTER TABLE agents ADD COLUMN trusted INTEGER NOT NULL DEFAULT 0`); } catch { /* already exists */ }
// NOTE: `tasks` migrations live below its CREATE TABLE. Running them here would
// fail silently on a fresh install (no table yet) and leave columns missing.

// Agent names must be unique per (name, node_id), not globally. Databases
// created before this fix have a column-level `name TEXT UNIQUE`. SQLite cannot
// drop the index behind a UNIQUE constraint ("index associated with UNIQUE or
// PRIMARY KEY constraint cannot be dropped"), so the only way out is the
// standard table rebuild. Runs once; later starts see no such index and skip.
function agentsHasGlobalNameUnique(): boolean {
  const indexes = db.prepare(`PRAGMA index_list(agents)`).all<{ name: string; unique: number; origin: string }>();
  for (const idx of indexes) {
    if (idx.unique !== 1 || idx.origin !== 'u') continue;
    const cols = db.prepare(`PRAGMA index_info("${idx.name.replace(/"/g, '""')}")`).all<{ name: string }>();
    if (cols.length === 1 && cols[0].name === 'name') return true;
  }
  return false;
}
if (agentsHasGlobalNameUnique()) {
  const cols = 'id, name, node_id, binary, args_json, created_at, description, capabilities, context_aware, trusted';
  db.exec(`
    BEGIN;
    CREATE TABLE agents_rebuild (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      node_id TEXT NOT NULL,
      binary TEXT NOT NULL,
      args_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      description TEXT NOT NULL DEFAULT '',
      capabilities TEXT NOT NULL DEFAULT '[]',
      context_aware INTEGER NOT NULL DEFAULT 1,
      trusted INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (node_id) REFERENCES nodes(node_id)
    );
    INSERT INTO agents_rebuild (${cols}) SELECT ${cols} FROM agents;
    DROP TABLE agents;
    ALTER TABLE agents_rebuild RENAME TO agents;
    COMMIT;
  `);
  console.log('[db] Migrated agents table: names are now unique per node instead of globally');
}
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_agents_name_node ON agents(name, node_id)`);
// Definition pinning (AR-3). Legacy rows get '' for both hashes, which counts
// as approved; the next declare pins them (trust on first use).
try { db.exec(`ALTER TABLE agents ADD COLUMN definition_hash TEXT NOT NULL DEFAULT ''`); } catch { /* already exists */ }
try { db.exec(`ALTER TABLE agents ADD COLUMN approved_hash TEXT NOT NULL DEFAULT ''`); } catch { /* already exists */ }
try { db.exec(`ALTER TABLE agents ADD COLUMN approved_json TEXT NOT NULL DEFAULT ''`); } catch { /* already exists */ }
// Phase 1 multi-driver, concurrency, resourceLock & sandbox columns
try { db.exec(`ALTER TABLE agents ADD COLUMN driver TEXT NOT NULL DEFAULT 'exec'`); } catch { /* already exists */ }
try { db.exec(`ALTER TABLE agents ADD COLUMN concurrency INTEGER NOT NULL DEFAULT 1`); } catch { /* already exists */ }
try { db.exec(`ALTER TABLE agents ADD COLUMN resource_lock TEXT NOT NULL DEFAULT ''`); } catch { /* already exists */ }
try { db.exec(`ALTER TABLE agents ADD COLUMN sandbox TEXT NOT NULL DEFAULT 'standard'`); } catch { /* already exists */ }
try { db.exec(`ALTER TABLE agents ADD COLUMN input_schema_json TEXT NOT NULL DEFAULT ''`); } catch { /* already exists */ }
try { db.exec(`ALTER TABLE nodes ADD COLUMN max_concurrency INTEGER NOT NULL DEFAULT 1`); } catch { /* already exists */ }
try { db.exec(`ALTER TABLE nodes ADD COLUMN platform TEXT NOT NULL DEFAULT ''`); } catch { /* already exists */ }
try { db.exec(`ALTER TABLE nodes ADD COLUMN allowed_cwds TEXT NOT NULL DEFAULT '[]'`); } catch { /* already exists */ }
try { db.exec(`ALTER TABLE nodes ADD COLUMN projects_json TEXT NOT NULL DEFAULT '{}'`); } catch { /* already exists */ }
try { db.exec(`ALTER TABLE pair_codes ADD COLUMN auto_approve INTEGER NOT NULL DEFAULT 1`); } catch { /* already exists */ }

// Persistent Hub key-value runtime settings (Privacy Shield mode, Injection Guard mode, Cedar policy source)
db.exec(`
  CREATE TABLE IF NOT EXISTS hub_kv (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Durable definition pins (SEC-01). Survives agent removal from a `declare`
// payload so a compromised worker cannot bypass AR-3 in 2 frames by declaring
// `agents: []` and then re-declaring a poisoned definition.
db.exec(`
  CREATE TABLE IF NOT EXISTS agent_pins (
    node_id TEXT NOT NULL,
    name TEXT NOT NULL,
    approved_hash TEXT NOT NULL,
    approved_json TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (node_id, name),
    FOREIGN KEY (node_id) REFERENCES nodes(node_id) ON DELETE CASCADE
  );
  INSERT OR IGNORE INTO agent_pins (node_id, name, approved_hash, approved_json)
  SELECT a.node_id, a.name, a.approved_hash, a.approved_json
  FROM agents a
  JOIN nodes n ON n.node_id = a.node_id
  WHERE a.approved_hash != '';
`);

// Session and default agent persistence
db.exec(`
  CREATE TABLE IF NOT EXISTS sessions (
    session_id TEXT PRIMARY KEY,
    node_id TEXT NOT NULL,
    chat_id INTEGER NOT NULL,
    agent_name TEXT,
    started_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_activity_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS default_agents (
    chat_id INTEGER PRIMARY KEY,
    agent_name TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS approval_config (
    chat_id INTEGER PRIMARY KEY,
    mode TEXT NOT NULL DEFAULT 'off'
  );

  CREATE TABLE IF NOT EXISTS tasks (
    task_id TEXT PRIMARY KEY,
    source TEXT NOT NULL DEFAULT 'telegram',
    chat_id INTEGER,
    intent TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'submitted',
    routing_method TEXT,
    agent_name TEXT,
    node_id TEXT,
    result_summary TEXT,
    error TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// `tasks` migrations — must run after the CREATE TABLE above.
try { db.exec(`ALTER TABLE tasks ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0`); } catch { /* already exists */ }
try { db.exec(`ALTER TABLE tasks ADD COLUMN token_label TEXT`); } catch { /* already exists */ }
try { db.exec(`ALTER TABLE tasks ADD COLUMN approval_expires_at TEXT`); } catch { /* already exists */ }
// Phase 1 principal/surface/execution correlation columns
try { db.exec(`ALTER TABLE tasks ADD COLUMN principal_id TEXT`); } catch { /* already exists */ }
try { db.exec(`ALTER TABLE tasks ADD COLUMN surface TEXT`); } catch { /* already exists */ }
try { db.exec(`ALTER TABLE tasks ADD COLUMN conversation_session_id TEXT`); } catch { /* already exists */ }
try { db.exec(`ALTER TABLE tasks ADD COLUMN execution_id TEXT`); } catch { /* already exists */ }
try { db.exec(`ALTER TABLE tasks ADD COLUMN slot_index INTEGER`); } catch { /* already exists */ }
try { db.exec(`ALTER TABLE tasks ADD COLUMN worktree_diff TEXT DEFAULT ''`); } catch { /* already exists */ }

// Declarative approval policy rules (Phase 1 — P1.1)
db.exec(`
  CREATE TABLE IF NOT EXISTS approval_policies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    priority INTEGER NOT NULL DEFAULT 100,
    surface TEXT NOT NULL DEFAULT '*',
    agent_pattern TEXT NOT NULL DEFAULT '*',
    principal_pattern TEXT NOT NULL DEFAULT '*',
    action TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Secondary indexes for hot queries (Phase 0 & Phase 1)
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_tasks_node_status ON tasks(node_id, status);
  CREATE INDEX IF NOT EXISTS idx_tasks_chat_created ON tasks(chat_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_tasks_token_status ON tasks(token_label, status, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_tasks_principal_created ON tasks(principal_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_tasks_session_status ON tasks(conversation_session_id, status, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_tasks_execution_id ON tasks(execution_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_node ON sessions(node_id);

  -- Wave 6.3: Stateful session affinity mapping (logical session_id, agent_name) -> (node_id, native worker_session_id)
  CREATE TABLE IF NOT EXISTS agent_sessions (
    session_id TEXT NOT NULL,
    agent_name TEXT NOT NULL,
    node_id TEXT NOT NULL,
    worker_session_id TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (session_id, agent_name)
  );
  CREATE INDEX IF NOT EXISTS idx_agent_sessions_updated ON agent_sessions(session_id, updated_at DESC);
`);

// Phase 2: A2A Push Notification configs & OAuth 2.1 + PKCE tables
db.exec(`
  CREATE TABLE IF NOT EXISTS a2a_push_configs (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    url TEXT NOT NULL,
    token TEXT NOT NULL DEFAULT '',
    owner_token TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_a2a_push_task ON a2a_push_configs(task_id);

  CREATE TABLE IF NOT EXISTS oauth_clients (
    client_id TEXT PRIMARY KEY,
    client_name TEXT NOT NULL DEFAULT '',
    redirect_uris TEXT NOT NULL DEFAULT '[]',
    grant_types TEXT NOT NULL DEFAULT '["authorization_code","refresh_token"]',
    scope TEXT NOT NULL DEFAULT 'mcp:read',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS oauth_codes (
    code_sha256 TEXT PRIMARY KEY,
    client_id TEXT NOT NULL,
    redirect_uri TEXT NOT NULL,
    code_challenge TEXT NOT NULL,
    code_challenge_method TEXT NOT NULL DEFAULT 'S256',
    scope TEXT NOT NULL DEFAULT 'mcp:read',
    agents TEXT NOT NULL DEFAULT '*',
    readonly INTEGER NOT NULL DEFAULT 0,
    allow_context INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT NOT NULL,
    consumed INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS oauth_tokens (
    token_sha256 TEXT PRIMARY KEY,
    token_type TEXT NOT NULL,
    client_id TEXT NOT NULL,
    label TEXT NOT NULL,
    scope TEXT NOT NULL DEFAULT 'mcp:read',
    agents TEXT NOT NULL DEFAULT '*',
    readonly INTEGER NOT NULL DEFAULT 0,
    allow_context INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_oauth_tokens_client ON oauth_tokens(client_id);
`);

// Phase 4: Operator Console sessions, WebAuthn passkeys & Web Push subscriptions
db.exec(`
  CREATE TABLE IF NOT EXISTS console_sessions (
    session_sha256 TEXT PRIMARY KEY,
    principal TEXT NOT NULL,
    auth_method TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    stepped_up_until TEXT,
    revoked INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_seen_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS console_passkeys (
    credential_id TEXT PRIMARY KEY,
    public_key_spki TEXT NOT NULL,
    counter INTEGER NOT NULL DEFAULT 0,
    label TEXT NOT NULL DEFAULT 'Passkey',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS console_push_subscriptions (
    endpoint TEXT PRIMARY KEY,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Phase 5: Opt-in Multi-User RBAC role bindings (admin | operator | viewer)
  CREATE TABLE IF NOT EXISTS rbac_roles (
    principal TEXT PRIMARY KEY,
    role TEXT NOT NULL,
    provider TEXT NOT NULL DEFAULT 'local',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Shared Vendor-Neutral Local Memory Vault (cross-model: Claude, ChatGPT, Cursor, Ollama)
  CREATE TABLE IF NOT EXISTS memory_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project TEXT NOT NULL DEFAULT 'default',
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    tags_json TEXT NOT NULL DEFAULT '[]',
    source TEXT NOT NULL DEFAULT 'console',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(project, key)
  );
  CREATE INDEX IF NOT EXISTS idx_memory_project ON memory_entries(project);

  -- Multi-Model Orchestration History (Council, Pipelines, Failover Chains)
  CREATE TABLE IF NOT EXISTS orchestration_runs (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    input TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'running',
    result_json TEXT NOT NULL DEFAULT '{}',
    duration_ms INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_orch_created ON orchestration_runs(created_at DESC);

  -- Local Scheduled Agent Automations (Cron Jobs)
  CREATE TABLE IF NOT EXISTS scheduled_jobs (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    cron_expr TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'task',
    payload_json TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    last_run_at TEXT,
    last_status TEXT,
    last_output TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Ed25519 Hash-Chained Verifiable Execution Receipts (2026 Moat #1)
  CREATE TABLE IF NOT EXISTS execution_receipts (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    receipt_id TEXT UNIQUE NOT NULL,
    task_id TEXT NOT NULL,
    prev_hash TEXT NOT NULL,
    receipt_hash TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    hub_fingerprint TEXT NOT NULL,
    hub_public_key TEXT NOT NULL,
    hub_signature TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_receipts_task ON execution_receipts(task_id);
`);

// Scoped MCP tokens (AR-5). Only the SHA-256 of a token is stored.
db.exec(`
  CREATE TABLE IF NOT EXISTS mcp_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    label TEXT UNIQUE NOT NULL,
    token_sha256 TEXT UNIQUE NOT NULL,
    agents TEXT NOT NULL DEFAULT '*',
    readonly INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_used_at TEXT
  );
`);
try { db.exec(`ALTER TABLE mcp_tokens ADD COLUMN allow_context INTEGER NOT NULL DEFAULT 0`); } catch { /* already exists */ }
try { db.exec(`ALTER TABLE mcp_tokens ADD COLUMN node_bindings TEXT NOT NULL DEFAULT '{}'`); } catch { /* already exists */ }

export interface McpTokenRow {
  id: number;
  label: string;
  token_sha256: string;
  /** '*' or a JSON array of allowlist entries ("name" or "name@alias"). */
  agents: string;
  readonly: number;
  allow_context: number;
  /** JSON map of alias -> immutable node_id resolved when the token was minted (SEC-06). */
  node_bindings: string;
  created_at: string;
  last_used_at: string | null;
}

export function insertMcpToken(
  label: string,
  tokenSha256: string,
  agents: string,
  readonly: boolean,
  opts?: { allowContext?: boolean; nodeBindings?: Record<string, string> },
): void {
  db.prepare(`INSERT INTO mcp_tokens (label, token_sha256, agents, readonly, allow_context, node_bindings) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(
      label,
      tokenSha256,
      agents,
      readonly ? 1 : 0,
      opts?.allowContext ? 1 : 0,
      JSON.stringify(opts?.nodeBindings ?? {}),
    );
}

export function getMcpTokenByHash(tokenSha256: string): McpTokenRow | undefined {
  return db.prepare(`SELECT * FROM mcp_tokens WHERE token_sha256 = ?`).get(tokenSha256) as McpTokenRow | undefined;
}

export function getMcpTokenByLabel(label: string): McpTokenRow | undefined {
  return db.prepare(`SELECT * FROM mcp_tokens WHERE label = ?`).get(label) as McpTokenRow | undefined;
}

export function listMcpTokens(): McpTokenRow[] {
  return db.prepare(`SELECT * FROM mcp_tokens ORDER BY created_at, id`).all() as McpTokenRow[];
}

export function deleteMcpToken(label: string): boolean {
  return db.prepare(`DELETE FROM mcp_tokens WHERE label = ?`).run(label).changes > 0;
}

export function touchMcpToken(id: number): void {
  db.prepare(`UPDATE mcp_tokens SET last_used_at = datetime('now') WHERE id = ?`).run(id);
}

// Persistent Hub settings (hub_kv)
export function getHubKv(key: string): string | undefined {
  const row = db.prepare(`SELECT value FROM hub_kv WHERE key = ?`).get(key) as { value: string } | undefined;
  return row?.value;
}

export function setHubKv(key: string, value: string): void {
  db.prepare(
    `INSERT INTO hub_kv (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
  ).run(key, value);
}

export function deleteHubKv(key: string): boolean {
  return db.prepare(`DELETE FROM hub_kv WHERE key = ?`).run(key).changes > 0;
}

// Pair code operations
export function insertPairCode(
  code: string,
  expiresAt: Date,
  wsId: string,
  opts?: { autoApprove?: boolean },
): void {
  const autoApprove = opts?.autoApprove === false ? 0 : 1;
  db.prepare(
    `INSERT INTO pair_codes (code, expires_at, ws_id, auto_approve) VALUES (?, ?, ?, ?)`
  ).run(code, expiresAt.toISOString(), wsId, autoApprove);
}

export function getPairCode(code: string): PairCodeRow | undefined {
  return db.prepare(`SELECT * FROM pair_codes WHERE code = ?`).get(code) as PairCodeRow | undefined;
}

export function deletePairCode(code: string): void {
  db.prepare(`DELETE FROM pair_codes WHERE code = ?`).run(code);
}

export function deleteExpiredPairCodes(): void {
  // Normalize ISO 'T'/'Z' timestamps via SQLite datetime() so same-day expiry works (SEC-21).
  db.prepare(`DELETE FROM pair_codes WHERE datetime(expires_at) < datetime('now')`).run();
}

// Node operations

/**
 * Derive a short, human-friendly alias from a worker name.
 * Examples: "Spot.local" → "spot", "MacBook Pro" → "macbook_pro", "" → ""
 * The alias is what users see in MCP tool names (e.g. `anyagent_claude_spot`)
 * and in Telegram listings. Empty string falls back to a slice of node_id at
 * display time — we never fabricate random aliases at storage time.
 */
export function deriveAlias(name: string): string {
  const trimmed = (name ?? '').trim().toLowerCase()
    .replace(/\.(local|lan|home|arpa)$/i, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return trimmed;
}

/**
 * Resolve an alias that's guaranteed unique across approved nodes.
 * If the desired alias is already taken by a DIFFERENT node, append `-2`,
 * `-3`, etc. Used by insertNode and updateNodeName so per-node aliases stay
 * addressable without operator intervention.
 */
function uniqueAlias(desired: string, forNodeId: string): string {
  if (!desired) return '';
  const existing = db.prepare(
    `SELECT node_id FROM nodes WHERE alias = ? AND node_id != ?`
  ).get(desired, forNodeId) as { node_id: string } | undefined;
  if (!existing) return desired;
  // Collision: walk -2, -3, ... until free
  for (let i = 2; i < 100; i++) {
    const candidate = `${desired}-${i}`;
    const taken = db.prepare(
      `SELECT node_id FROM nodes WHERE alias = ? AND node_id != ?`
    ).get(candidate, forNodeId) as { node_id: string } | undefined;
    if (!taken) return candidate;
  }
  // Absurd fallback — 99 collisions on the same alias. Include node_id hex.
  return `${desired}-${forNodeId.slice(0, 8)}`;
}

export function insertNode(nodeId: string, publicKey: string, name?: string, description?: string): void {
  const alias = uniqueAlias(deriveAlias(name ?? ''), nodeId);
  db.prepare(
    `INSERT INTO nodes (node_id, public_key, name, description, alias, approved) VALUES (?, ?, ?, ?, ?, 1)`
  ).run(nodeId, publicKey, name ?? '', description ?? '', alias);
  eventBus.bumpFleetRevision('node.inserted');
}

export function updateNodeName(nodeId: string, name: string): void {
  // Freeze nodes.alias at pairing time so a compromised worker cannot hijack
  // another machine's alias to defeat `name@alias` scoped tokens (SEC-06).
  db.prepare(`UPDATE nodes SET name = ? WHERE node_id = ?`).run(name, nodeId);
}

export function updateNodeDescription(nodeId: string, description: string): void {
  db.prepare(`UPDATE nodes SET description = ? WHERE node_id = ?`).run(description, nodeId);
}

export function updateNodeMaxConcurrency(nodeId: string, maxConcurrency: number): void {
  const clamped = Math.max(1, Math.min(64, Math.floor(Number.isFinite(maxConcurrency) ? maxConcurrency : 1)));
  db.prepare(`UPDATE nodes SET max_concurrency = ? WHERE node_id = ?`).run(clamped, nodeId);
}

export function updateNodeRoutingMetadata(
  nodeId: string,
  meta: { platform?: string; allowedCwds?: string[]; projects?: Record<string, string> },
): void {
  const sets: string[] = [];
  const vals: unknown[] = [];
  if (typeof meta.platform === 'string') {
    sets.push('platform = ?');
    vals.push(meta.platform.trim().slice(0, 32));
  }
  if (Array.isArray(meta.allowedCwds)) {
    const cleanCwds = meta.allowedCwds
      .filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
      .slice(0, 64)
      .map(c => c.trim().slice(0, 512));
    sets.push('allowed_cwds = ?');
    vals.push(JSON.stringify(cleanCwds));
  }
  if (meta.projects && typeof meta.projects === 'object' && !Array.isArray(meta.projects)) {
    const cleanProj: Record<string, string> = {};
    for (const [k, v] of Object.entries(meta.projects).slice(0, 64)) {
      if (typeof v === 'string' && k.trim() && v.trim()) {
        cleanProj[k.trim().slice(0, 64)] = v.trim().slice(0, 512);
      }
    }
    sets.push('projects_json = ?');
    vals.push(JSON.stringify(cleanProj));
  }
  if (sets.length === 0) return;
  vals.push(nodeId);
  db.prepare(`UPDATE nodes SET ${sets.join(', ')} WHERE node_id = ?`).run(...vals);
}

export function getNodeById(nodeId: string): NodeRow | undefined {
  return db.prepare(`SELECT * FROM nodes WHERE node_id = ?`).get(nodeId) as NodeRow | undefined;
}

export function getAllNodes(): NodeRow[] {
  return db.prepare(`SELECT * FROM nodes WHERE approved = 1`).all() as NodeRow[];
}

export function nodeExists(nodeId: string): boolean {
  const row = db.prepare(`SELECT id FROM nodes WHERE node_id = ?`).get(nodeId);
  return row !== undefined;
}

/**
 * Render a user-facing alias for a node, with a stable fallback when the
 * stored alias is empty (pre-migration rows or nameless workers).
 */
export function nodeDisplayAlias(node: Pick<NodeRow, 'alias' | 'node_id' | 'name'>): string {
  if (node.alias && node.alias.length > 0) return node.alias;
  const fromName = deriveAlias(node.name || '');
  if (fromName) return fromName;
  // Last resort: short hex slice of node_id — e.g. "b033c0f0"
  return node.node_id.replace(/^node_/, '').slice(0, 8);
}

/**
 * Resolve a node_id by alias. Used when a user types `claude@spot` (or
 * `shared-reviewer@mac-laptop` when stored alias is `mac_laptop`) and we
 * need to find the corresponding worker seamlessly.
 */
export function getNodeByAlias(alias: string): NodeRow | undefined {
  const trimmed = (alias ?? '').trim();
  if (!trimmed) return undefined;
  const exact = db.prepare(`SELECT * FROM nodes WHERE alias = ? AND approved = 1`).get(trimmed) as NodeRow | undefined;
  if (exact) return exact;
  const lower = trimmed.toLowerCase();
  if (lower !== trimmed) {
    const ci = db.prepare(`SELECT * FROM nodes WHERE lower(alias) = ? AND approved = 1`).get(lower) as NodeRow | undefined;
    if (ci) return ci;
  }
  const derived = deriveAlias(trimmed);
  if (derived) {
    const byDerived = db.prepare(`SELECT * FROM nodes WHERE alias = ? AND approved = 1`).get(derived) as NodeRow | undefined;
    if (byDerived) return byDerived;
  }
  const canonical = lower.replace(/[-_]+/g, '_');
  return db.prepare(
    `SELECT * FROM nodes WHERE replace(lower(alias), '-', '_') = ? AND approved = 1 LIMIT 1`
  ).get(canonical) as NodeRow | undefined;
}

// One-time backfill at startup: any approved node whose alias is blank gets
// one derived from its name (or a node_id slice if nameless).
(function backfillAliases(): void {
  const rows = db.prepare(`SELECT node_id, name FROM nodes WHERE alias = '' OR alias IS NULL`).all() as Array<{ node_id: string; name: string }>;
  for (const r of rows) {
    const desired = deriveAlias(r.name) || r.node_id.replace(/^node_/, '').slice(0, 8);
    const alias = uniqueAlias(desired, r.node_id);
    db.prepare(`UPDATE nodes SET alias = ? WHERE node_id = ?`).run(alias, r.node_id);
  }
})();

// ---------------------------------------------------------------------------
// Agent operations
//
// Every read below returns APPROVED agents only (definition_hash =
// approved_hash). Quarantined agents (AR-3) are therefore invisible to MCP,
// routing, Telegram and the CLI without each caller having to remember a
// filter. The review flow uses the explicit *AnyState / pending functions.
// ---------------------------------------------------------------------------

const APPROVED = `definition_hash = approved_hash`;

/** The parts of an agent that, if changed, require operator re-review. */
export interface AgentDefinition {
  binary: string;
  args: string[];
  description: string;
  capabilities: string[];
  contextAware: boolean;
  driver?: AgentDriver;
  concurrency?: number;
  resourceLock?: string;
  sandbox?: SandboxLevel;
  inputSchemaJson?: string;
}

export function definitionJson(def: AgentDefinition): string {
  // Fixed key order so the hash is stable across runs. Only serialize optional
  // Phase 1 fields when non-default so legacy/v2 definitions keep identical hashes.
  const base: Record<string, unknown> = {
    binary: def.binary,
    args: def.args,
    description: def.description,
    capabilities: def.capabilities,
    contextAware: def.contextAware,
  };
  if (def.driver && def.driver !== 'exec') base.driver = def.driver;
  if (def.concurrency !== undefined && def.concurrency !== 1) base.concurrency = def.concurrency;
  if (def.resourceLock) base.resourceLock = def.resourceLock;
  if (def.sandbox && def.sandbox !== 'standard') base.sandbox = def.sandbox;
  if (def.inputSchemaJson) base.inputSchemaJson = def.inputSchemaJson;
  return JSON.stringify(base);
}

export function definitionHash(def: AgentDefinition): string {
  return createHash('sha256').update(definitionJson(def)).digest('hex');
}

export function rowDefinition(row: AgentRow): AgentDefinition {
  const def: AgentDefinition = {
    binary: row.binary,
    args: JSON.parse(row.args_json || '[]'),
    description: row.description,
    capabilities: JSON.parse(row.capabilities || '[]'),
    contextAware: row.context_aware !== 0,
  };
  if (row.driver && row.driver !== 'exec') def.driver = row.driver;
  if (row.concurrency !== undefined && row.concurrency !== 1) def.concurrency = row.concurrency;
  if (row.resource_lock) def.resourceLock = row.resource_lock;
  if (row.sandbox && row.sandbox !== 'standard') def.sandbox = row.sandbox;
  if (row.input_schema_json) def.inputSchemaJson = row.input_schema_json;
  return def;
}

/**
 * Operator-level upsert: the definition is stored already approved. Used for
 * seeding and tests; worker declarations go through insertDeclaredAgent /
 * updateDeclaredAgent so pinning applies.
 */
export function upsertAgent(name: string, nodeId: string, binary: string, args: string[], description?: string, capabilities?: string[], contextAware?: boolean): void {
  const def: AgentDefinition = { binary, args, description: description ?? '', capabilities: capabilities ?? [], contextAware: contextAware !== false };
  db.prepare(`DELETE FROM agents WHERE name = ? AND node_id = ?`).run(name, nodeId);
  insertDeclaredAgent(nodeId, name, def, true);
}

export interface AgentPinRow {
  node_id: string;
  name: string;
  approved_hash: string;
  approved_json: string;
  updated_at: string;
}

export function getAgentPin(nodeId: string, name: string): AgentPinRow | undefined {
  return db.prepare(`SELECT * FROM agent_pins WHERE node_id = ? AND name = ?`).get(nodeId, name) as AgentPinRow | undefined;
}

export function upsertAgentPin(nodeId: string, name: string, approvedHash: string, approvedJson: string): void {
  if (!approvedHash) return;
  db.prepare(
    `INSERT INTO agent_pins (node_id, name, approved_hash, approved_json, updated_at)
     VALUES (?, ?, ?, ?, datetime('now'))
     ON CONFLICT(node_id, name) DO UPDATE SET
       approved_hash = excluded.approved_hash,
       approved_json = excluded.approved_json,
       updated_at = datetime('now')`
  ).run(nodeId, name, approvedHash, approvedJson);
}

export function insertDeclaredAgent(
  nodeId: string,
  name: string,
  def: AgentDefinition,
  approved: boolean,
  priorPin?: { approved_hash: string; approved_json: string },
): void {
  const hash = definitionHash(def);
  const defJson = definitionJson(def);
  const approvedHash = approved ? hash : (priorPin?.approved_hash ?? '');
  const approvedJson = approved ? defJson : (priorPin?.approved_json ?? '');
  db.prepare(
    `INSERT INTO agents (
       name, node_id, binary, args_json, description, capabilities, context_aware,
       definition_hash, approved_hash, approved_json,
       driver, concurrency, resource_lock, sandbox, input_schema_json
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    name, nodeId, def.binary, JSON.stringify(def.args), def.description, JSON.stringify(def.capabilities),
    def.contextAware ? 1 : 0, hash, approvedHash, approvedJson,
    def.driver ?? 'exec', def.concurrency ?? 1, def.resourceLock ?? '', def.sandbox ?? 'standard', def.inputSchemaJson ?? '',
  );
  if (approved) upsertAgentPin(nodeId, name, hash, defJson);
  eventBus.bumpFleetRevision('agent.inserted');
}

/**
 * Store a newly declared definition on an existing row, keeping id,
 * created_at and (unless resetTrust) the trusted flag. With approve=true the
 * definition is pinned as approved; otherwise the row becomes quarantined
 * while its previous approved_hash/approved_json are kept for the review diff.
 */
export function updateDeclaredAgent(id: number, def: AgentDefinition, opts: { approve: boolean; resetTrust: boolean }): void {
  const hash = definitionHash(def);
  const defJson = definitionJson(def);
  const sets = [
    'binary = ?', 'args_json = ?', 'description = ?', 'capabilities = ?', 'context_aware = ?', 'definition_hash = ?',
    'driver = ?', 'concurrency = ?', 'resource_lock = ?', 'sandbox = ?', 'input_schema_json = ?',
  ];
  const values: unknown[] = [
    def.binary, JSON.stringify(def.args), def.description, JSON.stringify(def.capabilities), def.contextAware ? 1 : 0, hash,
    def.driver ?? 'exec', def.concurrency ?? 1, def.resourceLock ?? '', def.sandbox ?? 'standard', def.inputSchemaJson ?? '',
  ];
  if (opts.approve) { sets.push('approved_hash = ?', 'approved_json = ?'); values.push(hash, defJson); }
  if (opts.resetTrust) sets.push('trusted = 0');
  values.push(id);
  db.prepare(`UPDATE agents SET ${sets.join(', ')} WHERE id = ?`).run(...values);
  if (opts.approve) {
    const row = db.prepare(`SELECT node_id, name FROM agents WHERE id = ?`).get(id) as { node_id: string; name: string } | undefined;
    if (row) upsertAgentPin(row.node_id, row.name, hash, defJson);
  }
  eventBus.bumpFleetRevision('agent.updated');
}

export function deleteAgentById(id: number): void {
  db.prepare(`DELETE FROM agents WHERE id = ?`).run(id);
  eventBus.bumpFleetRevision('agent.deleted');
}

/** All agents of a node regardless of review state. Declaration handling only. */
export function getAgentsByNodeIdAnyState(nodeId: string): AgentRow[] {
  return db.prepare(`SELECT * FROM agents WHERE node_id = ?`).all(nodeId) as AgentRow[];
}

/** Agents whose current definition differs from the approved one. */
export function getPendingAgents(): AgentRow[] {
  return db.prepare(
    `SELECT a.* FROM agents a
     JOIN nodes n ON n.node_id = a.node_id
     WHERE n.approved = 1 AND NOT (a.${APPROVED})
     ORDER BY a.node_id, a.name`
  ).all() as AgentRow[];
}

export function getPendingAgentById(id: number): AgentRow | undefined {
  return db.prepare(
    `SELECT a.* FROM agents a
     JOIN nodes n ON n.node_id = a.node_id
     WHERE a.id = ? AND n.approved = 1 AND NOT (a.${APPROVED})`
  ).get(id) as AgentRow | undefined;
}

/**
 * Approve the current definition of a quarantined agent. When `expectedHash`
 * is provided, refuses approval if the definition mutated between review and
 * confirmation (TOCTOU protection, T17).
 */
export function approveAgentDefinition(id: number, expectedHash?: string): boolean {
  const row = db.prepare(`SELECT * FROM agents WHERE id = ?`).get(id) as AgentRow | undefined;
  if (!row || row.definition_hash === row.approved_hash) return false;
  if (expectedHash && row.definition_hash !== expectedHash) return false;
  const defJson = definitionJson(rowDefinition(row));
  db.prepare(`UPDATE agents SET approved_hash = definition_hash, approved_json = ? WHERE id = ?`)
    .run(defJson, id);
  upsertAgentPin(row.node_id, row.name, row.definition_hash, defJson);
  eventBus.bumpFleetRevision('agent.approved');
  return true;
}

/**
 * Reject a quarantined agent definition: removes the pending row while
 * preserving any prior pin in `agent_pins` so re-declaring the same change
 * remains quarantined.
 */
export function rejectAgentDefinition(id: number, expectedHash?: string): boolean {
  const row = db.prepare(`SELECT * FROM agents WHERE id = ?`).get(id) as AgentRow | undefined;
  if (!row || row.definition_hash === row.approved_hash) return false;
  if (expectedHash && row.definition_hash !== expectedHash) return false;
  db.prepare(`DELETE FROM agents WHERE id = ?`).run(id);
  eventBus.bumpFleetRevision('agent.rejected');
  return true;
}

export function deleteAgentsByNodeId(nodeId: string): void {
  db.prepare(`DELETE FROM agents WHERE node_id = ?`).run(nodeId);
  eventBus.bumpFleetRevision('agents.deleted_node');
}

export function getAgentsByNodeId(nodeId: string): AgentRow[] {
  return db.prepare(`SELECT * FROM agents WHERE node_id = ? AND ${APPROVED}`).all(nodeId) as AgentRow[];
}

/**
 * Resolve an agent by name, with a deterministic tie-break when multiple nodes
 * declare the same agent name:
 *   1. Prefer agents on currently-approved nodes (should be all of them)
 *   2. Prefer older pairings (ORDER BY agents.created_at ASC)
 * Callers that need a specific machine's agent MUST use getAgentByNameAndAlias
 * or getAgentByNameAndNode — those never collapse name collisions.
 */
export function getAgentByName(name: string): AgentRow | undefined {
  return db.prepare(
    `SELECT a.* FROM agents a
     JOIN nodes n ON n.node_id = a.node_id
     WHERE a.name = ? AND n.approved = 1 AND a.${APPROVED}
     ORDER BY a.created_at ASC
     LIMIT 1`
  ).get(name) as AgentRow | undefined;
}

/**
 * Look up an agent by (name, node alias) — the canonical form for explicit
 * addressing like `claude@spot`. Normalizes hyphen-vs-underscore aliases so
 * `shared-reviewer@mac-laptop` resolves `shared-reviewer@mac_laptop` seamlessly.
 */
export function getAgentByNameAndAlias(name: string, alias: string): AgentRow | undefined {
  const exact = db.prepare(
    `SELECT a.* FROM agents a
     JOIN nodes n ON n.node_id = a.node_id
     WHERE a.name = ? AND n.alias = ? AND n.approved = 1 AND a.${APPROVED}
     LIMIT 1`
  ).get(name, alias) as AgentRow | undefined;
  if (exact) return exact;
  const node = getNodeByAlias(alias);
  if (!node) return undefined;
  return getAgentByNameAndNode(name, node.node_id);
}

/**
 * Look up an agent by (name, node_id). Used when we already have the node_id
 * from a session or task record and don't want to go through alias resolution.
 */
export function getAgentByNameAndNode(name: string, nodeId: string): AgentRow | undefined {
  return db.prepare(
    `SELECT a.* FROM agents a
     JOIN nodes n ON n.node_id = a.node_id
     WHERE a.name = ? AND a.node_id = ? AND n.approved = 1 AND a.${APPROVED}
     LIMIT 1`
  ).get(name, nodeId) as AgentRow | undefined;
}

export function getAllAgents(): AgentRow[] {
  return db.prepare(
    `SELECT a.* FROM agents a
     JOIN nodes n ON n.node_id = a.node_id
     WHERE n.approved = 1 AND a.${APPROVED}`
  ).all() as AgentRow[];
}

// Session operations
export function upsertSession(sessionId: string, nodeId: string, chatId: number, agentName?: string): void {
  db.prepare(
    `INSERT OR REPLACE INTO sessions (session_id, node_id, chat_id, agent_name, started_at, last_activity_at)
     VALUES (?, ?, ?, ?, datetime('now'), datetime('now'))`
  ).run(sessionId, nodeId, chatId, agentName ?? null);
}

export function getSessionByNodeId(nodeId: string): SessionRow | undefined {
  return db.prepare(`SELECT * FROM sessions WHERE node_id = ?`).get(nodeId) as SessionRow | undefined;
}

export function getSessionByChatId(chatId: number): SessionRow | undefined {
  return db.prepare(`SELECT * FROM sessions WHERE chat_id = ?`).get(chatId) as SessionRow | undefined;
}

export function deleteSessionByNodeId(nodeId: string): void {
  db.prepare(`DELETE FROM sessions WHERE node_id = ?`).run(nodeId);
}

export function getAllSessions(): SessionRow[] {
  return db.prepare(`SELECT * FROM sessions`).all() as SessionRow[];
}

export function touchSession(nodeId: string): void {
  db.prepare(`UPDATE sessions SET last_activity_at = datetime('now') WHERE node_id = ?`).run(nodeId);
}

// Default agent operations
export function upsertDefaultAgent(chatId: number, agentName: string): void {
  db.prepare(
    `INSERT OR REPLACE INTO default_agents (chat_id, agent_name) VALUES (?, ?)`
  ).run(chatId, agentName);
}

export function getDefaultAgentByChatId(chatId: number): DefaultAgentRow | undefined {
  return db.prepare(`SELECT * FROM default_agents WHERE chat_id = ?`).get(chatId) as DefaultAgentRow | undefined;
}

export function deleteDefaultAgentByChatId(chatId: number): void {
  db.prepare(`DELETE FROM default_agents WHERE chat_id = ?`).run(chatId);
}

// Task operations
export function derivePrincipalId(source: TaskSource, chatId?: number | null, tokenLabel?: string | null): string {
  if (tokenLabel) return `token:${tokenLabel}`;
  if (source === 'telegram' && chatId && chatId > 0) return `tg:${chatId}`;
  if (source === 'ctl' || source === 'console') return `admin:${source}`;
  return `${source}:local`;
}

export function insertTask(
  taskId: string,
  source: TaskSource,
  intent: string,
  chatId?: number,
  retryCount?: number,
  tokenLabel?: string,
  meta?: { principalId?: string; surface?: string; conversationSessionId?: string },
): void {
  const principalId = meta?.principalId ?? derivePrincipalId(source, chatId, tokenLabel);
  const surface = meta?.surface ?? source;
  // Zero-disk-write secrets: scrub raw secrets BEFORE writing tasks.intent to SQLite,
  // stashing the raw intent only in ephemeral RAM for task execution!
  const safeStoredIntent = scrubIntentForStorage(taskId, intent);
  db.prepare(
    `INSERT INTO tasks (task_id, source, chat_id, intent, status, retry_count, token_label, principal_id, surface, conversation_session_id)
     VALUES (?, ?, ?, ?, 'submitted', ?, ?, ?, ?, ?)`
  ).run(
    taskId, source, chatId ?? null, safeStoredIntent, retryCount ?? 0,
    tokenLabel ?? null, principalId, surface, meta?.conversationSessionId ?? null,
  );
}

export function getTask(taskId: string): TaskRow | undefined {
  return db.prepare(`SELECT * FROM tasks WHERE task_id = ?`).get(taskId) as TaskRow | undefined;
}

export function getTaskByExecutionId(executionId: string): TaskRow | undefined {
  return db.prepare(`SELECT * FROM tasks WHERE execution_id = ?`).get(executionId) as TaskRow | undefined;
}

const TERMINAL_STATUSES = TERMINAL_TASK_STATUSES;

export function updateTaskStatus(
  taskId: string,
  status: TaskStatus,
  extra?: {
    agent_name?: string;
    node_id?: string;
    routing_method?: RoutingMethod;
    result_summary?: string;
    error?: string;
    approval_expires_at?: string | null;
    execution_id?: string | null;
    slot_index?: number | null;
    worktree_diff?: string;
  },
): void {
  const prev = db.prepare(
    `SELECT status, source, node_id, agent_name, principal_id, surface, intent, execution_id FROM tasks WHERE task_id = ?`
  ).get(taskId) as {
    status?: string; source?: string; node_id?: string | null; agent_name?: string | null;
    principal_id?: string | null; surface?: string | null; intent?: string; execution_id?: string | null;
  } | undefined;
  const sets = [`status = ?`, `updated_at = datetime('now')`];
  const values: unknown[] = [status];
  if (extra?.agent_name !== undefined) { sets.push('agent_name = ?'); values.push(extra.agent_name); }
  if (extra?.node_id !== undefined) { sets.push('node_id = ?'); values.push(extra.node_id); }
  if (extra?.routing_method !== undefined) { sets.push('routing_method = ?'); values.push(extra.routing_method); }
  if (extra?.result_summary !== undefined) { sets.push('result_summary = ?'); values.push(extra.result_summary); }
  if (extra?.error !== undefined) { sets.push('error = ?'); values.push(extra.error); }
  if (extra?.approval_expires_at !== undefined) { sets.push('approval_expires_at = ?'); values.push(extra.approval_expires_at); }
  if (extra?.execution_id !== undefined) { sets.push('execution_id = ?'); values.push(extra.execution_id); }
  if (extra?.slot_index !== undefined) { sets.push('slot_index = ?'); values.push(extra.slot_index); }
  if (extra?.worktree_diff !== undefined) { sets.push('worktree_diff = ?'); values.push(extra.worktree_diff); }
  values.push(taskId);
  db.prepare(`UPDATE tasks SET ${sets.join(', ')} WHERE task_id = ?`).run(...values);

  // Push immediate EventBus notification so blocking MCP/A2A callers wake in <1ms (P1.1).
  eventBus.emit('task.state_changed', {
    taskId,
    status,
    prevStatus: prev?.status as TaskStatus | undefined,
    nodeId: extra?.node_id ?? prev?.node_id ?? null,
    agentName: extra?.agent_name ?? prev?.agent_name ?? null,
    principalId: prev?.principal_id ?? null,
    surface: prev?.surface ?? prev?.source ?? null,
    executionId: extra?.execution_id !== undefined ? extra.execution_id : (prev?.execution_id ?? null),
    resultSummary: extra?.result_summary,
    error: extra?.error,
  });

  if (status === 'pending_approval') {
    eventBus.emit('approval.changed', {
      taskId,
      status: 'pending',
      agentName: extra?.agent_name ?? prev?.agent_name ?? null,
      nodeId: extra?.node_id ?? prev?.node_id ?? null,
      intent: prev?.intent,
      expiresAt: extra?.approval_expires_at ?? null,
    });
  } else if (prev?.status === 'pending_approval') {
    const approvalOutcome =
      status === 'submitted' || status === 'running' || status === 'queued'
        ? 'approved'
        : extra?.error?.toLowerCase().includes('timed out')
          ? 'expired'
          : 'denied';
    eventBus.emit('approval.changed', {
      taskId,
      status: approvalOutcome,
      agentName: extra?.agent_name ?? prev?.agent_name ?? null,
      nodeId: extra?.node_id ?? prev?.node_id ?? null,
    });
  }

  // Emit terminal-state metrics + event log ONCE per task (fixes RT-10 double-counting).
  const wasAlreadyTerminal = prev?.status !== undefined && TERMINAL_STATUSES.includes(prev.status as TaskStatus);
  if (TERMINAL_STATUSES.includes(status) && !wasAlreadyTerminal) {
    const source = prev?.source ?? 'unknown';
    incTask(status, source);
    if (status === 'complete') {
      emitEvent('task.complete', { task_id: taskId });
    } else if (status === 'cancelled') {
      emitEvent('task.cancelled', { task_id: taskId, detail: extra?.error });
    } else {
      emitEvent('task.failed', { task_id: taskId, detail: extra?.error });
    }
  }
}

export function getRecentTasks(limit: number = 10): TaskRow[] {
  return db.prepare(`SELECT * FROM tasks ORDER BY created_at DESC LIMIT ?`).all(limit) as TaskRow[];
}

export function getRecentTasksByChatId(chatId: number, limit: number = 10): TaskRow[] {
  return db.prepare(`SELECT * FROM tasks WHERE chat_id = ? ORDER BY created_at DESC LIMIT ?`).all(chatId, limit) as TaskRow[];
}

export function getLastCompletedTask(chatId: number): TaskRow | undefined {
  return db.prepare(`SELECT * FROM tasks WHERE chat_id = ? AND status = 'complete' ORDER BY updated_at DESC LIMIT 1`).get(chatId) as TaskRow | undefined;
}

export function getRecentCompletedTasksByChatId(chatId: number, limit: number = 5): TaskRow[] {
  return db.prepare(`SELECT * FROM tasks WHERE chat_id = ? AND status = 'complete' ORDER BY updated_at DESC LIMIT ?`).all(chatId, limit) as TaskRow[];
}

/**
 * Scope-isolated recent completed tasks for spawn context (SEC-08 / RT-04).
 * - Multi-turn history ONLY runs when an explicit non-empty `conversationSessionId`
 *   is provided, OR for a positive Telegram `chatId > 0` without session override.
 * - Stateless MCP calls (`conversationSessionId` omitted/empty) and `chatId <= 0`
 *   NEVER receive global `[Recent tasks]` bleed!
 */
export function getRecentCompletedTasksByScope(
  chatId: number | null,
  tokenLabel?: string | null,
  limit: number = 5,
  conversationSessionId?: string | null,
): TaskRow[] {
  const session = typeof conversationSessionId === 'string' ? conversationSessionId.trim() : '';
  if (session.length > 0) {
    if (tokenLabel) {
      return db.prepare(
        `SELECT * FROM tasks WHERE token_label = ? AND conversation_session_id = ? AND status = 'complete' ORDER BY updated_at DESC LIMIT ?`
      ).all(tokenLabel, session, limit) as TaskRow[];
    }
    if (chatId !== null && chatId !== undefined) {
      return db.prepare(
        `SELECT * FROM tasks WHERE chat_id = ? AND conversation_session_id = ? AND status = 'complete' ORDER BY updated_at DESC LIMIT ?`
      ).all(chatId, session, limit) as TaskRow[];
    }
    return db.prepare(
      `SELECT * FROM tasks WHERE conversation_session_id = ? AND status = 'complete' ORDER BY updated_at DESC LIMIT ?`
    ).all(session, limit) as TaskRow[];
  }
  if (!tokenLabel && typeof chatId === 'number' && chatId > 0) {
    return getRecentCompletedTasksByChatId(chatId, limit);
  }
  return [];
}

export function listRecentTasksPage(limit: number = 50, offset: number = 0): TaskRow[] {
  return db.prepare(
    `SELECT * FROM tasks ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?`
  ).all(limit, offset) as TaskRow[];
}

export function getPendingApprovalTasks(limit: number = 20): TaskRow[] {
  return db.prepare(
    `SELECT * FROM tasks WHERE status = 'pending_approval' ORDER BY created_at DESC LIMIT ?`
  ).all(limit) as TaskRow[];
}

export function expireStaleApprovals(): number {
  const rows = db.prepare(
    `SELECT task_id FROM tasks
     WHERE status = 'pending_approval'
       AND approval_expires_at IS NOT NULL
       AND datetime(approval_expires_at) <= datetime('now')`
  ).all() as Array<{ task_id: string }>;
  for (const r of rows) {
    updateTaskStatus(r.task_id, 'failed', { error: 'Approval timed out' });
  }
  return rows.length;
}

export function getQueuedTasksByNodeId(nodeId: string): TaskRow[] {
  return db.prepare(`SELECT * FROM tasks WHERE node_id = ? AND status = 'queued' ORDER BY created_at ASC`).all(nodeId) as TaskRow[];
}

// --- Stateful Agent Session Affinity (Wave 6.3) ---

export interface AgentSessionRow {
  session_id: string;
  agent_name: string;
  node_id: string;
  worker_session_id: string;
  updated_at: string;
}

export function upsertAgentSession(
  sessionId: string,
  agentName: string,
  nodeId: string,
  workerSessionId?: string,
): void {
  const sid = sessionId.trim();
  const name = agentName.trim();
  const nid = nodeId.trim();
  if (!sid || !name || !nid) return;
  const cleanWorkerSid = typeof workerSessionId === 'string' ? workerSessionId.trim() : '';
  const existing = getAgentSession(sid, name);
  const nextWorkerSid = cleanWorkerSid
    ? cleanWorkerSid
    : existing && existing.node_id === nid
      ? existing.worker_session_id
      : '';
  db.prepare(
    `INSERT INTO agent_sessions (session_id, agent_name, node_id, worker_session_id, updated_at)
     VALUES (?, ?, ?, ?, datetime('now'))
     ON CONFLICT(session_id, agent_name) DO UPDATE SET
       node_id = excluded.node_id,
       worker_session_id = excluded.worker_session_id,
       updated_at = datetime('now')`
  ).run(sid, name, nid, nextWorkerSid);
}

export function getAgentSession(sessionId: string, agentName: string): AgentSessionRow | undefined {
  const sid = sessionId.trim();
  const name = agentName.trim();
  if (!sid || !name) return undefined;
  return db.prepare(
    `SELECT * FROM agent_sessions WHERE session_id = ? AND agent_name = ?`
  ).get(sid, name) as AgentSessionRow | undefined;
}

export function getLatestAgentSession(sessionId: string): AgentSessionRow | undefined {
  const sid = sessionId.trim();
  if (!sid) return undefined;
  return db.prepare(
    `SELECT * FROM agent_sessions WHERE session_id = ? ORDER BY updated_at DESC, rowid DESC LIMIT 1`
  ).get(sid) as AgentSessionRow | undefined;
}

export function cleanOldTasks(daysToKeep: number = 30): void {
  db.prepare(`DELETE FROM tasks WHERE created_at < datetime('now', '-' || ? || ' days')`).run(daysToKeep);
}

// Startup cleanup: mark orphaned running/routed tasks as failed.
// Unexpired pending_approval tasks (with persisted approval_expires_at > now)
// and queued tasks are preserved across hub restarts (V5).
export function failStaleTasks(): number {
  const running = db.prepare(
    `UPDATE tasks SET status = 'failed', error = 'Hub restarted', updated_at = datetime('now')
     WHERE status IN ('running', 'routed')`
  ).run();
  const expiredApprovals = db.prepare(
    `UPDATE tasks SET status = 'failed', error = 'Hub restarted', updated_at = datetime('now')
     WHERE status = 'pending_approval'
       AND (approval_expires_at IS NULL OR datetime(approval_expires_at) <= datetime('now'))`
  ).run();
  return running.changes + expiredApprovals.changes;
}

export function clearAllSessions(): void {
  db.prepare(`DELETE FROM sessions`).run();
}

// Query running tasks by node (targeted, not scanning recent)
export function getRunningTasksByNodeId(nodeId: string): TaskRow[] {
  return db.prepare(`SELECT * FROM tasks WHERE node_id = ? AND status = 'running'`).all(nodeId) as TaskRow[];
}

// Revoke a node — delete it, its agents, pins, and active sessions
export function revokeNode(nodeId: string): boolean {
  deleteAgentsByNodeId(nodeId);
  db.prepare(`DELETE FROM agent_pins WHERE node_id = ?`).run(nodeId);
  deleteSessionByNodeId(nodeId);
  const result = db.prepare(`DELETE FROM nodes WHERE node_id = ?`).run(nodeId);
  return result.changes > 0;
}

// Purge all task data for a specific chat
export function purgeTasksByChatId(chatId: number): number {
  const result = db.prepare(`DELETE FROM tasks WHERE chat_id = ?`).run(chatId);
  return result.changes;
}

// Purge all tasks regardless of chat and compact SQLite pages (SEC-16)
export function purgeAllTasks(): number {
  const result = db.prepare(`DELETE FROM tasks`).run();
  try { db.exec(`VACUUM`); } catch { /* best effort */ }
  return result.changes;
}

// Approval config — hub-wide policy stored at chat_id = 0 so Telegram /approve
// and CLI approve govern MCP, A2A, CLI, and Telegram consistently (V3).
export type ApprovalMode = 'off' | 'mcp' | 'always';

export function getApprovalMode(chatId: number): ApprovalMode {
  const globalRow = db.prepare(`SELECT mode FROM approval_config WHERE chat_id = 0`).get() as { mode: string } | undefined;
  if (globalRow?.mode) return globalRow.mode as ApprovalMode;
  if (chatId !== 0) {
    const legacyRow = db.prepare(`SELECT mode FROM approval_config WHERE chat_id = ?`).get(chatId) as { mode: string } | undefined;
    if (legacyRow?.mode) return legacyRow.mode as ApprovalMode;
  }
  return 'off';
}

export function setApprovalMode(chatId: number, mode: ApprovalMode): void {
  db.prepare(`INSERT OR REPLACE INTO approval_config (chat_id, mode) VALUES (0, ?)`).run(mode);
  if (chatId !== 0) {
    db.prepare(`INSERT OR REPLACE INTO approval_config (chat_id, mode) VALUES (?, ?)`).run(chatId, mode);
  }
}

// Agent trust (skips per-task approval). Scoped to (name, node): trusting
// claude@laptop must not let a different machine's "claude" skip approval.
export function isAgentTrusted(agentName: string, nodeId: string): boolean {
  const row = db.prepare(
    `SELECT trusted FROM agents WHERE name = ? AND node_id = ? AND ${APPROVED}`
  ).get(agentName, nodeId) as { trusted: number } | undefined;
  return row?.trusted === 1;
}

export function setAgentTrusted(agentName: string, nodeId: string, trusted: boolean): void {
  db.prepare(`UPDATE agents SET trusted = ? WHERE name = ? AND node_id = ?`).run(trusted ? 1 : 0, agentName, nodeId);
}

// Declarative approval policy CRUD (Phase 1 — P1.1)
export function listApprovalPolicies(): ApprovalPolicyRow[] {
  return db.prepare(`SELECT * FROM approval_policies ORDER BY priority ASC, id ASC`).all() as ApprovalPolicyRow[];
}

export function insertApprovalPolicy(rule: {
  priority?: number;
  surface?: string;
  agentPattern?: string;
  principalPattern?: string;
  action: PolicyAction;
  description?: string;
}): ApprovalPolicyRow {
  const res = db.prepare(
    `INSERT INTO approval_policies (priority, surface, agent_pattern, principal_pattern, action, description)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    rule.priority ?? 100,
    rule.surface ?? '*',
    rule.agentPattern ?? '*',
    rule.principalPattern ?? '*',
    rule.action,
    rule.description ?? '',
  );
  return db.prepare(`SELECT * FROM approval_policies WHERE id = ?`).get(Number(res.lastInsertRowid)) as ApprovalPolicyRow;
}

export function deleteApprovalPolicy(id: number): boolean {
  return db.prepare(`DELETE FROM approval_policies WHERE id = ?`).run(id).changes > 0;
}

// ---------------------------------------------------------------------------
// A2A Push Notification Configs (Phase 2 — P2.2)
// ---------------------------------------------------------------------------

export interface A2aPushConfigRow {
  id: string;
  task_id: string;
  url: string;
  token: string;
  owner_token: string;
  created_at: string;
}

export function upsertA2aPushConfig(row: Omit<A2aPushConfigRow, 'created_at'>): A2aPushConfigRow {
  db.prepare(
    `INSERT OR REPLACE INTO a2a_push_configs (id, task_id, url, token, owner_token)
     VALUES (?, ?, ?, ?, ?)`
  ).run(row.id, row.task_id, row.url, row.token, row.owner_token);
  return db.prepare(`SELECT * FROM a2a_push_configs WHERE id = ?`).get(row.id) as A2aPushConfigRow;
}

export function getA2aPushConfig(id: string): A2aPushConfigRow | undefined {
  return db.prepare(`SELECT * FROM a2a_push_configs WHERE id = ?`).get(id) as A2aPushConfigRow | undefined;
}

export function listA2aPushConfigsForTask(taskId: string): A2aPushConfigRow[] {
  return db.prepare(`SELECT * FROM a2a_push_configs WHERE task_id = ? ORDER BY created_at ASC`).all(taskId) as A2aPushConfigRow[];
}

export function deleteA2aPushConfig(id: string, taskId?: string): boolean {
  if (taskId) {
    return db.prepare(`DELETE FROM a2a_push_configs WHERE id = ? AND task_id = ?`).run(id, taskId).changes > 0;
  }
  return db.prepare(`DELETE FROM a2a_push_configs WHERE id = ?`).run(id).changes > 0;
}

// ---------------------------------------------------------------------------
// OAuth 2.1 + PKCE Storage (Phase 2 — P2.2)
// ---------------------------------------------------------------------------

export interface OAuthClientRow {
  client_id: string;
  client_name: string;
  redirect_uris: string;
  grant_types: string;
  scope: string;
  created_at: string;
}

export interface OAuthCodeRow {
  code_sha256: string;
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  code_challenge_method: string;
  scope: string;
  agents: string;
  readonly: number;
  allow_context: number;
  expires_at: string;
  consumed: number;
  created_at: string;
}

export interface OAuthTokenRow {
  token_sha256: string;
  token_type: 'access' | 'refresh';
  client_id: string;
  label: string;
  scope: string;
  agents: string;
  readonly: number;
  allow_context: number;
  expires_at: string;
  revoked: number;
  created_at: string;
}

export function insertOAuthClient(row: Omit<OAuthClientRow, 'created_at'>): void {
  db.prepare(
    `INSERT INTO oauth_clients (client_id, client_name, redirect_uris, grant_types, scope)
     VALUES (?, ?, ?, ?, ?)`
  ).run(row.client_id, row.client_name, row.redirect_uris, row.grant_types, row.scope);
}

export function getOAuthClient(clientId: string): OAuthClientRow | undefined {
  return db.prepare(`SELECT * FROM oauth_clients WHERE client_id = ?`).get(clientId) as OAuthClientRow | undefined;
}

export function insertOAuthCode(row: Omit<OAuthCodeRow, 'consumed' | 'created_at'>): void {
  db.prepare(
    `INSERT INTO oauth_codes (code_sha256, client_id, redirect_uri, code_challenge, code_challenge_method, scope, agents, readonly, allow_context, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    row.code_sha256, row.client_id, row.redirect_uri, row.code_challenge,
    row.code_challenge_method, row.scope, row.agents, row.readonly, row.allow_context, row.expires_at,
  );
}

export function consumeOAuthCode(codeSha256: string): OAuthCodeRow | undefined {
  const row = db.prepare(`SELECT * FROM oauth_codes WHERE code_sha256 = ?`).get(codeSha256) as OAuthCodeRow | undefined;
  if (!row || row.consumed === 1) return undefined;
  const changed = db.prepare(`UPDATE oauth_codes SET consumed = 1 WHERE code_sha256 = ? AND consumed = 0`).run(codeSha256).changes;
  return changed > 0 ? row : undefined;
}

export function insertOAuthToken(row: Omit<OAuthTokenRow, 'revoked' | 'created_at'>): void {
  db.prepare(
    `INSERT INTO oauth_tokens (token_sha256, token_type, client_id, label, scope, agents, readonly, allow_context, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    row.token_sha256, row.token_type, row.client_id, row.label,
    row.scope, row.agents, row.readonly, row.allow_context, row.expires_at,
  );
}

export function getOAuthTokenByHash(tokenSha256: string, tokenType: 'access' | 'refresh'): OAuthTokenRow | undefined {
  return db.prepare(
    `SELECT * FROM oauth_tokens WHERE token_sha256 = ? AND token_type = ? AND revoked = 0`
  ).get(tokenSha256, tokenType) as OAuthTokenRow | undefined;
}

export function revokeOAuthToken(tokenSha256: string): boolean {
  return db.prepare(`UPDATE oauth_tokens SET revoked = 1 WHERE token_sha256 = ? AND revoked = 0`).run(tokenSha256).changes > 0;
}

// ---------------------------------------------------------------------------
// Phase 4: Operator Console Sessions, Passkeys & Web Push Subscriptions
// ---------------------------------------------------------------------------

export interface ConsoleSessionRow {
  session_sha256: string;
  principal: string;
  auth_method: string;
  expires_at: string;
  stepped_up_until: string | null;
  revoked: number;
  created_at: string;
  last_seen_at: string;
}

export interface ConsolePasskeyRow {
  credential_id: string;
  public_key_spki: string;
  counter: number;
  label: string;
  created_at: string;
}

export interface ConsolePushSubscriptionRow {
  endpoint: string;
  p256dh: string;
  auth: string;
  created_at: string;
}

export function insertConsoleSession(row: {
  session_sha256: string;
  principal: string;
  auth_method: string;
  expires_at: string;
  stepped_up_until?: string | null;
}): void {
  db.prepare(
    `INSERT INTO console_sessions (session_sha256, principal, auth_method, expires_at, stepped_up_until)
     VALUES (?, ?, ?, ?, ?)`
  ).run(row.session_sha256, row.principal, row.auth_method, row.expires_at, row.stepped_up_until ?? null);
}

export function getConsoleSessionByHash(sessionSha256: string): ConsoleSessionRow | undefined {
  return db.prepare(
    `SELECT * FROM console_sessions WHERE session_sha256 = ? AND revoked = 0`
  ).get(sessionSha256) as ConsoleSessionRow | undefined;
}

export function slideConsoleSession(sessionSha256: string, newExpiresAt: string): void {
  db.prepare(
    `UPDATE console_sessions SET expires_at = ?, last_seen_at = datetime('now') WHERE session_sha256 = ? AND revoked = 0`
  ).run(newExpiresAt, sessionSha256);
}

export function markConsoleSessionSteppedUp(sessionSha256: string, untilIso: string): void {
  db.prepare(
    `UPDATE console_sessions SET stepped_up_until = ?, last_seen_at = datetime('now') WHERE session_sha256 = ? AND revoked = 0`
  ).run(untilIso, sessionSha256);
}

export function revokeConsoleSession(sessionSha256: string): boolean {
  return db.prepare(
    `UPDATE console_sessions SET revoked = 1 WHERE session_sha256 = ? AND revoked = 0`
  ).run(sessionSha256).changes > 0;
}

export function insertConsolePasskey(row: Omit<ConsolePasskeyRow, 'created_at'>): void {
  db.prepare(
    `INSERT OR REPLACE INTO console_passkeys (credential_id, public_key_spki, counter, label)
     VALUES (?, ?, ?, ?)`
  ).run(row.credential_id, row.public_key_spki, row.counter, row.label);
}

export function listConsolePasskeys(): ConsolePasskeyRow[] {
  return db.prepare(`SELECT * FROM console_passkeys ORDER BY created_at DESC`).all() as ConsolePasskeyRow[];
}

export function getConsolePasskey(credentialId: string): ConsolePasskeyRow | undefined {
  return db.prepare(`SELECT * FROM console_passkeys WHERE credential_id = ?`).get(credentialId) as ConsolePasskeyRow | undefined;
}

export function updateConsolePasskeyCounter(credentialId: string, counter: number): void {
  db.prepare(`UPDATE console_passkeys SET counter = ? WHERE credential_id = ?`).run(counter, credentialId);
}

export function deleteConsolePasskey(credentialId: string): boolean {
  return db.prepare(`DELETE FROM console_passkeys WHERE credential_id = ?`).run(credentialId).changes > 0;
}

export function upsertConsolePushSubscription(row: Omit<ConsolePushSubscriptionRow, 'created_at'>): void {
  db.prepare(
    `INSERT OR REPLACE INTO console_push_subscriptions (endpoint, p256dh, auth)
     VALUES (?, ?, ?)`
  ).run(row.endpoint, row.p256dh, row.auth);
}

export function listConsolePushSubscriptions(): ConsolePushSubscriptionRow[] {
  return db.prepare(`SELECT * FROM console_push_subscriptions ORDER BY created_at DESC`).all() as ConsolePushSubscriptionRow[];
}

export function deleteConsolePushSubscription(endpoint: string): boolean {
  return db.prepare(`DELETE FROM console_push_subscriptions WHERE endpoint = ?`).run(endpoint).changes > 0;
}

// ---------------------------------------------------------------------------
// Phase 5: Multi-User RBAC Role Bindings
// ---------------------------------------------------------------------------

export interface RbacRoleRow {
  principal: string;
  role: string;
  provider: string;
  updated_at: string;
}

export function upsertRbacRole(principal: string, role: string, provider = 'local'): void {
  db.prepare(
    `INSERT OR REPLACE INTO rbac_roles (principal, role, provider, updated_at)
     VALUES (?, ?, ?, datetime('now'))`
  ).run(principal, role, provider);
}

export function getRbacRole(principal: string): RbacRoleRow | undefined {
  return db.prepare(`SELECT * FROM rbac_roles WHERE principal = ?`).get(principal) as RbacRoleRow | undefined;
}

export function listRbacRoles(): RbacRoleRow[] {
  return db.prepare(`SELECT * FROM rbac_roles ORDER BY principal ASC`).all() as RbacRoleRow[];
}

export function deleteRbacRole(principal: string): boolean {
  return db.prepare(`DELETE FROM rbac_roles WHERE principal = ?`).run(principal).changes > 0;
}

// ---------------------------------------------------------------------------
// Shared Vendor-Neutral Local Memory Vault
// ---------------------------------------------------------------------------

export interface MemoryEntryRow {
  id: number;
  project: string;
  key: string;
  value: string;
  tags_json: string;
  source: string;
  created_at: string;
  updated_at: string;
}

export function upsertMemoryEntry(row: {
  project: string;
  key: string;
  value: string;
  tags: string[];
  source: string;
}): MemoryEntryRow {
  db.prepare(
    `INSERT INTO memory_entries (project, key, value, tags_json, source, updated_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(project, key) DO UPDATE SET
       value = excluded.value,
       tags_json = excluded.tags_json,
       source = excluded.source,
       updated_at = datetime('now')`
  ).run(row.project, row.key, row.value, JSON.stringify(row.tags), row.source);
  return db.prepare(
    `SELECT * FROM memory_entries WHERE project = ? AND key = ?`
  ).get(row.project, row.key) as MemoryEntryRow;
}

export function listMemoryEntries(project?: string, limit = 100): MemoryEntryRow[] {
  if (project && project !== '*') {
    return db.prepare(
      `SELECT * FROM memory_entries WHERE project = ? ORDER BY updated_at DESC, id DESC LIMIT ?`
    ).all(project, limit) as MemoryEntryRow[];
  }
  return db.prepare(
    `SELECT * FROM memory_entries ORDER BY updated_at DESC, id DESC LIMIT ?`
  ).all(limit) as MemoryEntryRow[];
}

export function deleteMemoryEntry(project: string, key: string): boolean {
  return db.prepare(
    `DELETE FROM memory_entries WHERE project = ? AND key = ?`
  ).run(project, key).changes > 0;
}

export function deleteMemoryEntryById(id: number): boolean {
  return db.prepare(`DELETE FROM memory_entries WHERE id = ?`).run(id).changes > 0;
}

// ---------------------------------------------------------------------------
// Orchestration Runs (Council / Pipeline / Failover History)
// ---------------------------------------------------------------------------

export interface OrchestrationRunRow {
  id: string;
  kind: 'council' | 'pipeline' | 'fallback';
  title: string;
  input: string;
  status: string;
  result_json: string;
  duration_ms: number;
  created_at: string;
}

export function saveOrchestrationRun(row: Omit<OrchestrationRunRow, 'created_at'>): void {
  db.prepare(
    `INSERT OR REPLACE INTO orchestration_runs (id, kind, title, input, status, result_json, duration_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(row.id, row.kind, row.title, row.input, row.status, row.result_json, row.duration_ms);
}

export function listOrchestrationRuns(limit = 30): OrchestrationRunRow[] {
  return db.prepare(
    `SELECT * FROM orchestration_runs ORDER BY created_at DESC LIMIT ?`
  ).all(limit) as OrchestrationRunRow[];
}

export function getOrchestrationRun(id: string): OrchestrationRunRow | undefined {
  return db.prepare(`SELECT * FROM orchestration_runs WHERE id = ?`).get(id) as OrchestrationRunRow | undefined;
}

// ---------------------------------------------------------------------------
// Scheduled Agent Automations (Cron Jobs)
// ---------------------------------------------------------------------------

export interface ScheduledJobRow {
  id: string;
  name: string;
  cron_expr: string;
  kind: string;
  payload_json: string;
  enabled: number;
  last_run_at: string | null;
  last_status: string | null;
  last_output: string | null;
  created_at: string;
}

export function insertScheduledJob(row: {
  id: string;
  name: string;
  cron_expr: string;
  kind: string;
  payload_json: string;
  enabled?: boolean;
}): ScheduledJobRow {
  db.prepare(
    `INSERT INTO scheduled_jobs (id, name, cron_expr, kind, payload_json, enabled)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(row.id, row.name, row.cron_expr, row.kind, row.payload_json, row.enabled === false ? 0 : 1);
  return db.prepare(`SELECT * FROM scheduled_jobs WHERE id = ?`).get(row.id) as ScheduledJobRow;
}

export function listScheduledJobs(): ScheduledJobRow[] {
  return db.prepare(`SELECT * FROM scheduled_jobs ORDER BY created_at DESC`).all() as ScheduledJobRow[];
}

export function getScheduledJob(id: string): ScheduledJobRow | undefined {
  return db.prepare(`SELECT * FROM scheduled_jobs WHERE id = ?`).get(id) as ScheduledJobRow | undefined;
}

export function setScheduledJobEnabled(id: string, enabled: boolean): boolean {
  return db.prepare(`UPDATE scheduled_jobs SET enabled = ? WHERE id = ?`).run(enabled ? 1 : 0, id).changes > 0;
}

export function recordScheduledJobRun(id: string, status: string, output: string): void {
  db.prepare(
    `UPDATE scheduled_jobs SET last_run_at = datetime('now'), last_status = ?, last_output = ? WHERE id = ?`
  ).run(status, output.slice(0, 2000), id);
}

export function deleteScheduledJob(id: string): boolean {
  return db.prepare(`DELETE FROM scheduled_jobs WHERE id = ?`).run(id).changes > 0;
}

// ---------------------------------------------------------------------------
// Verifiable Execution Receipts (Ed25519 Hash-Chained Audit Ledger)
// ---------------------------------------------------------------------------

export interface ExecutionReceiptRow {
  seq: number;
  receipt_id: string;
  task_id: string;
  prev_hash: string;
  receipt_hash: string;
  payload_json: string;
  hub_fingerprint: string;
  hub_public_key: string;
  hub_signature: string;
  created_at: string;
}

export function getLatestExecutionReceipt(): ExecutionReceiptRow | undefined {
  return db.prepare(
    `SELECT * FROM execution_receipts ORDER BY seq DESC LIMIT 1`
  ).get() as ExecutionReceiptRow | undefined;
}

export function insertExecutionReceipt(row: {
  receipt_id: string;
  task_id: string;
  prev_hash: string;
  receipt_hash: string;
  payload_json: string;
  hub_fingerprint: string;
  hub_public_key: string;
  hub_signature: string;
}): ExecutionReceiptRow {
  db.prepare(
    `INSERT INTO execution_receipts
      (receipt_id, task_id, prev_hash, receipt_hash, payload_json, hub_fingerprint, hub_public_key, hub_signature)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    row.receipt_id, row.task_id, row.prev_hash, row.receipt_hash,
    row.payload_json, row.hub_fingerprint, row.hub_public_key, row.hub_signature,
  );
  return db.prepare(
    `SELECT * FROM execution_receipts WHERE receipt_id = ?`
  ).get(row.receipt_id) as ExecutionReceiptRow;
}

export function listExecutionReceipts(limit = 100): ExecutionReceiptRow[] {
  return db.prepare(
    `SELECT * FROM execution_receipts ORDER BY seq DESC LIMIT ?`
  ).all(limit) as ExecutionReceiptRow[];
}

export function listAllExecutionReceiptsAsc(): ExecutionReceiptRow[] {
  return db.prepare(
    `SELECT * FROM execution_receipts ORDER BY seq ASC`
  ).all() as ExecutionReceiptRow[];
}

export function getExecutionReceiptsByTask(taskId: string): ExecutionReceiptRow[] {
  return db.prepare(
    `SELECT * FROM execution_receipts WHERE task_id = ? ORDER BY seq ASC`
  ).all(taskId) as ExecutionReceiptRow[];
}
