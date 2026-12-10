/**
 * Phase 2 Protocol Dominance & Agent-First Ergonomics — Conformance, Security & Benchmark Suite.
 *
 * Exercises production out-of-the-box defaults (mode='smart', blocking 60s default,
 * OAuth 2.1 enabled) against official @modelcontextprotocol/client v2 & @a2a-js/sdk v1.0.
 */
import './helpers/isolate.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createPublicKey, randomBytes, verify as cryptoVerify, type JsonWebKey as CryptoJsonWebKey } from 'node:crypto';
import { Agent as HttpAgent, createServer as createHttpServer, request as httpRequest, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client as ModernMcpClient, StreamableHTTPClientTransport as ModernHttpTransport } from '@modelcontextprotocol/client';
import { ClientFactory, ClientFactoryOptions, JsonRpcTransportFactory } from '@a2a-js/sdk/client';
import { verifyAgentCardSignature } from '@a2a-js/sdk';
import { insertNode, upsertAgent, getTask } from '../src/db.js';
import { createToken } from '../src/tokens.js';
import { clearToolsListCache, createMcpServer } from '../src/mcp.js';
import { recordRoutingOutcome, resetRouterMetrics, routeIntent } from '../src/router.js';
import { scheduler } from '../src/scheduler.js';
import { startGateway, connectWorker, type Gateway, type FakeWorker } from './helpers/worker.js';

const ADMIN_TOKEN = 'phase2-admin-secret';
let gw: Gateway;
let mcpServer: HttpServer;
let baseUrl: string;
let mcpUrl: URL;
let laptop: FakeWorker;
let gpu: FakeWorker;

async function connectModern(token = ADMIN_TOKEN, query = ''): Promise<ModernMcpClient> {
  const client = new ModernMcpClient(
    { name: 'phase2-test-client', version: '1.0.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  );
  const url = new URL(`${baseUrl}/mcp${query}`);
  await client.connect(new ModernHttpTransport(url, {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  }));
  return client;
}

async function rawMcpRpc(
  method: string,
  params: Record<string, unknown> = {},
  opts?: { token?: string; query?: string; headers?: Record<string, string> },
): Promise<{ status: number; headers: Headers; json: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}/mcp${opts?.query ?? ''}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${opts?.token ?? ADMIN_TOKEN}`,
      'MCP-Protocol-Version': '2026-07-28',
      ...(opts?.headers ?? {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const json = await res.json() as Record<string, unknown>;
  return { status: res.status, headers: res.headers, json };
}

before(async () => {
  process.env.A2A_ENABLED = '1';
  process.env.A2A_WAIT_MS = '5000';
  delete process.env.MCP_TOOL_MODE;
  delete process.env.MCP_DEFAULT_WAIT_MS;

  gw = await startGateway();
  laptop = await connectWorker(gw, 'laptop', [
    { name: 'claude', binary: 'claude', description: 'Claude Code coding assistant', capabilities: ['coding', 'refactoring'] },
    { name: 'codex', binary: 'codex', description: 'OpenAI Codex CLI', capabilities: ['coding', 'testing'] },
    { name: 'xcode', binary: 'xcodebuild', description: 'Apple Xcode iOS builder', capabilities: ['ios', 'swift', 'macos'] },
  ]);
  gpu = await connectWorker(gw, 'gpu', [
    { name: 'claude', binary: 'claude', description: 'Claude Code coding assistant', capabilities: ['coding', 'refactoring'] },
    { name: 'ollama', binary: 'ollama', description: 'Local Ollama LLM inference', capabilities: ['llm', 'summarize'] },
    { name: 'comfyui', binary: 'comfyui', description: 'Diffusion image rendering pipeline', capabilities: ['image', 'diffusion', 'render'] },
  ]);

  // Start MCP server with PURE production defaults (zero overrides)
  mcpServer = createMcpServer(0, ADMIN_TOKEN);
  if (!mcpServer.listening) {
    await new Promise<void>(r => mcpServer.once('listening', () => r()));
  }
  const { port } = mcpServer.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
  mcpUrl = new URL(`${baseUrl}/mcp`);
});

after(async () => {
  delete process.env.A2A_ENABLED;
  await laptop.close();
  await gpu.close();
  await gw.close();
  await new Promise<void>(r => mcpServer.close(() => r()));
});

test('P2.1 Token Benchmark: smart default is <1,500 tokens for 2 workers/6 agents; compact is <1,200 tokens at 50+ agents', async () => {
  // 1. Out-of-the-box default (smart mode)
  const smartRes = await rawMcpRpc('tools/list');
  assert.equal(smartRes.status, 200);
  const smartTools = (smartRes.json.result as { tools: Array<{ name: string }> }).tools;
  const smartNames = smartTools.map(t => t.name).sort();

  // Colliding agent `claude` gets explicit per-machine tools; unique agents get short names only!
  assert.ok(smartNames.includes('anyagent_claude_laptop'), 'colliding claude@laptop present');
  assert.ok(smartNames.includes('anyagent_claude_gpu'), 'colliding claude@gpu present');
  assert.ok(!smartNames.includes('anyagent_claude'), 'smart omits ambiguous bare tool on collision');
  assert.ok(smartNames.includes('anyagent_codex'), 'unique codex uses short form');
  assert.ok(!smartNames.includes('anyagent_codex_laptop'), 'smart omits redundant explicit alias for unique agent');
  assert.ok(smartNames.includes('anyagent_ollama'));
  assert.ok(smartNames.includes('anyagent_comfyui'));
  assert.ok(smartNames.includes('anyagent_xcode'));

  const smartTokens = Math.ceil(JSON.stringify(smartTools).length / 4);
  const explicitRes = await rawMcpRpc('tools/list', {}, { query: '?mode=explicit' });
  const explicitTools = (explicitRes.json.result as { tools: Array<{ name: string }> }).tools;
  const explicitTokens = Math.ceil(JSON.stringify(explicitTools).length / 4);

  console.log(`[phase2-bench] 2 workers / 6 agents: smart=${smartTokens} tokens (${smartTools.length} tools) vs explicit=${explicitTokens} tokens (${explicitTools.length} tools)`);
  assert.ok(smartTokens < 1500, `Expected smart tools/list < 1500 tokens, got ${smartTokens}`);
  assert.ok(smartTokens < explicitTokens, `Expected smart (${smartTokens}) leaner than explicit (${explicitTokens})`);

  // 2. Seed 50 extra agents and verify compact mode stays O(1) < 1,200 tokens
  insertNode('node_scale', 'pk_scale', 'scalebox');
  for (let i = 0; i < 50; i++) {
    upsertAgent(`worker_agent_${i}`, 'node_scale', 'echo', [], `Scale agent #${i}`, ['batch']);
  }
  const compactRes = await rawMcpRpc('tools/list', {}, { headers: { 'X-AnyAgent-Tool-Mode': 'compact' } });
  const compactTools = (compactRes.json.result as { tools: Array<{ name: string }> }).tools;
  const compactNames = compactTools.map(t => t.name).sort();
  assert.deepEqual(compactNames, [
    'anyagent_context', 'anyagent_list_agents', 'anyagent_memory', 'anyagent_orchestrate',
    'anyagent_route', 'anyagent_run', 'anyagent_task',
  ]);
  const compactTokens = Math.ceil(JSON.stringify(compactTools).length / 4);
  console.log(`[phase2-bench] 56 agents in compact mode: ${compactTokens} tokens (${compactTools.length} static tools)`);
  assert.ok(compactTokens < 1200, `Expected compact tools/list < 1200 tokens at 56 agents, got ${compactTokens}`);

  // Clean up scale node so subsequent tests stay lean
  const { revokeNode } = await import('../src/db.js');
  revokeNode('node_scale');
});

test('P2.1 RSS Benchmark: 500x tools/list stays <+20 MB RSS and auto-invalidates on fleet revision change', async () => {
  clearToolsListCache();
  const port = (mcpServer.address() as AddressInfo).port;
  const agent = new HttpAgent({ keepAlive: true, maxSockets: 4 });
  const payload = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }));

  const postToolsList = (): Promise<number> => new Promise((resolve, reject) => {
    const req = httpRequest({
      hostname: '127.0.0.1',
      port,
      path: '/mcp',
      method: 'POST',
      agent,
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': payload.length,
        Authorization: `Bearer ${ADMIN_TOKEN}`,
        'MCP-Protocol-Version': '2026-07-28',
      },
    }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode ?? 0));
    });
    req.on('error', reject);
    req.end(payload);
  });

  try {
    // Warm up V8 JIT & tsx nursery semi-space once (250 requests), then measure 500x tools/list RSS delta.
    for (let i = 0; i < 250; i++) {
      assert.equal(await postToolsList(), 200);
    }
    const rssBefore = process.memoryUsage().rss;
    for (let i = 0; i < 500; i++) {
      assert.equal(await postToolsList(), 200);
    }
    const rssAfter = process.memoryUsage().rss;
    const deltaMB = (rssAfter - rssBefore) / (1024 * 1024);
    console.log(`[phase2-bench] 500x tools/list RSS delta: ${deltaMB.toFixed(2)} MB (target < +20 MB)`);
    assert.ok(deltaMB < 20, `Expected RSS delta < 20 MB over 500x tools/list, got ${deltaMB.toFixed(2)} MB`);
  } finally {
    agent.destroy();
  }

  // Verify instant cache invalidation when a new agent is added
  insertNode('node_cache_test', 'pk_ct', 'cachebox');
  upsertAgent('brandnew', 'node_cache_test', 'echo', [], 'Fresh agent', ['test']);
  const afterAdd = await rawMcpRpc('tools/list');
  const names = (afterAdd.json.result as { tools: Array<{ name: string }> }).tools.map(t => t.name);
  assert.ok(names.includes('anyagent_brandnew'), 'tools/list cache invalidated automatically on fleet revision bump');
  const { revokeNode } = await import('../src/db.js');
  revokeNode('node_cache_test');
});

test('P2.1 Ergonomics: default blocking returns result in 1 call, async:true returns handle, session_id isolates context, cwd forwards to worker', async () => {
  const client = await connectModern();
  try {
    // 1. Blocking by default (NO timeout_ms passed!), plus session_id and cwd
    const call1 = client.callTool({
      name: 'anyagent_codex',
      arguments: { intent: 'step-one-alpha', session_id: 'sess-alpha', cwd: '/workspace/proj-a' },
    });
    const spawn1 = await laptop.nextSpawn();
    assert.equal(spawn1.cwd, '/workspace/proj-a', 'cwd forwarded on SpawnParams');
    laptop.output(spawn1.taskId!, 'result', { text: 'ALPHA_DONE_1' });
    const res1 = await call1;
    const sc1 = res1.structuredContent as { taskId: string; status: string; result: string; sessionId: string };
    assert.equal(sc1.status, 'complete', 'blocking by default waits for completion');
    assert.equal(sc1.result, 'ALPHA_DONE_1');
    assert.equal(sc1.sessionId, 'sess-alpha');

    // 2. Follow-up in SAME session_id receives prior task context
    const call2 = client.callTool({
      name: 'anyagent_codex',
      arguments: { intent: 'step-two-alpha', session_id: 'sess-alpha' },
    });
    const spawn2 = await laptop.nextSpawn();
    assert.match(spawn2.context ?? '', /ALPHA_DONE_1/, 'same session_id carries multi-turn task history');
    laptop.output(spawn2.taskId!, 'result', { text: 'ALPHA_DONE_2' });
    await call2;

    // 3. Call in DIFFERENT session_id (same admin token!) is isolated
    const call3 = client.callTool({
      name: 'anyagent_codex',
      arguments: { intent: 'step-one-beta', session_id: 'sess-beta' },
    });
    const spawn3 = await laptop.nextSpawn();
    assert.doesNotMatch(spawn3.context ?? '', /ALPHA_DONE_1/, 'different session_id isolates recent task history');
    laptop.output(spawn3.taskId!, 'result', { text: 'BETA_DONE_1' });
    await call3;

    // 4. Opt-in async: true returns immediately without waiting
    const resAsync = await client.callTool({
      name: 'anyagent_codex',
      arguments: { intent: 'background job', async: true },
    });
    const scAsync = resAsync.structuredContent as { taskId: string; status: string; pollIntervalMs?: number };
    assert.equal(scAsync.status, 'running');
    assert.equal(scAsync.pollIntervalMs, 2000);
    const spawn4 = await laptop.nextSpawn();
    laptop.output(spawn4.taskId!, 'result', { text: 'BG_DONE' });

    // 5. Compact mode `anyagent_run` works with `name@alias`
    const compactClient = await connectModern(ADMIN_TOKEN, '?mode=compact');
    try {
      const compactCall = compactClient.callTool({
        name: 'anyagent_run',
        arguments: { agent: 'ollama@gpu', intent: 'summarize notes' },
      });
      const gpuSpawn = await gpu.nextSpawn();
      assert.equal(gpuSpawn.agentName, 'ollama');
      gpu.output(gpuSpawn.taskId!, 'result', { text: 'COMPACT_OK' });
      const compactRes = await compactCall;
      assert.equal((compactRes.structuredContent as { result: string }).result, 'COMPACT_OK');
    } finally {
      await compactClient.close();
    }
  } finally {
    await client.close();
  }
});

test('P2.1 3-Stage Hybrid Load-Aware Router: exact mention, local semantic/BM25, busy-slot & EWMA tie-break', async () => {
  resetRouterMetrics();

  // 1. Exact mention `claude@gpu` beats `claude@laptop`
  const rExact = routeIntent('please ask claude@gpu to inspect this');
  assert.equal(rExact.type, 'matched');
  assert.equal(rExact.decision.stage, 'exact_mention');
  assert.equal(rExact.decision.chosen?.agent, 'claude');
  assert.equal(rExact.decision.chosen?.node, 'gpu');

  // 2. Local offline semantic concept + BM25 matches `comfyui` for "draw an art picture"
  const rSem = routeIntent('draw a high-res photo art picture for me');
  assert.equal(rSem.type, 'matched');
  assert.equal(rSem.agent?.name, 'comfyui');

  // 3. Stage 3 Load-Aware Tie-Breaker: when laptop is busy, routes coding task to idle gpu!
  const laptopLease = scheduler.tryAcquireSlot({
    taskId: 'task_busy_laptop',
    nodeId: laptop.nodeId,
    agentName: 'claude',
    chatId: 0,
  });
  assert.ok(laptopLease);
  try {
    const rBusy = routeIntent('claude refactoring task');
    assert.equal(rBusy.type, 'matched');
    assert.equal(rBusy.agent?.node_id, gpu.nodeId, 'load-aware router prefers idle gpu over busy laptop');
    assert.equal(rBusy.decision.stage, 'load_tiebreak');
  } finally {
    scheduler.releaseByExecutionId(laptopLease.executionId);
  }

  // 4. EWMA health tie-breaker: degraded gpu reliability shifts traffic to healthy laptop
  for (let i = 0; i < 6; i++) {
    recordRoutingOutcome(gpu.nodeId, 'claude', false, 15_000);
    recordRoutingOutcome(laptop.nodeId, 'claude', true, 300);
  }
  const rHealth = routeIntent('claude refactoring task');
  assert.equal(rHealth.type, 'matched');
  assert.equal(rHealth.agent?.node_id, laptop.nodeId, 'EWMA success/latency tie-breaker prefers healthier laptop');

  // 5. anyagent_route exposes routingDecision in structuredContent
  const client = await connectModern();
  try {
    const routeCall = client.callTool({ name: 'anyagent_route', arguments: { intent: 'build my swift ios app' } });
    const sp = await laptop.nextSpawn();
    assert.equal(sp.agentName, 'xcode');
    laptop.output(sp.taskId!, 'result', { text: 'BUILD_SUCCEEDED' });
    const res = await routeCall;
    const sc = res.structuredContent as { result: string; routingDecision?: { chosen?: { agent: string } } };
    assert.equal(sc.result, 'BUILD_SUCCEEDED');
    assert.equal(sc.routingDecision?.chosen?.agent, 'xcode');
  } finally {
    await client.close();
  }
});

test('P2.1 Native MCP Tasks (SEP-2663: tasks/get, tasks/list, tasks/result, tasks/cancel) with strict scope isolation', async () => {
  const client = await connectModern();
  try {
    const started = await client.callTool({ name: 'anyagent_ollama', arguments: { intent: 'long inference', async: true } });
    const taskId = (started.structuredContent as { taskId: string }).taskId;
    const sp = await gpu.nextSpawn();
    assert.equal(sp.taskId, taskId);

    // tasks/get
    const getRes = await rawMcpRpc('tasks/get', { taskId });
    assert.equal(getRes.status, 200);
    const taskObj = getRes.json.result as { taskId: string; status: string; pollInterval: number };
    assert.equal(taskObj.taskId, taskId);
    assert.equal(taskObj.status, 'working');
    assert.equal(taskObj.pollInterval, 2000);

    // tasks/list (admin sees it; token scoped only to laptop@xcode MUST NOT see gpu@ollama task!)
    const listAdmin = await rawMcpRpc('tasks/list', { limit: 20 });
    const adminIds = (listAdmin.json.result as { tasks: Array<{ taskId: string }> }).tasks.map(t => t.taskId);
    assert.ok(adminIds.includes(taskId));

    const scopedTok = createToken('xcode-only', { agents: ['xcode@laptop'] }).token;
    const listScoped = await rawMcpRpc('tasks/list', { limit: 20 }, { token: scopedTok });
    const scopedIds = (listScoped.json.result as { tasks: Array<{ taskId: string }> }).tasks.map(t => t.taskId);
    assert.ok(!scopedIds.includes(taskId), 'tasks/list must filter out tasks outside token scope');

    const getScoped = await rawMcpRpc('tasks/get', { taskId }, { token: scopedTok });
    assert.ok(getScoped.json.error, 'tasks/get denies out-of-scope task');

    // tasks/result waits for completion via EventBus
    const resultPromise = rawMcpRpc('tasks/result', { taskId, timeoutMs: 5000 });
    gpu.output(taskId, 'result', { text: 'NATIVE_TASK_RESULT_OK' });
    const resultRes = await resultPromise;
    const callResult = resultRes.json.result as { content: Array<{ text: string }>; structuredContent: { status: string } };
    assert.equal(callResult.content[0].text, 'NATIVE_TASK_RESULT_OK');
    assert.equal(callResult.structuredContent.status, 'complete');

    // tasks/cancel on a new running task
    const started2 = await client.callTool({ name: 'anyagent_ollama', arguments: { intent: 'cancel me', async: true } });
    const taskId2 = (started2.structuredContent as { taskId: string }).taskId;
    await gpu.nextSpawn();
    const cancelRes = await rawMcpRpc('tasks/cancel', { taskId: taskId2 });
    assert.equal((cancelRes.json.result as { status: string }).status, 'cancelled');
    gpu.exit(137);
  } finally {
    await client.close();
  }
});

test('P2.2 SEP-2127 MCP Server Cards, AI Catalog & MCP Apps inline HTML resources', async () => {
  // Server Card & AI Catalog ignore spoofed Host headers and set private, no-store
  for (const path of ['/.well-known/mcp/server-card.json', '/mcp/server-card', '/.well-known/ai-catalog.json']) {
    const res = await fetch(`${baseUrl}${path}`, { headers: { Host: 'evil.attacker.invalid' } });
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    const bodyText = await res.text();
    assert.ok(!bodyText.includes('evil.attacker.invalid'), `${path} must never reflect arbitrary Host headers`);
    const doc = JSON.parse(bodyText);
    assert.ok(doc);
  }

  const card = await (await fetch(`${baseUrl}/.well-known/mcp/server-card.json`)).json() as {
    transport: { defaultMode: string; modes: string[] };
    capabilities: { tasks: { extension: string }; mcpApps: string[] };
    authentication: { schemes: string[] };
  };
  assert.equal(card.transport.defaultMode, 'smart');
  assert.deepEqual(card.transport.modes, ['smart', 'compact', 'explicit']);
  assert.equal(card.capabilities.tasks.extension, 'io.modelcontextprotocol/tasks');
  assert.ok(card.capabilities.mcpApps.includes('ui://anyagent/task-card'));
  assert.ok(card.authentication.schemes.includes('oauth2'));

  // MCP Apps resources readable over MCP 2026-07-28 client
  const client = await connectModern();
  try {
    const resources = await client.listResources();
    const uris = resources.resources.map(r => r.uri);
    assert.ok(uris.includes('ui://anyagent/task-card'));
    assert.ok(uris.includes('ui://anyagent/fleet-overview'));

    const cardHtml = await client.readResource({ uri: 'ui://anyagent/task-card' });
    const first = cardHtml.contents[0] as { mimeType?: string; text?: string };
    assert.equal(first.mimeType, 'text/html;profile=mcp-app');
    assert.match(first.text ?? '', /AnyAgent Task/);
  } finally {
    await client.close();
  }
});

test('P2.2 A2A v1.0+: Ed25519 JWS-signed Agent Card verified by @a2a-js/sdk, SendStreamingMessage SSE, contextId, & signed Push Webhooks', async () => {
  // 1. Verify Ed25519 JWS Agent Card with official @a2a-js/sdk verifyAgentCardSignature!
  const cardRes = await fetch(`${baseUrl}/.well-known/agent-card.json`);
  assert.equal(cardRes.status, 200);
  const card = await cardRes.json() as Record<string, unknown>;
  assert.equal((card.capabilities as { streaming: boolean; pushNotifications: boolean }).streaming, true);
  assert.equal((card.capabilities as { streaming: boolean; pushNotifications: boolean }).pushNotifications, true);
  assert.ok(Array.isArray(card.signatures) && card.signatures.length === 1);

  const jwksRes = await fetch(`${baseUrl}/.well-known/jwks.json`);
  assert.equal(jwksRes.status, 200);
  const jwks = await jwksRes.json() as { keys: Array<{ kid: string; kty: string; crv: string; x: string }> };
  assert.equal(jwks.keys.length, 1);
  assert.equal(jwks.keys[0].crv, 'Ed25519');

  const verifier = verifyAgentCardSignature(async (kid) => {
    const match = jwks.keys.find(k => k.kid === kid);
    assert.ok(match, `JWK with kid=${kid} must be published in /.well-known/jwks.json`);
    return createPublicKey({ key: match as CryptoJsonWebKey, format: 'jwk' });
  });
  // Official SDK JWS verification MUST succeed on untouched card
  await verifier(card as never);
  // Tampered card MUST fail signature verification
  const tampered = { ...card, description: 'Tampered description' };
  await assert.rejects(() => verifier(tampered as never), /No valid signatures/i);

  // 2. Official @a2a-js/sdk SendStreamingMessage SSE streaming + contextId mapping
  const authFetch: typeof fetch = (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set('Authorization', `Bearer ${ADMIN_TOKEN}`);
    return fetch(input, { ...init, headers });
  };
  const factory = new ClientFactory(ClientFactoryOptions.createFrom(ClientFactoryOptions.default, {
    transports: [new JsonRpcTransportFactory({ fetchImpl: authFetch })],
  }));
  const a2a = await factory.createFromUrl(baseUrl);

  const streamEvents: Array<Record<string, unknown>> = [];
  const streamIter = a2a.sendMessageStream({
    tenant: '',
    message: {
      messageId: 'msg-stream-1',
      contextId: 'a2a-ctx-42',
      taskId: '',
      role: 1,
      parts: [{ content: { $case: 'text', value: 'stream hello' }, metadata: undefined, filename: '', mediaType: '' }],
      metadata: { skillId: 'ollama@gpu' },
      extensions: [],
      referenceTaskIds: [],
    },
    configuration: undefined,
    metadata: undefined,
  });

  const consumePromise = (async () => {
    for await (const ev of streamIter) {
      streamEvents.push(ev as unknown as Record<string, unknown>);
    }
  })();

  const sp = await gpu.nextSpawn();
  assert.equal(getTask(sp.taskId!)?.conversation_session_id, 'a2a-ctx-42');
  gpu.output(sp.taskId!, 'status', { text: 'Warming model' });
  // Emit a stdout chunk via gateway chunk RPC
  gpu.chunk(sp.taskId!, 'stdout', 'chunk-one ');
  await new Promise(r => setTimeout(r, 40));
  gpu.output(sp.taskId!, 'result', { text: 'STREAM_FINAL_TEXT' });
  await consumePromise;

  const kinds = streamEvents.map(e => (e.payload as { $case?: string })?.$case);
  assert.ok(kinds.includes('task'), 'SSE stream starts with initial task snapshot');
  assert.ok(kinds.includes('statusUpdate'), 'SSE stream delivers statusUpdate events');
  assert.ok(kinds.includes('artifactUpdate'), 'SSE stream delivers artifactUpdate chunks & final result');

  // 3. Signed Push Webhook delivery verified against /.well-known/jwks.json
  const receivedWebhooks: Array<{ headers: Record<string, string | string[] | undefined>; body: string }> = [];
  let hookResolve: () => void = () => {};
  const webhookDone = new Promise<void>((resolveWh) => {
    hookResolve = resolveWh;
  });
  const webhookServer = createHttpServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      receivedWebhooks.push({ headers: req.headers, body: Buffer.concat(chunks).toString('utf-8') });
      res.writeHead(200);
      res.end('ok');
      hookResolve();
    });
  });
  await new Promise<void>(r => webhookServer.listen(0, '127.0.0.1', () => r()));
  const whPort = (webhookServer.address() as AddressInfo).port;

  try {
    // Launch async task, then attach push notification config via JSON-RPC
    const startRpc = await fetch(`${baseUrl}/a2a`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ADMIN_TOKEN}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 10,
        method: 'SendMessage',
        params: {
          message: { role: 'ROLE_USER', parts: [{ text: 'webhook job' }], metadata: { skillId: 'ollama@gpu' } },
          configuration: { returnImmediately: true },
        },
      }),
    });
    const startJson = await startRpc.json() as { result: { task: { id: string } } };
    const whTaskId = startJson.result.task.id;
    await gpu.nextSpawn();

    const cfgRpc = await fetch(`${baseUrl}/a2a`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ADMIN_TOKEN}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 11,
        method: 'CreateTaskPushNotificationConfig',
        params: {
          taskId: whTaskId,
          url: `http://127.0.0.1:${whPort}/hook`,
          token: 'hook-secret-123',
        },
      }),
    });
    const cfgJson = await cfgRpc.json() as { result: { id: string; url: string } };
    assert.ok(cfgJson.result.id);

    // Complete task -> webhook fires with signed Ed25519 Compact JWS!
    gpu.output(whTaskId, 'result', { text: 'WEBHOOK_PAYLOAD_OK' });
    await webhookDone;

    assert.equal(receivedWebhooks.length, 1);
    const wh = receivedWebhooks[0];
    assert.equal(wh.headers['x-a2a-notification-token'], 'hook-secret-123');
    const jws = String(wh.headers['x-anyagent-signature'] ?? '');
    const [prot, pay, sig] = jws.split('.');
    assert.ok(prot && pay && sig, 'X-AnyAgent-Signature must be a 3-part compact JWS');
    const pubKey = createPublicKey({ key: jwks.keys[0] as CryptoJsonWebKey, format: 'jwk' });
    const sigOk = cryptoVerify(null, Buffer.from(`${prot}.${pay}`, 'ascii'), pubKey, Buffer.from(sig, 'base64url'));
    assert.equal(sigOk, true, 'Webhook Ed25519 JWS signature verifies against Hub JWKS');
    assert.equal(Buffer.from(pay, 'base64url').toString('utf-8'), wh.body);
  } finally {
    await new Promise<void>(r => webhookServer.close(() => r()));
  }
});

test('P2.2 Self-Hosted OAuth 2.1 + PKCE (S256): discovery, dynamic registration, strict PKCE, MCP access & refresh rotation', async () => {
  // 1. Unauthenticated /mcp includes RFC 9728 WWW-Authenticate resource_metadata hint
  const unauth = await fetch(mcpUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(unauth.status, 401);
  assert.match(unauth.headers.get('www-authenticate') ?? '', /resource_metadata=.*\/\.well-known\/oauth-protected-resource/);

  // 2. Metadata discovery (RFC 9728 & RFC 8414)
  const prm = await (await fetch(`${baseUrl}/.well-known/oauth-protected-resource`)).json() as { resource: string; authorization_servers: string[] };
  assert.equal(prm.resource, `${baseUrl}/mcp`);
  assert.deepEqual(prm.authorization_servers, [baseUrl]);

  const asm = await (await fetch(`${baseUrl}/.well-known/oauth-authorization-server`)).json() as {
    authorization_endpoint: string; token_endpoint: string; registration_endpoint: string; code_challenge_methods_supported: string[];
  };
  assert.deepEqual(asm.code_challenge_methods_supported, ['S256']);

  // 3. Dynamic Client Registration (rejects non-loopback HTTP, accepts loopback)
  const badReg = await fetch(asm.registration_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_name: 'evil', redirect_uris: ['http://evil.example/cb'] }),
  });
  assert.equal(badReg.status, 400);

  const regRes = await fetch(asm.registration_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_name: 'cursor-local', redirect_uris: ['http://127.0.0.1:49152/callback'] }),
  });
  assert.equal(regRes.status, 201);
  const { client_id } = await regRes.json() as { client_id: string };

  // Generate PKCE S256 verifier & challenge
  const codeVerifier = randomBytes(32).toString('base64url');
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
  const redirectUri = 'http://127.0.0.1:49152/callback';

  // 4. Authorize rejects missing/bad admin token AND rejects plain/missing PKCE
  const noAuthz = await fetch(asm.authorization_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ client_id, redirect_uri: redirectUri, response_type: 'code', code_challenge: codeChallenge, code_challenge_method: 'S256' }),
  });
  assert.equal(noAuthz.status, 401);

  const plainPkce = await fetch(asm.authorization_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${ADMIN_TOKEN}` },
    body: JSON.stringify({ client_id, redirect_uri: redirectUri, response_type: 'code', code_challenge: codeChallenge, code_challenge_method: 'plain' }),
  });
  assert.equal(plainPkce.status, 400);

  // Valid operator-authenticated PKCE S256 grant scoped to ollama@gpu
  const authzRes = await fetch(asm.authorization_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${ADMIN_TOKEN}` },
    body: JSON.stringify({
      client_id,
      redirect_uri: redirectUri,
      response_type: 'code',
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      scope: 'mcp:read mcp:run',
      agents: ['ollama@gpu'],
      state: 'xyz99',
    }),
  });
  assert.equal(authzRes.status, 200);
  const { code, state } = await authzRes.json() as { code: string; state: string };
  assert.equal(state, 'xyz99');

  // 5. Token exchange: wrong verifier fails (and note: code is single-use, so get a fresh one for wrong-verifier test!)
  const authzRes2 = await fetch(asm.authorization_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${ADMIN_TOKEN}` },
    body: JSON.stringify({
      client_id,
      redirect_uri: redirectUri,
      response_type: 'code',
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      scope: 'mcp:read mcp:run',
      agents: ['ollama@gpu'],
    }),
  });
  const { code: code2 } = await authzRes2.json() as { code: string };

  const badVerify = await fetch(asm.token_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: code2,
      client_id,
      redirect_uri: redirectUri,
      code_verifier: randomBytes(32).toString('base64url'),
    }),
  });
  assert.equal(badVerify.status, 400);

  // Valid PKCE exchange
  const tokRes = await fetch(asm.token_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_id,
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
    }),
  });
  assert.equal(tokRes.status, 200);
  const tokens = await tokRes.json() as { access_token: string; refresh_token: string; token_type: string; expires_in: number };
  assert.equal(tokens.token_type, 'Bearer');
  assert.ok(tokens.access_token.startsWith('aat_oa_'));
  assert.ok(tokens.refresh_token.startsWith('aar_oa_'));

  // Replaying single-use code MUST fail
  const replayRes = await fetch(asm.token_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_id,
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
    }),
  });
  assert.equal(replayRes.status, 400);

  // 6. Use OAuth access token on MCP and verify scope enforcement (only ollama@gpu!)
  const oauthToolsRes = await rawMcpRpc('tools/list', {}, { token: tokens.access_token });
  assert.equal(oauthToolsRes.status, 200);
  const oauthToolNames = (oauthToolsRes.json.result as { tools: Array<{ name: string }> }).tools.map(t => t.name);
  assert.ok(oauthToolNames.includes('anyagent_ollama_gpu'));
  assert.ok(!oauthToolNames.includes('anyagent_codex'), 'OAuth token scope restricts agents');
  assert.ok(!oauthToolNames.includes('anyagent_context'), 'OAuth token without mcp:context cannot read context');

  // 7. Refresh token rotation: succeeds once, then old refresh token is revoked!
  const refRes = await fetch(asm.token_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id,
    }),
  });
  assert.equal(refRes.status, 200);
  const rotated = await refRes.json() as { access_token: string; refresh_token: string };
  assert.notEqual(rotated.access_token, tokens.access_token);
  assert.notEqual(rotated.refresh_token, tokens.refresh_token);

  const replayRefresh = await fetch(asm.token_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id,
    }),
  });
  assert.equal(replayRefresh.status, 400, 'rotated old refresh token cannot be replayed');
});
