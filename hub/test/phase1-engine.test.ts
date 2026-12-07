/**
 * Phase 1 Core Engine, Multi-Slot Scheduler, Policy Engine, Mutual Ed25519,
 * Admin Socket + SSE, and Chat Plugin Test Suite.
 */
import { testHubDir } from './helpers/isolate.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { generateKeyPairSync, randomBytes, sign as cryptoSign } from 'node:crypto';
import { WebSocket } from 'ws';

import {
  insertPairCode,
  getTask,
  insertTask,
  listApprovalPolicies,
  insertApprovalPolicy,
  deleteApprovalPolicy,
  setApprovalMode,
} from '../src/db.js';
import { getHubIdentity, verifyHubSignature } from '../src/hub-identity.js';
import { createJoinOffer, parseJoinUri } from '../src/join.js';
import { eventBus } from '../src/event-bus.js';
import { scheduler } from '../src/scheduler.js';
import { onSessionEnd, isNodeOnline } from '../src/gateway.js';
import { processNextQueued, cancelTask, createTaskId, startAgentForTask, setHubPaused } from '../src/manager.js';
import { startAdminSocket, type AdminSocketHandle } from '../src/admin-socket.js';
import { createDiscordPlugin } from '../src/plugins/discord.js';
import { createSlackPlugin } from '../src/plugins/slack.js';
import { startGateway, type Gateway } from './helpers/worker.js';
import { startMcp, type McpHarness } from './helpers/mcp.js';

let gw: Gateway;
let mcp: McpHarness;
let admin: AdminSocketHandle;

before(async () => {
  onSessionEnd((nodeId) => { processNextQueued(nodeId); });
  gw = await startGateway();
  mcp = await startMcp('phase1-admin');
  admin = await startAdminSocket({
    socketPath: join(testHubDir, 'run', 'admin.sock'),
    wsPort: gw.port,
    wsSecret: 'phase1-ws-secret',
  });
});

after(async () => {
  setHubPaused(false);
  await admin.close();
  await gw.close();
  await mcp.close();
});

function sockRequest(method: string, path: string, body?: unknown): Promise<{ status: number; data: any }> {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    const req = http.request({
      socketPath: admin.socketPath,
      path,
      method,
      headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : undefined,
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf-8');
        resolve({ status: res.statusCode ?? 0, data: text ? JSON.parse(text) : {} });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function connectMultiSlotWorker(
  name: string,
  maxConcurrency: number,
  agents: Array<Record<string, unknown>>,
) {
  process.env.AUTO_APPROVE_LOOPBACK = '1';
  const code = randomBytes(8).toString('hex').toUpperCase();
  insertPairCode(code, new Date(Date.now() + 60_000), '');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyHex = publicKey.export({ type: 'spki', format: 'der' }).toString('hex');
  const clientNonce = randomBytes(16).toString('hex');

  const ws = new WebSocket(`ws://127.0.0.1:${gw.port}`);
  const spawns: Array<{ taskId: string; executionId?: string; agentName?: string; binary: string }> = [];
  const waiters: Array<(s: any) => void> = [];
  const kills: Array<{ executionId?: string }> = [];
  const killWaiters: Array<(k: { executionId?: string }) => void> = [];
  let nodeId = '';
  let pairResult: any = null;

  await new Promise<void>((resolve, reject) => {
    ws.on('error', reject);
    ws.on('open', () => ws.send(JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'pair',
      params: { code, publicKey: publicKeyHex, name, clientNonce },
    })));
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.method === 'pair_result') {
        pairResult = msg.params;
        nodeId = msg.params.nodeId;
        ws.send(JSON.stringify({
          jsonrpc: '2.0', id: 10, method: 'declare',
          params: { name, description: '', protocolVersion: 3, maxConcurrency, agents },
        }));
      } else if (msg.id === 10) {
        if (msg.error) reject(new Error(msg.error.message));
        else resolve();
      } else if (msg.method === 'spawn') {
        const w = waiters.shift();
        if (w) w(msg.params);
        else spawns.push(msg.params);
      } else if (msg.method === 'kill') {
        const k = msg.params ?? {};
        const kw = killWaiters.shift();
        if (kw) kw(k);
        else kills.push(k);
      }
    });
  });

  return {
    ws,
    nodeId,
    pairResult,
    clientNonce,
    privateKey,
    kills,
    nextKill(): Promise<{ executionId?: string }> {
      if (kills.length > 0) return Promise.resolve(kills.shift()!);
      return new Promise(r => killWaiters.push(r));
    },
    nextSpawn(): Promise<{ taskId: string; executionId?: string; agentName?: string; binary: string }> {
      if (spawns.length > 0) return Promise.resolve(spawns.shift()!);
      return new Promise(r => waiters.push(r));
    },
    sendChunk(taskId: string, executionId: string | undefined, text: string) {
      ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'chunk', params: { taskId, executionId, stream: 'stdout', text } }));
    },
    sendResult(taskId: string, executionId: string | undefined, text: string) {
      ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'output', params: { taskId, executionId, type: 'result', payload: { text } } }));
    },
    sendExit(code: number, taskId: string, executionId?: string) {
      ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'exit', params: { code, taskId, executionId } }));
    },
    close: () => new Promise<void>(r => { ws.once('close', () => r()); ws.close(); }),
  };
}

test('P1.1 Benchmark: EventBus push wakeup slashes blocking MCP Hub overhead to <30ms p50', async () => {
  const w = await connectMultiSlotWorker('fastbox', 2, [
    { name: 'fast', binary: 'echo', args: [], description: 'fast agent', capabilities: ['speed'], concurrency: 2 },
  ]);
  const client = await mcp.connect('phase1-admin');
  const timings: number[] = [];

  try {
    // Warmup call
    const warm = client.callTool({ name: 'anyagent_fast_fastbox', arguments: { intent: 'warm', timeout_ms: 3000 } });
    const sw = await w.nextSpawn();
    w.sendResult(sw.taskId, sw.executionId, 'ok');
    await warm;

    for (let i = 0; i < 10; i++) {
      const t0 = performance.now();
      const pending = client.callTool({ name: 'anyagent_fast_fastbox', arguments: { intent: `ping ${i}`, timeout_ms: 3000 } });
      const sp = await w.nextSpawn();
      w.sendResult(sp.taskId, sp.executionId, `pong ${i}`);
      const res = await pending;
      const elapsed = performance.now() - t0;
      timings.push(elapsed);
      const sc = res.structuredContent as { taskStatus: string; result?: string };
      assert.equal(sc.taskStatus, 'completed');
      assert.equal(sc.result, `pong ${i}`);
    }

    timings.sort((a, b) => a - b);
    const p50 = timings[Math.floor(timings.length / 2)];
    assert.ok(p50 < 30, `Expected EventBus blocking MCP p50 < 30ms, got ${p50.toFixed(1)}ms (all: ${timings.map(n => n.toFixed(1)).join(', ')})`);
  } finally {
    await client.close();
    await w.close();
  }
});

test('P1.1 Multi-Slot Scheduler: parallel CPU slots + exclusive GPU resourceLock + executionId cancel isolation', async () => {
  const w = await connectMultiSlotWorker('multibox', 3, [
    { name: 'cpu', binary: 'echo', args: [], description: 'cpu job', capabilities: ['cpu'], concurrency: 2 },
    { name: 'gpu_a', binary: 'echo', args: [], description: 'gpu model A', capabilities: ['gpu'], concurrency: 1, resourceLock: 'gpu0' },
    { name: 'gpu_b', binary: 'echo', args: [], description: 'gpu model B', capabilities: ['gpu'], concurrency: 1, resourceLock: 'gpu0' },
  ]);

  const client = await mcp.connect('phase1-admin');
  try {
    // 1. Launch 2 concurrent `cpu` jobs — BOTH run in parallel on distinct slots & executionIds!
    const c1 = await client.callTool({ name: 'anyagent_cpu_multibox', arguments: { intent: 'job 1' } });
    const sp1 = await w.nextSpawn();
    const c2 = await client.callTool({ name: 'anyagent_cpu_multibox', arguments: { intent: 'job 2' } });
    const sp2 = await w.nextSpawn();

    assert.equal((c1.structuredContent as any).status, 'running');
    assert.equal((c2.structuredContent as any).status, 'running');
    assert.ok(sp1.executionId && sp2.executionId && sp1.executionId !== sp2.executionId);
    assert.equal(scheduler.getActiveSlotCount(w.nodeId), 2);

    // 2. Launch 3rd `cpu` job -> queues because cpu concurrency=2!
    const c3 = await client.callTool({ name: 'anyagent_cpu_multibox', arguments: { intent: 'job 3' } });
    assert.equal((c3.structuredContent as any).status, 'queued');

    // 3. Launch `gpu_a` -> runs on 3rd host slot (gpu0 lock acquired)
    const g1 = await client.callTool({ name: 'anyagent_gpu_a_multibox', arguments: { intent: 'render A' } });
    const spG1 = await w.nextSpawn();
    assert.equal((g1.structuredContent as any).status, 'running');
    assert.equal(scheduler.getActiveSlotCount(w.nodeId), 3);

    // 4. Cancel ONLY sp1 by executionId -> kills sp1, auto-dispatches queued c3, leaves sp2 & spG1 running!
    const killPromise = w.nextKill();
    const cancelRes = cancelTask(sp1.taskId, 'test');
    assert.equal(cancelRes.ok, true);
    assert.equal(cancelRes.killed, true);
    const killMsg = await killPromise;
    assert.equal(killMsg.executionId, sp1.executionId);
    w.sendExit(137, sp1.taskId, sp1.executionId);
    const sp3 = await w.nextSpawn();
    assert.equal(sp3.taskId, (c3.structuredContent as any).taskId);
    assert.equal(getTask(sp2.taskId)?.status, 'running', 'sibling slot 1 must remain running');

    // 5. Release sp2, launch `gpu_b` -> MUST queue even though a host slot is free because `gpu0` is locked by `gpu_a`!
    w.sendResult(sp2.taskId, sp2.executionId, 'done2');
    const g2 = await client.callTool({ name: 'anyagent_gpu_b_multibox', arguments: { intent: 'render B' } });
    assert.equal((g2.structuredContent as any).status, 'queued', 'gpu_b must wait for exclusive resourceLock gpu0');

    // 6. Complete `gpu_a` -> releases gpu0 lock -> `gpu_b` immediately dispatches!
    w.sendResult(spG1.taskId, spG1.executionId, 'doneG1');
    const spG2 = await w.nextSpawn();
    assert.equal(spG2.taskId, (g2.structuredContent as any).taskId);

    // Finish remaining tasks cleanly
    w.sendResult(sp3.taskId, sp3.executionId, 'done3');
    w.sendResult(spG2.taskId, spG2.executionId, 'doneG2');
  } finally {
    await client.close();
    await w.close();
  }
});

test('P1.1 Policy Engine: declarative priority rules govern allow, require_approval, and deny', async () => {
  const w = await connectMultiSlotWorker('polbox', 1, [
    { name: 'shell', binary: 'bash', args: [], description: 'shell', capabilities: ['ops'] },
    { name: 'deploy', binary: 'echo', args: [], description: 'deploy', capabilities: ['ops'] },
  ]);
  const client = await mcp.connect('phase1-admin');
  const ruleDeny = insertApprovalPolicy({ priority: 10, surface: 'mcp', agentPattern: 'shell@*', action: 'deny', description: 'No MCP shell' });
  const ruleApprove = insertApprovalPolicy({ priority: 20, surface: '*', agentPattern: 'deploy', action: 'require_approval', description: 'Approve deploys' });

  try {
    setApprovalMode(0, 'off');
    const denyRes = await client.callTool({ name: 'anyagent_shell_polbox', arguments: { intent: 'rm -rf' } });
    assert.equal(denyRes.isError, true);
    assert.match((denyRes.content as Array<{ text: string }>)[0].text, /No MCP shell/);

    const appRes = await client.callTool({ name: 'anyagent_deploy_polbox', arguments: { intent: 'ship v2' } });
    assert.equal((appRes.structuredContent as any).status, 'pending_approval');
  } finally {
    deleteApprovalPolicy(ruleDeny.id);
    deleteApprovalPolicy(ruleApprove.id);
    await client.close();
    await w.close();
  }
});

test('P1.2 Mutual Ed25519 Identity + Single-URI anyagent://join/<token> roundtrip & verification', async () => {
  const offer = createJoinOffer(`wss://hub.example:8080`, { wsSecret: 'join-secret-123' });
  assert.ok(offer.uri.startsWith('anyagent://join/'));
  const parsed = parseJoinUri(offer.uri);
  assert.equal(parsed.url, 'wss://hub.example:8080');
  assert.equal(parsed.code, offer.code);
  assert.equal(parsed.hubFingerprint, getHubIdentity().fingerprint);
  assert.equal(parsed.wsSecret, 'join-secret-123');

  // Verify live Hub signed the worker's clientNonce on pairing
  const w = await connectMultiSlotWorker('mutualbox', 1, [
    { name: 'ping', binary: 'echo', args: [], description: 'ping', capabilities: ['ops'] },
  ]);
  try {
    assert.equal(w.pairResult.hubFingerprint, getHubIdentity().fingerprint);
    assert.equal(
      verifyHubSignature(w.pairResult.hubPublicKey, w.pairResult.hubFingerprint, w.clientNonce, w.pairResult.hubSignature),
      true,
    );
    assert.equal(
      verifyHubSignature(w.pairResult.hubPublicKey, '0'.repeat(64), w.clientNonce, w.pairResult.hubSignature),
      false,
      'mismatched fingerprint must fail verification',
    );

    // Also verify Hub signs clientNonce on subsequent `auth` reconnect
    const authNonce = randomBytes(16).toString('hex');
    const ws2 = new WebSocket(`ws://127.0.0.1:${gw.port}`);
    await new Promise<void>((resolve, reject) => {
      ws2.on('error', reject);
      ws2.on('open', () => ws2.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'auth', params: { nodeId: w.nodeId, clientNonce: authNonce } })));
      ws2.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.method === 'auth_challenge') {
          assert.equal(
            verifyHubSignature(msg.params.hubPublicKey, msg.params.hubFingerprint, authNonce, msg.params.hubSignature),
            true,
          );
          const sig = cryptoSign(null, Buffer.from(msg.params.challenge, 'hex'), w.privateKey).toString('hex');
          ws2.send(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'auth_response', params: { nodeId: w.nodeId, challenge: msg.params.challenge, signature: sig, activeExecutions: [] } }));
        } else if (msg.id === 3) {
          assert.equal(msg.result?.success, true);
          ws2.close();
          resolve();
        }
      });
    });
  } finally {
    await w.close();
  }
});

test('P1.1 Headless admin.sock: 0600 permissions, REST endpoints, SSE /v1/events, pause/resume/panic', async () => {
  if (process.platform !== 'win32') {
    assert.equal(statSync(admin.socketPath).mode & 0o777, 0o600, 'admin.sock must be mode 0600');
  }

  const health = await sockRequest('GET', '/v1/health');
  assert.equal(health.status, 200);
  assert.equal(health.data.ok, true);
  assert.equal(health.data.hubFingerprint, getHubIdentity().fingerprint);

  const pairRes = await sockRequest('POST', '/v1/pair', { hubUrl: `ws://127.0.0.1:${gw.port}` });
  assert.equal(pairRes.status, 200);
  assert.ok(pairRes.data.uri.startsWith('anyagent://join/'));

  const polCreate = await sockRequest('POST', '/v1/policies', { action: 'allow', surface: 'ctl', agentPattern: '*' });
  assert.equal(polCreate.status, 201);
  const polList = await sockRequest('GET', '/v1/policies');
  assert.ok(polList.data.policies.some((p: any) => p.id === polCreate.data.policy.id));
  await sockRequest('DELETE', `/v1/policies/${polCreate.data.policy.id}`);

  // Subscribe to SSE /v1/events and verify real-time pause/resume events arrive
  const receivedEvents: string[] = [];
  const sseDone = new Promise<void>((resolve, reject) => {
    const req = http.request({ socketPath: admin.socketPath, path: '/v1/events', method: 'GET' }, (res) => {
      assert.equal(res.statusCode, 200);
      res.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf-8');
        for (const line of text.split('\n')) {
          if (line.startsWith('event: ')) receivedEvents.push(line.slice(7).trim());
        }
        if (receivedEvents.includes('hub.paused_changed')) {
          req.destroy();
          resolve();
        }
      });
    });
    req.on('error', (err) => {
      if (!receivedEvents.includes('hub.paused_changed')) reject(err);
    });
    req.end();
  });

  await new Promise(r => setTimeout(r, 30));
  const paused = await sockRequest('POST', '/v1/pause');
  assert.equal(paused.data.paused, true);
  await sseDone;
  assert.ok(receivedEvents.includes('connected'));
  assert.ok(receivedEvents.includes('hub.paused_changed'));

  const resumed = await sockRequest('POST', '/v1/resume');
  assert.equal(resumed.data.paused, false);
});

test('P1.3 Modular Chat Plugins: Discord & Slack deliver EventBus notifications and unsubscribe cleanly', async () => {
  const discordBodies: any[] = [];
  const slackBodies: any[] = [];

  const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}'));
    if (String(url).includes('discord')) discordBodies.push(body);
    else slackBodies.push(body);
    return new Response('ok', { status: 200 });
  }) as typeof fetch;

  const discord = createDiscordPlugin({ webhookUrl: 'https://discord.local/hook', fetchImpl: mockFetch });
  const slack = createSlackPlugin({ webhookUrl: 'https://slack.local/hook', fetchImpl: mockFetch });
  await discord.start();
  await slack.start();

  eventBus.emit('approval.changed', { taskId: 'task_p1', status: 'pending', agentName: 'claude', nodeId: 'node_x', intent: 'deploy prod' });
  eventBus.emit('agent.quarantined', { nodeId: 'node_x', name: 'claude', definitionHash: 'abcdef123456', changed: ['description'] });
  eventBus.emit('worker.presence', { nodeId: 'node_x', alias: 'gpu', online: true });
  await new Promise(r => setTimeout(r, 20));

  assert.equal(discordBodies.length, 3);
  assert.equal(slackBodies.length, 3);
  assert.equal(discordBodies[0].embeds[0].title, 'Approval Required');
  assert.equal(slackBodies[1].blocks[0].text.text, 'Agent Quarantined');

  await discord.stop();
  await slack.stop();
  eventBus.emit('worker.presence', { nodeId: 'node_x', alias: 'gpu', online: false });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(discordBodies.length, 3, 'stopped plugin must not fire');
  assert.equal(slackBodies.length, 3, 'stopped plugin must not fire');
});
