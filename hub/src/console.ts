/**
 * AnyAgent Operator Console HTTP/SSE Server (Phase 4 — P4.1 & P4.2).
 *
 * Binds loopback-default (`UI_HOST=127.0.0.1`, `UI_PORT=3030`) with pragmatic
 * tiered auth (single-use CLI magic link, MCP_TOKEN login, loopback Tailscale
 * proxy auth, optional WebAuthn passkeys + mutation step-up), strict CSP/CSRF,
 * real-time EventBus SSE streaming (<100ms), interactive PTY nudge/input,
 * WYSIWYS Governance Inbox, Token & Client Config Wizard, Audit Explorer,
 * offline SVG Join QR, and installable PWA assets.
 */

import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'http';
import { createServer as createHttpsServer } from 'https';
import { readFileSync } from 'fs';
import {
  getAllNodes, getNodeById, getAllAgents, getAgentByNameAndAlias, nodeDisplayAlias,
  insertTask, getTask, getRecentTasks, getPendingApprovalTasks, getApprovalMode, setApprovalMode,
  upsertConsolePushSubscription, deleteConsolePushSubscription, listConsolePushSubscriptions,
  listOrchestrationRuns,
} from './db.js';
import {
  createTaskId, findAgentByCapability, resolveShortFormAgent, startAgentForTask,
  cancelTask, handleApprovalDecision, revokeWorker, isHubPaused, setHubPaused, panicStopAll,
  listApprovalPolicies, insertApprovalPolicy, deleteApprovalPolicy, sendTtyInput,
} from './manager.js';
import { isNodeOnline } from './gateway.js';
import { listPendingReviews, approvePendingAgent, rejectPendingAgent } from './declare.js';
import { createToken, listTokens, revokeToken, TokenError } from './tokens.js';
import { recentAudit } from './audit.js';
import { eventBus } from './event-bus.js';
import { scheduler } from './scheduler.js';
import { getBuildInfo, uptimeSeconds } from './build-info.js';
import { getHubIdentity } from './hub-identity.js';
import { createJoinOffer } from './join.js';
import { renderQrSvg } from './qr.js';
import { stripTerminalControl } from './output.js';
import {
  buildLogoutCookie, buildSessionCookie, consumeMagicLink, createConsoleSession,
  createMagicLink, getOrCreateVapidPublicKey, getRegisteredPasskeysSummary,
  isStepUpRequired, isTailscaleProxyTrusted, issueWebAuthnChallenge,
  loginWithAdminToken, registerPasskeyCredential, resolveConsoleSession,
  revokeSessionFromRequest, stepUpSession, verifyAdminToken, verifyPasskeyAssertion,
  type ConsolePrincipal,
} from './console-auth.js';
import {
  CONSOLE_HTML, CONSOLE_CSS, CONSOLE_JS, CONSOLE_MANIFEST, CONSOLE_SW_JS, CONSOLE_ICON_SVG,
} from './console-ui.js';
import {
  completeOidcCallback, getAllRbacRoles, getOidcConfig, getSamlConfig,
  hasRequiredRole, isValidRole, removePrincipalRole, setPrincipalRole,
  startOidcAuthorization, verifySamlResponse, type RbacRole,
} from './enterprise-auth.js';
import { evaluateActiveCedar, getCedarPolicySource, setCedarPolicySource } from './cedar.js';
import { getTelemetrySnapshot, renderPrometheusMetrics } from './otel.js';
import { getStorageAdapter } from './storage-adapter.js';
import { runCouncil, runFallbackChain, runPipeline, type PipelineStepSpec } from './orchestrator.js';
import { listMemories, removeMemoryById, saveMemory, searchMemories } from './memory.js';
import {
  createScheduledJob, deleteScheduledJob, listScheduledJobs,
  setScheduledJobEnabled, triggerScheduledJobNow,
} from './cron.js';
import { getPrivacyShieldMode, isLocalPrivateAgent, setPrivacyShieldMode, type PrivacyShieldMode } from './privacy-shield.js';
import { getInjectionGuardMode, setInjectionGuardMode, type InjectionGuardMode } from './injection-guard.js';
import { getRecentReceipts, getReceiptsForTask, verifyReceiptChain } from './receipts.js';
import {
  CONSOLE_SECURITY_HEADERS, consoleAuthFailLimiter, extractClientIp, withTlsHeaders,
} from './http-security.js';
import type { PolicyAction } from './types.js';

const MAX_BODY_BYTES = 262_144;
const MAX_TASK_LOG_BYTES = 65_536;
const MAX_TRACKED_TASK_LOGS = 60;

// Live rolling output buffer per task so opening an active task hydrates immediately
const taskLiveLogs = new Map<string, string>();
let logSubInstalled = false;

function ensureTaskLogSubscriber(): void {
  if (logSubInstalled) return;
  logSubInstalled = true;
  eventBus.on('task.chunk', (evt) => {
    const clean = stripTerminalControl(evt.text);
    if (!clean) return;
    const prev = taskLiveLogs.get(evt.taskId) ?? '';
    let next = prev + clean;
    if (next.length > MAX_TASK_LOG_BYTES) {
      next = next.slice(next.length - MAX_TASK_LOG_BYTES);
    }
    taskLiveLogs.set(evt.taskId, next);
    if (taskLiveLogs.size > MAX_TRACKED_TASK_LOGS) {
      const oldest = taskLiveLogs.keys().next().value;
      if (oldest) taskLiveLogs.delete(oldest);
    }
  });
}

export interface ConsoleServerOptions {
  port?: number;
  host?: string;
  adminToken?: string;
  wsPort?: number;
  wsSecret?: string;
  mcpPort?: number;
  tlsCertFile?: string;
  tlsKeyFile?: string;
}

export interface ConsoleServerHandle {
  server: Server;
  url: string;
  port: number;
  createMagicLink(baseUrlOverride?: string): { url: string; token: string; expiresAt: string };
  close(): Promise<void>;
}

const SECURITY_HEADERS: Record<string, string> = { ...CONSOLE_SECURITY_HEADERS };

function sendJson(res: ServerResponse, status: number, body: unknown, extraHeaders?: Record<string, string>, useTls = false): void {
  if (res.headersSent || res.destroyed) return;
  res.writeHead(status, {
    ...withTlsHeaders(SECURITY_HEADERS, useTls),
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...(extraHeaders ?? {}),
  });
  res.end(JSON.stringify(body));
}

function sendAsset(res: ServerResponse, contentType: string, body: string, cache = 'no-cache', useTls = false): void {
  res.writeHead(200, {
    ...withTlsHeaders(SECURITY_HEADERS, useTls),
    'Content-Type': contentType,
    'Cache-Control': cache,
  });
  res.end(body);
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

function isSameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  const host = req.headers.host;
  if (!host) return false;
  try {
    const u = new URL(origin);
    return u.host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

function checkCsrf(req: IncomingMessage): boolean {
  if (!isSameOrigin(req)) return false;
  return req.headers['x-anyagent-csrf'] === '1';
}

function requiresStepUpCheck(principal: ConsolePrincipal): boolean {
  if (!isStepUpRequired()) return false;
  return !principal.steppedUp;
}

function enforceRole(principal: ConsolePrincipal, required: RbacRole, res: ServerResponse): boolean {
  if (hasRequiredRole(principal.role, required)) return true;
  sendJson(res, 403, { error: `Insufficient RBAC role "${principal.role}" (requires "${required}")` });
  return false;
}

export async function startConsoleServer(opts: ConsoleServerOptions = {}): Promise<ConsoleServerHandle> {
  ensureTaskLogSubscriber();
  const uiPort = opts.port ?? (parseInt(process.env.UI_PORT ?? '3030', 10) || 3030);
  const uiHost = opts.host ?? process.env.UI_HOST?.trim() ?? '127.0.0.1';
  const adminToken = opts.adminToken ?? process.env.MCP_TOKEN;
  const wsPort = opts.wsPort ?? (parseInt(process.env.WS_PORT ?? '8080', 10) || 8080);
  const wsSecret = opts.wsSecret ?? process.env.WS_SECRET;
  const mcpPort = opts.mcpPort ?? (parseInt(process.env.MCP_PORT ?? '3000', 10) || 3000);
  const tlsCertFile = opts.tlsCertFile ?? process.env.TLS_CERT_FILE;
  const tlsKeyFile = opts.tlsKeyFile ?? process.env.TLS_KEY_FILE;
  const useTls = Boolean(tlsCertFile && tlsKeyFile);
  let actualPort = uiPort;

  const sseClients = new Set<ServerResponse>();

  const buildOverview = (req: IncomingMessage) => {
    const nodes = getAllNodes();
    const agents = getAllAgents();
    const workers = nodes.map(n => ({
      nodeId: n.node_id,
      alias: nodeDisplayAlias(n),
      name: n.name || n.node_id,
      description: n.description,
      online: isNodeOnline(n.node_id),
      maxConcurrency: scheduler.getNodeMaxConcurrency(n.node_id),
      activeSlots: scheduler.getActiveSlotCount(n.node_id),
      leases: scheduler.getNodeLeases(n.node_id),
      createdAt: n.created_at,
    }));
    const agentList = agents.map(a => {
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
        localPrivate: isLocalPrivateAgent(a),
        online: isNodeOnline(a.node_id),
        trusted: a.trusted === 1,
      };
    });
    const tasks = getRecentTasks(40).map(t => {
      const node = t.node_id ? getNodeById(t.node_id) : undefined;
      return {
        ...t,
        nodeAlias: t.node_id ? (node ? nodeDisplayAlias(node) : t.node_id.slice(0, 8)) : undefined,
        liveLog: taskLiveLogs.get(t.task_id) ?? '',
      };
    });

    const scheme = useTls ? 'https' : 'http';
    const hostHeader = req.headers.host?.split(':')[0] || (uiHost === '0.0.0.0' ? '127.0.0.1' : uiHost);
    const mcpEndpoint = (process.env.MCP_PUBLIC_URL?.trim() || `${scheme}://${hostHeader}:${mcpPort}`).replace(/\/+$/, '') + '/mcp';

    return {
      version: getBuildInfo().version,
      uptimeSeconds: uptimeSeconds(),
      paused: isHubPaused(),
      approvalMode: getApprovalMode(0),
      fleetRevision: eventBus.getFleetRevision(),
      hubFingerprint: getHubIdentity().fingerprint,
      mcpEndpoint,
      workers,
      agents: agentList,
      tasks,
      pendingApprovals: getPendingApprovalTasks(50),
      pendingReviews: listPendingReviews(),
      policies: listApprovalPolicies(),
      tokens: listTokens(),
      passkeys: getRegisteredPasskeysSummary(),
      pushSubscriptionsCount: listConsolePushSubscriptions().length,
      storage: getStorageAdapter().health(),
      telemetry: getTelemetrySnapshot(),
      cedarCount: getCedarPolicySource().policies.length,
      rbacRoles: getAllRbacRoles(),
      privacyShieldMode: getPrivacyShieldMode(),
      injectionGuardMode: getInjectionGuardMode(),
      receiptChain: verifyReceiptChain(),
      orchestrations: listOrchestrationRuns(20).map(r => ({
        ...r,
        result: (() => { try { return JSON.parse(r.result_json); } catch { return {}; } })(),
      })),
      memories: listMemories(undefined, 100),
      schedules: listScheduledJobs(),
      wakeupPlugins: {
        telegram: Boolean(process.env.BOT_TOKEN),
        discord: Boolean(process.env.DISCORD_WEBHOOK_URL),
        slack: Boolean(process.env.SLACK_WEBHOOK_URL),
        ntfy: Boolean(process.env.NTFY_URL),
        gotify: Boolean(process.env.GOTIFY_URL && process.env.GOTIFY_TOKEN),
        blindRelay: Boolean(process.env.BLIND_RELAY_URL && process.env.BLIND_RELAY_RECIPIENT_PUBKEY),
      },
    };
  };

  const requestHandler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = req.method ?? 'GET';
    const urlObj = new URL(req.url ?? '/', 'http://localhost');
    const pathname = urlObj.pathname;
    const clientIp = extractClientIp(req);
    const reqHeaders = withTlsHeaders(SECURITY_HEADERS, useTls);

    try {
      // --- Static PWA & SPA assets (unauthenticated shell; all data/actions require auth) ---
      if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        sendAsset(res, 'text/html; charset=utf-8', CONSOLE_HTML, 'no-cache', useTls);
        return;
      }
      if (method === 'GET' && pathname === '/styles.css') {
        sendAsset(res, 'text/css; charset=utf-8', CONSOLE_CSS, 'no-cache', useTls);
        return;
      }
      if (method === 'GET' && pathname === '/app.js') {
        sendAsset(res, 'application/javascript; charset=utf-8', CONSOLE_JS, 'no-cache', useTls);
        return;
      }
      if (method === 'GET' && pathname === '/manifest.webmanifest') {
        sendAsset(res, 'application/manifest+json; charset=utf-8', CONSOLE_MANIFEST, 'no-cache', useTls);
        return;
      }
      if (method === 'GET' && pathname === '/sw.js') {
        sendAsset(res, 'application/javascript; charset=utf-8', CONSOLE_SW_JS, 'no-cache', useTls);
        return;
      }
      if (method === 'GET' && pathname === '/icon.svg') {
        sendAsset(res, 'image/svg+xml; charset=utf-8', CONSOLE_ICON_SVG, 'public, max-age=86400', useTls);
        return;
      }

      // --- Tiered Authentication Routes (with per-IP brute-force protection) ---
      if (method === 'GET' && pathname === '/auth/magic') {
        const rl = consoleAuthFailLimiter.isBlocked(clientIp);
        if (rl.blocked) {
          sendJson(res, 429, { error: 'Too many failed authentication attempts', retryAfterSec: rl.retryAfterSec }, { 'Retry-After': String(rl.retryAfterSec) }, useTls);
          return;
        }
        const token = urlObj.searchParams.get('token') ?? '';
        const consumed = token ? consumeMagicLink(token) : null;
        if (!consumed) {
          consoleAuthFailLimiter.record(clientIp);
          res.writeHead(401, { ...reqHeaders, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end('<!doctype html><html><body style="font-family:system-ui;padding:32px"><h2>Invalid or expired magic link</h2><p>Generate a fresh link with <code>anyagent ctl console-link</code>.</p><p><a href="/">Back to Console</a></p></body></html>');
          return;
        }
        res.writeHead(302, {
          ...reqHeaders,
          Location: '/',
          'Set-Cookie': buildSessionCookie(consumed.rawSessionId, useTls),
          'Cache-Control': 'no-store',
        });
        res.end();
        return;
      }

      if (method === 'POST' && pathname === '/auth/login') {
        if (!checkCsrf(req)) {
          sendJson(res, 403, { error: 'CSRF validation failed' }, undefined, useTls);
          return;
        }
        const rl = consoleAuthFailLimiter.isBlocked(clientIp);
        if (rl.blocked) {
          sendJson(res, 429, { error: 'Too many failed login attempts', retryAfterSec: rl.retryAfterSec }, { 'Retry-After': String(rl.retryAfterSec) }, useTls);
          return;
        }
        const body = await readJsonBody(req);
        const presented = typeof body.adminToken === 'string' ? body.adminToken : '';
        const session = loginWithAdminToken(presented, adminToken);
        if (!session) {
          consoleAuthFailLimiter.record(clientIp);
          sendJson(res, 401, { error: 'Invalid admin token (MCP_TOKEN)' }, undefined, useTls);
          return;
        }
        sendJson(
          res,
          200,
          { ok: true, principal: session.principal },
          { 'Set-Cookie': buildSessionCookie(session.rawSessionId, useTls) },
          useTls,
        );
        return;
      }

      if (method === 'POST' && pathname === '/auth/logout') {
        if (!checkCsrf(req)) {
          sendJson(res, 403, { error: 'CSRF validation failed' });
          return;
        }
        revokeSessionFromRequest(req);
        sendJson(res, 200, { ok: true }, { 'Set-Cookie': buildLogoutCookie(useTls) });
        return;
      }

      // --- Enterprise SSO: Opt-in OIDC (PKCE S256) & SAML 2.0 ACS (Phase 5 — P5.2) ---
      if (method === 'GET' && pathname === '/auth/oidc/login') {
        const oidc = getOidcConfig();
        if (!oidc) { sendJson(res, 404, { error: 'OIDC SSO is not configured' }); return; }
        const { authorizationUrl } = await startOidcAuthorization(oidc);
        res.writeHead(302, { ...SECURITY_HEADERS, Location: authorizationUrl, 'Cache-Control': 'no-store' });
        res.end();
        return;
      }

      if (method === 'GET' && pathname === '/auth/oidc/callback') {
        const oidc = getOidcConfig();
        if (!oidc) { sendJson(res, 404, { error: 'OIDC SSO is not configured' }); return; }
        const code = urlObj.searchParams.get('code') ?? '';
        const state = urlObj.searchParams.get('state') ?? '';
        if (!code || !state) { sendJson(res, 400, { error: 'Missing OIDC code or state' }); return; }
        const identity = await completeOidcCallback(oidc, code, state);
        const session = createConsoleSession(identity.principal, 'oidc', true, identity.role);
        res.writeHead(302, {
          ...SECURITY_HEADERS,
          Location: '/',
          'Set-Cookie': buildSessionCookie(session.rawSessionId, useTls),
          'Cache-Control': 'no-store',
        });
        res.end();
        return;
      }

      if (method === 'POST' && pathname === '/auth/saml/acs') {
        const saml = getSamlConfig();
        if (!saml) { sendJson(res, 404, { error: 'SAML 2.0 SSO is not configured' }); return; }
        const rl = consoleAuthFailLimiter.isBlocked(clientIp);
        if (rl.blocked) {
          sendJson(res, 429, { error: 'Too many failed SAML attempts', retryAfterSec: rl.retryAfterSec }, { 'Retry-After': String(rl.retryAfterSec) }, useTls);
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        for await (const c of req) {
          const b = Buffer.isBuffer(c) ? c : Buffer.from(c as Uint8Array);
          total += b.length;
          if (total > MAX_BODY_BYTES) throw new Error('Body too large');
          chunks.push(b);
        }
        const rawBody = Buffer.concat(chunks).toString('utf-8');
        let samlResponse = '';
        if (req.headers['content-type']?.includes('application/json')) {
          samlResponse = String((JSON.parse(rawBody || '{}') as Record<string, unknown>).SAMLResponse ?? '');
        } else {
          samlResponse = new URLSearchParams(rawBody).get('SAMLResponse') ?? '';
        }
        if (!samlResponse) { sendJson(res, 400, { error: 'Missing SAMLResponse' }); return; }
        let verified;
        try {
          verified = verifySamlResponse(samlResponse, saml);
        } catch (err) {
          consoleAuthFailLimiter.record(clientIp);
          throw err;
        }
        const session = createConsoleSession(verified.principal, 'saml', true, verified.role);
        sendJson(
          res,
          200,
          { ok: true, principal: session.principal },
          { 'Set-Cookie': buildSessionCookie(session.rawSessionId, useTls) },
          useTls,
        );
        return;
      }

      if (method === 'GET' && pathname === '/api/auth/me') {
        const principal = resolveConsoleSession(req);
        sendJson(res, 200, {
          authenticated: Boolean(principal),
          principal: principal ? {
            principal: principal.principal,
            role: principal.role,
            authMethod: principal.authMethod,
            expiresAt: principal.expiresAt,
            steppedUp: principal.steppedUp,
          } : null,
          hasAdminToken: Boolean(adminToken),
          hasPasskeys: getRegisteredPasskeysSummary().length > 0,
          requireStepUp: isStepUpRequired(),
          tailscaleTrusted: isTailscaleProxyTrusted(),
          oidcEnabled: Boolean(getOidcConfig()),
          samlEnabled: Boolean(getSamlConfig()),
        });
        return;
      }

      // Unauthenticated passkey login challenge + verify
      if (method === 'POST' && pathname === '/api/auth/passkey/login/options') {
        if (!checkCsrf(req)) { sendJson(res, 403, { error: 'CSRF validation failed' }); return; }
        const passkeys = getRegisteredPasskeysSummary();
        if (passkeys.length === 0) { sendJson(res, 404, { error: 'No passkeys registered' }); return; }
        const { challengeId, challenge } = issueWebAuthnChallenge('login');
        sendJson(res, 200, {
          challengeId,
          challenge,
          allowCredentials: passkeys.map(p => ({ id: p.id, type: 'public-key' })),
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/passkey/login/verify') {
        if (!checkCsrf(req)) { sendJson(res, 403, { error: 'CSRF validation failed' }, undefined, useTls); return; }
        const rl = consoleAuthFailLimiter.isBlocked(clientIp);
        if (rl.blocked) {
          sendJson(res, 429, { error: 'Too many failed passkey login attempts', retryAfterSec: rl.retryAfterSec }, { 'Retry-After': String(rl.retryAfterSec) }, useTls);
          return;
        }
        const body = await readJsonBody(req);
        const verified = verifyPasskeyAssertion({
          challengeId: String(body.challengeId ?? ''),
          purpose: 'login',
          credentialId: String(body.credentialId ?? ''),
          authenticatorDataBase64: String(body.authenticatorData ?? ''),
          clientDataJSONBase64: String(body.clientDataJSON ?? ''),
          signatureBase64: String(body.signature ?? ''),
          expectedHost: req.headers.host,
        });
        if (!verified.ok) {
          consoleAuthFailLimiter.record(clientIp);
          sendJson(res, 401, { error: verified.error ?? 'Passkey login failed' }, undefined, useTls);
          return;
        }
        const session = createConsoleSession(`passkey:${verified.label ?? 'operator'}`, 'passkey', true);
        sendJson(
          res,
          200,
          { ok: true, principal: session.principal },
          { 'Set-Cookie': buildSessionCookie(session.rawSessionId, useTls) },
          useTls,
        );
        return;
      }

      // --- Authenticated API Gate ---
      const principal = resolveConsoleSession(req);
      if (!principal) {
        sendJson(res, 401, { error: 'Authentication required. Use CLI magic link (`anyagent ctl console-link`) or MCP_TOKEN.' });
        return;
      }

      // Enforce CSRF on EVERY mutating authenticated request
      if (method !== 'GET' && method !== 'HEAD' && !checkCsrf(req)) {
        sendJson(res, 403, { error: 'CSRF validation failed (missing X-AnyAgent-CSRF header or cross-origin request)' });
        return;
      }

      // --- Passkey Registration & Step-Up (Authenticated) ---
      if (method === 'POST' && pathname === '/api/auth/passkey/register/options') {
        const { challengeId, challenge } = issueWebAuthnChallenge('register');
        sendJson(res, 200, {
          challengeId,
          challenge,
          rp: { name: 'AnyAgent Operator Console' },
          user: { id: Buffer.from(principal.principal).toString('base64url'), name: principal.principal, displayName: principal.principal },
          pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -8 }],
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/passkey/register/verify') {
        const body = await readJsonBody(req);
        const resReg = registerPasskeyCredential({
          challengeId: String(body.challengeId ?? ''),
          credentialId: String(body.credentialId ?? ''),
          publicKeySpkiBase64: String(body.publicKeySpki ?? ''),
          clientDataJSONBase64: String(body.clientDataJSON ?? ''),
          label: typeof body.label === 'string' ? body.label : undefined,
          expectedHost: req.headers.host,
        });
        sendJson(res, resReg.ok ? 201 : 400, resReg);
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/passkey/step-up/options') {
        const passkeys = getRegisteredPasskeysSummary();
        if (passkeys.length === 0) { sendJson(res, 404, { error: 'No passkeys registered' }); return; }
        const { challengeId, challenge } = issueWebAuthnChallenge('step_up');
        sendJson(res, 200, {
          challengeId,
          challenge,
          allowCredentials: passkeys.map(p => ({ id: p.id, type: 'public-key' })),
        });
        return;
      }

      if (method === 'POST' && pathname === '/api/auth/step-up') {
        const rl = consoleAuthFailLimiter.isBlocked(clientIp);
        if (rl.blocked) {
          sendJson(res, 429, { error: 'Too many failed step-up attempts', retryAfterSec: rl.retryAfterSec }, { 'Retry-After': String(rl.retryAfterSec) }, useTls);
          return;
        }
        const body = await readJsonBody(req);
        if (!principal.sessionHash) {
          sendJson(res, 200, { ok: true, steppedUp: true });
          return;
        }
        if (typeof body.challengeId === 'string' && typeof body.signature === 'string') {
          const verified = verifyPasskeyAssertion({
            challengeId: body.challengeId,
            purpose: 'step_up',
            credentialId: String(body.credentialId ?? ''),
            authenticatorDataBase64: String(body.authenticatorData ?? ''),
            clientDataJSONBase64: String(body.clientDataJSON ?? ''),
            signatureBase64: body.signature,
            expectedHost: req.headers.host,
          });
          if (!verified.ok) {
            consoleAuthFailLimiter.record(clientIp);
            sendJson(res, 401, { error: verified.error ?? 'Passkey step-up failed' });
            return;
          }
          const until = stepUpSession(principal.sessionHash);
          sendJson(res, 200, { ok: true, method: 'passkey', steppedUpUntil: until });
          return;
        }
        const presented = typeof body.adminToken === 'string' ? body.adminToken : '';
        if (!verifyAdminToken(presented, adminToken)) {
          consoleAuthFailLimiter.record(clientIp);
          sendJson(res, 401, { error: 'Invalid admin token for step-up' });
          return;
        }
        const until = stepUpSession(principal.sessionHash);
        sendJson(res, 200, { ok: true, method: 'admin_token', steppedUpUntil: until });
        return;
      }

      // --- Real-Time SSE EventBus Stream (<100ms live logs & topology updates) ---
      if (method === 'GET' && pathname === '/api/events') {
        res.writeHead(200, {
          ...SECURITY_HEADERS,
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        res.write(`event: connected\ndata: ${JSON.stringify({ fleetRevision: eventBus.getFleetRevision(), paused: isHubPaused() })}\n\n`);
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

      // --- Overview Hydration ---
      if (method === 'GET' && pathname === '/api/overview') {
        sendJson(res, 200, buildOverview(req));
        return;
      }

      // --- Task Launcher, Cancel, Retry & Interactive PTY Input ---
      if (method === 'POST' && pathname === '/api/tasks') {
        if (!enforceRole(principal, 'operator', res)) return;
        const body = await readJsonBody(req);
        const intent = typeof body.intent === 'string' ? body.intent.trim() : '';
        if (!intent) { sendJson(res, 400, { error: 'Prompt intent is required' }); return; }
        const agentSpec = typeof body.agent === 'string' ? body.agent.trim() : 'route';
        const sessionId = typeof body.sessionId === 'string' && body.sessionId.trim() ? body.sessionId.trim().slice(0, 128) : undefined;
        const cwd = typeof body.cwd === 'string' && body.cwd.trim() ? body.cwd.trim().slice(0, 512) : undefined;

        let agent;
        let routingMethod: 'explicit' | 'matched' | 'single' | 'user_selected' = 'explicit';
        let routingDecision: unknown;
        if (!agentSpec || agentSpec === 'route') {
          const routed = findAgentByCapability(intent);
          agent = routed.agent ?? routed.agents?.[0];
          routingMethod = routed.method === 'single' ? 'single' : 'matched';
          routingDecision = routed.decision;
          if (!agent) { sendJson(res, 503, { error: 'No online agents available' }); return; }
        } else if (agentSpec.includes('@')) {
          const at = agentSpec.lastIndexOf('@');
          agent = getAgentByNameAndAlias(agentSpec.slice(0, at), agentSpec.slice(at + 1));
          if (!agent) { sendJson(res, 404, { error: `Agent "${agentSpec}" not found` }); return; }
        } else {
          agent = resolveShortFormAgent(agentSpec);
          if (!agent) { sendJson(res, 404, { error: `Agent "${agentSpec}" not found` }); return; }
        }

        const taskId = createTaskId();
        insertTask(taskId, 'console', intent, -1, 0, undefined, {
          principalId: `console:${principal.principal}`,
          surface: 'console',
          conversationSessionId: sessionId,
        });
        const started = startAgentForTask(agent, taskId, intent, -1, routingMethod, {
          source: 'console',
          principalId: `console:${principal.principal}`,
          allowContext: true,
          conversationSessionId: sessionId,
          cwd,
        });
        sendJson(
          res,
          started.outcome === 'offline' || started.outcome === 'failed' || started.outcome === 'queue_full' ? 409 : 200,
          { ...started, routingDecision, task: getTask(taskId) },
        );
        return;
      }

      const taskCancelMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/cancel$/);
      if (method === 'POST' && taskCancelMatch) {
        if (!enforceRole(principal, 'operator', res)) return;
        const id = decodeURIComponent(taskCancelMatch[1]);
        const result = cancelTask(id, `console:${principal.principal}`);
        sendJson(res, result.ok ? 200 : 400, result);
        return;
      }

      const taskRetryMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/retry$/);
      if (method === 'POST' && taskRetryMatch) {
        if (!enforceRole(principal, 'operator', res)) return;
        const id = decodeURIComponent(taskRetryMatch[1]);
        const prev = getTask(id);
        if (!prev) { sendJson(res, 404, { error: 'Task not found' }); return; }
        const agent = prev.agent_name && prev.node_id
          ? getAllAgents().find(a => a.name === prev.agent_name && a.node_id === prev.node_id)
          : (prev.agent_name ? resolveShortFormAgent(prev.agent_name) : undefined);
        if (!agent) { sendJson(res, 404, { error: 'Original agent is no longer available' }); return; }
        const newId = createTaskId();
        insertTask(newId, 'console', prev.intent, -1, (prev.retry_count ?? 0) + 1, undefined, {
          principalId: `console:${principal.principal}`,
          surface: 'console',
          conversationSessionId: prev.conversation_session_id ?? undefined,
        });
        const started = startAgentForTask(agent, newId, prev.intent, -1, 'explicit', {
          source: 'console',
          principalId: `console:${principal.principal}`,
          allowContext: true,
          conversationSessionId: prev.conversation_session_id,
        });
        sendJson(res, 200, { ...started, task: getTask(newId) });
        return;
      }

      const taskInputMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/input$/);
      if (method === 'POST' && taskInputMatch) {
        if (!enforceRole(principal, 'operator', res)) return;
        const id = decodeURIComponent(taskInputMatch[1]);
        const task = getTask(id);
        if (!task || task.status !== 'running' || !task.node_id) {
          sendJson(res, 409, { error: 'Task is not currently running on a worker' });
          return;
        }
        const body = await readJsonBody(req);
        const data = typeof body.data === 'string' ? body.data : '';
        if (!data) { sendJson(res, 400, { error: 'Missing input "data"' }); return; }
        const ok = sendTtyInput(task.node_id, data);
        sendJson(res, ok ? 200 : 409, ok ? { ok: true } : { error: 'Worker is offline' });
        return;
      }

      // --- Governance Inbox: Approvals, Reviews & Declarative Policies ---
      const approveMatch = pathname.match(/^\/api\/approvals\/([^/]+)\/(approve|deny|trust)$/);
      if (method === 'POST' && approveMatch) {
        if (!enforceRole(principal, 'operator', res)) return;
        const id = decodeURIComponent(approveMatch[1]);
        const decision = approveMatch[2] as 'approve' | 'deny' | 'trust';
        const resDec = handleApprovalDecision(id, decision);
        if (!resDec.ok) { sendJson(res, 404, { error: 'Pending approval not found' }); return; }
        let started = null;
        if ((decision === 'approve' || decision === 'trust') && resDec.agent && resDec.task) {
          started = startAgentForTask(
            resDec.agent, resDec.task.task_id, resDec.task.intent, resDec.task.chat_id ?? 0,
            resDec.task.routing_method ?? 'explicit',
            { source: resDec.task.source, tokenLabel: resDec.task.token_label },
          );
        }
        sendJson(res, 200, { ok: true, decision, taskId: id, started });
        return;
      }

      if (method === 'POST' && pathname === '/api/approvals/mode') {
        if (!enforceRole(principal, 'admin', res)) return;
        if (requiresStepUpCheck(principal)) { sendJson(res, 403, { error: 'Step-up confirmation required', stepUpRequired: true }); return; }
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

      const reviewMatch = pathname.match(/^\/api\/reviews\/(\d+)\/(approve|reject)$/);
      if (method === 'POST' && reviewMatch) {
        if (!enforceRole(principal, 'admin', res)) return;
        const id = parseInt(reviewMatch[1], 10);
        const action = reviewMatch[2];
        const body = await readJsonBody(req);
        const expectedHash = typeof body.definitionHash === 'string' ? body.definitionHash : undefined;
        const result = action === 'approve'
          ? approvePendingAgent(id, expectedHash)
          : rejectPendingAgent(id, expectedHash);
        sendJson(res, result ? 200 : 409, result ? { ok: true, review: result } : { error: 'Review not found or definition hash mutated' });
        return;
      }

      if (method === 'POST' && pathname === '/api/policies') {
        if (!enforceRole(principal, 'admin', res)) return;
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

      const policyDeleteMatch = pathname.match(/^\/api\/policies\/(\d+)$/);
      if (method === 'DELETE' && policyDeleteMatch) {
        if (!enforceRole(principal, 'admin', res)) return;
        if (requiresStepUpCheck(principal)) { sendJson(res, 403, { error: 'Step-up confirmation required', stepUpRequired: true }); return; }
        const ok = deleteApprovalPolicy(parseInt(policyDeleteMatch[1], 10));
        sendJson(res, ok ? 200 : 404, ok ? { ok: true } : { error: 'Policy not found' });
        return;
      }

      // --- Fleet Pairing (Single-URI + Offline SVG QR) & Worker Revocation ---
      if (method === 'POST' && pathname === '/api/pair') {
        if (!enforceRole(principal, 'operator', res)) return;
        const body = await readJsonBody(req);
        const defaultScheme = useTls ? 'wss' : 'ws';
        const hostName = req.headers.host?.split(':')[0] || '127.0.0.1';
        const hubUrl = typeof body.hubUrl === 'string' && body.hubUrl.trim()
          ? body.hubUrl.trim()
          : `${defaultScheme}://${hostName}:${wsPort}`;
        const offer = createJoinOffer(hubUrl, { wsSecret, expiresMinutes: 10 });
        const qrSvg = renderQrSvg(offer.uri);
        sendJson(res, 200, {
          code: offer.code,
          uri: offer.uri,
          hubFingerprint: offer.hubFingerprint,
          expiresAt: offer.expiresAt.toISOString(),
          qrSvg,
        });
        return;
      }

      const revokeMatch = pathname.match(/^\/api\/workers\/([^/]+)\/revoke$/);
      if (method === 'POST' && revokeMatch) {
        if (!enforceRole(principal, 'admin', res)) return;
        if (requiresStepUpCheck(principal)) { sendJson(res, 403, { error: 'Step-up confirmation required', stepUpRequired: true }); return; }
        const nodeId = decodeURIComponent(revokeMatch[1]);
        const ok = revokeWorker(nodeId);
        sendJson(res, ok ? 200 : 404, ok ? { ok: true, nodeId } : { error: 'Worker not found' });
        return;
      }

      // --- Scoped Tokens (node_id-bound) ---
      if (method === 'POST' && pathname === '/api/tokens') {
        if (!enforceRole(principal, 'admin', res)) return;
        if (requiresStepUpCheck(principal)) { sendJson(res, 403, { error: 'Step-up confirmation required', stepUpRequired: true }); return; }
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

      const tokenDeleteMatch = pathname.match(/^\/api\/tokens\/([^/]+)$/);
      if (method === 'DELETE' && tokenDeleteMatch) {
        if (!enforceRole(principal, 'admin', res)) return;
        const label = decodeURIComponent(tokenDeleteMatch[1]);
        const ok = revokeToken(label);
        sendJson(res, ok ? 200 : 404, ok ? { ok: true, label } : { error: 'Token not found' });
        return;
      }

      // --- Searchable Audit Explorer ---
      if (method === 'GET' && pathname === '/api/audit') {
        const limit = Math.max(1, Math.min(500, parseInt(urlObj.searchParams.get('limit') ?? '100', 10) || 100));
        const q = (urlObj.searchParams.get('q') ?? '').trim().toLowerCase();
        const outcome = (urlObj.searchParams.get('outcome') ?? '').trim().toLowerCase();
        let records = recentAudit(limit);
        if (outcome && outcome !== 'all') {
          records = records.filter(r => r.outcome === outcome);
        }
        if (q) {
          records = records.filter(r =>
            JSON.stringify(r).toLowerCase().includes(q),
          );
        }
        sendJson(res, 200, { records });
        return;
      }

      // --- Global Pause / Resume / Panic Kill ---
      if (method === 'POST' && pathname === '/api/pause') {
        if (!enforceRole(principal, 'admin', res)) return;
        setHubPaused(true);
        sendJson(res, 200, { ok: true, paused: true });
        return;
      }
      if (method === 'POST' && pathname === '/api/resume') {
        if (!enforceRole(principal, 'admin', res)) return;
        setHubPaused(false);
        sendJson(res, 200, { ok: true, paused: false });
        return;
      }
      if (method === 'POST' && pathname === '/api/panic') {
        if (!enforceRole(principal, 'admin', res)) return;
        const resPanic = panicStopAll(`console:${principal.principal}`);
        sendJson(res, 200, { ok: true, paused: true, ...resPanic });
        return;
      }

      // --- Phase 5: Telemetry / Cost Dashboard, Prometheus Metrics, Cedar Policies & RBAC ---
      if (method === 'GET' && pathname === '/api/telemetry') {
        sendJson(res, 200, getTelemetrySnapshot());
        return;
      }
      if (method === 'GET' && pathname === '/metrics') {
        res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(renderPrometheusMetrics());
        return;
      }
      if (method === 'GET' && pathname === '/api/cedar') {
        sendJson(res, 200, getCedarPolicySource());
        return;
      }
      if (method === 'PUT' && pathname === '/api/cedar') {
        if (!enforceRole(principal, 'admin', res)) return;
        const body = await readJsonBody(req);
        const source = typeof body.source === 'string' ? body.source : '';
        const policies = setCedarPolicySource(source);
        sendJson(res, 200, { ok: true, count: policies.length, policies });
        return;
      }
      if (method === 'POST' && pathname === '/api/cedar/evaluate') {
        const body = await readJsonBody(req);
        const evalRes = evaluateActiveCedar({
          principal: {
            id: String((body.principal as Record<string, unknown> | undefined)?.id ?? principal.principal),
            role: String((body.principal as Record<string, unknown> | undefined)?.role ?? principal.role),
          },
          action: String(body.action ?? 'run'),
          resource: {
            name: String((body.resource as Record<string, unknown> | undefined)?.name ?? '*'),
            nodeAlias: (body.resource as Record<string, unknown> | undefined)?.nodeAlias as string | undefined,
            driver: (body.resource as Record<string, unknown> | undefined)?.driver as string | undefined,
            sandbox: (body.resource as Record<string, unknown> | undefined)?.sandbox as string | undefined,
          },
          context: (body.context && typeof body.context === 'object' ? body.context : {}) as Record<string, unknown>,
        });
        sendJson(res, 200, evalRes);
        return;
      }
      if (method === 'GET' && pathname === '/api/rbac/roles') {
        sendJson(res, 200, { roles: getAllRbacRoles() });
        return;
      }
      if (method === 'POST' && pathname === '/api/rbac/roles') {
        if (!enforceRole(principal, 'admin', res)) return;
        const body = await readJsonBody(req);
        const target = typeof body.principal === 'string' ? body.principal.trim() : '';
        const role = typeof body.role === 'string' ? body.role.trim() : '';
        if (!target || !isValidRole(role)) {
          sendJson(res, 400, { error: 'principal and valid role (viewer|operator|admin) required' });
          return;
        }
        setPrincipalRole(target, role, 'console');
        sendJson(res, 200, { ok: true, principal: target, role });
        return;
      }
      const rbacDeleteMatch = pathname.match(/^\/api\/rbac\/roles\/(.+)$/);
      if (method === 'DELETE' && rbacDeleteMatch) {
        if (!enforceRole(principal, 'admin', res)) return;
        const ok = removePrincipalRole(decodeURIComponent(rbacDeleteMatch[1]));
        sendJson(res, ok ? 200 : 404, ok ? { ok: true } : { error: 'Role binding not found' });
        return;
      }

      // --- Sovereign Superpowers: Multi-Model Council, Pipelines, Failover, Memory, Cron & Privacy Shield ---
      if (method === 'POST' && pathname === '/api/council') {
        if (!enforceRole(principal, 'operator', res)) return;
        const body = await readJsonBody(req);
        const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
        if (!prompt) { sendJson(res, 400, { error: 'Prompt is required' }); return; }
        const out = await runCouncil({
          prompt,
          agents: Array.isArray(body.agents) ? body.agents.map(String) : undefined,
          judge: typeof body.judge === 'string' && body.judge.trim() ? body.judge.trim() : undefined,
          timeoutMs: typeof body.timeoutMs === 'number' ? body.timeoutMs : undefined,
          cwd: typeof body.cwd === 'string' && body.cwd.trim() ? body.cwd.trim() : undefined,
          worktree: body.worktree === true,
          meta: {
            source: 'console',
            principalId: `console:${principal.principal}`,
            project: typeof body.project === 'string' && body.project.trim() ? body.project.trim() : undefined,
            privacyMode: typeof body.privacy === 'string' ? (body.privacy as PrivacyShieldMode) : undefined,
          },
        });
        sendJson(res, 200, out);
        return;
      }

      if (method === 'POST' && pathname === '/api/pipeline') {
        if (!enforceRole(principal, 'operator', res)) return;
        const body = await readJsonBody(req);
        const input = typeof body.input === 'string' ? body.input.trim() : '';
        const steps = Array.isArray(body.steps) ? (body.steps as PipelineStepSpec[]) : [];
        if (!input || steps.length === 0) { sendJson(res, 400, { error: 'input and non-empty steps[] are required' }); return; }
        const out = await runPipeline({
          input,
          steps,
          timeoutMs: typeof body.timeoutMs === 'number' ? body.timeoutMs : undefined,
          meta: {
            source: 'console',
            principalId: `console:${principal.principal}`,
            project: typeof body.project === 'string' && body.project.trim() ? body.project.trim() : undefined,
            privacyMode: typeof body.privacy === 'string' ? (body.privacy as PrivacyShieldMode) : undefined,
          },
        });
        sendJson(res, 200, out);
        return;
      }

      if (method === 'POST' && pathname === '/api/fallback') {
        if (!enforceRole(principal, 'operator', res)) return;
        const body = await readJsonBody(req);
        const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
        if (!prompt) { sendJson(res, 400, { error: 'Prompt is required' }); return; }
        const out = await runFallbackChain({
          prompt,
          agents: Array.isArray(body.agents) ? body.agents.map(String) : undefined,
          timeoutMs: typeof body.timeoutMs === 'number' ? body.timeoutMs : undefined,
          meta: {
            source: 'console',
            principalId: `console:${principal.principal}`,
            project: typeof body.project === 'string' && body.project.trim() ? body.project.trim() : undefined,
            privacyMode: typeof body.privacy === 'string' ? (body.privacy as PrivacyShieldMode) : undefined,
          },
        });
        sendJson(res, 200, out);
        return;
      }

      if (method === 'GET' && pathname === '/api/orchestrations') {
        sendJson(res, 200, {
          runs: listOrchestrationRuns(30).map(r => ({
            ...r,
            result: (() => { try { return JSON.parse(r.result_json); } catch { return {}; } })(),
          })),
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/memory') {
        const project = urlObj.searchParams.get('project') || undefined;
        const q = (urlObj.searchParams.get('q') ?? '').trim();
        const items = q ? searchMemories(q, { project, limit: 50 }) : listMemories(project, 100);
        sendJson(res, 200, { items });
        return;
      }

      if (method === 'POST' && pathname === '/api/memory') {
        if (!enforceRole(principal, 'operator', res)) return;
        const body = await readJsonBody(req);
        const tags = Array.isArray(body.tags)
          ? body.tags.map(String)
          : typeof body.tags === 'string'
            ? body.tags.split(',').map(s => s.trim()).filter(Boolean)
            : [];
        const item = saveMemory({
          project: typeof body.project === 'string' ? body.project : 'default',
          key: String(body.key ?? ''),
          value: String(body.value ?? ''),
          tags,
          source: `console:${principal.principal}`,
        });
        sendJson(res, 201, { item });
        return;
      }

      const memDeleteMatch = pathname.match(/^\/api\/memory\/(\d+)$/);
      if (method === 'DELETE' && memDeleteMatch) {
        if (!enforceRole(principal, 'operator', res)) return;
        const ok = removeMemoryById(parseInt(memDeleteMatch[1], 10));
        sendJson(res, ok ? 200 : 404, ok ? { ok: true } : { error: 'Memory entry not found' });
        return;
      }

      if (method === 'GET' && pathname === '/api/schedules') {
        sendJson(res, 200, { schedules: listScheduledJobs() });
        return;
      }

      if (method === 'POST' && pathname === '/api/schedules') {
        if (!enforceRole(principal, 'operator', res)) return;
        const body = await readJsonBody(req);
        const kindRaw = String(body.kind ?? 'task');
        const kind = (['task', 'council', 'pipeline', 'fallback'].includes(kindRaw) ? kindRaw : 'task') as 'task' | 'council' | 'pipeline' | 'fallback';
        const job = createScheduledJob({
          name: String(body.name ?? ''),
          cronExpr: String(body.cronExpr ?? ''),
          kind,
          payload: (body.payload && typeof body.payload === 'object' ? body.payload : {}) as Record<string, unknown>,
          enabled: body.enabled !== false,
        });
        sendJson(res, 201, { job });
        return;
      }

      const schedRunMatch = pathname.match(/^\/api\/schedules\/([^/]+)\/run$/);
      if (method === 'POST' && schedRunMatch) {
        if (!enforceRole(principal, 'operator', res)) return;
        const out = await triggerScheduledJobNow(decodeURIComponent(schedRunMatch[1]));
        sendJson(res, 200, out);
        return;
      }

      const schedToggleMatch = pathname.match(/^\/api\/schedules\/([^/]+)\/toggle$/);
      if (method === 'POST' && schedToggleMatch) {
        if (!enforceRole(principal, 'operator', res)) return;
        const body = await readJsonBody(req);
        const ok = setScheduledJobEnabled(decodeURIComponent(schedToggleMatch[1]), body.enabled === true);
        sendJson(res, ok ? 200 : 404, ok ? { ok: true } : { error: 'Schedule not found' });
        return;
      }

      const schedDelMatch = pathname.match(/^\/api\/schedules\/([^/]+)$/);
      if (method === 'DELETE' && schedDelMatch) {
        if (!enforceRole(principal, 'operator', res)) return;
        const ok = deleteScheduledJob(decodeURIComponent(schedDelMatch[1]));
        sendJson(res, ok ? 200 : 404, ok ? { ok: true } : { error: 'Schedule not found' });
        return;
      }

      if (method === 'POST' && pathname === '/api/privacy/mode') {
        if (!enforceRole(principal, 'admin', res)) return;
        const body = await readJsonBody(req);
        const mode = String(body.mode ?? '');
        if (!['off', 'warn', 'redact', 'pseudonymize', 'local_only', 'block'].includes(mode)) {
          sendJson(res, 400, { error: 'mode must be off | warn | redact | pseudonymize | local_only | block' });
          return;
        }
        setPrivacyShieldMode(mode as PrivacyShieldMode);
        sendJson(res, 200, { ok: true, mode });
        return;
      }

      if (method === 'POST' && pathname === '/api/injection/mode') {
        if (!enforceRole(principal, 'admin', res)) return;
        const body = await readJsonBody(req);
        const mode = String(body.mode ?? '');
        if (!['off', 'warn', 'quarantine', 'block'].includes(mode)) {
          sendJson(res, 400, { error: 'mode must be off | warn | quarantine | block' });
          return;
        }
        setInjectionGuardMode(mode as InjectionGuardMode);
        sendJson(res, 200, { ok: true, mode });
        return;
      }

      if (method === 'GET' && pathname === '/api/receipts') {
        const limit = Math.max(1, Math.min(200, parseInt(urlObj.searchParams.get('limit') ?? '50', 10) || 50));
        sendJson(res, 200, { receipts: getRecentReceipts(limit), verification: verifyReceiptChain() });
        return;
      }

      if (method === 'POST' && pathname === '/api/receipts/verify') {
        sendJson(res, 200, verifyReceiptChain());
        return;
      }

      const rcptTaskMatch = pathname.match(/^\/api\/receipts\/([^/]+)$/);
      if (method === 'GET' && rcptTaskMatch) {
        sendJson(res, 200, { receipts: getReceiptsForTask(decodeURIComponent(rcptTaskMatch[1])) });
        return;
      }

      // --- Web Push (VAPID) Subscriptions ---
      if (method === 'GET' && pathname === '/api/push/vapid-key') {
        sendJson(res, 200, { publicKey: getOrCreateVapidPublicKey() });
        return;
      }
      if (method === 'POST' && pathname === '/api/push/subscribe') {
        const body = await readJsonBody(req);
        const endpoint = typeof body.endpoint === 'string' ? body.endpoint.trim() : '';
        const keys = (body.keys && typeof body.keys === 'object' ? body.keys : {}) as Record<string, unknown>;
        const p256dh = typeof keys.p256dh === 'string' ? keys.p256dh : '';
        const auth = typeof keys.auth === 'string' ? keys.auth : '';
        if (!endpoint || !endpoint.startsWith('https://') || !p256dh || !auth) {
          sendJson(res, 400, { error: 'Valid https Web Push subscription with keys.p256dh and keys.auth required' });
          return;
        }
        upsertConsolePushSubscription({ endpoint, p256dh, auth });
        sendJson(res, 201, { ok: true, count: listConsolePushSubscriptions().length });
        return;
      }
      if (method === 'DELETE' && pathname === '/api/push/subscribe') {
        const body = await readJsonBody(req);
        const endpoint = typeof body.endpoint === 'string' ? body.endpoint.trim() : '';
        deleteConsolePushSubscription(endpoint);
        sendJson(res, 200, { ok: true, count: listConsolePushSubscriptions().length });
        return;
      }

      sendJson(res, 404, { error: `Unknown Console route: ${method} ${pathname}` });
    } catch (err) {
      sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
  };

  const server: Server = useTls
    ? (createHttpsServer({ cert: readFileSync(tlsCertFile!), key: readFileSync(tlsKeyFile!) }, requestHandler) as unknown as Server)
    : createServer(requestHandler);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(uiPort, uiHost, () => {
      server.off('error', reject);
      const addr = server.address();
      if (addr && typeof addr === 'object') actualPort = addr.port;
      resolve();
    });
  });

  const proto = useTls ? 'https' : 'http';
  const displayHost = uiHost === '0.0.0.0' ? '127.0.0.1' : uiHost;
  const url = `${proto}://${displayHost}:${actualPort}`;
  console.log(`[console] Operator Console listening on ${url}`);

  return {
    server,
    url,
    port: actualPort,
    createMagicLink(baseUrlOverride?: string) {
      return createMagicLink(baseUrlOverride || url);
    },
    async close() {
      for (const client of sseClients) {
        try { client.end(); } catch { /* ignore */ }
      }
      sseClients.clear();
      await new Promise<void>(r => server.close(() => r()));
    },
  };
}
