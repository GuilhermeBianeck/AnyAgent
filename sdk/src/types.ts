// JSON-RPC 2.0 base types
export interface JsonRpcRequest {
  jsonrpc: '2.0';
  method: string;
  params?: unknown;
  id?: string | number;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  result?: unknown;
  error?: { code: number; message: string };
  id?: string | number;
}

// Driver & sandbox metadata (Phase 1)
export type AgentDriver = 'exec' | 'pty' | 'http' | 'mcp-proxy';
export type SandboxLevel = 'none' | 'standard' | 'strict' | 'container';

// Agent definition declared by workers
export interface AgentDef {
  name: string;
  binary: string;
  args: string[];
  description: string;
  capabilities: string[];
  contextAware?: boolean; // default true; set false to skip context injection
  driver?: AgentDriver; // default 'exec'
  concurrency?: number; // per-agent concurrency limit (default 1)
  resourceLock?: string; // optional exclusive lock (e.g. 'gpu0')
  sandbox?: SandboxLevel; // default 'standard'
  inputSchema?: Record<string, unknown>; // JSON Schema for mcp-proxy tools
}

// Worker configuration
export interface WorkerConfig {
  name: string;
  description: string;
  agents: AgentDef[];
  /** Host-level concurrent execution limit (default 1). */
  maxConcurrency?: number;
  /** Optional pinned Hub Ed25519 SHA-256 fingerprint for mutual auth verification. */
  hubFingerprint?: string;
  /** Refuse plaintext ws:// for non-loopback Hub URLs when true. */
  requireTls?: boolean;
}

// Declare RPC (worker → hub after auth)
export interface DeclareParams {
  name: string;
  description: string;
  protocolVersion: number; // 1 = v1 (TTY only), 2 = v2 (structured), 3 = v3 (multi-slot + 4-driver)
  maxConcurrency?: number;
  agents: AgentDef[];
}

// Pairing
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

// Auth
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

export interface AuthResult {
  success: boolean;
  error?: string;
}

// Spawn (hub → worker)
export interface SpawnParams {
  binary: string;
  args?: string[];
  agentName?: string; // v2/v3: declared agent name for worker-local resolution
  taskId?: string; // v2/v3: task identifier for structured output
  executionId?: string; // v3: unique execution lease ID
  context?: string; // v2/v3: injected context from prior tasks
  toolArgs?: Record<string, unknown>; // v3: structured JSON args for mcp-proxy tools
  cwd?: string; // v3/Phase 2: optional caller working directory (validated against worker allowedCwds)
  worktree?: boolean; // isolated ephemeral git worktree execution + diff capture
  verifyCmd?: string[] | string; // optional allowlisted test-runner verification command (or legacy label)
  basePatch?: string; // optional unified git diff from caller's dirty workspace applied inside isolated worktree
  sessionId?: string; // logical caller conversation session ID for stateful resume
  resumeSessionId?: string; // worker-local native CLI session/thread ID (e.g. claude --resume / codex resume)
  interactive?: boolean; // true for TTY-attached sessions (do not send EOF)
}

export interface SpawnResult {
  success: boolean;
  pid?: number;
  error?: string;
  taskId?: string;
  executionId?: string;
}

// Streaming output chunk (worker → hub, v3)
export interface ChunkParams {
  taskId: string;
  executionId?: string;
  stream: 'stdout' | 'stderr' | 'tty';
  text: string;
}

// Structured output (worker → hub, v2/v3)
export type OutputType = 'status' | 'progress' | 'result' | 'error';

export interface OutputParams {
  taskId: string;
  executionId?: string;
  type: OutputType;
  payload: StatusPayload | ProgressPayload | ResultPayload | ErrorPayload;
}

export interface StatusPayload {
  text: string;
}

export interface ProgressPayload {
  current: number;
  total: number;
  label?: string;
}

export interface ResultPayload {
  text: string; // markdown
  worktreeDiff?: string; // full uncapped unified git diff (up to 512 KiB)
  verifyPassed?: boolean; // deterministic verification verdict when verifyCommand/verifyCmd ran
  workerSessionId?: string; // captured native CLI session/thread ID for subsequent resume
}

export interface ErrorPayload {
  message: string;
}

// Terminal control
export interface StdinParams {
  data: string;
  taskId?: string;
  executionId?: string;
}

export interface ResizeParams {
  cols: number;
  rows: number;
  executionId?: string;
  taskId?: string;
}

export interface KillParams {
  executionId?: string;
  taskId?: string;
}

export interface ExitParams {
  code: number;
  taskId?: string;
  executionId?: string;
}

// Protocol version constant
export const PROTOCOL_VERSION = 3;
