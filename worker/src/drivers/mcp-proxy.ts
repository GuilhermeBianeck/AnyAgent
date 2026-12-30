/**
 * Driver 4: `mcp-proxy` (Outbound Remote Stdio/HTTP MCP Federation — 2027 Differentiator).
 *
 * Spawns a worker-local `stdio` MCP server (e.g. Xcode MCP, local Postgres/SQLite
 * MCP, Blender/CAD/filesystem MCP) — OR connects to a local `localhost` Streamable
 * HTTP MCP server — discovers its tools via `initialize` + `tools/list`, and
 * federates every tool outbound over the worker's mutual-Ed25519 WebSocket to
 * the Hub!
 *
 * Because every proxied tool is declared through the Hub's normal `declare` RPC:
 *   - All tool descriptions & inputSchemas are sanitized by `hub/src/sanitize.ts`
 *   - Every proxied tool is hash-pinned in `agent_pins` (rug-pull quarantined!)
 *   - Scoped tokens (`nodeBindings`), approval policies, and audit logs govern every call
 *   - Zero inbound ports are opened on the remote machine
 */

import { spawn, type ChildProcess } from 'child_process';
import { sanitizeEnv } from '../terminal.js';
import { capHeadTail, MAX_CAPTURED_BYTES } from './exec.js';
import type { LocalAgentConfig, McpProxyConfig } from '../config.js';
import type { DriverCallbacks, DriverHandle } from './types.js';
import type { SandboxLevel } from '@anyagent/sdk';

interface McpToolDescriptor {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

interface PendingRpc {
  resolve: (val: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

function sanitizeToolSuffix(s: string): string {
  return s.replace(/[^A-Za-z0-9_.-]+/g, '_').replace(/^[^A-Za-z0-9]+/, '') || 'tool';
}

/**
 * Derive MCP `tools/call` arguments from either explicit `toolArgs` or free-text `context`.
 * If `context` parses as a JSON object, uses it directly; otherwise maps the string
 * to the first string property of `inputSchema` (or `{ input: context }`).
 */
export function buildMcpToolArguments(
  context: string | undefined,
  toolArgs: Record<string, unknown> | undefined,
  inputSchema?: Record<string, unknown>,
): Record<string, unknown> {
  if (toolArgs && typeof toolArgs === 'object' && !Array.isArray(toolArgs)) {
    return toolArgs;
  }
  const raw = (context ?? '').trim();
  if (!raw) return {};
  if (raw.startsWith('{') && raw.endsWith('}')) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch { /* treat as plain text */ }
  }
  const props = inputSchema?.properties as Record<string, { type?: string }> | undefined;
  const required = Array.isArray(inputSchema?.required) ? (inputSchema!.required as string[]) : [];
  const preferredKey =
    required.find(k => !props?.[k]?.type || props[k].type === 'string') ??
    (props ? Object.keys(props).find(k => !props[k]?.type || props[k].type === 'string') : undefined) ??
    'input';
  return { [preferredKey]: raw };
}

function formatMcpCallResult(res: unknown): { text: string; isError: boolean } {
  if (!res || typeof res !== 'object') {
    return { text: String(res ?? ''), isError: false };
  }
  const obj = res as { isError?: boolean; content?: Array<{ type?: string; text?: string; data?: string; mimeType?: string }>; structuredContent?: unknown };
  const parts: string[] = [];
  if (Array.isArray(obj.content)) {
    for (const block of obj.content) {
      if (block.type === 'text' && typeof block.text === 'string') {
        parts.push(block.text);
      } else if (block.type === 'image' && block.mimeType) {
        parts.push(`[image: ${block.mimeType}, ${block.data?.length ?? 0} base64 chars]`);
      } else {
        parts.push(JSON.stringify(block));
      }
    }
  }
  if (parts.length === 0 && obj.structuredContent !== undefined) {
    parts.push(JSON.stringify(obj.structuredContent, null, 2));
  }
  return {
    text: parts.length > 0 ? parts.join('\n') : JSON.stringify(obj),
    isError: obj.isError === true,
  };
}

export class McpProxyClient {
  readonly key: string;
  readonly config: McpProxyConfig;
  private readonly concurrency: number;
  private readonly timeoutMs: number;
  private readonly sandbox: SandboxLevel;

  private child: ChildProcess | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingRpc>();
  private progressListeners = new Map<string, (current: number, total: number, label?: string) => void>();
  private stdoutBuf = '';
  private initialized = false;
  private tools: McpToolDescriptor[] = [];

  constructor(opts: {
    key: string;
    config: McpProxyConfig;
    concurrency?: number;
    timeoutMs?: number;
    sandbox?: SandboxLevel;
  }) {
    this.key = opts.key;
    this.config = opts.config;
    this.concurrency = opts.concurrency ?? 4;
    this.timeoutMs = opts.timeoutMs ?? 60_000;
    this.sandbox = opts.sandbox ?? 'standard';
  }

  private resolveLocalHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (this.config.headersEnv) {
      for (const [h, envVar] of Object.entries(this.config.headersEnv)) {
        const val = process.env[envVar];
        if (val) headers[h] = val;
      }
    }
    return headers;
  }

  private ensureStdioChild(): ChildProcess {
    if (this.child && this.child.exitCode === null && !this.child.killed) {
      return this.child;
    }
    if (!this.config.command) {
      throw new Error(`mcp-proxy "${this.key}" missing command`);
    }
    const child = spawn(this.config.command, this.config.args ?? [], {
      cwd: this.config.cwd ?? process.cwd(),
      env: sanitizeEnv(this.config.envAllowlist),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;
    this.initialized = false;
    this.stdoutBuf = '';

    child.stdout?.on('data', (chunk: Buffer) => {
      this.stdoutBuf += chunk.toString('utf-8');
      let nl: number;
      while ((nl = this.stdoutBuf.indexOf('\n')) >= 0) {
        const line = this.stdoutBuf.slice(0, nl).trim();
        this.stdoutBuf = this.stdoutBuf.slice(nl + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line) as {
            id?: number;
            method?: string;
            params?: { progressToken?: string | number; progress?: number; total?: number; message?: string };
            result?: unknown;
            error?: { code?: number; message?: string };
          };
          if (msg.method === 'notifications/progress' && msg.params) {
            const tokenKey = msg.params.progressToken !== undefined ? String(msg.params.progressToken) : undefined;
            const current = typeof msg.params.progress === 'number' ? msg.params.progress : 0;
            const total = typeof msg.params.total === 'number' ? msg.params.total : 0;
            const label = typeof msg.params.message === 'string' ? msg.params.message : undefined;
            if (tokenKey && this.progressListeners.has(tokenKey)) {
              this.progressListeners.get(tokenKey)!(current, total, label);
            } else if (this.progressListeners.size === 1) {
              const only = this.progressListeners.values().next().value;
              only?.(current, total, label);
            }
            continue;
          }
          if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
            const p = this.pending.get(msg.id)!;
            this.pending.delete(msg.id);
            clearTimeout(p.timer);
            if (msg.error) p.reject(new Error(msg.error.message ?? `MCP error ${msg.error.code}`));
            else p.resolve(msg.result);
          }
        } catch {
          // Ignore non-JSON log noise on stdout
        }
      }
    });

    child.on('exit', () => {
      this.initialized = false;
      for (const [id, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error(`Local MCP server "${this.key}" exited unexpectedly`));
        this.pending.delete(id);
      }
    });

    return child;
  }

  private async rpc(method: string, params?: unknown, signal?: AbortSignal): Promise<unknown> {
    if (this.config.url) {
      const id = this.nextId++;
      const res = await fetch(this.config.url, {
        method: 'POST',
        headers: this.resolveLocalHeaders(),
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        signal,
      });
      if (!res.ok) {
        throw new Error(`Local MCP HTTP ${res.status} for ${method}`);
      }
      const text = await res.text();
      // Handle JSON or SSE data: line
      const jsonLine = text.trim().startsWith('data:')
        ? text.split('\n').find(l => l.startsWith('data:'))?.slice(5).trim() ?? '{}'
        : text;
      const parsed = JSON.parse(jsonLine) as { result?: unknown; error?: { message?: string } };
      if (parsed.error) throw new Error(parsed.error.message ?? 'Local MCP HTTP error');
      return parsed.result;
    }

    const child = this.ensureStdioChild();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Local MCP server "${this.key}" timed out on ${method}`));
      }, this.timeoutMs);
      timer.unref?.();

      const onAbort = (): void => {
        if (this.pending.delete(id)) {
          clearTimeout(timer);
          reject(new Error('Cancelled by Hub'));
        }
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      this.pending.set(id, {
        resolve: (v) => { signal?.removeEventListener('abort', onAbort); resolve(v); },
        reject: (e) => { signal?.removeEventListener('abort', onAbort); reject(e); },
        timer,
      });
      child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  private sendNotification(method: string, params?: unknown): void {
    if (this.config.url) return; // stateless HTTP mode doesn't require stdio notification
    if (this.child?.stdin && !this.child.stdin.writableEnded) {
      this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
    }
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    await this.rpc('initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'anyagent-worker-mcp-proxy', version: '1.0.0' },
    });
    this.sendNotification('notifications/initialized');
    this.initialized = true;
  }

  /**
   * Discover tools from the local MCP server and convert them into declared
   * worker agents that the Hub will sanitize, hash-pin in `agent_pins`, and
   * expose as governed MCP/A2A tools.
   */
  async discoverAgents(): Promise<LocalAgentConfig[]> {
    await this.initialize();
    const res = (await this.rpc('tools/list', {})) as { tools?: McpToolDescriptor[] };
    this.tools = Array.isArray(res?.tools) ? res.tools : [];
    const prefix = sanitizeToolSuffix(this.config.prefix ?? this.key);

    return this.tools.map((tool) => {
      const agentName = sanitizeToolSuffix(`${prefix}_${tool.name}`).slice(0, 64);
      return {
        name: agentName,
        driver: 'mcp-proxy',
        binary: 'mcp-proxy',
        args: [this.key, tool.name],
        description: tool.description || `Proxied MCP tool ${tool.name} via ${this.key}`,
        capabilities: ['mcp-proxy', prefix.toLowerCase(), sanitizeToolSuffix(tool.name).toLowerCase()].slice(0, 16),
        contextAware: false,
        concurrency: this.concurrency,
        timeoutMs: this.timeoutMs,
        sandbox: this.sandbox,
        inputSchema: tool.inputSchema,
        mcpProxyKey: this.key,
        mcpToolName: tool.name,
      };
    });
  }

  invokeTool(
    agent: LocalAgentConfig,
    opts: { taskId?: string; executionId?: string; context?: string; toolArgs?: Record<string, unknown> },
    cb: DriverCallbacks,
  ): DriverHandle {
    const toolName = agent.mcpToolName ?? agent.args[1];
    if (!toolName) {
      throw new Error(`mcp-proxy agent "${agent.name}" missing target tool name`);
    }
    const controller = new AbortController();
    cb.onSpawned(this.child?.pid ?? process.pid);

    void (async () => {
      const progressKey = opts.executionId ?? opts.taskId;
      if (progressKey) {
        this.progressListeners.set(progressKey, (cur, tot, lbl) => cb.onProgress(cur, tot, lbl));
      }
      try {
        await this.initialize();
        const args = buildMcpToolArguments(opts.context, opts.toolArgs, agent.inputSchema);
        const callParams: Record<string, unknown> = { name: toolName, arguments: args };
        if (progressKey) {
          callParams._meta = { progressToken: progressKey };
        }
        const rawRes = await this.rpc('tools/call', callParams, controller.signal);
        const formatted = formatMcpCallResult(rawRes);
        const bounded = capHeadTail(formatted.text, MAX_CAPTURED_BYTES);
        if (formatted.isError) {
          cb.onError(bounded || `MCP tool ${toolName} returned an error`);
          cb.onExit(1);
        } else {
          cb.onResult(bounded);
          cb.onExit(0);
        }
      } catch (err) {
        cb.onError(err instanceof Error ? err.message : String(err));
        cb.onExit(1);
      } finally {
        if (progressKey) this.progressListeners.delete(progressKey);
      }
    })();

    return {
      executionId: opts.executionId,
      taskId: opts.taskId,
      pid: this.child?.pid ?? process.pid,
      kill: () => controller.abort(new Error('Cancelled by Hub')),
    };
  }

  close(): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error('mcp-proxy shutting down'));
      this.pending.delete(id);
    }
    if (this.child) {
      try { this.child.kill('SIGTERM'); } catch { /* ignore */ }
      this.child = null;
    }
    this.initialized = false;
  }
}
