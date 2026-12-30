/**
 * Headless Unix Admin Socket Server (`$ANYAGENT_HUB_DIR/run/admin.sock`, mode 0600).
 *
 * Exposes a versioned `/v1/*` JSON Admin API + `/v1/events` SSE stream so:
 *   1. `anyagent ctl` operates the Hub cleanly without stdin/TTY coupling (V1/V2/V14).
 *   2. Modular Chat Plugins & Phase 4's Operator Console share one control plane.
 */

import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'http';
import { existsSync, mkdirSync, unlinkSync, chmodSync } from 'fs';
import { dirname } from 'path';
import { adminSocketPath } from './paths.js';
import { getBuildInfo } from './build-info.js';
import { getHubIdentity } from './hub-identity.js';
import { createJoinOffer, detectDefaultHubWsUrl } from './join.js';
import { eventBus } from './event-bus.js';
import { scheduler } from './scheduler.js';
import { recentAudit, recordAudit } from './audit.js';
import {
  getAllNodes, getNodeById, getAllAgents, getAgentByNameAndAlias, nodeDisplayAlias,
  insertTask, getTask, getRecentTasks, getPendingApprovalTasks, getApprovalMode, setApprovalMode,
} from './db.js';
import {
  createTaskId, findAgentByCapability, resolveShortFormAgent, startAgentForTask,
  waitForTerminal, cancelTask, handleApprovalDecision, revokeWorker,
  isHubPaused, setHubPaused, panicStopAll,
  listApprovalPolicies, insertApprovalPolicy, deleteApprovalPolicy,
  sendTtyInput, getTaskLiveOutput,
} from './manager.js';
import { isNodeOnline, listPendingPairings, decidePendingPairing } from './gateway.js';
import { listPendingReviews, approvePendingAgent, rejectPendingAgent } from './declare.js';
import { createToken, listTokens, revokeToken, TokenError } from './tokens.js';
import { createMagicLink } from './console-auth.js';
import { getCedarPolicySource, setCedarPolicySource } from './cedar.js';
import { getTelemetrySnapshot, renderPrometheusMetrics } from './otel.js';
import { getAllRbacRoles, isValidRole, removePrincipalRole, setPrincipalRole } from './enterprise-auth.js';
import { runCouncil, runFallbackChain, runPipeline, type PipelineStepSpec } from './orchestrator.js';
import { listMemories, removeMemory, saveMemory, searchMemories } from './memory.js';
import { createScheduledJob, deleteScheduledJob, listScheduledJobs, triggerScheduledJobNow } from './cron.js';
import { getPrivacyShieldMode, setPrivacyShieldMode, type PrivacyShieldMode } from './privacy-shield.js';
import { getInjectionGuardMode, setInjectionGuardMode, type InjectionGuardMode } from './injection-guard.js';
import { getRecentReceipts, verifyReceiptChain } from './receipts.js';
import type { PolicyAction, TaskSource } from './types.js';

const MAX_BODY_BYTES = 1_048_576;

export interface AdminSocketOptions {
  socketPath?: string;
  wsPort?: number;
  wsSecret?: string;
  useTls?: boolean;
  consoleUrl?: string;
}

export interface AdminSocketHandle {
  socketPath: string;
  server: Server;
  close(): Promise<void>;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent || res.destroyed) return;
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    total += buf.length;
    if (total > MAX_BODY_BYTES) throw new Error('Body too large');
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf-8').trim();
  if (!raw) return {};
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Expected JSON object body');
  }
  return parsed as Record<string, unknown>;
}

export async function startAdminSocket(opts: AdminSocketOptions = {}): Promise<AdminSocketHandle> {
  const sockPath = opts.socketPath ?? adminSocketPath();
  const wsPort = opts.wsPort ?? parseInt(process.env.WS_PORT ?? '8080', 10);
  const wsSecret = opts.wsSecret ?? process.env.WS_SECRET;
  const useTls = opts.useTls ?? Boolean(process.env.TLS_CERT_FILE && process.env.TLS_KEY_FILE);

  mkdirSync(dirname(sockPath), { recursive: true, mode: 0o700 });
  if (existsSync(sockPath)) {
    try { unlinkSync(sockPath); } catch { /* ignore stale unlink race */ }
  }

  const sseClients = new Set<ServerResponse>();

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const method = req.method ?? 'GET';
    const urlObj = new URL(req.url ?? '/', 'http://localhost');
    const pathname = urlObj.pathname;

    try {
      // --- SSE live event stream ---
      if (method === 'GET' && pathname === '/v1/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });
        res.write(`event: connected\ndata: ${JSON.stringify({ fleetRevision: eventBus.getFleetRevision() })}\n\n`);
        sseClients.add(res);
        const unsub = eventBus.onAny((env) => {
          if (res.destroyed) return;
          res.write(`event: ${env.event}\ndata: ${JSON.stringify(env)}\n\n`);
        });
        const keepalive = setInterval(() => {
          if (!res.destroyed) res.write(': keepalive\n\n');
        }, 15_000);
        keepalive.unref();
        req.on('close', () => {
          clearInterval(keepalive);
          unsub();
          sseClients.delete(res);
        });
        return;
      }

      // --- Health & Status ---
      if (method === 'GET' && pathname === '/v1/health') {
        const nodes = getAllNodes();
        const onlineCount = nodes.filter(n => isNodeOnline(n.node_id)).length;
        sendJson(res, 200, {
          ok: true,
          version: getBuildInfo().version,
          paused: isHubPaused(),
          fleetRevision: eventBus.getFleetRevision(),
          hubFingerprint: getHubIdentity().fingerprint,
          workersOnline: onlineCount,
          workersTotal: nodes.length,
          activeLeases: scheduler.getAllLeases().length,
          storage: { backend: 'sqlite', connected: true },
        });
        return;
      }

      if (method === 'GET' && pathname === '/v1/status') {
        const nodes = getAllNodes();
        const workers = nodes.map(n => ({
          nodeId: n.node_id,
          alias: nodeDisplayAlias(n),
          name: n.name,
          description: n.description,
          online: isNodeOnline(n.node_id),
          maxConcurrency: scheduler.getNodeMaxConcurrency(n.node_id),
          activeSlots: scheduler.getActiveSlotCount(n.node_id),
        }));
        sendJson(res, 200, {
          version: getBuildInfo().version,
          paused: isHubPaused(),
          approvalMode: getApprovalMode(0),
          fleetRevision: eventBus.getFleetRevision(),
          hubFingerprint: getHubIdentity().fingerprint,
          workers,
          agentsCount: getAllAgents().length,
          pendingApprovals: getPendingApprovalTasks(20).length,
          pendingReviews: listPendingReviews().length,
          activeLeases: scheduler.getAllLeases(),
        });
        return;
      }

      // --- Workers ---
      if (method === 'GET' && pathname === '/v1/workers') {
        const workers = getAllNodes().map(n => ({
          nodeId: n.node_id,
          alias: nodeDisplayAlias(n),
          name: n.name,
          description: n.description,
          online: isNodeOnline(n.node_id),
          maxConcurrency: scheduler.getNodeMaxConcurrency(n.node_id),
          activeSlots: scheduler.getActiveSlotCount(n.node_id),
          leases: scheduler.getNodeLeases(n.node_id),
          createdAt: n.created_at,
        }));
        sendJson(res, 200, { workers });
        return;
      }

      const revokeWorkerMatch = pathname.match(/^\/v1\/workers\/([^/]+)\/revoke$/);
      if (method === 'POST' && revokeWorkerMatch) {
        const nodeId = decodeURIComponent(revokeWorkerMatch[1]);
        const ok = revokeWorker(nodeId);
        recordAudit({ action: 'worker.revoke', surface: 'ctl', target: nodeId, outcome: ok ? 'ok' : 'error' });
        sendJson(res, ok ? 200 : 404, ok ? { ok: true, nodeId } : { error: 'Worker not found' });
        return;
      }

      // --- Agents ---
      if (method === 'GET' && pathname === '/v1/agents') {
        const agents = getAllAgents().map(a => {
          const node = getNodeById(a.node_id);
          return {
            id: a.id,
            name: a.name,
            nodeId: a.node_id,
            nodeAlias: node ? nodeDisplayAlias(node) : a.node_id.slice(0, 12),
            driver: a.driver ?? 'exec',
            binary: a.binary,
            description: a.description,
            capabilities: JSON.parse(a.capabilities || '[]'),
            concurrency: a.concurrency ?? 1,
            resourceLock: a.resource_lock || undefined,
            sandbox: a.sandbox ?? 'standard',
            online: isNodeOnline(a.node_id),
            trusted: a.trusted === 1,
          };
        });
        sendJson(res, 200, { agents });
        return;
      }

      // --- Tasks ---
      if (method === 'GET' && pathname === '/v1/tasks') {
        const limit = Math.max(1, Math.min(200, parseInt(urlObj.searchParams.get('limit') ?? '20', 10) || 20));
        sendJson(res, 200, { tasks: getRecentTasks(limit) });
        return;
      }

      if (method === 'POST' && pathname === '/v1/tasks') {
        const body = await readJsonBody(req);
        const intent = typeof body.intent === 'string' ? body.intent.trim() : '';
        if (!intent) {
          sendJson(res, 400, { error: 'Missing required "intent" string' });
          return;
        }
        const agentSpec = typeof body.agent === 'string' ? body.agent.trim() : '';
        const surface = (typeof body.surface === 'string' ? body.surface : 'ctl') as TaskSource;
        const rawTimeout = typeof body.timeoutMs === 'number' ? body.timeoutMs : (typeof body.timeout_ms === 'number' ? body.timeout_ms : 0);
        const timeoutMs = Math.max(0, Math.min(600_000, rawTimeout));
        const cwd = typeof body.cwd === 'string' && body.cwd.trim() ? body.cwd.trim() : undefined;
        const project = typeof body.project === 'string' && body.project.trim() ? body.project.trim() : undefined;
        const sessionId = typeof body.sessionId === 'string' && body.sessionId.trim()
          ? body.sessionId.trim()
          : (typeof body.session_id === 'string' && body.session_id.trim() ? body.session_id.trim() : undefined);
        const worktree = body.worktree === true;
        const verifyCmd = Array.isArray(body.verifyCmd)
          ? body.verifyCmd.map(String)
          : Array.isArray(body.verify_cmd)
            ? body.verify_cmd.map(String)
            : typeof body.verifyCmd === 'string'
              ? body.verifyCmd
              : undefined;
        const basePatch = typeof body.basePatch === 'string'
          ? body.basePatch
          : typeof body.base_patch === 'string'
            ? body.base_patch
            : undefined;

        let agent;
        let routingMethod: 'explicit' | 'matched' | 'single' | 'user_selected' = 'explicit';
        if (!agentSpec || agentSpec === 'route') {
          const routed = findAgentByCapability(intent, undefined, { cwd, project, sessionId });
          agent = routed.agent ?? routed.agents?.[0];
          routingMethod = routed.method === 'single' ? 'single' : 'matched';
          if (!agent) {
            sendJson(res, 503, { error: 'No online agents available' });
            return;
          }
        } else if (agentSpec.includes('@')) {
          const at = agentSpec.lastIndexOf('@');
          agent = getAgentByNameAndAlias(agentSpec.slice(0, at), agentSpec.slice(at + 1));
          if (!agent) {
            sendJson(res, 404, { error: `Agent "${agentSpec}" not found` });
            return;
          }
        } else {
          agent = resolveShortFormAgent(agentSpec, { cwd, project, sessionId });
          if (!agent) {
            sendJson(res, 404, { error: `Agent "${agentSpec}" not found` });
            return;
          }
        }

        const taskId = createTaskId();
        insertTask(taskId, surface, intent, -1, 0, undefined, {
          principalId: `admin:${surface}`,
          surface,
          conversationSessionId: sessionId,
        });
        const start = startAgentForTask(agent, taskId, intent, -1, routingMethod, {
          source: surface,
          principalId: `admin:${surface}`,
          allowContext: true,
          conversationSessionId: sessionId,
          cwd,
          project,
          worktree,
          verifyCmd,
          basePatch,
        });
        recordAudit({
          action: 'task.launch',
          surface,
          principal: `admin:${surface}`,
          taskId,
          agent: start.agentName,
          node: start.nodeAlias,
          intent,
          status: start.outcome,
          outcome: start.outcome === 'failed' || start.outcome === 'offline' || start.outcome === 'queue_full' ? 'error' : 'ok',
        });

        if (timeoutMs > 0 && (start.outcome === 'started' || start.outcome === 'queued')) {
          const finished = await waitForTerminal(taskId, timeoutMs);
          sendJson(res, 200, { ...start, task: finished ?? getTask(taskId) });
          return;
        }
        sendJson(res, start.outcome === 'offline' || start.outcome === 'failed' || start.outcome === 'queue_full' ? 409 : 200, {
          ...start,
          task: getTask(taskId),
        });
        return;
      }

      const taskCancelMatch = pathname.match(/^\/v1\/tasks\/([^/]+)\/cancel$/);
      if (method === 'POST' && taskCancelMatch) {
        const id = decodeURIComponent(taskCancelMatch[1]);
        const result = cancelTask(id, 'ctl');
        recordAudit({ action: 'task.cancel', surface: 'ctl', taskId: id, outcome: result.ok ? 'ok' : 'error' });
        sendJson(res, result.ok ? 200 : 400, result);
        return;
      }

      const taskApproveMatch = pathname.match(/^\/v1\/tasks\/([^/]+)\/approve$/);
      if (method === 'POST' && taskApproveMatch) {
        const id = decodeURIComponent(taskApproveMatch[1]);
        const body = await readJsonBody(req);
        const decision = body.decision === 'deny' || body.decision === 'trust' ? body.decision : 'approve';
        const resDec = handleApprovalDecision(id, decision);
        if (!resDec.ok) {
          sendJson(res, 404, { error: 'Pending approval task not found' });
          return;
        }
        let started = null;
        if ((decision === 'approve' || decision === 'trust') && resDec.agent && resDec.task) {
          started = startAgentForTask(resDec.agent, resDec.task.task_id, resDec.task.intent, resDec.task.chat_id ?? 0, resDec.task.routing_method ?? 'explicit', {
            source: resDec.task.source,
            tokenLabel: resDec.task.token_label,
          });
        }
        recordAudit({ action: `task.${decision}`, surface: 'ctl', taskId: id, agent: resDec.agentName, outcome: 'ok' });
        sendJson(res, 200, { ok: true, decision, taskId: id, started });
        return;
      }

      const taskDiffMatch = pathname.match(/^\/v1\/tasks\/([^/]+)\/diff$/);
      if (method === 'GET' && taskDiffMatch) {
        const id = decodeURIComponent(taskDiffMatch[1]);
        const task = getTask(id);
        if (!task) {
          sendJson(res, 404, { error: 'Task not found' });
          return;
        }
        const diff = task.worktree_diff ?? '';
        if (urlObj.searchParams.get('raw') === '1') {
          res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(diff);
          return;
        }
        sendJson(res, 200, {
          taskId: task.task_id,
          status: task.status,
          agent: task.agent_name,
          nodeId: task.node_id,
          hasDiff: diff.length > 0,
          diff,
          worktreeDiff: diff,
        });
        return;
      }

      const taskInputMatch = pathname.match(/^\/v1\/tasks\/([^/]+)\/input$/);
      if (method === 'POST' && taskInputMatch) {
        const id = decodeURIComponent(taskInputMatch[1]);
        const task = getTask(id);
        if (!task || task.status !== 'running' || !task.node_id) {
          sendJson(res, 409, { error: 'Task is not currently running on a worker' });
          return;
        }
        const body = await readJsonBody(req);
        const data = typeof body.data === 'string' ? body.data : '';
        if (!data) {
          sendJson(res, 400, { error: 'Missing required "data" string' });
          return;
        }
        const ok = sendTtyInput(task.node_id, data, task.task_id);
        sendJson(res, ok ? 200 : 409, ok ? { ok: true, taskId: id } : { error: 'Worker is offline' });
        return;
      }

      const taskGetMatch = pathname.match(/^\/v1\/tasks\/([^/]+)$/);
      if (method === 'GET' && taskGetMatch) {
        const id = decodeURIComponent(taskGetMatch[1]);
        const task = getTask(id);
        if (!task) {
          sendJson(res, 404, { error: 'Task not found' });
          return;
        }
        const liveOutput = getTaskLiveOutput(task.task_id);
        sendJson(res, 200, { task, ...(liveOutput ? { liveOutput } : {}) });
        return;
      }

      // --- Approvals & Declarative Policies ---
      if (method === 'GET' && pathname === '/v1/approvals') {
        sendJson(res, 200, {
          mode: getApprovalMode(0),
          pending: getPendingApprovalTasks(50),
        });
        return;
      }

      if (method === 'POST' && pathname === '/v1/approvals/mode') {
        const body = await readJsonBody(req);
        const mode = body.mode;
        if (mode !== 'off' && mode !== 'mcp' && mode !== 'always') {
          sendJson(res, 400, { error: 'mode must be off | mcp | always' });
          return;
        }
        setApprovalMode(0, mode);
        sendJson(res, 200, { ok: true, mode });
        return;
      }

      if (method === 'GET' && pathname === '/v1/policies') {
        sendJson(res, 200, { policies: listApprovalPolicies() });
        return;
      }

      if (method === 'POST' && pathname === '/v1/policies') {
        const body = await readJsonBody(req);
        const action = body.action as PolicyAction;
        if (action !== 'allow' && action !== 'require_approval' && action !== 'deny') {
          sendJson(res, 400, { error: 'action must be allow | require_approval | deny' });
          return;
        }
        const created = insertApprovalPolicy({
          priority: typeof body.priority === 'number' ? body.priority : 100,
          surface: typeof body.surface === 'string' && body.surface ? body.surface : '*',
          agentPattern: typeof body.agentPattern === 'string' && body.agentPattern ? body.agentPattern : '*',
          principalPattern: typeof body.principalPattern === 'string' && body.principalPattern ? body.principalPattern : '*',
          action,
          description: typeof body.description === 'string' ? body.description : '',
        });
        sendJson(res, 201, { policy: created });
        return;
      }

      const policyDeleteMatch = pathname.match(/^\/v1\/policies\/(\d+)$/);
      if (method === 'DELETE' && policyDeleteMatch) {
        const ok = deleteApprovalPolicy(parseInt(policyDeleteMatch[1], 10));
        sendJson(res, ok ? 200 : 404, ok ? { ok: true } : { error: 'Policy not found' });
        return;
      }

      // --- Quarantine Reviews ---
      if (method === 'GET' && pathname === '/v1/reviews') {
        sendJson(res, 200, { reviews: listPendingReviews() });
        return;
      }

      const reviewActionMatch = pathname.match(/^\/v1\/reviews\/(\d+)\/(approve|reject)$/);
      if (method === 'POST' && reviewActionMatch) {
        const id = parseInt(reviewActionMatch[1], 10);
        const action = reviewActionMatch[2];
        const body = await readJsonBody(req);
        const expectedHash = typeof body.definitionHash === 'string' ? body.definitionHash : undefined;
        const result = action === 'approve'
          ? approvePendingAgent(id, expectedHash)
          : rejectPendingAgent(id, expectedHash);
        sendJson(res, result ? 200 : 409, result ? { ok: true, review: result } : { error: 'Review not found or definition hash changed' });
        return;
      }

      // --- Pairing / Single-URI Join & Headless Pending Queue ---
      if (method === 'POST' && pathname === '/v1/pair') {
        const body = await readJsonBody(req);
        const explicitUrl = typeof body.hubUrl === 'string' && body.hubUrl.trim()
          ? body.hubUrl.trim()
          : (typeof body.url === 'string' && body.url.trim() ? body.url.trim() : '');
        const hubUrl = explicitUrl || detectDefaultHubWsUrl({ wsPort, useTls }).url;
        const offer = createJoinOffer(hubUrl, {
          wsSecret: typeof body.wsSecret === 'string' ? body.wsSecret : wsSecret,
          expiresMinutes: typeof body.expiresMinutes === 'number' ? body.expiresMinutes : 10,
          autoApprove: typeof body.autoApprove === 'boolean' ? body.autoApprove : undefined,
        });
        recordAudit({ action: 'pair.offer', surface: 'ctl', detail: offer.url });
        sendJson(res, 200, {
          code: offer.code,
          uri: offer.uri,
          url: offer.url,
          hubFingerprint: offer.hubFingerprint,
          expiresAt: offer.expiresAt.toISOString(),
          ...(offer.loopbackWarning ? { loopbackWarning: offer.loopbackWarning } : {}),
        });
        return;
      }

      if (method === 'GET' && pathname === '/v1/pair/pending') {
        sendJson(res, 200, { pending: listPendingPairings() });
        return;
      }

      if (method === 'POST' && pathname === '/v1/pair/decide') {
        const body = await readJsonBody(req);
        const requestId = typeof body.requestId === 'string' && body.requestId.trim()
          ? body.requestId.trim()
          : (typeof body.connId === 'string' && body.connId.trim() ? body.connId.trim() : '');
        if (!requestId) {
          sendJson(res, 400, { error: 'requestId is required' });
          return;
        }
        const approved = typeof body.approved === 'boolean'
          ? body.approved
          : (body.decision === 'approve' || body.decision === 'approved');
        const decided = decidePendingPairing(requestId, approved);
        recordAudit({
          action: approved ? 'pair.approve' : 'pair.reject',
          surface: 'ctl',
          target: decided.nodeId ?? requestId,
          outcome: decided.ok ? 'ok' : 'error',
        });
        sendJson(res, decided.ok ? 200 : 404, decided.ok ? decided : { error: 'Pending pairing request not found' });
        return;
      }

      // --- Scoped MCP Tokens ---
      if (method === 'GET' && pathname === '/v1/tokens') {
        sendJson(res, 200, { tokens: listTokens() });
        return;
      }

      if (method === 'POST' && pathname === '/v1/tokens') {
        const body = await readJsonBody(req);
        const label = typeof body.label === 'string' ? body.label.trim() : '';
        const agents = Array.isArray(body.agents) ? body.agents.map(String) : undefined;
        const readonly = body.readonly === true;
        const allowContext = body.allowContext === true;
        try {
          const created = createToken(label, { agents, readonly, allowContext });
          sendJson(res, 201, created);
        } catch (err) {
          sendJson(res, err instanceof TokenError ? 400 : 500, { error: err instanceof Error ? err.message : String(err) });
        }
        return;
      }

      const tokenDeleteMatch = pathname.match(/^\/v1\/tokens\/([^/]+)$/);
      if (method === 'DELETE' && tokenDeleteMatch) {
        const label = decodeURIComponent(tokenDeleteMatch[1]);
        const ok = revokeToken(label);
        sendJson(res, ok ? 200 : 404, ok ? { ok: true, label } : { error: 'Token not found' });
        return;
      }

      // --- Audit ---
      if (method === 'GET' && pathname === '/v1/audit') {
        const limit = Math.max(1, Math.min(500, parseInt(urlObj.searchParams.get('limit') ?? '50', 10) || 50));
        sendJson(res, 200, { records: recentAudit(limit) });
        return;
      }

      // --- Operator Console Single-Use Magic Link (Phase 4 — P4.1) ---
      if (method === 'POST' && pathname === '/v1/console/magic-link') {
        const body = await readJsonBody(req);
        const uiPort = parseInt(process.env.UI_PORT ?? '3030', 10) || 3030;
        const uiHost = process.env.UI_HOST?.trim() || '127.0.0.1';
        const defaultBase = `${useTls ? 'https' : 'http'}://${uiHost === '0.0.0.0' ? '127.0.0.1' : uiHost}:${uiPort}`;
        const base = typeof body.baseUrl === 'string' && body.baseUrl.trim()
          ? body.baseUrl.trim()
          : (opts.consoleUrl || process.env.UI_PUBLIC_URL?.trim() || defaultBase);
        const label = typeof body.label === 'string' && body.label.trim() ? body.label.trim().slice(0, 64) : 'operator';
        const link = createMagicLink(base, label);
        sendJson(res, 200, link);
        return;
      }

      // --- Phase 5: Telemetry, Prometheus Metrics, Cedar Policies & RBAC ---
      if (method === 'GET' && pathname === '/v1/telemetry') {
        sendJson(res, 200, getTelemetrySnapshot());
        return;
      }
      if (method === 'GET' && pathname === '/v1/metrics') {
        res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(renderPrometheusMetrics());
        return;
      }
      if (method === 'GET' && pathname === '/v1/cedar') {
        sendJson(res, 200, getCedarPolicySource());
        return;
      }
      if (method === 'PUT' && pathname === '/v1/cedar') {
        const body = await readJsonBody(req);
        const source = typeof body.source === 'string' ? body.source : '';
        const policies = setCedarPolicySource(source);
        recordAudit({ action: 'cedar.update', surface: 'ctl', detail: `${policies.length} policies` });
        sendJson(res, 200, { ok: true, count: policies.length, policies });
        return;
      }
      if (method === 'GET' && pathname === '/v1/rbac/roles') {
        sendJson(res, 200, { roles: getAllRbacRoles() });
        return;
      }
      if (method === 'POST' && pathname === '/v1/rbac/roles') {
        const body = await readJsonBody(req);
        const principal = typeof body.principal === 'string' ? body.principal.trim() : '';
        const role = typeof body.role === 'string' ? body.role.trim() : '';
        if (!principal || !isValidRole(role)) {
          sendJson(res, 400, { error: 'principal and valid role (viewer|operator|admin) required' });
          return;
        }
        setPrincipalRole(principal, role, 'admin');
        sendJson(res, 200, { ok: true, principal, role });
        return;
      }
      const rbacDelMatch = pathname.match(/^\/v1\/rbac\/roles\/(.+)$/);
      if (method === 'DELETE' && rbacDelMatch) {
        const ok = removePrincipalRole(decodeURIComponent(rbacDelMatch[1]));
        sendJson(res, ok ? 200 : 404, ok ? { ok: true } : { error: 'Role binding not found' });
        return;
      }

      // --- Multi-Model Council, Pipelines, Failover, Shared Memory, Cron & Privacy Shield ---
      if (method === 'POST' && pathname === '/v1/council') {
        const body = await readJsonBody(req);
        const out = await runCouncil({
          prompt: String(body.prompt ?? ''),
          agents: Array.isArray(body.agents) ? body.agents.map(String) : undefined,
          judge: typeof body.judge === 'string' ? body.judge : undefined,
          timeoutMs: typeof body.timeoutMs === 'number' ? body.timeoutMs : (typeof body.timeout_ms === 'number' ? body.timeout_ms : undefined),
          cwd: typeof body.cwd === 'string' ? body.cwd : undefined,
          worktree: body.worktree === true,
          verifyCmd: Array.isArray(body.verifyCmd) ? body.verifyCmd.map(String) : (Array.isArray(body.verify_cmd) ? body.verify_cmd.map(String) : undefined),
          basePatch: typeof body.basePatch === 'string' ? body.basePatch : (typeof body.base_patch === 'string' ? body.base_patch : undefined),
          meta: { source: 'ctl', principalId: 'ctl:local', project: typeof body.project === 'string' ? body.project : undefined },
        });
        sendJson(res, 200, out);
        return;
      }
      if (method === 'POST' && (pathname === '/v1/fallback' || pathname === '/v1/failover')) {
        const body = await readJsonBody(req);
        const out = await runFallbackChain({
          prompt: String(body.prompt ?? ''),
          agents: Array.isArray(body.agents) ? body.agents.map(String) : undefined,
          timeoutMs: typeof body.timeoutMs === 'number' ? body.timeoutMs : (typeof body.timeout_ms === 'number' ? body.timeout_ms : undefined),
          cwd: typeof body.cwd === 'string' ? body.cwd : undefined,
          worktree: body.worktree === true,
          verifyCmd: Array.isArray(body.verifyCmd) ? body.verifyCmd.map(String) : (Array.isArray(body.verify_cmd) ? body.verify_cmd.map(String) : undefined),
          basePatch: typeof body.basePatch === 'string' ? body.basePatch : (typeof body.base_patch === 'string' ? body.base_patch : undefined),
          meta: { source: 'ctl', principalId: 'ctl:local', project: typeof body.project === 'string' ? body.project : undefined },
        });
        sendJson(res, 200, out);
        return;
      }
      if (method === 'POST' && pathname === '/v1/pipeline') {
        const body = await readJsonBody(req);
        const out = await runPipeline({
          input: String(body.input ?? ''),
          steps: Array.isArray(body.steps) ? (body.steps as PipelineStepSpec[]) : [],
          timeoutMs: typeof body.timeoutMs === 'number' ? body.timeoutMs : (typeof body.timeout_ms === 'number' ? body.timeout_ms : undefined),
          cwd: typeof body.cwd === 'string' ? body.cwd : undefined,
          worktree: body.worktree === true,
          verifyCmd: Array.isArray(body.verifyCmd) ? body.verifyCmd.map(String) : (Array.isArray(body.verify_cmd) ? body.verify_cmd.map(String) : undefined),
          basePatch: typeof body.basePatch === 'string' ? body.basePatch : (typeof body.base_patch === 'string' ? body.base_patch : undefined),
          meta: { source: 'ctl', principalId: 'ctl:local', project: typeof body.project === 'string' ? body.project : undefined },
        });
        sendJson(res, 200, out);
        return;
      }
      if (method === 'GET' && pathname === '/v1/memory') {
        const project = urlObj.searchParams.get('project') || undefined;
        const q = (urlObj.searchParams.get('q') ?? '').trim();
        sendJson(res, 200, { items: q ? searchMemories(q, { project }) : listMemories(project) });
        return;
      }
      if (method === 'POST' && pathname === '/v1/memory') {
        const body = await readJsonBody(req);
        const item = saveMemory({
          project: typeof body.project === 'string' ? body.project : 'default',
          key: String(body.key ?? ''),
          value: String(body.value ?? ''),
          tags: Array.isArray(body.tags) ? body.tags.map(String) : [],
          source: 'ctl',
        });
        sendJson(res, 201, { item });
        return;
      }
      if (method === 'DELETE' && pathname === '/v1/memory') {
        const project = urlObj.searchParams.get('project') || 'default';
        const key = urlObj.searchParams.get('key') || '';
        const ok = removeMemory(project, key);
        sendJson(res, ok ? 200 : 404, ok ? { ok: true } : { error: 'Not found' });
        return;
      }
      if (method === 'GET' && pathname === '/v1/schedules') {
        sendJson(res, 200, { schedules: listScheduledJobs() });
        return;
      }
      if (method === 'POST' && pathname === '/v1/schedules') {
        const body = await readJsonBody(req);
        const job = createScheduledJob({
          name: String(body.name ?? ''),
          cronExpr: String(body.cronExpr ?? ''),
          kind: (['task', 'council', 'pipeline', 'fallback'].includes(String(body.kind)) ? String(body.kind) : 'task') as 'task' | 'council' | 'pipeline' | 'fallback',
          payload: (body.payload && typeof body.payload === 'object' ? body.payload : {}) as Record<string, unknown>,
        });
        sendJson(res, 201, { job });
        return;
      }
      const v1SchedRun = pathname.match(/^\/v1\/schedules\/([^/]+)\/run$/);
      if (method === 'POST' && v1SchedRun) {
        const out = await triggerScheduledJobNow(decodeURIComponent(v1SchedRun[1]));
        sendJson(res, 200, out);
        return;
      }
      const v1SchedDel = pathname.match(/^\/v1\/schedules\/([^/]+)$/);
      if (method === 'DELETE' && v1SchedDel) {
        const ok = deleteScheduledJob(decodeURIComponent(v1SchedDel[1]));
        sendJson(res, ok ? 200 : 404, ok ? { ok: true } : { error: 'Not found' });
        return;
      }
      if (method === 'GET' && pathname === '/v1/privacy') {
        sendJson(res, 200, { mode: getPrivacyShieldMode() });
        return;
      }
      if (method === 'POST' && pathname === '/v1/privacy') {
        const body = await readJsonBody(req);
        const mode = String(body.mode ?? '');
        if (!['off', 'warn', 'redact', 'pseudonymize', 'local_only', 'block'].includes(mode)) {
          sendJson(res, 400, { error: 'Invalid mode' });
          return;
        }
        setPrivacyShieldMode(mode as PrivacyShieldMode);
        recordAudit({ action: 'privacy.mode', surface: 'ctl', detail: mode });
        sendJson(res, 200, { ok: true, mode });
        return;
      }
      if (method === 'GET' && pathname === '/v1/injection-guard') {
        sendJson(res, 200, { mode: getInjectionGuardMode() });
        return;
      }
      if (method === 'POST' && pathname === '/v1/injection-guard') {
        const body = await readJsonBody(req);
        const mode = String(body.mode ?? '');
        if (!['off', 'warn', 'quarantine', 'block'].includes(mode)) {
          sendJson(res, 400, { error: 'Invalid mode' });
          return;
        }
        setInjectionGuardMode(mode as InjectionGuardMode);
        recordAudit({ action: 'injection_guard.mode', surface: 'ctl', detail: mode });
        sendJson(res, 200, { ok: true, mode });
        return;
      }
      if (method === 'GET' && pathname === '/v1/receipts') {
        const limit = Math.max(1, Math.min(200, parseInt(urlObj.searchParams.get('limit') ?? '50', 10) || 50));
        sendJson(res, 200, { receipts: getRecentReceipts(limit), verification: verifyReceiptChain() });
        return;
      }
      if (method === 'POST' && pathname === '/v1/receipts/verify') {
        sendJson(res, 200, verifyReceiptChain());
        return;
      }

      // --- Pause / Resume / Panic ---
      if (method === 'POST' && pathname === '/v1/pause') {
        setHubPaused(true);
        recordAudit({ action: 'hub.pause', surface: 'ctl' });
        sendJson(res, 200, { ok: true, paused: true });
        return;
      }

      if (method === 'POST' && pathname === '/v1/resume') {
        setHubPaused(false);
        recordAudit({ action: 'hub.resume', surface: 'ctl' });
        sendJson(res, 200, { ok: true, paused: false });
        return;
      }

      if (method === 'POST' && pathname === '/v1/panic') {
        const result = panicStopAll('admin-socket');
        recordAudit({ action: 'hub.panic', surface: 'ctl', detail: `cancelled=${result.cancelled}, killed=${result.killed}` });
        sendJson(res, 200, { ok: true, paused: true, ...result });
        return;
      }

      sendJson(res, 404, { error: `Unknown admin route: ${method} ${pathname}` });
    } catch (err) {
      sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(sockPath, () => {
      server.off('error', reject);
      try { chmodSync(sockPath, 0o600); } catch { /* ignore on non-POSIX */ }
      resolve();
    });
  });

  return {
    socketPath: sockPath,
    server,
    async close() {
      for (const client of sseClients) {
        try { client.end(); } catch { /* ignore */ }
      }
      sseClients.clear();
      await new Promise<void>(r => server.close(() => r()));
      if (existsSync(sockPath)) {
        try { unlinkSync(sockPath); } catch { /* ignore */ }
      }
    },
  };
}
