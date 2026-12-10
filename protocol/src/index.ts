/**
 * @anyagent/protocol — Canonical Protocol v3 wire types, constants & join URI codecs.
 * Zero runtime dependencies; shared reference for Hub, TypeScript SDK, Python SDK, and external workers.
 */

export const PROTOCOL_VERSION = 3 as const;
export const MAX_WS_FRAME_BYTES = 1_048_576 as const;
export const DEFAULT_HEARTBEAT_MS = 30_000 as const;
export const DEFAULT_AUTH_TIMEOUT_MS = 10_000 as const;

export const WS_CLOSE_CODES = {
  NORMAL: 1000,
  REVOKED: 4403,
  SUPERSEDED: 4409,
} as const;

export const AGENT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
export const HUB_FINGERPRINT_RE = /^[a-fA-F0-9]{64}$/;

export type AgentDriver = 'exec' | 'pty' | 'http' | 'mcp-proxy';
export type SandboxLevel = 'none' | 'standard' | 'strict' | 'container';
export type StreamKind = 'stdout' | 'stderr' | 'tty';
export type OutputKind = 'status' | 'progress' | 'result' | 'error';

export interface JsonRpcRequest<P = unknown> {
  jsonrpc: '2.0';
  method: string;
  params?: P;
  id?: string | number;
}

export interface JsonRpcResponse<R = unknown> {
  jsonrpc: '2.0';
  result?: R;
  error?: { code: number; message: string };
  id?: string | number;
}

export interface AgentDeclaration {
  name: string;
  binary: string;
  args: string[];
  description: string;
  capabilities: string[];
  contextAware?: boolean;
  driver?: AgentDriver;
  concurrency?: number;
  resourceLock?: string;
  sandbox?: SandboxLevel;
  inputSchema?: Record<string, unknown>;
}

export interface DeclareParams {
  name: string;
  description: string;
  protocolVersion: number;
  maxConcurrency?: number;
  agents: AgentDeclaration[];
}

export interface PairParams {
  code: string;
  publicKey: string;
  name?: string;
  description?: string;
  clientNonce?: string;
}

export interface PairResult {
  nodeId: string;
  success: boolean;
  error?: string;
  hubPublicKey?: string;
  hubFingerprint?: string;
  hubSignature?: string;
}

export interface AuthRequestParams {
  nodeId: string;
  clientNonce?: string;
}

export interface AuthChallengeParams {
  challenge: string;
  hubPublicKey?: string;
  hubFingerprint?: string;
  hubSignature?: string;
}

export interface AuthResponseParams {
  nodeId: string;
  challenge: string;
  signature: string;
  activeTaskIds?: string[];
  activeExecutions?: string[];
}

export interface SpawnParams {
  binary: string;
  args?: string[];
  agentName?: string;
  taskId?: string;
  executionId?: string;
  context?: string;
  toolArgs?: Record<string, unknown>;
  cwd?: string;
  worktree?: boolean;
  verifyCmd?: string;
  interactive?: boolean;
}

export interface SpawnResult {
  success: boolean;
  pid?: number;
  error?: string;
  taskId?: string;
  executionId?: string;
}

export interface ChunkParams {
  taskId: string;
  executionId?: string;
  stream: StreamKind;
  text: string;
}

export interface OutputParams {
  taskId: string;
  executionId?: string;
  type: OutputKind;
  payload: Record<string, unknown>;
}

export interface ExitParams {
  code: number;
  taskId?: string;
  executionId?: string;
}

export interface JoinOffer {
  v: 1;
  url: string;
  code: string;
  fp: string;
  /** Optional WS_SECRET (canonical wire key `s` in Hub join.ts). */
  s?: string;
}

export function isValidAgentName(name: string): boolean {
  return AGENT_NAME_RE.test(name);
}

export function isValidHubFingerprint(fp: string): boolean {
  return HUB_FINGERPRINT_RE.test(fp);
}

export function formatJoinUri(offer: Omit<JoinOffer, 'v'> & { wsSecret?: string }): string {
  if (!offer.url || !offer.code || !isValidHubFingerprint(offer.fp)) {
    throw new Error('JoinOffer requires valid url, code, and 64-hex hub fingerprint');
  }
  const secret = offer.s ?? offer.wsSecret;
  const payload: JoinOffer = {
    v: 1,
    url: offer.url,
    code: offer.code,
    fp: offer.fp.toLowerCase(),
    ...(secret ? { s: secret } : {}),
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  return `anyagent://join/${encoded}`;
}

export function parseJoinUri(uri: string): JoinOffer & { wsSecret?: string } {
  const prefix = 'anyagent://join/';
  const trimmed = uri.trim();
  if (!trimmed.startsWith(prefix)) {
    throw new Error(`Invalid join URI: expected prefix "${prefix}"`);
  }
  const token = trimmed.slice(prefix.length).trim();
  if (!token) throw new Error('Join URI payload is empty');
  const raw = JSON.parse(Buffer.from(token, 'base64url').toString('utf-8')) as Partial<JoinOffer> & { wsSecret?: string };
  if (raw.v !== 1 || typeof raw.url !== 'string' || typeof raw.code !== 'string' || typeof raw.fp !== 'string') {
    throw new Error('Malformed join URI payload');
  }
  if (!/^wss?:\/\//i.test(raw.url)) {
    throw new Error(`Join URI hub url must start with ws:// or wss:// (got "${raw.url}")`);
  }
  if (!isValidHubFingerprint(raw.fp)) {
    throw new Error('Join URI hub fingerprint must be 64 hex characters');
  }
  const secret = typeof raw.s === 'string' && raw.s
    ? raw.s
    : (typeof raw.wsSecret === 'string' && raw.wsSecret ? raw.wsSecret : undefined);
  return {
    v: 1,
    url: raw.url,
    code: raw.code,
    fp: raw.fp.toLowerCase(),
    ...(secret ? { s: secret, wsSecret: secret } : {}),
  };
}
