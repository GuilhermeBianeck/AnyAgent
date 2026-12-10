/**
 * Phase 5 (P5.2) Optional Team & HA Layer Tests:
 *  - PostgreSQL Wire Protocol v3 + LISTEN/NOTIFY cross-replica EventBus fanout
 *  - Multi-User RBAC (viewer / operator / admin) enforcement across Console routes
 *  - OIDC Authorization Code + PKCE S256 + RS256 JWKS verification E2E
 *  - SAML 2.0 XML RSA-SHA256 Assertion Consumer (valid + tamper rejection)
 *  - Cedar Policy-as-Code engine (forbid-overrides-permit + live dispatch guard)
 *  - OpenTelemetry OTLP/HTTP JSON trace export + Prometheus `/metrics` + cost/latency
 */
import './helpers/isolate.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { createHash, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';

import { startConsoleServer, type ConsoleServerHandle } from '../src/console.js';
import { buildSessionCookie, createConsoleSession } from '../src/console-auth.js';
import { setPrincipalRole } from '../src/enterprise-auth.js';
import { setCedarPolicySource, evaluateCedarPolicies, parseCedarPolicies } from '../src/cedar.js';
import { startTelemetry, stopTelemetry, resetTelemetryForTest, flushOtelSpans } from '../src/otel.js';
import { PostgresStorageAdapter } from '../src/storage-adapter.js';
import { eventBus } from '../src/event-bus.js';
import { getAllAgents, insertTask } from '../src/db.js';
import { createTaskId, startAgentForTask, setHubPaused } from '../src/manager.js';
import { startGateway, connectWorker, type Gateway } from './helpers/worker.js';

const ADMIN_TOKEN = 'phase5-enterprise-admin-tok';
let gw: Gateway;
let ui: ConsoleServerHandle;

before(async () => {
  startTelemetry();
  gw = await startGateway();
  ui = await startConsoleServer({
    port: 0,
    host: '127.0.0.1',
    adminToken: ADMIN_TOKEN,
    wsPort: gw.port,
  });
});

after(async () => {
  setCedarPolicySource('');
  delete process.env.OIDC_ISSUER;
  delete process.env.OIDC_CLIENT_ID;
  delete process.env.OIDC_REDIRECT_URI;
  delete process.env.SAML_IDP_CERT_PEM;
  delete process.env.SAML_ENTITY_ID;
  delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  delete process.env.AGENT_COST_USD_PER_1K;
  setHubPaused(false);
  stopTelemetry();
  await ui.close();
  await gw.close();
});

async function apiJson(path: string, opts: { method?: string; cookie?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = {};
  if (opts.cookie) headers.Cookie = opts.cookie;
  if (opts.method && opts.method !== 'GET') headers['X-AnyAgent-CSRF'] = '1';
  let body: string | undefined;
  if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  const res = await fetch(`${ui.url}${path}`, { method: opts.method ?? 'GET', headers, body, redirect: 'manual' });
  const text = await res.text();
  let data: any = text;
  try { data = text ? JSON.parse(text) : {}; } catch { /* keep text */ }
  return { status: res.status, data, headers: res.headers };
}

function pgFrame(type: string, body: Buffer): Buffer {
  const buf = Buffer.alloc(1 + 4 + body.length);
  buf.writeUInt8(type.charCodeAt(0), 0);
  buf.writeInt32BE(4 + body.length, 1);
  body.copy(buf, 5);
  return buf;
}

// ---------------------------------------------------------------------------
// 1. PostgreSQL Wire Protocol v3 + LISTEN/NOTIFY HA Bridge
// ---------------------------------------------------------------------------

test('P5.2 PostgresStorageAdapter connects over PG wire v3, bootstraps schema, and bridges LISTEN/NOTIFY across HA replicas', async () => {
  const listeners = new Map<string, Set<net.Socket>>();
  const queriesSeen: string[] = [];

  const pgMock = net.createServer((sock) => {
    let authed = false;
    let buf = Buffer.alloc(0);
    sock.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      if (!authed) {
        if (buf.length < 8) return;
        const len = buf.readInt32BE(0);
        if (buf.length < len) return;
        buf = buf.subarray(len);
        authed = true;
        // AuthenticationOk + ReadyForQuery('I')
        const authOk = Buffer.alloc(4);
        authOk.writeInt32BE(0, 0);
        sock.write(Buffer.concat([pgFrame('R', authOk), pgFrame('Z', Buffer.from('I'))]));
        return;
      }
      while (buf.length >= 5) {
        const type = String.fromCharCode(buf[0]);
        const len = buf.readInt32BE(1);
        if (buf.length < 1 + len) break;
        const body = buf.subarray(5, 1 + len);
        buf = buf.subarray(1 + len);
        if (type === 'X') { sock.end(); return; }
        if (type === 'Q') {
          const sql = body.toString('utf-8').replace(/\0$/, '').trim();
          queriesSeen.push(sql);
          const listenMatch = sql.match(/^LISTEN\s+([a-zA-Z0-9_]+)/i);
          if (listenMatch) {
            const ch = listenMatch[1];
            if (!listeners.has(ch)) listeners.set(ch, new Set());
            listeners.get(ch)!.add(sock);
          }
          const notifyMatch = sql.match(/^NOTIFY\s+([a-zA-Z0-9_]+)\s*,\s*'([\s\S]*)'$/i);
          if (notifyMatch) {
            const ch = notifyMatch[1];
            const payload = notifyMatch[2].replace(/''/g, "'");
            const pidBuf = Buffer.alloc(4);
            pidBuf.writeInt32BE(42, 0);
            const notifyBody = Buffer.concat([pidBuf, Buffer.from(ch + '\0' + payload + '\0', 'utf-8')]);
            const frame = pgFrame('A', notifyBody);
            for (const ls of listeners.get(ch) ?? []) {
              if (!ls.destroyed) ls.write(frame);
            }
          }
          sock.write(Buffer.concat([pgFrame('C', Buffer.from('OK\0')), pgFrame('Z', Buffer.from('I'))]));
        }
      }
    });
    sock.on('close', () => {
      for (const set of listeners.values()) set.delete(sock);
    });
  });

  await new Promise<void>(r => pgMock.listen(0, '127.0.0.1', () => r()));
  const pgPort = (pgMock.address() as net.AddressInfo).port;
  const dbUrl = `postgres://anyagent:secret@127.0.0.1:${pgPort}/anyagent`;

  const replicaA = new PostgresStorageAdapter(dbUrl, { replicaId: 'replica-a', channel: 'aa_ha' });
  const replicaB = new PostgresStorageAdapter(dbUrl, { replicaId: 'replica-b', channel: 'aa_ha' });
  await replicaA.init();
  await replicaB.init();

  try {
    assert.equal(replicaA.health().connected, true);
    assert.equal(replicaB.health().haChannel, 'aa_ha');
    assert.ok(queriesSeen.some(q => q.includes('CREATE TABLE IF NOT EXISTS anyagent_ha_events')));
    assert.ok(queriesSeen.some(q => q === 'LISTEN aa_ha'));

    // Verify cross-replica NOTIFY delivery triggers remote EventBus re-emission (deduping self-echo)
    let observedCount = 0;
    const unsub = eventBus.on('hub.paused_changed', (d) => {
      if (d.paused) observedCount++;
    });
    await replicaA.publishReplicaEvent({
      timestamp: new Date().toISOString(),
      event: 'hub.paused_changed',
      data: { paused: true },
    });
    await new Promise(r => setTimeout(r, 80));
    unsub();
    // replicaB receives and re-emits once; replicaA ignores its own originReplicaId!
    assert.equal(observedCount, 1);
  } finally {
    await replicaA.close();
    await replicaB.close();
    await new Promise<void>(r => pgMock.close(() => r()));
  }
});

// ---------------------------------------------------------------------------
// 2. Multi-User RBAC (viewer / operator / admin)
// ---------------------------------------------------------------------------

test('P5.2 Multi-User RBAC enforces viewer, operator, and admin permissions on Console API', async () => {
  setPrincipalRole('alice-viewer', 'viewer', 'test');
  setPrincipalRole('bob-operator', 'operator', 'test');
  setPrincipalRole('carol-admin', 'admin', 'test');

  const viewerCookie = buildSessionCookie(createConsoleSession('alice-viewer', 'magic_link', true, 'viewer').rawSessionId, false).split(';')[0];
  const operatorCookie = buildSessionCookie(createConsoleSession('bob-operator', 'magic_link', true, 'operator').rawSessionId, false).split(';')[0];
  const adminCookie = buildSessionCookie(createConsoleSession('carol-admin', 'magic_link', true, 'admin').rawSessionId, false).split(';')[0];

  // Viewer can read overview & telemetry, blocked from operator/admin writes
  assert.equal((await apiJson('/api/overview', { cookie: viewerCookie })).status, 200);
  assert.equal((await apiJson('/api/telemetry', { cookie: viewerCookie })).status, 200);
  assert.equal((await apiJson('/api/pair', { method: 'POST', cookie: viewerCookie, body: {} })).status, 403);
  assert.equal((await apiJson('/api/pause', { method: 'POST', cookie: viewerCookie })).status, 403);

  // Operator can pair workers, blocked from admin-only pause/tokens/cedar/rbac
  assert.equal((await apiJson('/api/pair', { method: 'POST', cookie: operatorCookie, body: {} })).status, 200);
  assert.equal((await apiJson('/api/pause', { method: 'POST', cookie: operatorCookie })).status, 403);
  assert.equal((await apiJson('/api/tokens', { method: 'POST', cookie: operatorCookie, body: { label: 'op-denied' } })).status, 403);
  assert.equal((await apiJson('/api/cedar', { method: 'PUT', cookie: operatorCookie, body: { source: '' } })).status, 403);

  // Admin can manage RBAC roles & pause/resume
  const addRole = await apiJson('/api/rbac/roles', {
    method: 'POST',
    cookie: adminCookie,
    body: { principal: 'dave-new', role: 'operator' },
  });
  assert.equal(addRole.status, 200);
  const rolesRes = await apiJson('/api/rbac/roles', { cookie: adminCookie });
  assert.ok(rolesRes.data.roles.some((r: any) => r.principal === 'dave-new' && r.role === 'operator'));
  assert.equal((await apiJson('/api/rbac/roles/dave-new', { method: 'DELETE', cookie: adminCookie })).status, 200);
});

// ---------------------------------------------------------------------------
// 3. Enterprise OIDC (PKCE S256 + RS256 JWKS) & SAML 2.0 XML Signature ACS
// ---------------------------------------------------------------------------

test('P5.2 Enterprise SSO: OIDC PKCE S256 + RS256 JWKS login and SAML 2.0 RSA-SHA256 ACS verification', async () => {
  // Generate RSA keypair for mock IdP (used for both OIDC JWKS and SAML XML Signature)
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pubJwk = { ...(publicKey.export({ format: 'jwk' }) as Record<string, unknown>), kid: 'idp-rsa-1', alg: 'RS256', use: 'sig' };
  const pubPem = publicKey.export({ format: 'pem', type: 'spki' }).toString();

  // --- OIDC mock provider ---
  let expectedChallenge = '';
  let expectedNonce = '';
  const oidcIdp = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    const base = `http://127.0.0.1:${(oidcIdp.address() as net.AddressInfo).port}`;
    if (u.pathname === '/.well-known/openid-configuration') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        jwks_uri: `${base}/jwks`,
      }));
      return;
    }
    if (u.pathname === '/jwks') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ keys: [pubJwk] }));
      return;
    }
    if (u.pathname === '/token') {
      const chunks: Buffer[] = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        const params = new URLSearchParams(Buffer.concat(chunks).toString('utf-8'));
        const verifier = params.get('code_verifier') ?? '';
        const computed = createHash('sha256').update(verifier, 'ascii').digest('base64url');
        if (computed !== expectedChallenge) {
          res.writeHead(400);
          res.end(JSON.stringify({ error: 'invalid_grant' }));
          return;
        }
        const hdr = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'idp-rsa-1', typ: 'JWT' })).toString('base64url');
        const pay = Buffer.from(JSON.stringify({
          iss: base,
          sub: 'u-123',
          aud: 'anyagent-console',
          email: 'alice@corp.io',
          groups: ['anyagent-operators'],
          nonce: expectedNonce,
          exp: Math.floor(Date.now() / 1000) + 300,
        })).toString('base64url');
        const sig = cryptoSign('sha256', Buffer.from(`${hdr}.${pay}`, 'ascii'), privateKey).toString('base64url');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id_token: `${hdr}.${pay}.${sig}` }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>(r => oidcIdp.listen(0, '127.0.0.1', () => r()));
  const idpPort = (oidcIdp.address() as net.AddressInfo).port;
  process.env.OIDC_ISSUER = `http://127.0.0.1:${idpPort}`;
  process.env.OIDC_CLIENT_ID = 'anyagent-console';
  process.env.OIDC_REDIRECT_URI = `${ui.url}/auth/oidc/callback`;

  try {
    const startRes = await fetch(`${ui.url}/auth/oidc/login`, { redirect: 'manual' });
    assert.equal(startRes.status, 302);
    const authUrl = new URL(startRes.headers.get('location')!);
    const state = authUrl.searchParams.get('state')!;
    expectedChallenge = authUrl.searchParams.get('code_challenge')!;
    expectedNonce = authUrl.searchParams.get('nonce')!;
    assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256');

    const cbRes = await fetch(`${ui.url}/auth/oidc/callback?code=code_123&state=${encodeURIComponent(state)}`, { redirect: 'manual' });
    assert.equal(cbRes.status, 302);
    const oidcCookie = cbRes.headers.get('set-cookie')!.split(';')[0];
    const me = await apiJson('/api/auth/me', { cookie: oidcCookie });
    assert.equal(me.data.authenticated, true);
    assert.equal(me.data.principal.principal, 'oidc:alice@corp.io');
    assert.equal(me.data.principal.role, 'operator');
    assert.equal(me.data.principal.authMethod, 'oidc');
  } finally {
    await new Promise<void>(r => oidcIdp.close(() => r()));
  }

  // --- SAML 2.0 XML RSA-SHA256 Assertion Consumer ---
  process.env.SAML_IDP_CERT_PEM = pubPem;
  process.env.SAML_ENTITY_ID = 'urn:anyagent:console';

  const notAfter = new Date(Date.now() + 300_000).toISOString();
  const unsignedAssertion = `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion"><saml:Subject><saml:NameID>bob@corp.io</saml:NameID></saml:Subject><saml:Conditions NotOnOrAfter="${notAfter}"><saml:AudienceRestriction><saml:Audience>urn:anyagent:console</saml:Audience></saml:AudienceRestriction></saml:Conditions><saml:AttributeStatement><saml:Attribute Name="Role"><saml:AttributeValue>admin</saml:AttributeValue></saml:Attribute></saml:AttributeStatement></saml:Assertion>`;
  const digestB64 = createHash('sha256').update(unsignedAssertion, 'utf-8').digest('base64');
  const signedInfo = `<ds:SignedInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><ds:Reference><ds:DigestValue>${digestB64}</ds:DigestValue></ds:Reference></ds:SignedInfo>`;
  const sigB64 = cryptoSign('sha256', Buffer.from(signedInfo, 'utf-8'), privateKey).toString('base64');
  const signatureXml = `<ds:Signature xmlns:ds="http://www.w3.org/2000/09/xmldsig#">${signedInfo}<ds:SignatureValue>${sigB64}</ds:SignatureValue></ds:Signature>`;
  const signedAssertion = unsignedAssertion.replace('</saml:Assertion>', `${signatureXml}</saml:Assertion>`);
  const samlB64 = Buffer.from(`<samlp:Response>${signedAssertion}</samlp:Response>`, 'utf-8').toString('base64');

  const samlOk = await apiJson('/auth/saml/acs', { method: 'POST', body: { SAMLResponse: samlB64 } });
  assert.equal(samlOk.status, 200);
  assert.equal(samlOk.data.principal.principal, 'saml:bob@corp.io');
  assert.equal(samlOk.data.principal.role, 'admin');

  // Tampered assertion MUST be rejected fail-closed!
  const tamperedB64 = Buffer.from(`<samlp:Response>${signedAssertion.replace('bob@corp.io', 'evil@corp.io')}</samlp:Response>`, 'utf-8').toString('base64');
  const samlBad = await apiJson('/auth/saml/acs', { method: 'POST', body: { SAMLResponse: tamperedB64 } });
  assert.equal(samlBad.status, 400);
});

// ---------------------------------------------------------------------------
// 4. Cedar Policy-as-Code + Live Dispatch Guard
// ---------------------------------------------------------------------------

test('P5.2 Cedar Policy-as-Code enforces forbid-overrides-permit and blocks live task dispatch', async () => {
  const policies = parseCedarPolicies(`
    @id("permit-operators")
    permit (
      principal in Role::"operator",
      action == Action::"run",
      resource
    ) when {
      context.surface == "console"
    };

    @id("forbid-rm-rf")
    forbid (
      principal,
      action == Action::"run",
      resource
    ) when {
      context.intent like "*rm -rf*"
    };
  `);
  assert.equal(policies.length, 2);

  const allowed = evaluateCedarPolicies(policies, {
    principal: { id: 'bob', role: 'operator' },
    action: 'run',
    resource: { name: 'coder', nodeAlias: 'mac' },
    context: { surface: 'console', intent: 'run unit tests' },
  });
  assert.equal(allowed.decision, 'permit');

  // Strict Cedar forbid-overrides-permit!
  const forbidden = evaluateCedarPolicies(policies, {
    principal: { id: 'bob', role: 'operator' },
    action: 'run',
    resource: { name: 'coder', nodeAlias: 'mac' },
    context: { surface: 'console', intent: 'please rm -rf /' },
  });
  assert.equal(forbidden.decision, 'forbid');
  assert.deepEqual(forbidden.matchedPolicyIds, ['forbid-rm-rf']);

  // Live enforcement inside startAgentForTask via Console PUT /api/cedar
  const adminCookie = buildSessionCookie(createConsoleSession('cedar-admin', 'admin_token', true, 'admin').rawSessionId, false).split(';')[0];
  const putRes = await apiJson('/api/cedar', {
    method: 'PUT',
    cookie: adminCookie,
    body: {
      source: `
        @id("block-dangerous")
        forbid (principal, action == Action::"run", resource == Agent::"cedar-worker") when {
          context.intent contains "DROP TABLE"
        };
      `,
    },
  });
  assert.equal(putRes.status, 200);
  assert.equal(putRes.data.count, 1);

  const worker = await connectWorker(gw, 'cedar-host', [
    { name: 'cedar-worker', binary: '/bin/echo', description: 'test', capabilities: ['sql'] },
  ]);
  try {
    const cedarAgent = getAllAgents().find(a => a.name === 'cedar-worker' && a.node_id === worker.nodeId)!;
    assert.ok(cedarAgent);
    const taskId = createTaskId();
    insertTask(taskId, 'console', 'execute DROP TABLE users', 0);
    const outcome = startAgentForTask(
      cedarAgent,
      taskId,
      'execute DROP TABLE users',
      0,
      'explicit',
    );
    assert.equal(outcome.outcome, 'failed');
    assert.match(outcome.error ?? '', /block-dangerous/);
    assert.equal(worker.spawns.length, 0, 'Forbidden task must never spawn on worker');
  } finally {
    setCedarPolicySource('');
    await worker.close();
  }
});

// ---------------------------------------------------------------------------
// 5. OpenTelemetry OTLP/HTTP Export + Prometheus `/metrics` + Cost Analytics
// ---------------------------------------------------------------------------

test('P5.2 OpenTelemetry exports OTLP/HTTP spans, computes cost/latency percentiles, and serves Prometheus /metrics', async () => {
  resetTelemetryForTest();
  const otlpPayloads: any[] = [];
  const collector = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      otlpPayloads.push(JSON.parse(Buffer.concat(chunks).toString('utf-8')));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
  });
  await new Promise<void>(r => collector.listen(0, '127.0.0.1', () => r()));
  const colPort = (collector.address() as net.AddressInfo).port;
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT = `http://127.0.0.1:${colPort}`;
  process.env.AGENT_COST_USD_PER_1K = 'claude=0.02';

  try {
    eventBus.emit('task.state_changed', { taskId: 'task_otel_1', prevStatus: 'submitted', status: 'running', agentName: 'claude', nodeId: 'n1' });
    eventBus.emit('task.chunk', { taskId: 'task_otel_1', nodeId: 'n1', stream: 'stdout', text: 'x'.repeat(4000) }); // ~1000 tokens -> $0.02
    await new Promise(r => setTimeout(r, 15));
    eventBus.emit('task.state_changed', { taskId: 'task_otel_1', prevStatus: 'running', status: 'complete', agentName: 'claude', nodeId: 'n1' });

    const flushed = await flushOtelSpans();
    assert.equal(flushed, 1);
    assert.equal(otlpPayloads.length, 1);
    const span = otlpPayloads[0].resourceSpans[0].scopeSpans[0].spans[0];
    assert.equal(span.name, 'anyagent.task.claude');
    assert.equal(span.traceId.length, 32);
    assert.equal(span.spanId.length, 16);

    const adminCookie = buildSessionCookie(createConsoleSession('otel-admin', 'admin_token', true, 'admin').rawSessionId, false).split(';')[0];
    const tel = await apiJson('/api/telemetry', { cookie: adminCookie });
    assert.equal(tel.status, 200);
    assert.equal(tel.data.totalTasks, 1);
    assert.equal(tel.data.totalEstimatedCostUsd, 0.02);
    assert.ok(tel.data.p95Ms >= 10);

    const metricsRes = await apiJson('/metrics', { cookie: adminCookie });
    assert.equal(metricsRes.status, 200);
    assert.match(String(metricsRes.data), /anyagent_tasks_total 1/);
    assert.match(String(metricsRes.data), /anyagent_estimated_cost_usd_total 0\.02/);
  } finally {
    delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    delete process.env.AGENT_COST_USD_PER_1K;
    await new Promise<void>(r => collector.close(() => r()));
  }
});
