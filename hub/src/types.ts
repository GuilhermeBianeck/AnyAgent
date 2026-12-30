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

// Worker agent driver & sandbox types (Phase 1)
export type AgentDriver = 'exec' | 'pty' | 'http' | 'mcp-proxy';
export type SandboxLevel = 'none' | 'standard' | 'strict' | 'container';
export type PolicyAction = 'allow' | 'require_approval' | 'deny';

// Control message param types
export interface PairParams {
  code: string;
  publicKey: string; // hex-encoded Ed25519 public key (SPKI DER)
  name?: string;
  description?: string;
  /** Optional worker nonce signed by the Hub's Ed25519 key for mutual auth. */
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
  challenge: string; // hex-encoded random bytes
  hubPublicKey?: string;
  hubFingerprint?: string;
  hubSignature?: string;
}

export interface AuthResponseParams {
  nodeId: string;
  challenge: string;
  signature: string; // hex-encoded signature
  /** Task IDs still running on this worker at reconnect time (empty if fresh/restarted). */
  activeTaskIds?: string[];
  /** Execution UUIDs still running on this worker at reconnect time (Phase 1 multi-slot). */
  activeExecutions?: string[];
}

export interface AuthResult {
  success: boolean;
  error?: string;
}

export interface SpawnParams {
  binary: string;
  args?: string[];
  /** Declared agent name so workers resolve (binary, args, driver) locally. */
  agentName?: string;
  taskId?: string;
  /** Unique execution lease ID correlated across spawn/chunk/output/exit/kill (Phase 1). */
  executionId?: string;
  context?: string;
  /** Optional structured JSON arguments (used by mcp-proxy / typed tools). */
  toolArgs?: Record<string, unknown>;
  /** Optional working directory validated fail-closed against worker allowedCwds (Phase 2). */
  cwd?: string;
  /** Run inside an isolated ephemeral Git worktree and return unified diff + verification result. */
  worktree?: boolean;
  /** Optional worker-allowlisted verification command/profile. */
  verifyCmd?: string | string[];
  /** Optional uncommitted caller `git diff` applied inside the isolated ephemeral worktree before execution. */
  basePatch?: string;
  /** Logical caller session ID for stateful affinity routing. */
  sessionId?: string;
  /** Worker-local native CLI session/thread ID to resume (e.g. claude --resume / codex exec resume). */
  resumeSessionId?: string;
  /** True for interactive CLI/Telegram sessions (never send immediate Ctrl+D EOF). */
  interactive?: boolean;
}

export interface SpawnResult {
  success: boolean;
  pid?: number;
  error?: string;
  taskId?: string;
  executionId?: string;
}

export interface ResizeParams {
  cols: number;
  rows: number;
  executionId?: string;
}

export interface ExitParams {
  code: number;
  taskId?: string;
  executionId?: string;
}

export interface ChunkParams {
  taskId: string;
  executionId?: string;
  stream: 'stdout' | 'stderr' | 'tty';
  text: string;
}

// Structured output (v2/v3, worker → hub)
export interface OutputParams {
  taskId: string;
  executionId?: string;
  type: 'status' | 'progress' | 'result' | 'error';
  payload: Record<string, unknown>;
}

// DB row types
export interface NodeRow {
  id: number;
  node_id: string;
  public_key: string;
  name: string;
  description: string;
  alias: string; // human-friendly short handle, derived from name on pair/rename (v2.1)
  approved: number; // 0 or 1
  max_concurrency?: number; // Phase 1 multi-slot host limit (default 1)
  platform?: string;
  allowed_cwds?: string; // JSON-encoded string[]
  projects_json?: string; // JSON-encoded Record<string, string>
  created_at: string;
}

export interface PairCodeRow {
  code: string;
  created_at: string;
  expires_at: string;
  ws_id: string;
  auto_approve?: number;
}

// Agent registry row
export interface AgentRow {
  id: number;
  name: string;
  node_id: string;
  binary: string;
  args_json: string; // JSON-encoded string[]
  description: string;
  capabilities: string; // JSON-encoded string[] (v2)
  context_aware: number; // 0 or 1, default 1 (v2)
  trusted: number; // 0 or 1 — skip per-task approval for this (name, node)
  created_at: string;
  // Definition pinning (AR-3). The agent is usable only while
  // definition_hash === approved_hash; otherwise it is quarantined for review.
  definition_hash: string;
  approved_hash: string;
  approved_json: string; // JSON of the last approved definition, for review diffs
  // Phase 1 multi-driver & scheduling metadata
  driver?: AgentDriver;
  concurrency?: number;
  resource_lock?: string;
  sandbox?: SandboxLevel;
  input_schema_json?: string;
}

export interface ApprovalPolicyRow {
  id: number;
  priority: number;
  surface: string;
  agent_pattern: string;
  principal_pattern: string;
  action: PolicyAction;
  description: string;
  created_at: string;
}

// Task row (v2)
export type TaskStatus = 'submitted' | 'pending_approval' | 'queued' | 'routed' | 'running' | 'complete' | 'failed' | 'timeout' | 'cancelled';

export const TERMINAL_TASK_STATUSES: readonly TaskStatus[] = ['complete', 'failed', 'timeout', 'cancelled'];

export function isTerminalStatus(status: string): boolean {
  return (TERMINAL_TASK_STATUSES as readonly string[]).includes(status);
}
export type TaskSource = 'telegram' | 'mcp' | 'cli' | 'a2a' | 'ctl' | 'discord' | 'slack' | 'console';
export type RoutingMethod = 'default' | 'single' | 'matched' | 'explicit' | 'user_selected';

export interface TaskRow {
  task_id: string;
  source: TaskSource;
  chat_id: number | null;
  intent: string;
  status: TaskStatus;
  routing_method: RoutingMethod | null;
  agent_name: string | null;
  node_id: string | null;
  result_summary: string | null;
  error: string | null;
  retry_count: number;
  token_label?: string | null;
  principal_id?: string | null;
  surface?: string | null;
  conversation_session_id?: string | null;
  execution_id?: string | null;
  slot_index?: number | null;
  approval_expires_at?: string | null;
  worktree_diff?: string | null;
  created_at: string;
  updated_at: string;
}

// Active session (in-memory)
export interface ActiveSession {
  nodeId: string;
  chatId: number;
  agentName?: string;
}

// Pending pair state (in-memory)
export interface PendingPair {
  wsId: string;
  code: string;
  publicKey: string;
  name?: string;
  description?: string;
  clientNonce?: string;
  remoteAddress?: string;
  requestedAt?: string;
}

// Session persistence
export interface SessionRow {
  session_id: string;
  node_id: string;
  chat_id: number;
  agent_name: string | null;
  started_at: string;
  last_activity_at: string;
}

export interface DefaultAgentRow {
  chat_id: number;
  agent_name: string;
}

// Worker self-declaration payload (v2/v3: multi-driver + concurrency + capabilities)
export interface DeclareParams {
  name: string;
  description: string;
  protocolVersion?: number; // 1 = v1 (TTY), 2 = v2 (structured), 3 = v3 (multi-slot + 4-driver)
  maxConcurrency?: number; // host-level slot limit (default 1)
  platform?: string; // e.g. 'darwin' | 'linux' | 'win32'
  allowedCwds?: string[]; // optional worker-declared allowed working directory roots
  projects?: Record<string, string>; // optional logical project -> worker path map
  agents: Array<{
    name: string;
    binary: string;
    args: string[];
    description: string;
    capabilities?: string[]; // v2
    contextAware?: boolean; // v2, default true
    driver?: AgentDriver; // v3: exec | pty | http | mcp-proxy
    concurrency?: number; // v3: per-agent concurrent slot limit
    resourceLock?: string; // v3: optional exclusive lock (e.g. 'gpu0')
    sandbox?: SandboxLevel; // v3: none | standard | strict | container
    inputSchema?: Record<string, unknown>; // v3: JSON schema for mcp-proxy tools
  }>;
}
