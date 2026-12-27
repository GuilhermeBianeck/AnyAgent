/**
 * Web & HTTP Surface Security Regression Suite (December 2026):
 *   1. Operator Console (:3030) hardened CSP/COOP/CORP/Permissions-Policy headers,
 *      PWA Service Worker relative-path enforcement, and login brute-force lockout (429).
 *   2. WebAuthn Phishing-Resistance: rejects mismatched `clientData.origin` and `rpIdHash`.
 *   3. OAuth 2.1 Consent Form anti-clickjacking CSP + single-use CSRF token + RFC 7591 flood limit.
 *   4. SAML 2.0 XXE, XML Signature Wrapping (XSW), and Assertion Replay defenses.
 *   5. A2A Push Webhook SSRF (IPv4/IPv6-mapped metadata, RFC1918 LAN, redirect pivot) & MCP auth lockout.
 *   6. Blind E2E Relay bounded RAM channel eviction, SSE subscriber cap, and strict headers.
 */

import './helpers/isolate.js';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash, generateKeyPairSync, randomBytes, sign as cryptoSign } from 'node:crypto';
import { startConsoleServer, type ConsoleServerHandle } from '../src/console.js';
import { isWebhookUrlAllowed } from '../src/a2a.js';
import { resetHttpRateLimitersForTest } from '../src/http-security.js';
import { resetSamlReplayCacheForTest } from '../src/enterprise-auth.js';
import { startMcp, type McpHarness } from './helpers/mcp.js';
import { startGateway, connectWorker, type Gateway, type FakeWorker } from './helpers/worker.js';
import { startBlindRelayServer } from '../../relay/src/index.mjs';

const ADMIN_TOKEN = 'websec-admin-token-2026';

let gw: Gateway;
let worker: FakeWorker;
let mcp: McpHarness;
let mcpBase: string;
let ui: ConsoleServerHandle;

before(async () => {
  process.env.A2A_ENABLED = '1';
  gw = await startGateway();
  worker = await connectWorker(gw, 'secbox', [
    { name: 'echoer', binary: '/bin/echo', description: 'Echo test agent', capabilities: ['test'] },
  ]);
  mcp = await startMcp(ADMIN_TOKEN);
  mcpBase = `http://127.0.0.1:${(mcp.server.address() as AddressInfo).port}`;
  ui = await startConsoleServer({
    port: 0,
    host: '127.0.0.1',
    adminToken: ADMIN_TOKEN,
    wsPort: gw.port,
    mcpPort: (mcp.server.address() as AddressInfo).port,
  });
});

beforeEach(() => {
  resetHttpRateLimitersForTest();
  resetSamlReplayCacheForTest();
});

after(async () => {
  resetHttpRateLimitersForTest();
  resetSamlReplayCacheForTest();
  delete process.env.A2A_ENABLED;
  delete process.env.SAML_IDP_CERT_PEM;
  delete process.env.SAML_ENTITY_ID;
  await ui.close();
  await worker.close();
  await gw.close();
  await mcp.close();
});

test('1. Console hardened headers, Service Worker open-redirect guard, and login brute-force lockout', async () => {
  const indexRes = await fetch(`${ui.url}/`);
  assert.equal(indexRes.status, 200);
  const csp = indexRes.headers.get('content-security-policy') ?? '';
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /frame-src 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /form-action 'self'/);
  assert.equal(indexRes.headers.get('x-frame-options'), 'DENY');
  assert.equal(indexRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(indexRes.headers.get('cross-origin-opener-policy'), 'same-origin');
  assert.equal(indexRes.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.match(indexRes.headers.get('permissions-policy') ?? '', /camera=\(\)/);

  // PWA Service Worker must sanitize notificationclick URLs to relative paths only
  const swText = await (await fetch(`${ui.url}/sw.js`)).text();
  assert.match(swText, /openWindow\(safePath\)/);

  // Console Governance UI exposes Injection Firewall & Receipt Chain verifier
  const htmlText = await indexRes.text();
  assert.match(htmlText, /id="injectionModeSelect"/);
  assert.match(htmlText, /id="verifyReceiptsBtn"/);

  // 12 failed POST /auth/login attempts trigger 429 lockout
  for (let i = 0; i < 12; i++) {
    const bad = await fetch(`${ui.url}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AnyAgent-CSRF': '1' },
      body: JSON.stringify({ adminToken: `wrong-${i}` }),
    });
    assert.equal(bad.status, 401);
  }
  const locked = await fetch(`${ui.url}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-AnyAgent-CSRF': '1' },
    body: JSON.stringify({ adminToken: ADMIN_TOKEN }),
  });
  assert.equal(locked.status, 429);
  assert.ok(Number(locked.headers.get('retry-after')) >= 1);
});

test('2. WebAuthn Passkeys reject phishing clientData.origin and foreign rpIdHash', async () => {
  const loginRes = await fetch(`${ui.url}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-AnyAgent-CSRF': '1' },
    body: JSON.stringify({ adminToken: ADMIN_TOKEN }),
  });
  assert.equal(loginRes.status, 200);
  const cookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0];

  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spkiB64 = (publicKey.export({ type: 'spki', format: 'der' }) as Buffer).toString('base64url');
  const credId = `cred_sec_${randomBytes(10).toString('base64url')}`;

  // Phishing registration origin MUST fail
  const regOpt1 = await (await fetch(`${ui.url}/api/auth/passkey/register/options`, {
    method: 'POST',
    headers: { Cookie: cookie, 'X-AnyAgent-CSRF': '1' },
  })).json() as { challengeId: string; challenge: string };

  const phishRegClientData = Buffer.from(JSON.stringify({
    type: 'webauthn.create',
    challenge: regOpt1.challenge,
    origin: 'https://evil-phishing.example',
  })).toString('base64url');

  const phishRegRes = await fetch(`${ui.url}/api/auth/passkey/register/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-AnyAgent-CSRF': '1' },
    body: JSON.stringify({
      challengeId: regOpt1.challengeId,
      credentialId: credId,
      publicKeySpki: spkiB64,
      clientDataJSON: phishRegClientData,
    }),
  });
  assert.equal(phishRegRes.status, 400);

  // Legitimate registration origin succeeds
  const regOpt2 = await (await fetch(`${ui.url}/api/auth/passkey/register/options`, {
    method: 'POST',
    headers: { Cookie: cookie, 'X-AnyAgent-CSRF': '1' },
  })).json() as { challengeId: string; challenge: string };

  const goodRegClientData = Buffer.from(JSON.stringify({
    type: 'webauthn.create',
    challenge: regOpt2.challenge,
    origin: ui.url,
  })).toString('base64url');

  const goodRegRes = await fetch(`${ui.url}/api/auth/passkey/register/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-AnyAgent-CSRF': '1' },
    body: JSON.stringify({
      challengeId: regOpt2.challengeId,
      credentialId: credId,
      publicKeySpki: spkiB64,
      clientDataJSON: goodRegClientData,
    }),
  });
  assert.equal(goodRegRes.status, 201);

  const buildAssertion = (challenge: string, origin: string, rpId: string, count: number) => {
    const clientDataBuf = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin }));
    const rpIdHash = createHash('sha256').update(rpId).digest();
    const counterBuf = Buffer.alloc(4);
    counterBuf.writeUInt32BE(count, 0);
    const authData = Buffer.concat([rpIdHash, Buffer.from([0x01]), counterBuf]);
    const sig = cryptoSign('sha256', Buffer.concat([authData, createHash('sha256').update(clientDataBuf).digest()]), privateKey);
    return {
      authenticatorData: authData.toString('base64url'),
      clientDataJSON: clientDataBuf.toString('base64url'),
      signature: sig.toString('base64url'),
    };
  };

  // Phishing assertion origin MUST fail
  const logOpt1 = await (await fetch(`${ui.url}/api/auth/passkey/login/options`, {
    method: 'POST',
    headers: { 'X-AnyAgent-CSRF': '1' },
  })).json() as { challengeId: string; challenge: string };
  const badOriginRes = await fetch(`${ui.url}/api/auth/passkey/login/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-AnyAgent-CSRF': '1' },
    body: JSON.stringify({
      challengeId: logOpt1.challengeId,
      credentialId: credId,
      ...buildAssertion(logOpt1.challenge, 'https://evil-phishing.example', 'localhost', 1),
    }),
  });
  assert.equal(badOriginRes.status, 401);

  // Phishing rpIdHash MUST fail even if origin was spoofed in payload
  const logOpt2 = await (await fetch(`${ui.url}/api/auth/passkey/login/options`, {
    method: 'POST',
    headers: { 'X-AnyAgent-CSRF': '1' },
  })).json() as { challengeId: string; challenge: string };
  const badRpIdRes = await fetch(`${ui.url}/api/auth/passkey/login/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-AnyAgent-CSRF': '1' },
    body: JSON.stringify({
      challengeId: logOpt2.challengeId,
      credentialId: credId,
      ...buildAssertion(logOpt2.challenge, ui.url, 'evil-phishing.example', 2),
    }),
  });
  assert.equal(badRpIdRes.status, 401);

  // Valid assertion succeeds
  const logOpt3 = await (await fetch(`${ui.url}/api/auth/passkey/login/options`, {
    method: 'POST',
    headers: { 'X-AnyAgent-CSRF': '1' },
  })).json() as { challengeId: string; challenge: string };
  const goodAssertRes = await fetch(`${ui.url}/api/auth/passkey/login/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-AnyAgent-CSRF': '1' },
    body: JSON.stringify({
      challengeId: logOpt3.challengeId,
      credentialId: credId,
      ...buildAssertion(logOpt3.challenge, ui.url, 'localhost', 3),
    }),
  });
  assert.equal(goodAssertRes.status, 200);
});

test('3. OAuth 2.1 consent form enforces anti-clickjacking CSP, single-use CSRF token, and registration flood cap', async () => {
  const regRes = await fetch(`${mcpBase}/oauth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_name: 'csrf-test', redirect_uris: ['http://127.0.0.1:54321/cb'] }),
  });
  assert.equal(regRes.status, 201);
  const { client_id } = await regRes.json() as { client_id: string };

  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const redirectUri = 'http://127.0.0.1:54321/cb';

  const getForm = await fetch(
    `${mcpBase}/oauth/authorize?client_id=${encodeURIComponent(client_id)}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&code_challenge=${encodeURIComponent(challenge)}&code_challenge_method=S256`,
  );
  assert.equal(getForm.status, 200);
  assert.equal(getForm.headers.get('x-frame-options'), 'DENY');
  assert.match(getForm.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/);
  assert.match(getForm.headers.get('content-security-policy') ?? '', /form-action 'self'/);
  const formHtml = await getForm.text();
  const csrfMatch = formHtml.match(/name="csrf_token"\s+value="([^"]+)"/);
  assert.ok(csrfMatch?.[1], 'OAuth consent form must embed single-use csrf_token');
  const csrfToken = csrfMatch[1];

  // Form POST without csrf_token MUST be blocked (403) even with valid admin_token
  const noCsrfForm = new URLSearchParams({
    client_id,
    redirect_uri: redirectUri,
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    admin_token: ADMIN_TOKEN,
  });
  const blockedNoCsrf = await fetch(`${mcpBase}/oauth/authorize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: noCsrfForm.toString(),
    redirect: 'manual',
  });
  assert.equal(blockedNoCsrf.status, 403);

  // Cross-origin form POST MUST be blocked (403) even with csrf_token
  const crossOriginForm = new URLSearchParams(noCsrfForm);
  crossOriginForm.set('csrf_token', csrfToken);
  const blockedCrossOrigin = await fetch(`${mcpBase}/oauth/authorize`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Origin: 'https://evil-attacker.example',
    },
    body: crossOriginForm.toString(),
    redirect: 'manual',
  });
  assert.equal(blockedCrossOrigin.status, 403);

  // Same-origin form POST with valid single-use csrf_token succeeds (302)
  const validFormRes = await fetch(`${mcpBase}/oauth/authorize`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Origin: mcpBase,
    },
    body: crossOriginForm.toString(),
    redirect: 'manual',
  });
  assert.equal(validFormRes.status, 302);
  assert.match(validFormRes.headers.get('location') ?? '', /^http:\/\/127\.0\.0\.1:54321\/cb\?code=aacode_/);

  // Replaying the same csrf_token a second time MUST fail (403)
  const replayFormRes = await fetch(`${mcpBase}/oauth/authorize`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Origin: mcpBase,
    },
    body: crossOriginForm.toString(),
    redirect: 'manual',
  });
  assert.equal(replayFormRes.status, 403);

  // Dynamic Client Registration flood cap triggers 429 after 20 registrations
  let saw429 = false;
  for (let i = 0; i < 25; i++) {
    const r = await fetch(`${mcpBase}/oauth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_name: `flood-${i}`, redirect_uris: ['http://127.0.0.1:54321/cb'] }),
    });
    if (r.status === 429) {
      saw429 = true;
      break;
    }
  }
  assert.equal(saw429, true, 'RFC 7591 Dynamic Client Registration flood must be rate-limited');
});

test('4. SAML 2.0 ACS blocks replay attacks, XXE DTD/ENTITY payloads, and XML Signature Wrapping (XSW)', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  process.env.SAML_IDP_CERT_PEM = publicKey.export({ format: 'pem', type: 'spki' }).toString();
  process.env.SAML_ENTITY_ID = 'urn:anyagent:console';

  const notAfter = new Date(Date.now() + 300_000).toISOString();
  const buildSignedAssertion = (id: string, email: string) => {
    const unsigned = `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${id}"><saml:Subject><saml:NameID>${email}</saml:NameID></saml:Subject><saml:Conditions NotOnOrAfter="${notAfter}"><saml:AudienceRestriction><saml:Audience>urn:anyagent:console</saml:Audience></saml:AudienceRestriction></saml:Conditions><saml:AttributeStatement><saml:Attribute Name="Role"><saml:AttributeValue>operator</saml:AttributeValue></saml:Attribute></saml:AttributeStatement></saml:Assertion>`;
    const digest = createHash('sha256').update(unsigned, 'utf-8').digest('base64');
    const signedInfo = `<ds:SignedInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><ds:Reference URI="#${id}"><ds:DigestValue>${digest}</ds:DigestValue></ds:Reference></ds:SignedInfo>`;
    const sig = cryptoSign('sha256', Buffer.from(signedInfo, 'utf-8'), privateKey).toString('base64');
    return unsigned.replace('</saml:Assertion>', `<ds:Signature xmlns:ds="http://www.w3.org/2000/09/xmldsig#">${signedInfo}<ds:SignatureValue>${sig}</ds:SignatureValue></ds:Signature></saml:Assertion>`);
  };

  const validAssertion = buildSignedAssertion('_id_valid_1', 'secops@corp.io');
  const validSaml = Buffer.from(`<samlp:Response>${validAssertion}</samlp:Response>`, 'utf-8').toString('base64');

  // 1st submission succeeds
  const first = await fetch(`${ui.url}/auth/saml/acs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ SAMLResponse: validSaml }),
  });
  assert.equal(first.status, 200);

  // Replay of exact same assertion MUST fail (400)
  const replay = await fetch(`${ui.url}/auth/saml/acs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ SAMLResponse: validSaml }),
  });
  assert.equal(replay.status, 400);
  const replayBody = await replay.json() as { error: string };
  assert.match(replayBody.error, /replay/i);

  // XXE / DTD payload MUST fail closed
  const xxeXml = `<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><samlp:Response>${buildSignedAssertion('_id_xxe', 'xxe@corp.io')}</samlp:Response>`;
  const xxeRes = await fetch(`${ui.url}/auth/saml/acs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ SAMLResponse: Buffer.from(xxeXml, 'utf-8').toString('base64') }),
  });
  assert.equal(xxeRes.status, 400);
  assert.match(((await xxeRes.json()) as { error: string }).error, /DTD\/ENTITY/i);

  // XML Signature Wrapping (XSW: unsigned evil admin assertion prepended before genuine signed assertion) MUST fail closed
  const unsignedEvil = `<saml:Assertion ID="_evil"><saml:Subject><saml:NameID>attacker@corp.io</saml:NameID></saml:Subject></saml:Assertion>`;
  const xswXml = `<samlp:Response>${unsignedEvil}${buildSignedAssertion('_id_legit_2', 'victim@corp.io')}</samlp:Response>`;
  const xswRes = await fetch(`${ui.url}/auth/saml/acs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ SAMLResponse: Buffer.from(xswXml, 'utf-8').toString('base64') }),
  });
  assert.equal(xswRes.status, 400);
  assert.match(((await xswRes.json()) as { error: string }).error, /Multiple SAML Assertions/i);
});

test('5. A2A SSRF blocks IPv4/IPv6-mapped metadata, RFC1918 LAN, and HTTP redirect pivots; MCP locks out Bearer brute-force', async () => {
  // Cloud metadata & special addresses blocked
  assert.equal(isWebhookUrlAllowed('http://169.254.169.254/latest/meta-data/'), false);
  assert.equal(isWebhookUrlAllowed('http://[::ffff:169.254.169.254]/latest/meta-data/'), false);
  assert.equal(isWebhookUrlAllowed('http://100.100.100.200/latest/meta-data/'), false);
  assert.equal(isWebhookUrlAllowed('http://[fd00:ec2::254]/latest/meta-data/'), false);
  assert.equal(isWebhookUrlAllowed('http://0.0.0.0:3030/'), false);
  assert.equal(isWebhookUrlAllowed('https://user:secret@hooks.example.com/a2a'), false);

  // RFC1918 private LAN & IPv6 ULA blocked by default
  assert.equal(isWebhookUrlAllowed('http://10.0.0.5:8080/hook'), false);
  assert.equal(isWebhookUrlAllowed('http://172.16.12.4/hook'), false);
  assert.equal(isWebhookUrlAllowed('http://192.168.1.25/hook'), false);
  assert.equal(isWebhookUrlAllowed('http://[::ffff:192.168.1.25]/hook'), false);
  assert.equal(isWebhookUrlAllowed('http://[fd12:3456:789a::1]/hook'), false);

  // Standard external HTTPS allowed
  assert.equal(isWebhookUrlAllowed('https://hooks.example.com/a2a/callback'), true);

  // Live redirect-pivot SSRF check: if webhook responds 307 -> forbidden target, fetch(redirect:'error') NEVER follows it!
  let pivotTargetHit = false;
  const pivotTarget = http.createServer((_req, res) => {
    pivotTargetHit = true;
    res.writeHead(200);
    res.end('SECRET_METADATA');
  });
  await new Promise<void>(r => pivotTarget.listen(0, '127.0.0.1', () => r()));
  const targetPort = (pivotTarget.address() as AddressInfo).port;

  let redirectorHitResolve: () => void = () => {};
  const redirectorHit = new Promise<void>(r => { redirectorHitResolve = r; });
  const redirector = http.createServer((_req, res) => {
    res.writeHead(307, { Location: `http://127.0.0.1:${targetPort}/stolen` });
    res.end();
    redirectorHitResolve();
  });
  await new Promise<void>(r => redirector.listen(0, '127.0.0.1', () => r()));
  const redirectorPort = (redirector.address() as AddressInfo).port;

  try {
    const startRpc = await fetch(`${mcpBase}/a2a`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ADMIN_TOKEN}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'SendMessage',
        params: {
          message: { role: 'ROLE_USER', parts: [{ text: 'ssrf test' }], metadata: { skillId: 'echoer@secbox' } },
          configuration: { returnImmediately: true },
        },
      }),
    });
    const startJson = await startRpc.json() as { result: { task: { id: string } } };
    const taskId = startJson.result.task.id;
    await worker.nextSpawn();

    await fetch(`${mcpBase}/a2a`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ADMIN_TOKEN}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'CreateTaskPushNotificationConfig',
        params: { taskId, url: `http://127.0.0.1:${redirectorPort}/redirect` },
      }),
    });

    worker.output(taskId, 'result', { text: 'done' });
    await redirectorHit;
    await new Promise(r => setTimeout(r, 80));
    assert.equal(pivotTargetHit, false, 'A2A webhook delivery MUST NOT follow 307 HTTP redirects');
  } finally {
    await new Promise<void>(r => redirector.close(() => r()));
    await new Promise<void>(r => pivotTarget.close(() => r()));
  }

  // MCP HTTP gateway (:3000) returns security headers & locks out invalid Bearer brute-force with 429
  const healthRes = await fetch(`${mcpBase}/health`);
  assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(healthRes.headers.get('x-frame-options'), 'DENY');

  for (let i = 0; i < 25; i++) {
    const bad = await fetch(`${mcpBase}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer wrong-${i}` },
      body: '{}',
    });
    assert.equal(bad.status, 401);
  }
  const lockedMcp = await fetch(`${mcpBase}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ADMIN_TOKEN}` },
    body: '{}',
  });
  assert.equal(lockedMcp.status, 429);
});

test('6. Blind E2E Relay enforces strict security headers, bounded channel eviction, and SSE subscriber caps', async () => {
  const relay = await startBlindRelayServer({ port: 0, host: '127.0.0.1', maxChannels: 3, maxSubscribers: 1 });
  try {
    const hz = await fetch(`${relay.url}/healthz`);
    assert.equal(hz.status, 200);
    assert.equal(hz.headers.get('x-frame-options'), 'DENY');
    assert.equal(hz.headers.get('x-content-type-options'), 'nosniff');
    assert.match(hz.headers.get('content-security-policy') ?? '', /default-src 'none'/);

    const env = {
      v: 1,
      alg: 'X25519-HKDF-SHA256-AES256GCM',
      epk: 'AAAAAAAAAAAAAAAAAAAAAA',
      nonce: 'BBBBBBBBBBBBBBBB',
      ciphertext: 'CCCCCCCCCCCCCCCC',
      tag: 'DDDDDDDDDDDDDDDDDDDDDD',
    };

    // Publish to 5 distinct channels when maxChannels=3 -> RAM storage never exceeds 3 channels
    for (let i = 0; i < 5; i++) {
      const ch = `channel_cap_test_000${i}`;
      const res = await fetch(`${relay.url}/v1/channels/${ch}/envelopes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(env),
      });
      assert.equal(res.status, 202);
    }
    assert.equal(relay.inspectRawStorage().length, 3, 'Relay must evict oldest channels to cap RAM usage');

    // SSE subscriber cap: 1st stream succeeds (200), 2nd concurrent stream gets 503 until 1st closes
    const ac1 = new AbortController();
    const s1 = await fetch(`${relay.url}/v1/channels/channel_cap_test_0004/stream`, { signal: ac1.signal });
    assert.equal(s1.status, 200);

    const s2 = await fetch(`${relay.url}/v1/channels/channel_cap_test_0004/stream`);
    assert.equal(s2.status, 503);

    ac1.abort();
    await new Promise(r => setTimeout(r, 40));

    const ac3 = new AbortController();
    const s3 = await fetch(`${relay.url}/v1/channels/channel_cap_test_0004/stream`, { signal: ac3.signal });
    assert.equal(s3.status, 200);
    ac3.abort();
  } finally {
    await relay.close();
  }
});
