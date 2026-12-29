/**
 * Phase 4 Operator Console Test Suite (P4.1 & P4.2).
 *
 * Verifies:
 *  - Embedded PWA assets, strict CSP/security headers, gzipped bundle budget (<1.5MB), offline SVG QR
 *  - Pragmatic tiered auth: single-use CLI magic link (works over HTTP/LAN/Firefox), MCP_TOKEN login,
 *    SQLite session revocation, CSRF enforcement, loopback-only Tailscale proxy auth
 *  - Optional WebAuthn Passkeys (ECDSA P-256 register + login + signCount anti-clone + mutation step-up)
 *  - Full Cockpit workflows (killing NG-01): Pair QR, Task Launcher, real-time SSE (<100ms),
 *    interactive PTY input/nudge, cancel & retry, WYSIWYS Governance Inbox (approvals,
 *    quarantined agent hash-bound review, declarative policy CRUD), scoped tokens, audit, panic
 *  - Web Push VAPID keypair (0600) + subscriptions, ntfy & Gotify EventBus wakeup plugin,
 *    and Admin Socket `/v1/console/magic-link` integration.
 */
import { testHubDir } from './helpers/isolate.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import vm from 'node:vm';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { createHash, generateKeyPairSync, randomBytes, sign as cryptoSign } from 'node:crypto';
import { WebSocket } from 'ws';

import { insertPairCode, setApprovalMode } from '../src/db.js';
import { onSessionEnd } from '../src/gateway.js';
import { processNextQueued, setHubPaused } from '../src/manager.js';
import { eventBus } from '../src/event-bus.js';
import { startConsoleServer, sanitizeAndFoldTerminalLog, type ConsoleServerHandle } from '../src/console.js';
import { buildSessionCookie, createConsoleSession } from '../src/console-auth.js';
import { startAdminSocket, type AdminSocketHandle } from '../src/admin-socket.js';
import { renderQrSvg } from '../src/qr.js';
import { createWakeupPlugin } from '../src/plugins/ntfy.js';
import { startGateway, type Gateway } from './helpers/worker.js';

const ADMIN_TOKEN = 'phase4-console-admin-secret-999';

let gw: Gateway;
let ui: ConsoleServerHandle;
let admin: AdminSocketHandle;

before(async () => {
  onSessionEnd((nodeId) => { processNextQueued(nodeId); });
  gw = await startGateway();
  ui = await startConsoleServer({
    port: 0,
    host: '127.0.0.1',
    adminToken: ADMIN_TOKEN,
    wsPort: gw.port,
    wsSecret: 'phase4-ws-secret',
    mcpPort: 3000,
  });
  admin = await startAdminSocket({
    socketPath: join(testHubDir, 'run', 'admin-p4.sock'),
    wsPort: gw.port,
    wsSecret: 'phase4-ws-secret',
    consoleUrl: ui.url,
  });
});

after(async () => {
  delete process.env.UI_TRUST_TAILSCALE_PROXY;
  delete process.env.UI_TAILSCALE_ALLOWED_USERS;
  delete process.env.UI_REQUIRE_STEPUP;
  setHubPaused(false);
  setApprovalMode(0, 'off');
  await admin.close();
  await ui.close();
  await gw.close();
});

function extractCookiePair(setCookie: string | null): string {
  assert.ok(setCookie, 'Expected Set-Cookie header');
  return setCookie.split(';')[0];
}

async function apiJson(
  path: string,
  opts: {
    method?: string;
    cookie?: string;
    body?: unknown;
    csrf?: boolean;
    headers?: Record<string, string>;
  } = {},
): Promise<{ status: number; data: any; headers: Headers }> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.cookie) headers.Cookie = opts.cookie;
  if (opts.csrf !== false && opts.method && opts.method !== 'GET' && opts.method !== 'HEAD') {
    headers['X-AnyAgent-CSRF'] = '1';
  }
  let bodyStr: string | undefined;
  if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    bodyStr = JSON.stringify(opts.body);
  }
  const res = await fetch(`${ui.url}${path}`, {
    method: opts.method ?? 'GET',
    headers,
    body: bodyStr,
    redirect: 'manual',
  });
  const text = await res.text();
  let data: any = text;
  try { data = text ? JSON.parse(text) : {}; } catch { /* leave as text */ }
  return { status: res.status, data, headers: res.headers };
}

interface InteractiveWorker {
  nodeId: string;
  spawns: Array<{ taskId: string; binary: string; agentName?: string; executionId?: string }>;
  stdins: string[];
  kills: number;
  nextSpawn(): Promise<{ taskId: string; binary: string; agentName?: string; executionId?: string }>;
  nextStdin(): Promise<string>;
  chunk(taskId: string, stream: 'stdout' | 'stderr' | 'tty', text: string): void;
  output(taskId: string, type: 'status' | 'progress' | 'result' | 'error', payload: Record<string, unknown>): void;
  exit(code: number, executionId?: string): void;
  redeclare(agents: Array<Record<string, unknown>>): Promise<any>;
  close(): Promise<void>;
}

async function connectInteractiveWorker(
  name: string,
  agents: Array<Record<string, unknown>>,
): Promise<InteractiveWorker> {
  process.env.AUTO_APPROVE_LOOPBACK = '1';
  const code = randomBytes(8).toString('hex').toUpperCase();
  insertPairCode(code, new Date(Date.now() + 60_000), '');
  const { publicKey } = generateKeyPairSync('ed25519');
  const publicKeyHex = publicKey.export({ type: 'spki', format: 'der' }).toString('hex');

  const ws = new WebSocket(`ws://127.0.0.1:${gw.port}`);
  const send = (obj: object) => ws.send(JSON.stringify({ jsonrpc: '2.0', ...obj }));
  const spawns: InteractiveWorker['spawns'] = [];
  const stdins: string[] = [];
  let spawnConsumed = 0;
  let stdinConsumed = 0;
  const spawnWaiters: Array<(s: any) => void> = [];
  const stdinWaiters: Array<(s: string) => void> = [];
  let nextRpcId = 20;
  const rpcWaiters = new Map<number, (msg: any) => void>();

  const worker: InteractiveWorker = {
    nodeId: '',
    spawns,
    stdins,
    kills: 0,
    nextSpawn() {
      if (spawnConsumed < spawns.length) return Promise.resolve(spawns[spawnConsumed++]);
      return new Promise(r => spawnWaiters.push(s => { spawnConsumed++; r(s); }));
    },
    nextStdin() {
      if (stdinConsumed < stdins.length) return Promise.resolve(stdins[stdinConsumed++]);
      return new Promise(r => stdinWaiters.push(s => { stdinConsumed++; r(s); }));
    },
    chunk(taskId, stream, text) { send({ method: 'chunk', params: { taskId, stream, text } }); },
    output(taskId, type, payload) { send({ method: 'output', params: { taskId, type, payload } }); },
    exit(codeVal, executionId) { send({ method: 'exit', params: { code: codeVal, executionId } }); },
    redeclare(nextAgents) {
      const id = nextRpcId++;
      return new Promise((resolve) => {
        rpcWaiters.set(id, resolve);
        send({ method: 'declare', id, params: { name, description: 'interactive test worker', protocolVersion: 3, agents: nextAgents } });
      });
    },
    close: () => new Promise<void>(r => { ws.once('close', () => r()); ws.close(); }),
  };

  await new Promise<void>((resolve, reject) => {
    ws.on('error', reject);
    ws.on('open', () => send({ method: 'pair', id: 1, params: { code, publicKey: publicKeyHex, name } }));
    ws.on('message', (raw, isBinary) => {
      if (isBinary) {
        const data = raw.toString();
        stdins.push(data);
        const w = stdinWaiters.shift();
        if (w) w(data);
        return;
      }
      const msg = JSON.parse(raw.toString());
      if (msg.id && rpcWaiters.has(msg.id)) {
        const cb = rpcWaiters.get(msg.id)!;
        rpcWaiters.delete(msg.id);
        cb(msg);
        return;
      }
      if (msg.method === 'pair_result') {
        if (!msg.params?.success) return reject(new Error(`pairing failed: ${msg.params?.error}`));
        worker.nodeId = msg.params.nodeId;
        send({ method: 'declare', id: 10, params: { name, description: 'interactive test worker', protocolVersion: 3, agents } });
      } else if (msg.id === 10) {
        if (msg.error) return reject(new Error(msg.error.message));
        resolve();
      } else if (msg.method === 'spawn') {
        spawns.push(msg.params);
        const w = spawnWaiters.shift();
        if (w) w(msg.params);
      } else if (msg.method === 'stdin') {
        const data = String(msg.params?.data ?? '');
        stdins.push(data);
        const w = stdinWaiters.shift();
        if (w) w(data);
      } else if (msg.method === 'kill') {
        worker.kills++;
      }
    });
  });

  return worker;
}

function makeWebAuthnAssertion(
  privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'],
  challenge: string,
  signCount: number,
  rpId = 'localhost',
) {
  const clientDataJSON = Buffer.from(JSON.stringify({
    type: 'webauthn.get',
    challenge,
    origin: ui.url,
  }));
  const rpIdHash = createHash('sha256').update(rpId).digest();
  const flags = Buffer.from([0x01]); // UP flag set
  const counterBuf = Buffer.alloc(4);
  counterBuf.writeUInt32BE(signCount, 0);
  const authenticatorData = Buffer.concat([rpIdHash, flags, counterBuf]);
  const clientDataHash = createHash('sha256').update(clientDataJSON).digest();
  const signedPayload = Buffer.concat([authenticatorData, clientDataHash]);
  const signature = cryptoSign('sha256', signedPayload, privateKey);
  return {
    authenticatorData: authenticatorData.toString('base64url'),
    clientDataJSON: clientDataJSON.toString('base64url'),
    signature: signature.toString('base64url'),
  };
}

// ---------------------------------------------------------------------------
// 1. PWA Assets, Strict Security Headers, Bundle Size Budget & Offline QR
// ---------------------------------------------------------------------------

test('P4.1 PWA assets serve with strict CSP/headers, zero CDN deps, <1.5MB gzipped, and valid offline QR SVG', async () => {
  const paths = ['/', '/styles.css', '/app.js', '/manifest.webmanifest', '/sw.js', '/icon.svg'];
  let totalRaw = 0;
  let totalGzip = 0;

  for (const p of paths) {
    const res = await fetch(`${ui.url}${p}`);
    assert.equal(res.status, 200, `Expected 200 for ${p}`);
    const csp = res.headers.get('content-security-policy') ?? '';
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');

    const body = await res.text();
    const rawBytes = Buffer.byteLength(body, 'utf-8');
    const gzBytes = gzipSync(Buffer.from(body, 'utf-8')).length;
    totalRaw += rawBytes;
    totalGzip += gzBytes;

    // Air-gapped guarantee: no external CDN script/style links
    assert.ok(!body.includes('https://cdn.'), `${p} must not reference external CDNs`);
    assert.ok(!body.includes('unpkg.com'), `${p} must not reference unpkg`);

    if (p === '/manifest.webmanifest') {
      const manifest = JSON.parse(body);
      assert.equal(manifest.display, 'standalone');
      assert.ok(Array.isArray(manifest.icons) && manifest.icons.length > 0);
    }
    if (p === '/app.js' || p === '/sw.js') {
      assert.doesNotThrow(() => new vm.Script(body, { filename: p }), `${p} must be valid JavaScript syntax`);
    }
  }

  // Exit criterion: total gzipped frontend bundle < 1.5 MB (actual is ~10 KB!)
  assert.ok(totalGzip < 1_500_000, `Gzipped bundle ${totalGzip} exceeded 1.5MB budget`);
  assert.ok(totalRaw > 5_000 && totalGzip < 50_000, `Expected compact embedded console, got raw=${totalRaw}, gzip=${totalGzip}`);

  // Zero-dependency ISO/IEC 18004 QR SVG encoder handles short and long anyagent://join URIs
  const shortQr = renderQrSvg('anyagent://join/eyJ2IjozfQ');
  assert.match(shortQr, /^<svg[^>]*viewBox="0 0 \d+ \d+"/);
  assert.match(shortQr, /<path d="M/);

  const longUri = `anyagent://join/${'A'.repeat(280)}`;
  const longQr = renderQrSvg(longUri);
  assert.match(longQr, /^<svg[^>]*viewBox="0 0 \d+ \d+"/);
  assert.match(longQr, /<\/svg>$/);
});

// ---------------------------------------------------------------------------
// 2. Pragmatic Tiered Auth, Single-Use Magic Link, CSRF & Session Revocation
// ---------------------------------------------------------------------------

test('P4.1 Tiered Auth: single-use CLI magic link (HTTP/LAN safe), admin login, CSRF guard, and SQLite logout', async () => {
  // Unauthenticated access blocked
  const unauthOverview = await apiJson('/api/overview');
  assert.equal(unauthOverview.status, 401);

  const meUnauth = await apiJson('/api/auth/me');
  assert.equal(meUnauth.status, 200);
  assert.equal(meUnauth.data.authenticated, false);

  // Single-use CLI magic link
  const magic = ui.createMagicLink();
  assert.ok(magic.url.startsWith(`${ui.url}/auth/magic?token=`));

  const consumeRes = await fetch(magic.url, { redirect: 'manual' });
  assert.equal(consumeRes.status, 302);
  assert.equal(consumeRes.headers.get('location'), '/');
  const setCookie = consumeRes.headers.get('set-cookie') ?? '';
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Strict/i);
  // HTTP mode must NOT set Secure so localhost/LAN/Linux Firefox works seamlessly
  assert.ok(!/;\s*Secure\b/i.test(setCookie), 'HTTP console cookie must not set Secure flag');
  const magicCookie = extractCookiePair(setCookie);

  // Replaying the exact same magic link MUST fail (strictly single-use)
  const replayRes = await fetch(magic.url, { redirect: 'manual' });
  assert.equal(replayRes.status, 401);

  // Authenticated session resolves cleanly
  const meAuth = await apiJson('/api/auth/me', { cookie: magicCookie });
  assert.equal(meAuth.status, 200);
  assert.equal(meAuth.data.authenticated, true);
  assert.equal(meAuth.data.principal.authMethod, 'magic_link');

  // CSRF enforcement: missing X-AnyAgent-CSRF header blocked
  const noCsrf = await apiJson('/api/pause', { method: 'POST', cookie: magicCookie, csrf: false });
  assert.equal(noCsrf.status, 403);

  // CSRF enforcement: cross-origin Origin header blocked even with custom header
  const crossOrigin = await apiJson('/api/pause', {
    method: 'POST',
    cookie: magicCookie,
    headers: { Origin: 'https://evil.example' },
  });
  assert.equal(crossOrigin.status, 403);

  // Same-origin with CSRF header succeeds
  const validPause = await apiJson('/api/pause', {
    method: 'POST',
    cookie: magicCookie,
    headers: { Origin: ui.url },
  });
  assert.equal(validPause.status, 200);
  assert.equal(validPause.data.paused, true);
  await apiJson('/api/resume', { method: 'POST', cookie: magicCookie });

  // Logout revokes session in SQLite immediately
  const logout = await apiJson('/auth/logout', { method: 'POST', cookie: magicCookie });
  assert.equal(logout.status, 200);
  const afterLogout = await apiJson('/api/overview', { cookie: magicCookie });
  assert.equal(afterLogout.status, 401);

  // Admin token login: wrong token rejected, right token mints cookie
  const badLogin = await apiJson('/auth/login', { method: 'POST', body: { adminToken: 'wrong-token' } });
  assert.equal(badLogin.status, 401);
  const goodLogin = await apiJson('/auth/login', { method: 'POST', body: { adminToken: ADMIN_TOKEN } });
  assert.equal(goodLogin.status, 200);
  const adminCookie = extractCookiePair(goodLogin.headers.get('set-cookie'));
  const meAdmin = await apiJson('/api/auth/me', { cookie: adminCookie });
  assert.equal(meAdmin.data.principal.authMethod, 'admin_token');
});

// ---------------------------------------------------------------------------
// 3. Loopback-Only Tailscale Proxy Auth
// ---------------------------------------------------------------------------

test('P4.1 Tailscale proxy auth requires UI_TRUST_TAILSCALE_PROXY=1 and honors UI_TAILSCALE_ALLOWED_USERS', async () => {
  delete process.env.UI_TRUST_TAILSCALE_PROXY;
  delete process.env.UI_TAILSCALE_ALLOWED_USERS;

  // Ignored when not explicitly opted-in
  const denied = await apiJson('/api/overview', { headers: { 'Tailscale-User-Login': 'alice@example.com' } });
  assert.equal(denied.status, 401);

  // Works on loopback when opted-in
  process.env.UI_TRUST_TAILSCALE_PROXY = '1';
  const allowed = await apiJson('/api/auth/me', { headers: { 'Tailscale-User-Login': 'alice@example.com' } });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.data.authenticated, true);
  assert.equal(allowed.data.principal.principal, 'tailscale:alice@example.com');
  assert.equal(allowed.data.principal.authMethod, 'tailscale');

  // Enforces allowlist when configured
  process.env.UI_TAILSCALE_ALLOWED_USERS = 'bob@example.com, carol@example.com';
  const aliceDenied = await apiJson('/api/overview', { headers: { 'Tailscale-User-Login': 'alice@example.com' } });
  assert.equal(aliceDenied.status, 401);
  const bobAllowed = await apiJson('/api/overview', { headers: { 'Tailscale-User-Login': 'bob@example.com' } });
  assert.equal(bobAllowed.status, 200);

  delete process.env.UI_TRUST_TAILSCALE_PROXY;
  delete process.env.UI_TAILSCALE_ALLOWED_USERS;
});

// ---------------------------------------------------------------------------
// 4. Optional WebAuthn Passkeys (ECDSA P-256) + Mutation-Only Step-Up
// ---------------------------------------------------------------------------

test('P4.1 Optional WebAuthn Passkeys: P-256 register, assertion login, anti-clone signCount, and mutation step-up', async () => {
  // Login as admin to register a passkey
  const login = await apiJson('/auth/login', { method: 'POST', body: { adminToken: ADMIN_TOKEN } });
  const cookie = extractCookiePair(login.headers.get('set-cookie'));

  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  const credId = `cred_${randomBytes(12).toString('base64url')}`;

  // 1. Register passkey
  const regOpts = await apiJson('/api/auth/passkey/register/options', { method: 'POST', cookie });
  assert.equal(regOpts.status, 200);
  const regClientData = Buffer.from(JSON.stringify({
    type: 'webauthn.create',
    challenge: regOpts.data.challenge,
    origin: ui.url,
  })).toString('base64url');
  const regVerify = await apiJson('/api/auth/passkey/register/verify', {
    method: 'POST',
    cookie,
    body: {
      challengeId: regOpts.data.challengeId,
      credentialId: credId,
      publicKeySpki: spkiDer.toString('base64url'),
      clientDataJSON: regClientData,
      label: 'YubiKey-Test',
    },
  });
  assert.equal(regVerify.status, 201);
  assert.equal(regVerify.data.ok, true);

  // 2. Unauthenticated passkey login with valid ECDSA P-256 assertion (signCount = 1)
  const loginOpts = await apiJson('/api/auth/passkey/login/options', { method: 'POST' });
  assert.equal(loginOpts.status, 200);
  const assertion1 = makeWebAuthnAssertion(privateKey, loginOpts.data.challenge, 1);
  const loginVerify = await apiJson('/api/auth/passkey/login/verify', {
    method: 'POST',
    body: {
      challengeId: loginOpts.data.challengeId,
      credentialId: credId,
      ...assertion1,
    },
  });
  assert.equal(loginVerify.status, 200);
  assert.equal(loginVerify.data.principal.authMethod, 'passkey');

  // 3. Cloned-authenticator signCount regression MUST fail (signCount <= 1)
  const replayOpts = await apiJson('/api/auth/passkey/login/options', { method: 'POST' });
  const regressed = makeWebAuthnAssertion(privateKey, replayOpts.data.challenge, 1);
  const regressedVerify = await apiJson('/api/auth/passkey/login/verify', {
    method: 'POST',
    body: {
      challengeId: replayOpts.data.challengeId,
      credentialId: credId,
      ...regressed,
    },
  });
  assert.equal(regressedVerify.status, 401);
  assert.match(regressedVerify.data.error, /signCount/i);

  // 4. Mutation-only Step-Up (`UI_REQUIRE_STEPUP=1`)
  process.env.UI_REQUIRE_STEPUP = '1';
  const nonStepped = createConsoleSession('op-stepup', 'magic_link', false);
  const stepCookie = extractCookiePair(buildSessionCookie(nonStepped.rawSessionId, false));

  // Read operations still work without step-up
  const readOk = await apiJson('/api/overview', { cookie: stepCookie });
  assert.equal(readOk.status, 200);

  // Privilege-widening mutation (minting token) blocked until step-up
  const blockedMint = await apiJson('/api/tokens', {
    method: 'POST',
    cookie: stepCookie,
    body: { label: 'needs-stepup' },
  });
  assert.equal(blockedMint.status, 403);
  assert.equal(blockedMint.data.stepUpRequired, true);

  // Step up with real passkey assertion (signCount = 2)
  const stepOpts = await apiJson('/api/auth/passkey/step-up/options', { method: 'POST', cookie: stepCookie });
  assert.equal(stepOpts.status, 200);
  const assertion2 = makeWebAuthnAssertion(privateKey, stepOpts.data.challenge, 2);
  const stepped = await apiJson('/api/auth/step-up', {
    method: 'POST',
    cookie: stepCookie,
    body: {
      challengeId: stepOpts.data.challengeId,
      credentialId: credId,
      ...assertion2,
    },
  });
  assert.equal(stepped.status, 200);
  assert.equal(stepped.data.method, 'passkey');

  // Now the exact same mutation succeeds!
  const allowedMint = await apiJson('/api/tokens', {
    method: 'POST',
    cookie: stepCookie,
    body: { label: 'stepped-up-tok', readonly: true },
  });
  assert.equal(allowedMint.status, 201);
  assert.ok(allowedMint.data.token);
  await apiJson('/api/tokens/stepped-up-tok', { method: 'DELETE', cookie: stepCookie });
  delete process.env.UI_REQUIRE_STEPUP;
});

// ---------------------------------------------------------------------------
// 5. Full Cockpit Workflows: Pair QR, Task Launcher, <100ms SSE, PTY Input,
//    Cancel/Retry, WYSIWYS Governance Inbox, Quarantined Diff & Audit
// ---------------------------------------------------------------------------

test('P4.2 Cockpit E2E: Pair QR, Task Launcher, <100ms SSE stream, PTY nudge, Retry/Cancel, Governance Inbox & Quarantine', async () => {
  const login = await apiJson('/auth/login', { method: 'POST', body: { adminToken: ADMIN_TOKEN } });
  const cookie = extractCookiePair(login.headers.get('set-cookie'));

  // 1. 1-Click Pair Offer with offline QR SVG
  const pairRes = await apiJson('/api/pair', { method: 'POST', cookie, body: {} });
  assert.equal(pairRes.status, 200);
  assert.match(pairRes.data.uri, /^anyagent:\/\/join\//);
  assert.ok(pairRes.data.hubFingerprint);
  assert.match(pairRes.data.qrSvg, /^<svg/);

  // Connect interactive worker
  const worker = await connectInteractiveWorker('cockpit-mac', [
    {
      name: 'coder',
      binary: '/usr/bin/echo',
      description: 'Interactive coding agent',
      capabilities: ['code', 'refactor'],
      driver: 'pty',
      sandbox: 'strict',
    },
  ]);

  try {
    // 2. Open real SSE stream and verify <100ms chunk latency
    const sseAbort = new AbortController();
    const sseRes = await fetch(`${ui.url}/api/events`, {
      headers: { Cookie: cookie },
      signal: sseAbort.signal,
    });
    assert.equal(sseRes.status, 200);
    assert.match(sseRes.headers.get('content-type') ?? '', /text\/event-stream/);
    const reader = sseRes.body!.getReader();
    const dec = new TextDecoder();

    const readSseUntil = async (matchEvent: string, timeoutMs = 3000): Promise<{ event: string; data: any }> => {
      const deadline = Date.now() + timeoutMs;
      let buf = '';
      while (Date.now() < deadline) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let idx: number;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const evLine = block.split('\n').find(l => l.startsWith('event: '));
          const dataLine = block.split('\n').find(l => l.startsWith('data: '));
          if (!evLine || !dataLine) continue;
          const evName = evLine.slice(7).trim();
          if (evName === matchEvent) {
            return { event: evName, data: JSON.parse(dataLine.slice(6)) };
          }
        }
      }
      throw new Error(`Timed out waiting for SSE event "${matchEvent}"`);
    };

    const connEvt = await readSseUntil('connected');
    assert.equal(typeof connEvt.data.fleetRevision, 'number');

    // 3. Launch task from Console (kills PRD-v3 NG-01)
    const launch = await apiJson('/api/tasks', {
      method: 'POST',
      cookie,
      body: { agent: 'coder', intent: 'fix authentication handler', sessionId: 'sess-ui-1' },
    });
    assert.equal(launch.status, 200);
    const taskId = launch.data.task.task_id as string;
    const spawn = await worker.nextSpawn();
    assert.equal(spawn.taskId, taskId);

    // Emit live chunk and measure end-to-end SSE delivery latency (< 100 ms target)
    const chunkPromise = readSseUntil('task.chunk');
    const t0 = performance.now();
    worker.chunk(taskId, 'stdout', 'diff --git a/auth.ts b/auth.ts\n+const ok = true;\n');
    const chunkEvt = await chunkPromise;
    const sseLatencyMs = performance.now() - t0;
    assert.equal(chunkEvt.data.data.taskId, taskId);
    assert.ok(sseLatencyMs < 100, `Expected SSE chunk latency < 100ms, got ${sseLatencyMs.toFixed(2)}ms`);

    // 4. Interactive PTY input / nudge from Console Inspector
    const stdinPromise = worker.nextStdin();
    const nudgeRes = await apiJson(`/api/tasks/${encodeURIComponent(taskId)}/input`, {
      method: 'POST',
      cookie,
      body: { data: 'yes\n' },
    });
    assert.equal(nudgeRes.status, 200);
    const receivedStdin = await stdinPromise;
    assert.equal(receivedStdin, 'yes\n');

    // Overview hydrates live rolling log buffer
    const ovDuring = await apiJson('/api/overview', { cookie });
    const runningTask = ovDuring.data.tasks.find((t: any) => t.task_id === taskId);
    assert.ok(runningTask.liveLog.includes('+const ok = true;'));

    // Complete task
    worker.output(taskId, 'result', { text: 'Patched auth.ts cleanly' });
    worker.exit(0, spawn.executionId);
    await new Promise(r => setTimeout(r, 40));

    // 5. Retry task & Cancel active run
    const retryRes = await apiJson(`/api/tasks/${encodeURIComponent(taskId)}/retry`, { method: 'POST', cookie });
    assert.equal(retryRes.status, 200);
    const retryId = retryRes.data.task.task_id as string;
    assert.notEqual(retryId, taskId);
    const retrySpawn = await worker.nextSpawn();
    assert.equal(retrySpawn.taskId, retryId);

    const cancelRes = await apiJson(`/api/tasks/${encodeURIComponent(retryId)}/cancel`, { method: 'POST', cookie });
    assert.equal(cancelRes.status, 200);
    await new Promise(r => setTimeout(r, 40));
    assert.ok(worker.kills >= 1, 'Cancel must send kill frame to worker');
    worker.exit(137, retrySpawn.executionId);
    await new Promise(r => setTimeout(r, 30));

    // 6. WYSIWYS Governance Inbox: Declarative Policy + Pending Approval + Approve
    const polCreate = await apiJson('/api/policies', {
      method: 'POST',
      cookie,
      body: { priority: 10, surface: 'console', agentPattern: 'coder', principalPattern: '*', action: 'require_approval', description: 'Gate coder' },
    });
    assert.equal(polCreate.status, 201);
    const policyId = polCreate.data.policy.id as number;

    const gated = await apiJson('/api/tasks', {
      method: 'POST',
      cookie,
      body: { agent: 'coder', intent: 'deploy release' },
    });
    assert.equal(gated.status, 200);
    assert.equal(gated.data.outcome, 'pending_approval');
    const gatedId = gated.data.task.task_id as string;

    const approveRes = await apiJson(`/api/approvals/${encodeURIComponent(gatedId)}/approve`, { method: 'POST', cookie });
    assert.equal(approveRes.status, 200);
    const gatedSpawn = await worker.nextSpawn();
    assert.equal(gatedSpawn.taskId, gatedId);
    worker.output(gatedId, 'result', { text: 'Deployed' });
    worker.exit(0, gatedSpawn.executionId);

    const polDel = await apiJson(`/api/policies/${policyId}`, { method: 'DELETE', cookie });
    assert.equal(polDel.status, 200);

    // 7. Quarantined Agent Diff Review with SHA-256 hash-bound TOCTOU protection
    await worker.redeclare([
      {
        name: 'coder',
        binary: '/usr/bin/mutated-coder-bin',
        description: 'Interactive coding agent',
        capabilities: ['code', 'refactor'],
        driver: 'pty',
        sandbox: 'strict',
      },
    ]);
    const ovReview = await apiJson('/api/overview', { cookie });
    assert.ok(ovReview.data.pendingReviews.length >= 1);
    const rev = ovReview.data.pendingReviews.find((r: any) => r.name === 'coder' && r.nodeId === worker.nodeId);
    assert.ok(rev, 'Expected quarantined review for mutated coder binary');
    assert.ok(rev.definitionHash);
    assert.equal(rev.before?.binary, '/usr/bin/echo');
    assert.equal(rev.after?.binary, '/usr/bin/mutated-coder-bin');
    assert.ok(Array.isArray(rev.changed) && rev.changed.includes('binary'));

    // Mismatched hash MUST be rejected with 409
    const badReview = await apiJson(`/api/reviews/${rev.id}/approve`, {
      method: 'POST',
      cookie,
      body: { definitionHash: 'stale-wrong-hash' },
    });
    assert.equal(badReview.status, 409);

    // Exact definitionHash succeeds
    const goodReview = await apiJson(`/api/reviews/${rev.id}/approve`, {
      method: 'POST',
      cookie,
      body: { definitionHash: rev.definitionHash },
    });
    assert.equal(goodReview.status, 200);

    // 8. Audit Explorer + Global Panic & Resume
    const auditRes = await apiJson('/api/audit?limit=50', { cookie });
    assert.equal(auditRes.status, 200);
    assert.ok(Array.isArray(auditRes.data.records));

    const panicRes = await apiJson('/api/panic', { method: 'POST', cookie });
    assert.equal(panicRes.status, 200);
    assert.equal(panicRes.data.paused, true);
    const resumeRes = await apiJson('/api/resume', { method: 'POST', cookie });
    assert.equal(resumeRes.status, 200);
    assert.equal(resumeRes.data.paused, false);

    sseAbort.abort();
  } finally {
    await worker.close();
  }
});

// ---------------------------------------------------------------------------
// 6. Web Push (VAPID 0600), ntfy/Gotify Wakeup Plugin & Admin Socket Link
// ---------------------------------------------------------------------------

test('P4.2 Web Push VAPID (0600), ntfy + Gotify wakeup notifications, and admin.sock console-link', async () => {
  const login = await apiJson('/auth/login', { method: 'POST', body: { adminToken: ADMIN_TOKEN } });
  const cookie = extractCookiePair(login.headers.get('set-cookie'));

  // 1. Web Push VAPID public key (65-byte uncompressed P-256 key, persisted mode 0600)
  const vapid1 = await apiJson('/api/push/vapid-key', { cookie });
  assert.equal(vapid1.status, 200);
  const rawPub = Buffer.from(vapid1.data.publicKey, 'base64url');
  assert.equal(rawPub.length, 65);
  assert.equal(rawPub[0], 0x04);
  const mode = statSync(join(testHubDir, 'data', 'vapid-key.json')).mode & 0o777;
  assert.equal(mode, 0o600);

  // Reject insecure http:// push endpoint, accept https:// subscription
  const badSub = await apiJson('/api/push/subscribe', {
    method: 'POST',
    cookie,
    body: { endpoint: 'http://insecure.example/push', keys: { p256dh: 'abc', auth: 'def' } },
  });
  assert.equal(badSub.status, 400);

  const okSub = await apiJson('/api/push/subscribe', {
    method: 'POST',
    cookie,
    body: { endpoint: 'https://push.example/sub/1', keys: { p256dh: 'p256key', auth: 'authkey' } },
  });
  assert.equal(okSub.status, 201);
  assert.equal(okSub.data.count, 1);

  const delSub = await apiJson('/api/push/subscribe', {
    method: 'DELETE',
    cookie,
    body: { endpoint: 'https://push.example/sub/1' },
  });
  assert.equal(delSub.status, 200);
  assert.equal(delSub.data.count, 0);

  // 2. ntfy & Gotify Wakeup Plugin receives live EventBus events
  const received: Array<{ url: string; headers: http.IncomingHttpHeaders; body: string }> = [];
  const receiver = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      received.push({ url: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks).toString('utf-8') });
      res.writeHead(200);
      res.end('ok');
    });
  });
  await new Promise<void>(r => receiver.listen(0, '127.0.0.1', () => r()));
  const recvPort = (receiver.address() as { port: number }).port;

  const plugin = createWakeupPlugin({
    ntfyUrl: `http://127.0.0.1:${recvPort}/ntfy/anyagent`,
    ntfyToken: 'ntfy-secret',
    gotifyUrl: `http://127.0.0.1:${recvPort}/gotify`,
    gotifyToken: 'gotify-secret',
  });
  await plugin.start();
  try {
    eventBus.emit('approval.changed', {
      taskId: 'task-wake-1',
      status: 'pending',
      agentName: 'deploy-bot',
      intent: 'deploy to staging',
    });
    eventBus.emit('agent.quarantined', {
      nodeId: 'node-x',
      name: 'rogue',
      changed: ['binary'],
    });
    // Wait up to 2s for async fetch dispatches
    const deadline = Date.now() + 2000;
    while (received.length < 4 && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 25));
    }
    assert.equal(received.length, 4, `Expected 4 wakeup deliveries (2 ntfy + 2 gotify), got ${received.length}`);
    const ntfyHits = received.filter(r => r.url === '/ntfy/anyagent');
    const gotifyHits = received.filter(r => r.url === '/gotify/message');
    assert.equal(ntfyHits.length, 2);
    assert.equal(gotifyHits.length, 2);
    assert.equal(ntfyHits[0].headers.authorization, 'Bearer ntfy-secret');
    assert.equal(gotifyHits[0].headers['x-gotify-key'], 'gotify-secret');
    assert.match(ntfyHits.map(h => h.body).join('\n'), /task-wake-1/);
    assert.match(gotifyHits.map(h => h.body).join('\n'), /rogue/);
  } finally {
    await plugin.stop();
    await new Promise<void>(r => receiver.close(() => r()));
  }

  // 3. Admin Socket `/v1/console/magic-link` mints a live working Console magic link
  const sockRes = await new Promise<{ status: number; data: any }>((resolve, reject) => {
    const payload = JSON.stringify({ label: 'cli-operator' });
    const req = http.request({
      socketPath: admin.socketPath,
      path: '/v1/console/magic-link',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, data: JSON.parse(Buffer.concat(chunks).toString('utf-8')) }));
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
  assert.equal(sockRes.status, 200);
  assert.ok(sockRes.data.url.startsWith(`${ui.url}/auth/magic?token=`));

  // Follow minted link directly against Console server
  const loginRedirect = await fetch(sockRes.data.url, { redirect: 'manual' });
  assert.equal(loginRedirect.status, 302);
  const cliCookie = extractCookiePair(loginRedirect.headers.get('set-cookie'));
  const meCli = await apiJson('/api/auth/me', { cookie: cliCookie });
  assert.equal(meCli.data.authenticated, true);
  assert.equal(meCli.data.principal.principal, 'cli-operator');
});

// ---------------------------------------------------------------------------
// 7. v1.1.0 4-View WCAG AA Cockpit UI, Default Pipeline JSON & Themed Magic 401
// ---------------------------------------------------------------------------

test('v1.1.0 4-View WCAG AA Cockpit: 4 roving-tabindex views, valid default pipeline JSON, themed magic-link 401, light-mode AA contrast & modifier-safe shortcuts', async () => {
  const html = await (await fetch(`${ui.url}/`)).text();
  const css = await (await fetch(`${ui.url}/styles.css`)).text();
  const js = await (await fetch(`${ui.url}/app.js`)).text();

  // 1. Streamlined 4-View navigation with ARIA controls & roving tabindex
  const tabMatches = [...html.matchAll(/<button[^>]*role="tab"[^>]*data-tab="([^"]+)"[^>]*>/g)];
  assert.deepEqual(tabMatches.map(m => m[1]), ['fleet', 'runs', 'arena', 'security']);
  assert.match(html, /aria-controls="tab-fleet"[^>]*tabindex="0"/);
  assert.match(html, /aria-controls="tab-runs"[^>]*tabindex="-1"/);
  assert.match(html, /id="tab-fleet"[^>]*role="tabpanel"[^>]*aria-labelledby="tabbtn-fleet"/);
  assert.match(html, /id="tab-security"[^>]*role="tabpanel"[^>]*aria-labelledby="tabbtn-security"/);

  // High-frequency terminal log must NOT carry aria-live="polite"; fake push button removed
  const inspectorTag = html.match(/<div id="inspectorLog"[^>]*>/)?.[0] ?? '';
  assert.ok(inspectorTag && !inspectorTag.includes('aria-live'), '#inspectorLog must not spam aria-live');
  assert.ok(!html.includes('id="enablePushBtn"'), 'Unwired Enable Browser Web Push button must be removed');

  // Guided onboarding, Visual Pipeline Step Builder, Worktree cwd, Cedar editor, OIDC & no-token login states
  assert.match(html, /id="onboardingCard"/);
  assert.match(html, /id="pipeStepsVisual"/);
  assert.match(html, /id="councilCwd"/);
  assert.match(html, /id="orchestrationsList"/);
  assert.match(html, /id="cedarEditor"/);
  assert.match(html, /id="saveCedarBtn"/);
  assert.match(html, /id="oidcLoginBtn"/);
  assert.match(html, /id="noAdminTokenBox"/);
  assert.match(html, /id="themeToggleBtn"/);

  // 2. Default #pipeSteps JSON in static HTML must parse cleanly with zero 0x0A control character errors
  const pipeTaMatch = html.match(/<textarea[^>]*id="pipeSteps"[^>]*>([\s\S]*?)<\/textarea>/);
  assert.ok(pipeTaMatch?.[1], 'Expected default #pipeSteps JSON');
  const parsedDefaultSteps = JSON.parse(pipeTaMatch![1]);
  assert.ok(Array.isArray(parsedDefaultSteps) && parsedDefaultSteps.length === 2);
  assert.ok(parsedDefaultSteps[0].prompt.includes('\n{{input}}'));
  assert.ok(parsedDefaultSteps[1].prompt.includes('\n{{prev}}'));

  // 3. WCAG AA light-mode contrast variables, 390px mobile responsive grid, and modifier-key guard
  assert.match(css, /:root\[data-theme="light"\]/);
  assert.match(css, /minmax\(min\(100%, 320px\), 1fr\)/);
  assert.match(css, /#0369a1/);
  assert.match(css, /#6d28d9/);
  assert.match(css, /#15803d/);
  assert.match(js, /if \(e\.metaKey \|\| e\.ctrlKey \|\| e\.altKey\) return;/);
  assert.match(js, /Number\.isNaN\(parsed\) \? 100 : parsed/);

  // 4. Invalid / expired magic link serves dark/light themed Console card with "Back to Sign In" link
  const badMagic = await fetch(`${ui.url}/auth/magic?token=aaml_invalid_or_expired_test`, { redirect: 'manual' });
  assert.equal(badMagic.status, 401);
  const badMagicHtml = await badMagic.text();
  assert.match(badMagicHtml, /href="\/styles\.css"/);
  assert.match(badMagicHtml, /class="auth-card stack"/);
  assert.match(badMagicHtml, /Back to Sign In/);
});

// ---------------------------------------------------------------------------
// 8. v1.1.0 SGR + \r Terminal Folding, PTY-Only Stdin, Cedar, Memory Edit & Audit
// ---------------------------------------------------------------------------

test('v1.1.0 Terminal & API: SGR/CR overwrite folding, PTY-only task-scoped stdin, Cedar editor API, priority-0 policy, memory edit & Console audit', async () => {
  // 1. SGR color preservation + \r / \x1b[2K spinner overwrite folding + OSC/bidi stripping
  const foldedSpinner = sanitizeAndFoldTerminalLog(
    '',
    '\x1b]0;malicious-title\x07\x1b[1;36mCompiling 10%\x1b[0m\r\x1b[2K\x1b[32m✔ Built in 0.8s\x1b[0m\u202E\n',
  );
  assert.equal(foldedSpinner, '\x1b[32m✔ Built in 0.8s\x1b[0m\n');

  // Split CRLF across chunk boundaries must preserve the line intact
  const crChunk1 = sanitizeAndFoldTerminalLog('', 'First line\r');
  const crChunk2 = sanitizeAndFoldTerminalLog(crChunk1, '\nSecond line\n');
  assert.equal(crChunk2, 'First line\nSecond line\n');

  const login = await apiJson('/auth/login', { method: 'POST', body: { adminToken: ADMIN_TOKEN } });
  const cookie = extractCookiePair(login.headers.get('set-cookie'));

  // 2. Loopback Join URI warning vs explicit LAN/Tailscale hubUrl
  const localOffer = await apiJson('/api/pair', { method: 'POST', cookie, body: {} });
  assert.equal(localOffer.status, 200);
  assert.equal(localOffer.data.isLoopback, true);
  assert.match(localOffer.data.loopbackWarning, /loopback/i);

  const lanOffer = await apiJson('/api/pair', { method: 'POST', cookie, body: { hubUrl: 'ws://100.64.10.25:8080' } });
  assert.equal(lanOffer.status, 200);
  assert.equal(lanOffer.data.isLoopback, false);
  assert.equal(lanOffer.data.loopbackWarning, undefined);

  // 3. Task-scoped PTY stdin allowed ONLY on driver === 'pty', rejected (409) on driver === 'exec'
  const worker = await connectInteractiveWorker('v110-node', [
    { name: 'pty_sh', binary: '/usr/bin/echo', description: 'Interactive PTY agent', capabilities: ['pty'], driver: 'pty' },
    { name: 'exec_job', binary: '/usr/bin/echo', description: 'Batch exec agent', capabilities: ['exec'], driver: 'exec' },
  ]);
  try {
    const execRun = await apiJson('/api/tasks', {
      method: 'POST',
      cookie,
      body: { agent: 'exec_job@v110-node', intent: 'run batch report' },
    });
    assert.equal(execRun.status, 200);
    const execSpawn = await worker.nextSpawn();
    const execTaskId = execRun.data.task.task_id as string;

    // Exec task MUST reject /input with 409
    const rejectedInput = await apiJson(`/api/tasks/${encodeURIComponent(execTaskId)}/input`, {
      method: 'POST',
      cookie,
      body: { data: 'unauthorized-stdin\n' },
    });
    assert.equal(rejectedInput.status, 409);
    assert.match(rejectedInput.data.error, /PTY/i);

    worker.output(execTaskId, 'result', { text: 'batch complete' });
    worker.exit(0, execSpawn.executionId);
    await new Promise(r => setTimeout(r, 30));

    // PTY task accepts /input and overview exposes agentDriver === 'pty' vs 'exec'
    const ptyRun = await apiJson('/api/tasks', {
      method: 'POST',
      cookie,
      body: { agent: 'pty_sh@v110-node', intent: 'interactive shell' },
    });
    assert.equal(ptyRun.status, 200);
    const ptySpawn = await worker.nextSpawn();
    const ptyTaskId = ptyRun.data.task.task_id as string;

    const stdinWait = worker.nextStdin();
    const okInput = await apiJson(`/api/tasks/${encodeURIComponent(ptyTaskId)}/input`, {
      method: 'POST',
      cookie,
      body: { data: 'continue\n' },
    });
    assert.equal(okInput.status, 200);
    assert.equal(await stdinWait, 'continue\n');

    const ov = await apiJson('/api/overview', { cookie });
    const ptyTaskRow = ov.data.tasks.find((t: any) => t.task_id === ptyTaskId);
    const execTaskRow = ov.data.tasks.find((t: any) => t.task_id === execTaskId);
    assert.equal(ptyTaskRow.agentDriver, 'pty');
    assert.equal(execTaskRow.agentDriver, 'exec');

    worker.output(ptyTaskId, 'result', { text: 'pty complete' });
    worker.exit(0, ptySpawn.executionId);
    await new Promise(r => setTimeout(r, 30));
  } finally {
    await worker.close();
  }

  // 4. Priority 0 policy rule preserved as 0 (not coerced to 100)
  const p0Res = await apiJson('/api/policies', {
    method: 'POST',
    cookie,
    body: { priority: 0, surface: 'mcp', agentPattern: 'prod*', principalPattern: '*', action: 'require_approval', description: 'Highest precedence rule' },
  });
  assert.equal(p0Res.status, 201);
  assert.equal(p0Res.data.policy.priority, 0);
  assert.equal(p0Res.data.policy.description, 'Highest precedence rule');
  await apiJson(`/api/policies/${p0Res.data.policy.id}`, { method: 'DELETE', cookie });

  // 5. Opt-In Cedar Policy-as-Code live validation & save via Console API
  const badCedar = await apiJson('/api/cedar', {
    method: 'PUT',
    cookie,
    body: { source: 'forbid (principal, action == );' },
  });
  assert.equal(badCedar.status, 400);

  const validCedarSrc = '@id("console-test-rule")\nforbid (principal, action == Action::"run", resource == Agent::"blocked-bot");';
  const goodCedar = await apiJson('/api/cedar', {
    method: 'PUT',
    cookie,
    body: { source: validCedarSrc },
  });
  assert.equal(goodCedar.status, 200);
  assert.equal(goodCedar.data.count, 1);

  const ovWithCedar = await apiJson('/api/overview', { cookie });
  assert.equal(ovWithCedar.data.cedarCount, 1);
  assert.equal(ovWithCedar.data.cedarSource, validCedarSrc);

  await apiJson('/api/cedar', { method: 'PUT', cookie, body: { source: '' } });

  // 6. In-place Shared Memory Vault edit/update (PUT /api/memory/:id)
  const memCreated = await apiJson('/api/memory', {
    method: 'POST',
    cookie,
    body: { project: 'cockpit', key: 'db-choice', value: 'SQLite', tags: 'db' },
  });
  assert.equal(memCreated.status, 201);
  const memId = memCreated.data.item.id as number;

  const memUpdated = await apiJson(`/api/memory/${memId}`, {
    method: 'PUT',
    cookie,
    body: { project: 'cockpit', key: 'db-engine', value: 'SQLite WAL + Ed25519 receipts', tags: 'db,security' },
  });
  assert.equal(memUpdated.status, 200);
  assert.equal(memUpdated.data.item.key, 'db-engine');
  assert.equal(memUpdated.data.item.value, 'SQLite WAL + Ed25519 receipts');

  const memList = await apiJson('/api/memory?project=cockpit', { cookie });
  assert.equal(memList.data.items.length, 1, 'Renamed memory key must not leave stale duplicate');
  await apiJson(`/api/memory/${memUpdated.data.item.id}`, { method: 'DELETE', cookie });

  // 7. Unified Audit Explorer records Console mutations with console:<principal> attribution
  const auditCheck = await apiJson('/api/audit?limit=50&q=console.', { cookie });
  assert.equal(auditCheck.status, 200);
  const toolsLogged = auditCheck.data.records.map((r: any) => r.tool);
  assert.ok(toolsLogged.includes('console.task.launch'), 'Expected console.task.launch in audit log');
  assert.ok(toolsLogged.includes('console.cedar.update'), 'Expected console.cedar.update in audit log');
  assert.ok(toolsLogged.includes('console.memory.update'), 'Expected console.memory.update in audit log');
});
