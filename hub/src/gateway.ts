import { WebSocketServer, WebSocket } from 'ws';
import { IncomingMessage } from 'http';
import { createHash, createPublicKey, randomBytes, verify as cryptoVerify, timingSafeEqual } from 'crypto';
import { Bot } from 'grammy';
import {
  getPairCode,
  deletePairCode,
  deleteExpiredPairCodes,
  insertNode,
  getNodeById,
  upsertSession,
  getSessionByNodeId,
  getSessionByChatId,
  deleteSessionByNodeId,
  getAllSessions,
  touchSession,
  upsertDefaultAgent,
  getDefaultAgentByChatId,
  deleteDefaultAgentByChatId,
  updateTaskStatus,
  getRunningTasksByNodeId,
  getTask,
} from './db.js';
import { escapeHtml } from './format.js';
import { emit as emitEvent } from './events.js';
import { processDeclaration, MAX_AGENTS_PER_NODE } from './declare.js';
import { incReconnect, incAuthFailure, setWorkersOnline } from './metrics.js';
import { cleanTerminalOutput, MAX_RESULT_BYTES } from './output.js';
import { sanitizeText, LIMITS } from './sanitize.js';
import type {
  JsonRpcRequest,
  JsonRpcResponse,
  PairParams,
  AuthRequestParams,
  AuthResponseParams,
  SpawnParams,
  SpawnResult,
  ExitParams,
  OutputParams,
  PendingPair,
  ActiveSession,
  DeclareParams,
} from './types.js';

interface WorkerSession {
  ws: WebSocket;
  wsId: string;
  nodeId?: string;
  authenticated: boolean;
  challenge?: string;
  heartbeatTimer?: ReturnType<typeof setInterval>;
  authTimer?: ReturnType<typeof setTimeout>;
  pongReceived?: boolean;
  remoteAddress?: string;
  hasProxyHeaders?: boolean;
}

// Strict loopback IP check — rejects arbitrary 127.* hostnames and proxy headers (V10).
function isStrictLoopbackAddr(addr: string | undefined): boolean {
  if (!addr) return false;
  return addr === '::1' || addr === '127.0.0.1' || addr === '::ffff:127.0.0.1';
}

function hasProxyHeaders(req: IncomingMessage): boolean {
  return Boolean(
    req.headers['x-forwarded-for'] ||
    req.headers['forwarded'] ||
    req.headers['x-real-ip'] ||
    req.headers['via'],
  );
}

// Constant-time secret check using SHA-256 digests so secret length is not leaked (SEC-23).
function safeSecretEqual(presented: string, expected: string): boolean {
  const a = createHash('sha256').update(presented).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

// Validate that a pairing public key is a genuine Ed25519 SPKI DER key (SEC-14).
function isValidEd25519SpkiHex(hex: string): boolean {
  if (!/^[0-9a-fA-F]{64,256}$/.test(hex) || hex.length % 2 !== 0) return false;
  try {
    const key = createPublicKey({ key: Buffer.from(hex, 'hex'), format: 'der', type: 'spki' });
    return key.asymmetricKeyType === 'ed25519';
  } catch {
    return false;
  }
}

const MAX_WS_CONNECTIONS = 256;
const AUTH_TIMEOUT_MS = 10_000;
const AUTH_RATE_WINDOW_MS = 60_000;
const AUTH_RATE_MAX_FAILS = 15;
const authFailuresByIp = new Map<string, number[]>();

function isRateLimited(ip: string | undefined): boolean {
  if (!ip) return false;
  const now = Date.now();
  const list = (authFailuresByIp.get(ip) ?? []).filter(t => now - t < AUTH_RATE_WINDOW_MS);
  if (list.length === 0) {
    authFailuresByIp.delete(ip);
    return false;
  }
  authFailuresByIp.set(ip, list);
  return list.length >= AUTH_RATE_MAX_FAILS;
}

function recordAuthFailureIp(ip: string | undefined): void {
  if (!ip) return;
  const now = Date.now();
  const list = (authFailuresByIp.get(ip) ?? []).filter(t => now - t < AUTH_RATE_WINDOW_MS);
  list.push(now);
  authFailuresByIp.set(ip, list);
}

// Track active task + bounded PTY output capture per node so stock PTY workers
// return real results to MCP/A2A (V13) and late exits from completed SDK tasks
// cannot corrupt the next queued task (SDK Exit-Race).
const MAX_RAW_TTY_CAPTURE = 256 * 1024;
const activeTaskByNode = new Map<string, string>();
const taskTtyCapture = new Map<string, string>();
const recentlyCompletedByOutput = new Map<string, number>();

function markCompletedByOutput(taskId: string): void {
  recentlyCompletedByOutput.set(taskId, Date.now());
  if (recentlyCompletedByOutput.size > 500) {
    const cutoff = Date.now() - 120_000;
    for (const [k, t] of recentlyCompletedByOutput) {
      if (t < cutoff) recentlyCompletedByOutput.delete(k);
    }
  }
}

function appendTtyCapture(nodeId: string, chunk: Buffer): void {
  const taskId = activeTaskByNode.get(nodeId);
  if (!taskId) return;
  const prev = taskTtyCapture.get(taskId) ?? '';
  if (prev.length >= MAX_RAW_TTY_CAPTURE) return;
  const next = prev + chunk.toString('utf-8');
  taskTtyCapture.set(taskId, next.length > MAX_RAW_TTY_CAPTURE ? next.slice(0, MAX_RAW_TTY_CAPTURE) : next);
}

function consumeTtyCapture(taskId: string): string | undefined {
  const raw = taskTtyCapture.get(taskId);
  taskTtyCapture.delete(taskId);
  if (!raw) return undefined;
  const cleaned = cleanTerminalOutput(raw, MAX_RESULT_BYTES);
  return cleaned.length > 0 ? cleaned : undefined;
}

function truncateText(text: string, maxChars: number = MAX_RESULT_BYTES): string {
  if (text.length <= maxChars) return text;
  const marker = '\n\n...[truncated]...\n\n';
  const half = Math.max(0, Math.floor((maxChars - marker.length) / 2));
  return text.slice(0, half) + marker + text.slice(text.length - half);
}

type TtyCallback = (nodeId: string, data: Buffer) => void;
type StructuredOutputCallback = (nodeId: string, params: OutputParams) => void;
type SessionEndCallback = (nodeId: string, exitCode: number) => void;
type AgentChangeCallback = () => void;
type PairingRequestCallback = (connId: string, workerName: string, workerDesc: string) => void;
type WorkerOnlineCallback = (nodeId: string) => void;

const sessions = new Map<string, WorkerSession>();
const nodeMap = new Map<string, string>();
const pendingPairs = new Map<string, PendingPair>();
// Multi-listener arrays — both bot.ts and cli.ts can register handlers
const ttyOutputCallbacks: TtyCallback[] = [];
const structuredOutputCallbacks: StructuredOutputCallback[] = [];
const sessionEndCallbacks: SessionEndCallback[] = [];
const agentChangeCallbacks: AgentChangeCallback[] = [];
const pairingRequestCallbacks: PairingRequestCallback[] = [];
const workerOnlineCallbacks: WorkerOnlineCallback[] = [];

function sendJson(ws: WebSocket, obj: JsonRpcResponse | JsonRpcRequest): void {
  ws.send(JSON.stringify(obj));
}

function makeRpc(method: string, params: unknown): JsonRpcRequest {
  return { jsonrpc: '2.0', method, params };
}

function makeResult(id: string | number | undefined, result: unknown): JsonRpcResponse {
  return { jsonrpc: '2.0', id, result };
}

function makeError(id: string | number | undefined, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

const HEARTBEAT_INTERVAL_MS = (() => {
  const raw = parseInt(process.env.HEARTBEAT_INTERVAL_MS ?? '', 10);
  // Clamp to [5s, 5min] — anything outside is almost certainly a mistake
  if (Number.isFinite(raw) && raw >= 5_000 && raw <= 300_000) return raw;
  return 30_000;
})();

function startHeartbeat(session: WorkerSession): void {
  if (session.heartbeatTimer) return;
  session.pongReceived = true;
  session.heartbeatTimer = setInterval(() => {
    if (!session.pongReceived) {
      console.log(`[gateway] No pong from ${session.nodeId ?? session.wsId}, terminating`);
      emitEvent('worker.heartbeat_miss', { node_id: session.nodeId });
      session.ws.terminate();
      return;
    }
    session.pongReceived = false;
    session.ws.ping();
  }, HEARTBEAT_INTERVAL_MS);
}

function refreshWorkerCount(): void {
  // Single source of truth for "workers currently authenticated"
  let online = 0;
  for (const s of sessions.values()) if (s.authenticated) online++;
  setWorkersOnline(online);
}

export function isNodeOnline(nodeId: string): boolean {
  const id = nodeMap.get(nodeId);
  if (!id) return false;
  const session = sessions.get(id);
  return session?.authenticated === true;
}

export function sendSpawn(
  nodeId: string,
  binary: string,
  args: string[] = [],
  taskId?: string,
  context?: string,
  opts?: { agentName?: string; interactive?: boolean },
): boolean {
  const id = nodeMap.get(nodeId);
  if (!id) return false;
  const session = sessions.get(id);
  if (!session?.authenticated) return false;
  if (taskId) {
    activeTaskByNode.set(nodeId, taskId);
    taskTtyCapture.set(taskId, '');
  }
  const msg: SpawnParams = {
    binary,
    args,
    agentName: opts?.agentName,
    taskId,
    context,
    interactive: opts?.interactive,
  };
  sendJson(session.ws, makeRpc('spawn', msg));
  return true;
}

/**
 * Synchronously terminate and purge a revoked worker's live WebSocket so it
 * can no longer send RPCs or hold sessions (V8 / SEC-02).
 */
export function disconnectNode(nodeId: string, reason = 'Node revoked'): boolean {
  const wsId = nodeMap.get(nodeId);
  nodeMap.delete(nodeId);
  activeTaskByNode.delete(nodeId);
  const killTimer = pendingKills.get(nodeId);
  if (killTimer) {
    clearTimeout(killTimer);
    pendingKills.delete(nodeId);
  }
  clearActiveSession(nodeId);
  if (!wsId) return false;
  const session = sessions.get(wsId);
  if (!session) return false;
  session.authenticated = false;
  if (session.heartbeatTimer) clearInterval(session.heartbeatTimer);
  if (session.authTimer) clearTimeout(session.authTimer);
  sessions.delete(wsId);
  try {
    session.ws.close(4403, reason);
    session.ws.terminate();
  } catch { /* already closed */ }
  refreshWorkerCount();
  for (const cb of agentChangeCallbacks) {
    try { cb(); } catch { /* isolate */ }
  }
  return true;
}

export function setActiveSession(nodeId: string, chatId: number, agentName?: string): void {
  const sessionId = `sess_${randomBytes(4).toString('hex')}`;
  upsertSession(sessionId, nodeId, chatId, agentName);
}

export function getActiveSession(nodeId: string): ActiveSession | undefined {
  const row = getSessionByNodeId(nodeId);
  if (!row) return undefined;
  return { nodeId: row.node_id, chatId: row.chat_id, agentName: row.agent_name ?? undefined };
}

export function clearActiveSession(nodeId: string): void {
  deleteSessionByNodeId(nodeId);
}

export function getActiveSessionByChatId(chatId: number): ActiveSession | undefined {
  const row = getSessionByChatId(chatId);
  if (!row) return undefined;
  return { nodeId: row.node_id, chatId: row.chat_id, agentName: row.agent_name ?? undefined };
}

export function sendTtyInput(nodeId: string, data: string): boolean {
  const id = nodeMap.get(nodeId);
  if (!id) return false;
  const session = sessions.get(id);
  if (!session?.authenticated) return false;
  session.ws.send(Buffer.from(data), { binary: true });
  touchSession(nodeId);
  return true;
}

export function setDefaultAgent(chatId: number, agentName: string): void {
  upsertDefaultAgent(chatId, agentName);
}

export function getDefaultAgent(chatId: number): string | undefined {
  return getDefaultAgentByChatId(chatId)?.agent_name;
}

export function clearDefaultAgent(chatId: number): void {
  deleteDefaultAgentByChatId(chatId);
}

export function onTtyOutput(callback: TtyCallback): void {
  ttyOutputCallbacks.push(callback);
}

/** Subscribe to structured worker output. Returns an unsubscribe function. */
export function onStructuredOutput(callback: StructuredOutputCallback): () => void {
  structuredOutputCallbacks.push(callback);
  return () => {
    const i = structuredOutputCallbacks.indexOf(callback);
    if (i >= 0) structuredOutputCallbacks.splice(i, 1);
  };
}

// ---------------------------------------------------------------------------
// Cancelling a running task (AR-6)
//
// The worker answers `kill` by killing the process, whose exit then arrives as
// an `exit` RPC. That exit belongs to the cancelled task, so it must not be
// applied to whatever task runs next on the node. We remember the pending
// kill and consume it when the exit arrives. If no exit arrives (process
// already gone, unresponsive worker) a fallback ends the session so the queue
// does not stall.
// ---------------------------------------------------------------------------

const pendingKills = new Map<string, ReturnType<typeof setTimeout>>();
const KILL_EXIT_GRACE_MS = 30_000;

/** End a node's active session and let listeners advance its queue. */
function endActiveSession(nodeId: string, exitCode: number): void {
  activeTaskByNode.delete(nodeId);
  clearActiveSession(nodeId);
  for (const cb of sessionEndCallbacks) {
    try { cb(nodeId, exitCode); } catch { /* isolate */ }
  }
}

/**
 * Ask a node to kill its running process because its task was cancelled.
 * Returns false if the node is not connected.
 */
export function killForCancel(nodeId: string): boolean {
  const wsId = nodeMap.get(nodeId);
  const session = wsId ? sessions.get(wsId) : undefined;
  if (!session?.authenticated) return false;
  sendJson(session.ws, makeRpc('kill', {}));
  const prev = pendingKills.get(nodeId);
  if (prev) clearTimeout(prev);
  const fallback = setTimeout(() => {
    if (!pendingKills.delete(nodeId)) return;
    console.warn(`[gateway] No exit from ${nodeId} ${KILL_EXIT_GRACE_MS / 1000}s after kill — ending session`);
    endActiveSession(nodeId, 137);
  }, KILL_EXIT_GRACE_MS);
  fallback.unref();
  pendingKills.set(nodeId, fallback);
  return true;
}

export function onSessionEnd(callback: SessionEndCallback): void {
  sessionEndCallbacks.push(callback);
}

export function onAgentChange(callback: AgentChangeCallback): void {
  agentChangeCallbacks.push(callback);
}

export function onPairingRequest(callback: PairingRequestCallback): void {
  pairingRequestCallbacks.push(callback);
}

export function onWorkerOnline(callback: WorkerOnlineCallback): void {
  workerOnlineCallbacks.push(callback);
}

export function createGateway(
  port: number,
  bot: Bot | null,
  allowedUserId: number,
  wsSecret?: string
): WebSocketServer {
  const wss = new WebSocketServer({
    port,
    maxPayload: 1_048_576, // 1MB max per message
    verifyClient: ({ origin, req }, done) => {
      // Reject browser-originated WebSocket upgrades before handshake completes (CSWSH, SEC-14).
      if (origin || req.headers.origin) {
        console.warn(`[gateway] Upgrade rejected: unexpected Origin header from ${req.socket.remoteAddress}`);
        done(false, 403, 'Browser origins are not allowed');
        return;
      }
      done(true);
    },
  });

  wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
    // Reject browser-originated WebSocket upgrades (CSWSH protection, SEC-14).
    // Workers are native/Node clients and never send a browser Origin header.
    if (req.headers.origin) {
      console.warn(`[gateway] Connection rejected: unexpected Origin header from ${req.socket.remoteAddress}`);
      ws.close(4403, 'Browser origins are not allowed');
      return;
    }

    if (sessions.size >= MAX_WS_CONNECTIONS) {
      console.warn(`[gateway] Connection rejected: max concurrent sockets (${MAX_WS_CONNECTIONS}) reached`);
      ws.close(4429, 'Too many connections');
      return;
    }

    if (isRateLimited(req.socket.remoteAddress)) {
      console.warn(`[gateway] Connection rejected: rate limited ${req.socket.remoteAddress}`);
      ws.close(4429, 'Too many failed auth attempts');
      return;
    }

    if (wsSecret) {
      const token = req.headers['x-ws-secret'];
      const tokenStr = Array.isArray(token) ? token[0] : token;
      const valid = Boolean(tokenStr) && safeSecretEqual(tokenStr!, wsSecret);
      if (!valid) {
        recordAuthFailureIp(req.socket.remoteAddress);
        incAuthFailure();
        console.warn(`[gateway] Connection rejected: invalid WS_SECRET from ${req.socket.remoteAddress}`);
        ws.close(4401, 'Invalid or missing WS_SECRET');
        return;
      }
    }

    const connId = randomBytes(8).toString('hex');
    const session: WorkerSession = {
      ws,
      wsId: connId,
      authenticated: false,
      remoteAddress: req.socket.remoteAddress,
      hasProxyHeaders: hasProxyHeaders(req),
    };
    // Close sockets that never authenticate or submit a pair request (SEC-14).
    session.authTimer = setTimeout(() => {
      if (!session.authenticated && !pendingPairs.has(connId)) {
        console.warn(`[gateway] Closing unauthenticated socket ${connId.slice(0, 8)} (auth timeout)`);
        ws.close(4408, 'Authentication timeout');
      }
    }, AUTH_TIMEOUT_MS);
    session.authTimer.unref();
    sessions.set(connId, session);

    // Pong handler for heartbeat
    ws.on('pong', () => {
      session.pongReceived = true;
    });

    ws.on('message', async (data, isBinary) => {
      if (isBinary) {
        // Binary frames = TTY data; only accept from authenticated workers
        if (session.authenticated && session.nodeId) {
          const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
          appendTtyCapture(session.nodeId, buf);
          for (const cb of ttyOutputCallbacks) {
            try { cb(session.nodeId, buf); } catch { /* isolate */ }
          }
          touchSession(session.nodeId);
        }
        return;
      }
      let rpcReq: JsonRpcRequest;
      try {
        rpcReq = JSON.parse(data.toString()) as JsonRpcRequest;
      } catch {
        ws.send(JSON.stringify(makeError(undefined, -32700, 'Parse error')));
        return;
      }
      try {
        await handleMessage(connId, session, rpcReq, bot, allowedUserId);
      } catch (err) {
        console.error('[gateway] Error handling RPC message:', err);
        try {
          sendJson(ws, makeError(rpcReq.id, -32603, 'Internal error'));
        } catch { /* socket may already be closed */ }
      }
    });

    ws.on('close', () => {
      if (session.heartbeatTimer) clearInterval(session.heartbeatTimer);
      if (session.authTimer) clearTimeout(session.authTimer);
      pendingPairs.delete(connId);
      if (session.nodeId) {
        const disconnectedNodeId = session.nodeId;
        // Only clean up node state if THIS socket is still the active owner for
        // `disconnectedNodeId`. Otherwise a superseded socket's async close event
        // would evict the NEW live worker (RT-02 / SEC-14)!
        const isCurrentOwner = nodeMap.get(disconnectedNodeId) === connId;
        if (isCurrentOwner) {
          const active = getActiveSession(disconnectedNodeId);
          nodeMap.delete(disconnectedNodeId);
          if (session.authenticated) {
            const n = getNodeById(disconnectedNodeId);
            emitEvent('worker.offline', { node_id: disconnectedNodeId, name: n?.name });
          }
          refreshWorkerCount();
          for (const cb of agentChangeCallbacks) {
            try { cb(); } catch { /* isolate */ }
          }

          if (active) {
            if (active.chatId > 0) {
              bot?.api.sendMessage(active.chatId, `⚠️ Worker disconnected. Waiting 60s for reconnect...`, { parse_mode: 'HTML' }).catch(() => {});
            }
            setTimeout(() => {
              if (isNodeOnline(disconnectedNodeId)) {
                if (active.chatId > 0) {
                  bot?.api.sendMessage(active.chatId, `✅ Worker reconnected.`, { parse_mode: 'HTML' }).catch(() => {});
                }
                return;
              }
              // Still offline — fail any orphaned running tasks and clear session (RT-05).
              const running = getRunningTasksByNodeId(disconnectedNodeId);
              for (const task of running) {
                taskTtyCapture.delete(task.task_id);
                updateTaskStatus(task.task_id, 'failed', { error: 'Worker disconnected' });
              }
              const stillActive = getActiveSession(disconnectedNodeId);
              if (stillActive) {
                const label = stillActive.agentName ? `Agent <code>${escapeHtml(stillActive.agentName)}</code>` : 'Session';
                if (stillActive.chatId > 0) {
                  bot?.api.sendMessage(stillActive.chatId, `❌ ${label} — worker did not reconnect.`, { parse_mode: 'HTML' }).catch(() => {});
                }
                endActiveSession(disconnectedNodeId, 1);
              }
            }, 60_000).unref();
          }
        } else {
          refreshWorkerCount();
        }
      }
      sessions.delete(connId);
    });
  });

  // Session timeout checker — clean up abandoned sessions
  const SESSION_TIMEOUT_MS = parseInt(process.env.SESSION_TIMEOUT_MS ?? '', 10) || 30 * 60 * 1000;
  const timeoutSweep = setInterval(() => {
    const allSessions = getAllSessions();
    const now = Date.now();
    for (const row of allSessions) {
      const lastActivity = new Date(row.last_activity_at + 'Z').getTime();
      if (now - lastActivity > SESSION_TIMEOUT_MS) {
        // Skip timeout if there are actively running tasks on this node
        const running = getRunningTasksByNodeId(row.node_id);
        if (running.length > 0) {
          touchSession(row.node_id); // extend while tasks are running
          continue;
        }
        // Send kill to worker if online
        const wsId = nodeMap.get(row.node_id);
        if (wsId) {
          const workerSession = sessions.get(wsId);
          if (workerSession?.authenticated) {
            sendJson(workerSession.ws, makeRpc('kill', {}));
          }
        }
        // Notify user (Telegram chats only — never chat_id=0)
        const label = row.agent_name ? `Agent <code>${escapeHtml(row.agent_name)}</code>` : 'Session';
        if (row.chat_id > 0) {
          bot?.api.sendMessage(row.chat_id, `${label} timed out after inactivity.`, { parse_mode: 'HTML' }).catch(() => {});
        }
        clearActiveSession(row.node_id);
        console.log(`[gateway] Session on ${row.node_id} timed out`);
      }
    }
  }, 60_000);
  // The WebSocket server keeps the process alive; this sweep should not, so
  // the gateway can be shut down cleanly (tests, graceful stop).
  timeoutSweep.unref();
  wss.on('close', () => clearInterval(timeoutSweep));

  console.log(`[gateway] WebSocket server listening on port ${port}`);
  return wss;
}

async function handleMessage(
  connId: string,
  session: WorkerSession,
  req: JsonRpcRequest,
  bot: Bot | null,
  allowedUserId: number
): Promise<void> {
  deleteExpiredPairCodes();

  switch (req.method) {
    case 'pair': {
      const params = req.params as PairParams;
      if (!params?.code || !params?.publicKey) {
        sendJson(session.ws, makeError(req.id, -32602, 'Invalid params'));
        return;
      }
      if (!isValidEd25519SpkiHex(params.publicKey)) {
        sendJson(session.ws, makeError(req.id, -32602, 'Invalid Ed25519 SPKI public key'));
        return;
      }
      const codeRow = getPairCode(params.code);
      if (!codeRow || new Date(codeRow.expires_at) < new Date()) {
        if (codeRow) deletePairCode(params.code);
        recordAuthFailureIp(session.remoteAddress);
        incAuthFailure();
        sendJson(session.ws, makeError(req.id, -32001, 'Invalid or expired pairing code'));
        return;
      }
      const cleanName = sanitizeText(params.name ?? '', LIMITS.nodeName).value;
      const cleanDesc = sanitizeText(params.description ?? '', LIMITS.nodeDescription).value;
      pendingPairs.set(connId, {
        wsId: connId,
        code: params.code,
        publicKey: params.publicKey,
        name: cleanName,
        description: cleanDesc,
      });
      deletePairCode(params.code);

      // Auto-approve only for direct loopback connections with no proxy headers (V10).
      const autoApprove =
        process.env.AUTO_APPROVE_LOOPBACK === '1' &&
        isStrictLoopbackAddr(session.remoteAddress) &&
        !session.hasProxyHeaders;
      if (autoApprove) {
        console.log(`[gateway] Auto-approving loopback pairing for ${cleanName || connId.slice(0, 8)}`);
        const nodeId = approvePair(connId);
        if (!nodeId) {
          sendJson(session.ws, makeError(req.id, -32002, 'Auto-approve failed'));
        }
        break;
      }

      // Notify management interface(s) about the pairing request
      if (pairingRequestCallbacks.length > 0) {
        for (const cb of pairingRequestCallbacks) cb(connId, cleanName, cleanDesc);
      } else {
        console.warn('[gateway] Pairing request received but no management interface registered');
        sendJson(session.ws, makeError(req.id, -32002, 'No management interface available'));
        pendingPairs.delete(connId);
      }
      break;
    }

    case 'auth': {
      const params = req.params as AuthRequestParams;
      if (!params?.nodeId) {
        sendJson(session.ws, makeError(req.id, -32602, 'Invalid params'));
        return;
      }
      const node = getNodeById(params.nodeId);
      if (!node) {
        sendJson(session.ws, makeError(req.id, -32003, 'Unknown node'));
        return;
      }
      const challenge = randomBytes(32).toString('hex');
      session.challenge = challenge;
      session.nodeId = params.nodeId;
      sendJson(session.ws, makeRpc('auth_challenge', { challenge }));
      break;
    }

    case 'auth_response': {
      const params = req.params as AuthResponseParams;
      if (!params?.nodeId || !params?.challenge || !params?.signature) {
        sendJson(session.ws, makeError(req.id, -32602, 'Invalid params'));
        return;
      }
      // Verify nodeId matches what was set during auth request
      if (params.nodeId !== session.nodeId) {
        sendJson(session.ws, makeError(req.id, -32004, 'NodeId mismatch'));
        return;
      }
      if (!session.challenge || session.challenge !== params.challenge) {
        sendJson(session.ws, makeError(req.id, -32004, 'Challenge mismatch'));
        return;
      }
      const node = getNodeById(params.nodeId);
      if (!node || !node.approved) {
        sendJson(session.ws, makeError(req.id, -32003, 'Unknown or revoked node'));
        return;
      }
      try {
        const publicKeyBuf = Buffer.from(node.public_key, 'hex');
        const signatureBuf = Buffer.from(params.signature, 'hex');
        const challengeBuf = Buffer.from(params.challenge, 'hex');
        const valid = cryptoVerify(
          null,
          challengeBuf,
          { key: publicKeyBuf, format: 'der', type: 'spki' },
          signatureBuf
        );
        if (!valid) {
          session.challenge = undefined;
          recordAuthFailureIp(session.remoteAddress);
          incAuthFailure();
          emitEvent('worker.auth_fail', { node_id: params.nodeId, detail: 'invalid signature' });
          sendJson(session.ws, makeResult(req.id, { success: false, error: 'Invalid signature' }));
          return;
        }
        // Terminate any existing session for this nodeId (prevent dual-session takeover)
        const existingWsId = nodeMap.get(params.nodeId);
        if (existingWsId && existingWsId !== connId) {
          const oldSession = sessions.get(existingWsId);
          if (oldSession) {
            oldSession.authenticated = false;
            if (oldSession.heartbeatTimer) clearInterval(oldSession.heartbeatTimer);
            oldSession.ws.close(4409, 'Superseded by new connection');
          }
        }
        session.authenticated = true;
        session.challenge = undefined;
        if (session.authTimer) clearTimeout(session.authTimer);
        nodeMap.set(params.nodeId, connId);
        startHeartbeat(session);
        sendJson(session.ws, makeResult(req.id, { success: true }));

        // Reconcile orphaned running tasks when a worker reconnects after killing
        // its child process on disconnect — prevents permanent worker wedge (RT-05).
        const reportedActive = new Set(Array.isArray(params.activeTaskIds) ? params.activeTaskIds : []);
        const staleRunning = getRunningTasksByNodeId(params.nodeId).filter(t => !reportedActive.has(t.task_id));
        if (staleRunning.length > 0) {
          for (const t of staleRunning) {
            taskTtyCapture.delete(t.task_id);
            updateTaskStatus(t.task_id, 'failed', { error: 'Worker disconnected before task completed' });
          }
          activeTaskByNode.delete(params.nodeId);
          clearActiveSession(params.nodeId);
        }

        emitEvent('worker.online', { node_id: params.nodeId, name: node.name });
        incReconnect();
        refreshWorkerCount();
        for (const cb of workerOnlineCallbacks) {
          try { cb(params.nodeId); } catch { /* isolate */ }
        }
      } catch (err) {
        session.challenge = undefined;
        recordAuthFailureIp(session.remoteAddress);
        console.error('[gateway] Signature verification failed for node', params.nodeId);
        incAuthFailure();
        emitEvent('worker.auth_fail', { node_id: params.nodeId });
        sendJson(session.ws, makeError(req.id, -32005, 'Verification failed'));
      }
      break;
    }

    case 'spawn_result': {
      if (!session.authenticated) return;
      const params = req.params as SpawnResult;
      console.log(`[gateway] spawn_result from node ${session.nodeId}: success=${params.success}`);
      if (!params.success && session.nodeId) {
        // Mark running tasks as failed
        const runningTasks = getRunningTasksByNodeId(session.nodeId);
        for (const task of runningTasks) {
          taskTtyCapture.delete(task.task_id);
          updateTaskStatus(task.task_id, 'failed', { error: params.error ?? 'Spawn failed' });
        }
        const active = getActiveSession(session.nodeId);
        if (active && active.chatId > 0) {
          const label = active.agentName ? `Agent <code>${escapeHtml(active.agentName)}</code>` : 'Process';
          const reason = params.error ? `: ${escapeHtml(params.error)}` : '';
          bot?.api.sendMessage(active.chatId, `❌ ${label} failed to start${reason}`, { parse_mode: 'HTML' }).catch(() => {});
        }
        // Always end active session & notify listeners so queued tasks drain (RT-07).
        endActiveSession(session.nodeId, 1);
      }
      break;
    }

    case 'exit': {
      if (!session.authenticated) return;
      const params = req.params as ExitParams;
      console.log(`[gateway] exit from node ${session.nodeId}: code=${params.code}`);
      if (session.nodeId) {
        // Exit of a process we killed because its task was cancelled: the task
        // is already 'cancelled'; just end the session so the queue advances.
        const killTimer = pendingKills.get(session.nodeId);
        if (killTimer) {
          clearTimeout(killTimer);
          pendingKills.delete(session.nodeId);
          endActiveSession(session.nodeId, params.code);
          break;
        }
        // SDK exit-race guard: if a worker sends `exit` with a taskId that
        // already finished via structured `output(result/error)`, OR if the
        // node currently has a DIFFERENT active task running, ignore the stale exit.
        const currentTaskId = activeTaskByNode.get(session.nodeId);
        if (params.taskId && recentlyCompletedByOutput.has(params.taskId)) {
          recentlyCompletedByOutput.delete(params.taskId);
          break;
        }
        if (params.taskId && currentTaskId && params.taskId !== currentTaskId) {
          break;
        }
        // Also guard legacy workers omitting params.taskId: if no running tasks
        // exist on this node, do not touch anything.
        const runningTasks = getRunningTasksByNodeId(session.nodeId);
        if (runningTasks.length === 0 && !getActiveSession(session.nodeId)) {
          break;
        }

        const active = getActiveSession(session.nodeId);
        if (active && active.chatId > 0) {
          const label = active.agentName ? `Agent <code>${escapeHtml(active.agentName)}</code>` : 'Session';
          const codeStr = params.code === 0 ? 'normally' : `with code ${params.code}`;
          bot?.api.sendMessage(active.chatId, `${label} exited ${codeStr}.`, { parse_mode: 'HTML' }).catch(() => {});
        }
        // Mark running tasks on this node as complete/failed, saving captured
        // cleaned PTY output so stock workers return real results to MCP/A2A (V13).
        for (const task of runningTasks) {
          if (params.taskId && task.task_id !== params.taskId) continue;
          const captured = consumeTtyCapture(task.task_id);
          if (params.code === 0) {
            updateTaskStatus(task.task_id, 'complete', captured !== undefined ? { result_summary: captured } : undefined);
          } else {
            updateTaskStatus(task.task_id, 'failed', {
              error: `Process exited with code ${params.code}`,
              ...(captured !== undefined ? { result_summary: captured } : {}),
            });
          }
        }
        endActiveSession(session.nodeId, params.code);
      }
      break;
    }

    case 'output': {
      if (!session.authenticated || !session.nodeId) return;
      const params = req.params as OutputParams;
      // Validate required fields
      if (!params?.taskId || !params?.type || !params?.payload) {
        console.warn('[gateway] Malformed output message, ignoring');
        break;
      }
      // Strictly verify the task exists, belongs to this worker, AND is actively
      // running — blocks forging pending_approval/queued/historical tasks (SEC-12).
      const taskForOutput = getTask(params.taskId);
      if (!taskForOutput) {
        console.warn(`[gateway] Node ${session.nodeId} sent output for unknown task ${params.taskId}, ignoring`);
        break;
      }
      if (taskForOutput.node_id !== session.nodeId) {
        console.warn(`[gateway] Node ${session.nodeId} sent output for task owned by ${taskForOutput.node_id}, ignoring`);
        break;
      }
      if (taskForOutput.status !== 'running') {
        break;
      }
      // Update task status based on output type (cap text size to MAX_RESULT_BYTES)
      if (params.type === 'result') {
        const payload = params.payload as { text?: string };
        const text = truncateText(typeof payload.text === 'string' ? payload.text : '');
        taskTtyCapture.delete(params.taskId);
        markCompletedByOutput(params.taskId);
        updateTaskStatus(params.taskId, 'complete', { result_summary: text });
      } else if (params.type === 'error') {
        const payload = params.payload as { message?: string };
        const message = truncateText(typeof payload.message === 'string' ? payload.message : 'Unknown error', 4096);
        taskTtyCapture.delete(params.taskId);
        markCompletedByOutput(params.taskId);
        updateTaskStatus(params.taskId, 'failed', { error: message });
      }
      // Forward to callback (bot.ts / mcp progress / cli)
      for (const cb of structuredOutputCallbacks) {
        try { cb(session.nodeId, params); } catch { /* isolate */ }
      }
      // Clear session and process queue on terminal output types
      if (params.type === 'result' || params.type === 'error') {
        endActiveSession(session.nodeId, params.type === 'result' ? 0 : 1);
      }
      break;
    }

    case 'declare': {
      if (!session.authenticated || !session.nodeId) {
        sendJson(session.ws, makeError(req.id, -32006, 'Not authenticated'));
        return;
      }
      const node = getNodeById(session.nodeId);
      if (!node || !node.approved) {
        disconnectNode(session.nodeId, 'Node revoked');
        return;
      }
      const params = (req.params ?? {}) as DeclareParams;
      if (Array.isArray(params.agents) && params.agents.length > MAX_AGENTS_PER_NODE) {
        sendJson(session.ws, makeError(req.id, -32602, `Too many agents (max ${MAX_AGENTS_PER_NODE})`));
        return;
      }
      // Sanitize + apply to the registry (declare.ts). Rejected or cleaned
      // agents are reported back so the worker operator sees why.
      const outcome = processDeclaration(session.nodeId, params);
      const pv = params.protocolVersion ?? 1;
      console.log(`[gateway] Node ${session.nodeId} declared ${outcome.accepted.length} agent(s), protocol v${pv}`);

      sendJson(session.ws, makeResult(req.id, {
        success: true,
        accepted: outcome.accepted,
        ...(outcome.rejected.length ? { rejected: outcome.rejected } : {}),
        ...(outcome.modified.length ? { sanitized: outcome.modified } : {}),
        ...(outcome.pendingReview.length ? { pendingReview: outcome.pendingReview } : {}),
      }));
      for (const cb of agentChangeCallbacks) {
        try { cb(); } catch { /* isolate */ }
      }
      break;
    }

    default:
      sendJson(session.ws, makeError(req.id, -32601, 'Method not found'));
  }
}

export function approvePair(connId: string): string | null {
  const pending = pendingPairs.get(connId);
  if (!pending) return null;
  pendingPairs.delete(connId);
  const nodeId = `node_${randomBytes(4).toString('hex')}`;
  insertNode(nodeId, pending.publicKey, pending.name, pending.description);
  const session = sessions.get(connId);
  if (session) {
    if (session.authTimer) clearTimeout(session.authTimer);
    session.nodeId = nodeId;
    session.authenticated = true;
    nodeMap.set(nodeId, connId);
    startHeartbeat(session);
    sendJson(session.ws, makeRpc('pair_result', { nodeId, success: true }));
    emitEvent('worker.online', { node_id: nodeId, name: pending.name, detail: 'paired' });
    refreshWorkerCount();
    for (const cb of workerOnlineCallbacks) {
      try { cb(nodeId); } catch { /* isolate */ }
    }
  }
  return nodeId;
}

export function rejectPair(connId: string): void {
  const pending = pendingPairs.get(connId);
  if (!pending) return;
  pendingPairs.delete(connId);
  const session = sessions.get(connId);
  if (session) {
    sendJson(session.ws, makeRpc('pair_result', { success: false, error: 'Rejected by admin' }));
    session.ws.close();
  }
}
