/**
 * Opt-in StorageAdapter & PostgreSQL HA (`LISTEN`/`NOTIFY`) Bridge (Phase 5 — P5.2).
 *
 * Zero solo friction:
 *   - Default (`DATABASE_URL` unset): `SqliteStorageAdapter` wraps the built-in
 *     `node:sqlite` WAL store with zero extra connections or dependencies.
 *   - Opt-in HA (`DATABASE_URL=postgres://...`): zero-dependency PostgreSQL Wire
 *     Protocol v3.0 client supporting startup, trust/cleartext/MD5 auth, SQL DDL
 *     bootstrap, simple queries, and asynchronous `LISTEN anyagent_events` /
 *     `NOTIFY anyagent_events` cross-replica `eventBus` fanout!
 */

import { createConnection, type Socket } from 'net';
import { createHash, randomBytes } from 'crypto';
import { eventBus, type BusEnvelope, type HubBusEventName } from './event-bus.js';
import { getAllNodes, getAllAgents, getRecentTasks } from './db.js';

export interface StorageHealth {
  backend: 'sqlite' | 'postgres';
  replicaId: string;
  connected: boolean;
  haChannel?: string;
}

export interface StorageAdapter {
  readonly backend: 'sqlite' | 'postgres';
  readonly replicaId: string;
  init(): Promise<void>;
  health(): StorageHealth;
  listNodeCount(): Promise<number>;
  listAgentCount(): Promise<number>;
  listRecentTaskCount(): Promise<number>;
  publishReplicaEvent(env: BusEnvelope): Promise<void>;
  close(): Promise<void>;
}

export class SqliteStorageAdapter implements StorageAdapter {
  readonly backend = 'sqlite' as const;
  readonly replicaId: string;

  constructor(replicaId = process.env.HA_REPLICA_ID?.trim() || `hub_${randomBytes(4).toString('hex')}`) {
    this.replicaId = replicaId;
  }

  async init(): Promise<void> {
    // SQLite WAL schema is already initialized lazily in db.ts.
  }

  health(): StorageHealth {
    return { backend: 'sqlite', replicaId: this.replicaId, connected: true };
  }

  async listNodeCount(): Promise<number> {
    return getAllNodes().length;
  }

  async listAgentCount(): Promise<number> {
    return getAllAgents().length;
  }

  async listRecentTaskCount(): Promise<number> {
    return getRecentTasks(1000).length;
  }

  async publishReplicaEvent(_env: BusEnvelope): Promise<void> {
    // Single-node SQLite mode needs no external fanout.
  }

  async close(): Promise<void> {
    // Lifecycle managed by db.ts
  }
}

// ---------------------------------------------------------------------------
// Zero-Dependency PostgreSQL Wire Protocol v3.0 Client (Query + LISTEN/NOTIFY)
// ---------------------------------------------------------------------------

export interface PgConnectionConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

export function parsePostgresUrl(urlStr: string): PgConnectionConfig {
  const u = new URL(urlStr);
  if (u.protocol !== 'postgres:' && u.protocol !== 'postgresql:') {
    throw new Error(`Unsupported DATABASE_URL protocol "${u.protocol}" (expected postgres://)`);
  }
  return {
    host: u.hostname || '127.0.0.1',
    port: u.port ? parseInt(u.port, 10) : 5432,
    user: decodeURIComponent(u.username || 'postgres'),
    password: decodeURIComponent(u.password || ''),
    database: decodeURIComponent(u.pathname.replace(/^\/+/, '') || 'anyagent'),
  };
}

function buildStartupPacket(user: string, database: string): Buffer {
  const params = Buffer.from(`user\0${user}\0database\0${database}\0\0`, 'utf-8');
  const len = 4 + 4 + params.length;
  const buf = Buffer.alloc(len);
  buf.writeInt32BE(len, 0);
  buf.writeInt32BE(196608, 4); // Protocol 3.0
  params.copy(buf, 8);
  return buf;
}

function buildPgMessage(typeChar: string, payload: Buffer): Buffer {
  const buf = Buffer.alloc(1 + 4 + payload.length);
  buf.writeUInt8(typeChar.charCodeAt(0), 0);
  buf.writeInt32BE(4 + payload.length, 1);
  payload.copy(buf, 5);
  return buf;
}

function md5PgPassword(user: string, password: string, salt: Buffer): string {
  const inner = createHash('md5').update(password + user).digest('hex');
  const outer = createHash('md5').update(Buffer.concat([Buffer.from(inner, 'ascii'), salt])).digest('hex');
  return 'md5' + outer;
}

export interface PgQueryResult {
  columns: string[];
  rows: string[][];
  commandTag: string;
}

export class PgWireClient {
  private socket: Socket | null = null;
  private buffer = Buffer.alloc(0);
  private connected = false;
  private onNotifyCb: ((channel: string, payload: string) => void) | null = null;
  private pending: {
    resolve: (res: PgQueryResult) => void;
    reject: (err: Error) => void;
    columns: string[];
    rows: string[][];
    commandTag: string;
  } | null = null;
  private readyResolve: (() => void) | null = null;
  private readyReject: ((err: Error) => void) | null = null;

  constructor(private readonly cfg: PgConnectionConfig) {}

  isConnected(): boolean {
    return this.connected;
  }

  onNotification(cb: (channel: string, payload: string) => void): void {
    this.onNotifyCb = cb;
  }

  async connect(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const sock = createConnection({ host: this.cfg.host, port: this.cfg.port });
      this.socket = sock;
      this.readyResolve = resolve;
      this.readyReject = reject;

      sock.once('error', (err) => {
        this.connected = false;
        this.readyReject?.(err);
        this.readyReject = null;
        this.readyResolve = null;
        this.pending?.reject(err);
        this.pending = null;
      });

      sock.on('close', () => {
        this.connected = false;
      });

      sock.once('connect', () => {
        sock.write(buildStartupPacket(this.cfg.user, this.cfg.database));
      });

      sock.on('data', (chunk: Buffer) => {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        this.drainFrames();
      });
    });
  }

  private drainFrames(): void {
    while (this.buffer.length >= 5) {
      const type = String.fromCharCode(this.buffer[0]);
      const msgLen = this.buffer.readInt32BE(1);
      if (msgLen < 4 || this.buffer.length < 1 + msgLen) break;
      const body = this.buffer.subarray(5, 1 + msgLen);
      this.buffer = this.buffer.subarray(1 + msgLen);
      this.handleMessage(type, body);
    }
  }

  private handleMessage(type: string, body: Buffer): void {
    if (type === 'R') {
      // Authentication request
      const authType = body.readInt32BE(0);
      if (authType === 0) return; // AuthenticationOk
      if (authType === 3) {
        // CleartextPassword
        this.socket?.write(buildPgMessage('p', Buffer.from(this.cfg.password + '\0', 'utf-8')));
        return;
      }
      if (authType === 5 && body.length >= 8) {
        // MD5Password
        const salt = body.subarray(4, 8);
        const hash = md5PgPassword(this.cfg.user, this.cfg.password, salt);
        this.socket?.write(buildPgMessage('p', Buffer.from(hash + '\0', 'utf-8')));
        return;
      }
      const err = new Error(`Unsupported PostgreSQL auth method code ${authType}`);
      this.readyReject?.(err);
      this.readyReject = null;
      return;
    }

    if (type === 'Z') {
      // ReadyForQuery
      if (!this.connected) {
        this.connected = true;
        this.readyResolve?.();
        this.readyResolve = null;
        this.readyReject = null;
      } else if (this.pending) {
        const p = this.pending;
        this.pending = null;
        p.resolve({ columns: p.columns, rows: p.rows, commandTag: p.commandTag });
      }
      return;
    }

    if (type === 'T' && this.pending) {
      // RowDescription
      const fieldCount = body.readInt16BE(0);
      let off = 2;
      const cols: string[] = [];
      for (let i = 0; i < fieldCount && off < body.length; i++) {
        const nul = body.indexOf(0, off);
        if (nul < 0) break;
        cols.push(body.subarray(off, nul).toString('utf-8'));
        off = nul + 1 + 18;
      }
      this.pending.columns = cols;
      return;
    }

    if (type === 'D' && this.pending) {
      // DataRow
      const colCount = body.readInt16BE(0);
      let off = 2;
      const vals: string[] = [];
      for (let i = 0; i < colCount && off + 4 <= body.length; i++) {
        const len = body.readInt32BE(off);
        off += 4;
        if (len < 0) {
          vals.push('');
        } else {
          vals.push(body.subarray(off, off + len).toString('utf-8'));
          off += len;
        }
      }
      this.pending.rows.push(vals);
      return;
    }

    if (type === 'C' && this.pending) {
      // CommandComplete
      const nul = body.indexOf(0);
      this.pending.commandTag = (nul >= 0 ? body.subarray(0, nul) : body).toString('utf-8');
      return;
    }

    if (type === 'A') {
      // Asynchronous NotificationResponse (LISTEN/NOTIFY)
      // Format: int32 pid, cstring channel, cstring payload
      const chEnd = body.indexOf(0, 4);
      if (chEnd > 4) {
        const channel = body.subarray(4, chEnd).toString('utf-8');
        const payEnd = body.indexOf(0, chEnd + 1);
        const payload = body.subarray(chEnd + 1, payEnd >= 0 ? payEnd : body.length).toString('utf-8');
        this.onNotifyCb?.(channel, payload);
      }
      return;
    }

    if (type === 'E') {
      // ErrorResponse
      const msg = body.toString('utf-8').replace(/\0+/g, ' ').trim();
      const err = new Error(`PostgreSQL error: ${msg}`);
      if (this.readyReject) {
        this.readyReject(err);
        this.readyReject = null;
        this.readyResolve = null;
      } else if (this.pending) {
        const p = this.pending;
        this.pending = null;
        p.reject(err);
      }
    }
  }

  async query(sql: string): Promise<PgQueryResult> {
    if (!this.socket || !this.connected) {
      throw new Error('PostgreSQL client is not connected');
    }
    if (this.pending) {
      throw new Error('Concurrent query on single PgWireClient connection');
    }
    return new Promise<PgQueryResult>((resolve, reject) => {
      this.pending = { resolve, reject, columns: [], rows: [], commandTag: '' };
      this.socket!.write(buildPgMessage('Q', Buffer.from(sql + '\0', 'utf-8')));
    });
  }

  async close(): Promise<void> {
    if (!this.socket) return;
    try {
      this.socket.write(buildPgMessage('X', Buffer.alloc(0)));
    } catch { /* ignore */ }
    await new Promise<void>((resolve) => {
      this.socket?.once('close', () => resolve());
      this.socket?.end();
      setTimeout(resolve, 150).unref();
    });
    this.connected = false;
    this.socket = null;
  }
}

const PG_SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS anyagent_ha_events (
  id BIGSERIAL PRIMARY KEY,
  replica_id TEXT NOT NULL,
  event_name TEXT NOT NULL,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS anyagent_rbac_roles (
  principal TEXT PRIMARY KEY,
  role TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'local',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;

const MAX_SEEN_EVENT_IDS = 2048;

// Module-level re-emission depth guard so NO PostgresStorageAdapter instance in
// the current process re-publishes an EventBus event originating from a remote
// PostgreSQL NOTIFY (prevents ping-pong echoes when multiple instances share eventBus).
let remoteReemitDepth = 0;

export class PostgresStorageAdapter implements StorageAdapter {
  readonly backend = 'postgres' as const;
  readonly replicaId: string;
  readonly channel: string;
  private readonly cfg: PgConnectionConfig;
  private queryClient: PgWireClient | null = null;
  private listenClient: PgWireClient | null = null;
  private unsubBus: (() => void) | null = null;
  private readonly seenEventIds = new Set<string>();

  constructor(
    databaseUrl: string,
    opts?: { replicaId?: string; channel?: string },
  ) {
    this.cfg = parsePostgresUrl(databaseUrl);
    this.replicaId = opts?.replicaId || process.env.HA_REPLICA_ID?.trim() || `hub_${randomBytes(4).toString('hex')}`;
    this.channel = (opts?.channel || process.env.PG_HA_CHANNEL?.trim() || 'anyagent_events').replace(/[^a-zA-Z0-9_]/g, '');
  }

  private recordSeenEventId(eventId: string): boolean {
    if (this.seenEventIds.has(eventId)) return false;
    this.seenEventIds.add(eventId);
    while (this.seenEventIds.size > MAX_SEEN_EVENT_IDS) {
      const oldest = this.seenEventIds.keys().next().value;
      if (oldest === undefined) break;
      this.seenEventIds.delete(oldest);
    }
    return true;
  }

  async init(): Promise<void> {
    this.queryClient = new PgWireClient(this.cfg);
    this.listenClient = new PgWireClient(this.cfg);
    await this.queryClient.connect();
    await this.listenClient.connect();
    await this.queryClient.query(PG_SCHEMA_DDL);

    this.listenClient.onNotification((ch, payload) => {
      if (ch !== this.channel) return;
      try {
        const parsed = JSON.parse(payload) as {
          eventId?: string;
          originReplicaId?: string;
          envelope?: BusEnvelope;
        };
        if (!parsed.envelope || parsed.originReplicaId === this.replicaId) return;
        if (parsed.eventId && !this.recordSeenEventId(parsed.eventId)) return;
        remoteReemitDepth++;
        try {
          eventBus.emit(parsed.envelope.event as HubBusEventName, parsed.envelope.data as never);
        } finally {
          remoteReemitDepth--;
        }
      } catch { /* ignore malformed notify */ }
    });
    await this.listenClient.query(`LISTEN ${this.channel}`);

    this.unsubBus = eventBus.onAny((env) => {
      if (remoteReemitDepth > 0) return;
      void this.publishReplicaEvent(env).catch(() => { /* best effort */ });
    });
  }

  health(): StorageHealth {
    return {
      backend: 'postgres',
      replicaId: this.replicaId,
      connected: Boolean(this.queryClient?.isConnected() && this.listenClient?.isConnected()),
      haChannel: this.channel,
    };
  }

  async listNodeCount(): Promise<number> {
    return getAllNodes().length;
  }

  async listAgentCount(): Promise<number> {
    return getAllAgents().length;
  }

  async listRecentTaskCount(): Promise<number> {
    return getRecentTasks(1000).length;
  }

  async publishReplicaEvent(env: BusEnvelope): Promise<void> {
    if (!this.queryClient?.isConnected()) return;
    const eventId = randomBytes(8).toString('hex');
    this.recordSeenEventId(eventId);
    const msg = JSON.stringify({ eventId, originReplicaId: this.replicaId, envelope: env });
    // Escape single quotes safely for SQL literal in NOTIFY
    const escaped = msg.replace(/'/g, "''");
    if (Buffer.byteLength(escaped, 'utf-8') > 7500) return; // PG NOTIFY 8KB limit guard
    await this.queryClient.query(`NOTIFY ${this.channel}, '${escaped}'`);
  }

  async close(): Promise<void> {
    this.unsubBus?.();
    this.unsubBus = null;
    await Promise.allSettled([
      this.listenClient?.close() ?? Promise.resolve(),
      this.queryClient?.close() ?? Promise.resolve(),
    ]);
  }
}

let activeStorage: StorageAdapter = new SqliteStorageAdapter();

export async function initStorageAdapter(): Promise<StorageAdapter> {
  const dbUrl = process.env.DATABASE_URL?.trim();
  if (dbUrl && (dbUrl.startsWith('postgres://') || dbUrl.startsWith('postgresql://'))) {
    const pg = new PostgresStorageAdapter(dbUrl);
    await pg.init();
    activeStorage = pg;
    console.log(`[storage] PostgreSQL HA active (replica=${pg.replicaId}, channel=${pg.channel})`);
    return pg;
  }
  const sq = new SqliteStorageAdapter();
  await sq.init();
  activeStorage = sq;
  return sq;
}

export function getStorageAdapter(): StorageAdapter {
  return activeStorage;
}
