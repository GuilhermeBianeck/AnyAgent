/**
 * Unified execution handle & callback contract shared by all 4 Worker Drivers:
 *   1. exec       (default — child_process.spawn + OS sandbox + JSON-stream parsers)
 *   2. pty        (node-pty + resize + interactive sessions)
 *   3. http       (streaming Ollama / OpenAI-vLLM / ComfyUI / REST)
 *   4. mcp-proxy  (outbound remote stdio/localhost MCP tool federation)
 */

export interface DriverHandle {
  executionId?: string;
  taskId?: string;
  pid?: number;
  kill: () => void;
  write?: (data: string) => void;
  resize?: (cols: number, rows: number) => void;
}

export interface DriverResultExtra {
  worktreeDiff?: string;
  verifyPassed?: boolean;
  workerSessionId?: string;
}

export interface DriverCallbacks {
  onSpawned: (pid?: number) => void;
  onChunk: (stream: 'stdout' | 'stderr' | 'tty', text: string) => void;
  onRawOutput?: (data: Buffer) => void;
  onStatus: (text: string) => void;
  onProgress: (current: number, total: number, label?: string) => void;
  onResult: (markdown: string, extra?: DriverResultExtra) => void;
  onError: (message: string) => void;
  onExit: (code: number) => void;
}
