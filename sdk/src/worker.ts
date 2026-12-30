import { WebSocket } from 'ws';
import { createHash, generateKeyPairSync, randomBytes, sign as cryptoSign, verify as cryptoVerify } from 'crypto';
import { writeFileSync, readFileSync, existsSync, chmodSync } from 'fs';
import { join } from 'path';
import type {
  JsonRpcRequest,
  JsonRpcResponse,
  WorkerConfig,
  DeclareParams,
  PairResult,
  AuthChallengeParams,
  AuthResult,
  SpawnParams,
  StdinParams,
  ResizeParams,
  KillParams,
  ChunkParams,
  OutputParams,
  OutputType,
  StatusPayload,
  ProgressPayload,
  ResultPayload,
  ErrorPayload,
} from './types.js';
import { PROTOCOL_VERSION } from './types.js';

export type SpawnHandler = (params: SpawnParams) => void;
export type KillHandler = (executionId?: string, taskId?: string) => void;
export type ResizeHandler = (cols: number, rows: number, executionId?: string, taskId?: string) => void;
export type InputHandler = (data: string, taskId?: string, executionId?: string) => void;

export interface ResultExtra {
  worktreeDiff?: string;
  verifyPassed?: boolean;
  workerSessionId?: string;
}

export interface WorkerEvents {
  onSpawn?: SpawnHandler;
  onKill?: KillHandler;
  onResize?: ResizeHandler;
  onInput?: InputHandler;
}

export interface WorkerClient {
  /** Send a status update for the current (or specific) task */
  sendStatus: (text: string, taskId?: string, executionId?: string) => void;
  /** Send a progress update for the current (or specific) task */
  sendProgress: (current: number, total: number, label?: string, taskId?: string, executionId?: string) => void;
  /** Send a streaming stdout/stderr/tty chunk (v3) */
  sendChunk: (taskId: string, stream: 'stdout' | 'stderr' | 'tty', text: string, executionId?: string) => void;
  /** Send the final result for the current (or specific) task (marks task complete) */
  sendResult: (markdown: string, taskId?: string, executionId?: string, extra?: ResultExtra) => void;
  /** Send an error for the current (or specific) task (marks task failed) */
  sendError: (message: string, taskId?: string, executionId?: string) => void;
  /** Send raw binary data (legacy TTY mode) */
  sendRawOutput: (data: Buffer) => void;
  /** Notify hub that a spawned process exited */
  sendExit: (code: number, taskId?: string, executionId?: string) => void;
  /** Notify hub of spawn success/failure */
  sendSpawnResult: (success: boolean, pid?: number, error?: string, taskId?: string, executionId?: string) => void;
  /** Re-declare updated agent list on an active connection (e.g. mcp-proxy hot refresh) */
  redeclare: (agents: WorkerConfig['agents']) => void;
  /** Gracefully close the connection and stop automatic reconnection */
  close: () => void;
  /** Current task ID (most recent spawn, null when idle) */
  currentTaskId: string | null;
}

function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const h = new URL(rawUrl).hostname.toLowerCase();
    return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
  } catch {
    return false;
  }
}

function verifyPinnedHub(
  expectedFp: string,
  hubPublicKey: string | undefined,
  hubFingerprint: string | undefined,
  clientNonce: string | null,
  hubSignature: string | undefined,
): { ok: true } | { ok: false; reason: string } {
  const normExpected = expectedFp.trim().toLowerCase();
  if (!hubPublicKey || !hubSignature || !clientNonce) {
    return { ok: false, reason: 'Hub did not present mutual Ed25519 identity signature' };
  }
  const derivedFp = createHash('sha256').update(Buffer.from(hubPublicKey, 'hex')).digest('hex');
  if (derivedFp !== normExpected || (hubFingerprint && hubFingerprint.toLowerCase() !== normExpected)) {
    return { ok: false, reason: `Hub fingerprint mismatch (expected ${normExpected.slice(0, 12)}…, got ${derivedFp.slice(0, 12)}…)` };
  }
  try {
    const ok = cryptoVerify(
      null,
      Buffer.from(clientNonce, 'hex'),
      { key: Buffer.from(hubPublicKey, 'hex'), format: 'der', type: 'spki' },
      Buffer.from(hubSignature, 'hex'),
    );
    return ok ? { ok: true } : { ok: false, reason: 'Invalid Hub Ed25519 signature on client nonce' };
  } catch {
    return { ok: false, reason: 'Failed to verify Hub Ed25519 public key/signature' };
  }
}

const RECONNECT_DELAY_MS = 5000;

function sendJson(ws: WebSocket, obj: JsonRpcRequest | JsonRpcResponse): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(obj));
  }
}

function makeRpc(method: string, params: unknown, id?: number): JsonRpcRequest {
  return { jsonrpc: '2.0', method, params, id };
}

function sendOutput(
  ws: WebSocket,
  taskId: string,
  type: OutputType,
  payload: StatusPayload | ProgressPayload | ResultPayload | ErrorPayload,
  executionId?: string,
): void {
  const params: OutputParams = executionId ? { taskId, executionId, type, payload } : { taskId, type, payload };
  sendJson(ws, makeRpc('output', params));
}

function sendDeclare(ws: WebSocket, config: WorkerConfig): void {
  if (!config.name && config.agents.length === 0) return;
  const params: DeclareParams = {
    name: config.name,
    description: config.description,
    protocolVersion: PROTOCOL_VERSION,
    ...(config.maxConcurrency && config.maxConcurrency > 1 ? { maxConcurrency: config.maxConcurrency } : {}),
    agents: config.agents,
  };
  sendJson(ws, makeRpc('declare', params, 10));
  console.log(`[sdk] Declared ${config.agents.length} agent(s), protocol v${PROTOCOL_VERSION}`);
}

const NODE_ID_RE = /^node_[a-f0-9]+$/;

function saveCredentials(nodeId: string, privateKeyHex: string, hubFingerprint?: string): void {
  // Validate nodeId to prevent .env injection via newlines or special chars
  if (!NODE_ID_RE.test(nodeId)) {
    console.error('[sdk] Invalid nodeId format, refusing to save:', nodeId.slice(0, 20));
    return;
  }
  const envPath = join(process.cwd(), '.env');
  let content = '';
  if (existsSync(envPath)) {
    content = readFileSync(envPath, 'utf-8');
  }
  if (/^NODE_ID=.*/m.test(content)) {
    content = content.replace(/^NODE_ID=.*/m, `NODE_ID=${nodeId}`);
  } else {
    content += `\nNODE_ID=${nodeId}`;
  }
  if (/^PRIVATE_KEY_HEX=.*/m.test(content)) {
    content = content.replace(/^PRIVATE_KEY_HEX=.*/m, `PRIVATE_KEY_HEX=${privateKeyHex}`);
  } else {
    content += `\nPRIVATE_KEY_HEX=${privateKeyHex}`;
  }
  if (hubFingerprint && /^[0-9a-fA-F]{64}$/.test(hubFingerprint)) {
    if (/^HUB_FINGERPRINT=.*/m.test(content)) {
      content = content.replace(/^HUB_FINGERPRINT=.*/m, `HUB_FINGERPRINT=${hubFingerprint.toLowerCase()}`);
    } else {
      content += `\nHUB_FINGERPRINT=${hubFingerprint.toLowerCase()}`;
    }
  }
  writeFileSync(envPath, content.replace(/^\n+/, '') + '\n', { mode: 0o600 });
  try { chmodSync(envPath, 0o600); } catch { /* best effort on non-POSIX */ }
  console.log('[sdk] Credentials saved to .env (permissions: owner-only)');
}

export function createWorker(hubUrl: string, config: WorkerConfig, events: WorkerEvents = {}): WorkerClient {
  const requireTls = config.requireTls ?? process.env.REQUIRE_TLS === '1';
  if (hubUrl.startsWith('ws://') && !isLoopbackUrl(hubUrl)) {
    if (requireTls) {
      throw new Error(`[sdk] Refusing plaintext ws:// connection to non-loopback host "${hubUrl}" (REQUIRE_TLS enabled). Use wss://.`);
    }
    console.warn(`[sdk] WARNING: connecting over plaintext ws:// to non-loopback hub (${hubUrl}). Use wss:// or Tailscale for production.`);
  }

  let pendingPrivateKeyHex: string | null = null;
  let pendingClientNonce: string | null = null;
  let currentWs: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;
  // Track concurrent executions for multi-slot workers (executionId -> taskId)
  const activeExecutions = new Map<string, string>();
  const pinnedHubFingerprint = (): string | undefined => config.hubFingerprint ?? process.env.HUB_FINGERPRINT;

  const client: WorkerClient = {
    currentTaskId: null,
    sendStatus(text: string, taskId?: string, executionId?: string) {
      const tid = taskId ?? client.currentTaskId;
      if (tid && currentWs) {
        sendOutput(currentWs, tid, 'status', { text }, executionId);
      }
    },
    sendProgress(current: number, total: number, label?: string, taskId?: string, executionId?: string) {
      const tid = taskId ?? client.currentTaskId;
      if (tid && currentWs) {
        sendOutput(currentWs, tid, 'progress', { current, total, label }, executionId);
      }
    },
    sendChunk(taskId: string, stream: 'stdout' | 'stderr' | 'tty', text: string, executionId?: string) {
      if (currentWs) {
        const params: ChunkParams = executionId ? { taskId, executionId, stream, text } : { taskId, stream, text };
        sendJson(currentWs, makeRpc('chunk', params));
      }
    },
    sendResult(markdown: string, taskId?: string, executionId?: string, extra?: ResultExtra) {
      const tid = taskId ?? client.currentTaskId;
      if (tid && currentWs) {
        const payload: ResultPayload = {
          text: markdown,
          ...(extra?.worktreeDiff !== undefined ? { worktreeDiff: extra.worktreeDiff } : {}),
          ...(extra?.verifyPassed !== undefined ? { verifyPassed: extra.verifyPassed } : {}),
          ...(extra?.workerSessionId !== undefined ? { workerSessionId: extra.workerSessionId } : {}),
        };
        sendOutput(currentWs, tid, 'result', payload, executionId);
      }
      if (executionId) activeExecutions.delete(executionId);
    },
    sendError(message: string, taskId?: string, executionId?: string) {
      const tid = taskId ?? client.currentTaskId;
      if (tid && currentWs) {
        sendOutput(currentWs, tid, 'error', { message }, executionId);
      }
      if (executionId) activeExecutions.delete(executionId);
    },
    sendRawOutput(data: Buffer) {
      if (currentWs?.readyState === WebSocket.OPEN) {
        currentWs.send(data, { binary: true });
      }
    },
    sendExit(code: number, taskId?: string, executionId?: string) {
      const effectiveTaskId = taskId ?? (executionId ? activeExecutions.get(executionId) : undefined) ?? client.currentTaskId ?? undefined;
      if (executionId) activeExecutions.delete(executionId);
      if (currentWs) {
        const payload: Record<string, unknown> = { code };
        if (effectiveTaskId) payload.taskId = effectiveTaskId;
        if (executionId) payload.executionId = executionId;
        sendJson(currentWs, makeRpc('exit', payload));
      }
      if (!taskId || client.currentTaskId === taskId) {
        client.currentTaskId = null;
      }
    },
    sendSpawnResult(success: boolean, pid?: number, error?: string, taskId?: string, executionId?: string) {
      if (!success && executionId) activeExecutions.delete(executionId);
      if (currentWs) {
        const payload: Record<string, unknown> = { success, pid, error };
        if (taskId) payload.taskId = taskId;
        if (executionId) payload.executionId = executionId;
        sendJson(currentWs, makeRpc('spawn_result', payload));
      }
    },
    redeclare(agents: WorkerConfig['agents']) {
      config.agents = agents;
      if (currentWs?.readyState === WebSocket.OPEN) {
        sendDeclare(currentWs, config);
      }
    },
    close() {
      if (closed) return;
      closed = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      client.currentTaskId = null;
      activeExecutions.clear();
      events.onKill?.();
      const ws = currentWs;
      currentWs = null;
      if (ws) {
        try {
          if (ws.readyState === WebSocket.CONNECTING) {
            ws.terminate();
          } else if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CLOSING) {
            ws.close(1000, 'worker shutdown');
          }
        } catch {
          // ignore close race
        }
      }
    },
  };

  function connect(): void {
    if (closed) return;
    const headers: Record<string, string> = {};
    const wsSecret = process.env.WS_SECRET;
    if (wsSecret) {
      headers['x-ws-secret'] = wsSecret;
    }
    const ws = new WebSocket(hubUrl, { headers });
    currentWs = ws;

    ws.on('open', () => {
      if (closed) {
        ws.close(1000, 'worker shutdown');
        return;
      }
      console.log(`[sdk] Connected to hub at ${hubUrl}`);
      const nodeId = process.env.NODE_ID;
      const privateKeyHex = process.env.PRIVATE_KEY_HEX;
      pendingClientNonce = randomBytes(32).toString('hex');

      if (nodeId && privateKeyHex) {
        sendJson(ws, makeRpc('auth', { nodeId, clientNonce: pendingClientNonce }, 1));
      } else {
        const pairCode = process.env.PAIR_CODE;
        if (!pairCode) {
          console.error('[sdk] PAIR_CODE required when NODE_ID/PRIVATE_KEY_HEX not set');
          ws.close();
          return;
        }
        const { publicKey, privateKey } = generateKeyPairSync('ed25519');
        const publicKeyHex = publicKey.export({ type: 'spki', format: 'der' }).toString('hex');
        const privKeyHex = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('hex');
        pendingPrivateKeyHex = privKeyHex;
        sendJson(ws, makeRpc('pair', {
          code: pairCode,
          publicKey: publicKeyHex,
          name: config.name,
          description: config.description,
          clientNonce: pendingClientNonce,
        }, 2));
        console.log('[sdk] Sent pair request, waiting for approval...');
      }
    });

    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        events.onInput?.(buf.toString('utf-8'));
        return;
      }

      let msg: JsonRpcRequest | JsonRpcResponse;
      try {
        msg = JSON.parse(data.toString()) as JsonRpcRequest | JsonRpcResponse;
      } catch {
        console.error('[sdk] Invalid JSON from hub');
        return;
      }

      if (!('method' in msg)) {
        // JSON-RPC response (not a request with a method)
        const res = msg as JsonRpcResponse;
        if (res.error) {
          console.error('[sdk] RPC error:', res.error.message);
        } else if (res.id === 3 && res.result) {
          // Response to auth_response (id=3) — handle auth success/failure
          const result = res.result as AuthResult;
          if (result.success) {
            console.log('[sdk] Authenticated.');
            sendDeclare(ws, config);
          } else {
            console.error('[sdk] Auth failed:', result.error);
            ws.close();
          }
        } else if (res.id === 10 && res.result) {
          // Response to declare (id=10). Newer hubs report agents they rejected
          // or sanitized; surface that here so the worker operator sees it.
          const result = res.result as {
            accepted?: string[];
            rejected?: Array<{ name: string; reason: string }>;
            sanitized?: Array<{ name: string; fields: string[] }>;
            pendingReview?: string[];
          };
          for (const r of result.rejected ?? []) {
            console.error(`[sdk] Hub rejected agent "${r.name}": ${r.reason}`);
          }
          for (const s of result.sanitized ?? []) {
            console.warn(`[sdk] Hub sanitized ${s.fields.join(', ')} of agent "${s.name}"`);
          }
          for (const name of result.pendingReview ?? []) {
            console.warn(`[sdk] Agent "${name}" changed since the hub last approved it — hidden until the hub operator runs "review"`);
          }
        }
        return;
      }

      const req = msg as JsonRpcRequest;

      switch (req.method) {
        case 'pair_result': {
          const params = req.params as PairResult;
          if (params.success) {
            const expectedFp = pinnedHubFingerprint();
            if (expectedFp) {
              const check = verifyPinnedHub(expectedFp, params.hubPublicKey, params.hubFingerprint, pendingClientNonce, params.hubSignature);
              if (!check.ok) {
                console.error(`[sdk] Refusing pair_result: ${check.reason}`);
                closed = true;
                ws.close(4403, 'Hub fingerprint verification failed');
                break;
              }
            }
            console.log(`[sdk] Pairing approved! NODE_ID=${params.nodeId}`);
            if (pendingPrivateKeyHex) {
              const fpToPin = expectedFp ?? params.hubFingerprint;
              saveCredentials(params.nodeId, pendingPrivateKeyHex, fpToPin);
              process.env.NODE_ID = params.nodeId;
              process.env.PRIVATE_KEY_HEX = pendingPrivateKeyHex;
              if (fpToPin) process.env.HUB_FINGERPRINT = fpToPin;
              pendingPrivateKeyHex = null;
            }
            pendingClientNonce = null;
            sendDeclare(ws, config);
          } else {
            console.error('[sdk] Pairing rejected:', params.error);
            // Clear PAIR_CODE to prevent infinite retry with consumed code
            delete process.env.PAIR_CODE;
            console.error('[sdk] NOT retrying (pairing was rejected). Get a new code and restart.');
            ws.close();
          }
          break;
        }

        case 'auth_challenge': {
          const params = req.params as AuthChallengeParams;
          const expectedFp = pinnedHubFingerprint();
          if (expectedFp) {
            const check = verifyPinnedHub(expectedFp, params.hubPublicKey, params.hubFingerprint, pendingClientNonce, params.hubSignature);
            if (!check.ok) {
              console.error(`[sdk] Aborting auth: ${check.reason}`);
              closed = true;
              ws.close(4403, 'Hub identity verification failed');
              break;
            }
          }
          pendingClientNonce = null;
          const nodeId = process.env.NODE_ID!;
          const privateKeyHex = process.env.PRIVATE_KEY_HEX!;
          try {
            const privateKeyBuf = Buffer.from(privateKeyHex, 'hex');
            const challengeBuf = Buffer.from(params.challenge, 'hex');
            const privateKeyObj = { key: privateKeyBuf, format: 'der' as const, type: 'pkcs8' as const };
            const signature = cryptoSign(null, challengeBuf, privateKeyObj).toString('hex');
            const activeExecList = [...activeExecutions.keys()];
            const activeTaskIds = [
              ...new Set([
                ...(client.currentTaskId ? [client.currentTaskId] : []),
                ...activeExecutions.values(),
              ]),
            ];
            sendJson(ws, makeRpc('auth_response', {
              nodeId,
              challenge: params.challenge,
              signature,
              activeTaskIds,
              activeExecutions: activeExecList,
            }, 3));
          } catch (err) {
            console.error('[sdk] Failed to sign challenge:', err instanceof Error ? err.message : 'unknown error');
            ws.close();
          }
          break;
        }

        case 'spawn': {
          const params = req.params as SpawnParams;
          client.currentTaskId = params.taskId ?? null;
          if (params.executionId && params.taskId) {
            activeExecutions.set(params.executionId, params.taskId);
          }
          console.log(`[sdk] Spawn: ${params.agentName ?? params.binary} ${(params.args ?? []).join(' ')}${params.taskId ? ` (task: ${params.taskId})` : ''}`);
          events.onSpawn?.(params);
          break;
        }

        case 'stdin': {
          const params = (req.params ?? {}) as Partial<StdinParams> & { text?: string; input?: string };
          const text = typeof params.data === 'string'
            ? params.data
            : typeof params.text === 'string'
              ? params.text
              : typeof params.input === 'string'
                ? params.input
                : '';
          if (text.length > 0) {
            events.onInput?.(text, params.taskId, params.executionId);
          }
          break;
        }

        case 'resize': {
          const params = req.params as ResizeParams;
          events.onResize?.(params.cols, params.rows, params.executionId, params.taskId);
          break;
        }

        case 'kill': {
          const params = (req.params ?? {}) as KillParams;
          console.log(`[sdk] Kill received${params.executionId ? ` (exec: ${params.executionId})` : params.taskId ? ` (task: ${params.taskId})` : ''}`);
          if (params.executionId) {
            activeExecutions.delete(params.executionId);
          } else if (params.taskId) {
            for (const [eid, tid] of [...activeExecutions]) {
              if (tid === params.taskId) activeExecutions.delete(eid);
            }
            if (client.currentTaskId === params.taskId) client.currentTaskId = null;
          } else {
            client.currentTaskId = null;
            activeExecutions.clear();
          }
          events.onKill?.(params.executionId, params.taskId);
          break;
        }

        default:
          console.log(`[sdk] Unknown method: ${req.method}`);
      }
    });

    ws.on('close', (code: number, reason: Buffer) => {
      if (currentWs !== ws && !closed) {
        // Stale socket event after a newer connection replaced it
        return;
      }
      currentWs = null;
      client.currentTaskId = null;
      activeExecutions.clear();
      events.onKill?.();

      if (closed) {
        return;
      }

      if (code === 4401) {
        console.error('[sdk] Connection rejected: WS_SECRET mismatch. Check WS_SECRET env var on this worker.');
        console.error('[sdk] NOT retrying (fix WS_SECRET and restart).');
        return; // Do not retry — wrong secret will fail forever
      }

      if (code === 4403) {
        console.error('[sdk] Connection rejected: worker revoked or forbidden by hub.');
        console.error('[sdk] NOT retrying. Re-pair if this machine should be re-authorized.');
        return;
      }

      // Don't retry if pairing was rejected (code consumed, no point retrying)
      if (!process.env.NODE_ID && !process.env.PAIR_CODE) {
        console.error('[sdk] No credentials and no pair code. Cannot reconnect. Restart with a new PAIR_CODE.');
        return;
      }

      if (code === 1000) {
        console.log('[sdk] Disconnected normally.');
      } else {
        const reasonStr = reason.toString() || 'unknown';
        console.log(`[sdk] Disconnected (code=${code}, reason=${reasonStr}). Reconnecting in 5s...`);
      }
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        if (!closed) connect();
      }, RECONNECT_DELAY_MS);
    });

    ws.on('error', (err) => {
      console.error('[sdk] WebSocket error:', err.message);
    });
  }

  connect();
  return client;
}
