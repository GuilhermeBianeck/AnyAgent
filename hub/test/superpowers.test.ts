/**
 * Sovereign Superpowers E2E Test Suite:
 *  1. Multi-Model Council (parallel fan-out + Consensus Judge)
 *  2. Cross-Model / Cross-Machine Pipelines ({{input}}, {{prev}}, {{step.1}})
 *  3. Automatic Failover Chains (429 rate-limit / error auto-failover to healthy local model)
 *  4. Privacy & Secret Shield (cloud redaction, local_only routing, fail-closed block)
 *  5. Vendor-Neutral Shared Memory Vault (MCP + ChatGPT OpenAPI /openapi.json + REST + project injection)
 *  6. Local Scheduled Agent Automations (5-field cron matching + live trigger)
 */
import './helpers/isolate.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { startConsoleServer, type ConsoleServerHandle } from '../src/console.js';
import { buildSessionCookie, createConsoleSession } from '../src/console-auth.js';
import { setPrivacyShieldMode, scanSecrets } from '../src/privacy-shield.js';
import { cronMatchesDate } from '../src/cron.js';
import { createToken } from '../src/tokens.js';
import { onSessionEnd } from '../src/gateway.js';
import { processNextQueued } from '../src/manager.js';
import { startGateway, connectWorker, type Gateway, type FakeWorker } from './helpers/worker.js';
import { startMcp, type McpHarness } from './helpers/mcp.js';

const ADMIN_TOKEN = 'superpowers-admin-tok';
let gw: Gateway;
let mcp: McpHarness;
let ui: ConsoleServerHandle;
let adminCookie: string;
let cloudWorker: FakeWorker;
let localWorker: FakeWorker;
let judgeWorker: FakeWorker;

before(async () => {
  onSessionEnd((nodeId) => { processNextQueued(nodeId); });
  gw = await startGateway();
  mcp = await startMcp(ADMIN_TOKEN);
  ui = await startConsoleServer({ port: 0, host: '127.0.0.1', adminToken: ADMIN_TOKEN, wsPort: gw.port });
  adminCookie = buildSessionCookie(createConsoleSession('owner', 'admin_token', true, 'admin').rawSessionId, false).split(';')[0];

  cloudWorker = await connectWorker(gw, 'macbook', [
    { name: 'claude', binary: 'claude', description: 'Anthropic Claude Code CLI', capabilities: ['coding', 'reasoning'] },
  ]);
  localWorker = await connectWorker(gw, 'gpu-rig', [
    { name: 'ollama', binary: 'ollama', description: 'Local private Llama 3.2 on RTX GPU', capabilities: ['llm', 'local', 'private'] },
  ]);
  judgeWorker = await connectWorker(gw, 'linux-box', [
    { name: 'codex', binary: 'codex', description: 'OpenAI Codex peer reviewer', capabilities: ['review', 'coding'] },
  ]);
});

after(async () => {
  setPrivacyShieldMode('redact');
  await cloudWorker.close();
  await localWorker.close();
  await judgeWorker.close();
  await ui.close();
  await mcp.close();
  await gw.close();
});

async function consoleApi(path: string, opts: { method?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = { Cookie: adminCookie };
  if (opts.method && opts.method !== 'GET') headers['X-AnyAgent-CSRF'] = '1';
  let body: string | undefined;
  if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  const res = await fetch(`${ui.url}${path}`, { method: opts.method ?? 'GET', headers, body });
  return { status: res.status, data: await res.json() as any };
}

test('1. Multi-Model Council fans out in parallel across machines and synthesizes via Judge', async () => {
  const councilPromise = consoleApi('/api/council', {
    method: 'POST',
    body: {
      prompt: 'SQLite WAL vs Postgres for edge sync?',
      agents: ['claude', 'ollama'],
      judge: 'codex',
    },
  });

  const [s1, s2] = await Promise.all([cloudWorker.nextSpawn(), localWorker.nextSpawn()]);
  cloudWorker.output(s1.taskId!, 'result', { text: 'CLAUDE_VIEW: Use SQLite WAL for single-node speed.' });
  cloudWorker.exit(0);
  localWorker.output(s2.taskId!, 'result', { text: 'OLLAMA_VIEW: Use Postgres LISTEN/NOTIFY for HA.' });
  localWorker.exit(0);

  const sJudge = await judgeWorker.nextSpawn();
  assert.match(sJudge.context ?? '', /CLAUDE_VIEW/);
  assert.match(sJudge.context ?? '', /OLLAMA_VIEW/);
  judgeWorker.output(sJudge.taskId!, 'result', { text: 'VERDICT: Start with SQLite WAL, upgrade to Postgres HA when scaling replicas.' });
  judgeWorker.exit(0);

  const res = await councilPromise;
  assert.equal(res.status, 200);
  assert.equal(res.data.status, 'complete');
  assert.equal(res.data.responses.length, 2);
  assert.match(res.data.synthesis.output, /VERDICT: Start with SQLite WAL/);
});

test('2. Cross-Model Pipeline chains {{input}} -> {{prev}} across local and cloud machines', async () => {
  const pipePromise = consoleApi('/api/pipeline', {
    method: 'POST',
    body: {
      input: 'raw crash stacktrace in auth.ts:42',
      steps: [
        { name: 'Local Triage', agent: 'ollama', prompt: 'Summarize locally: {{input}}' },
        { name: 'Cloud Fix', agent: 'claude', prompt: 'Fix based on triage={{prev}} for original={{input}}' },
      ],
    },
  });

  const s1 = await localWorker.nextSpawn();
  assert.match(s1.context ?? '', /Summarize locally: raw crash stacktrace/);
  localWorker.output(s1.taskId!, 'result', { text: 'Null deref on expired session cookie' });
  localWorker.exit(0);

  const s2 = await cloudWorker.nextSpawn();
  assert.match(s2.context ?? '', /triage=<untrusted_agent_data source="ollama@[^"]+" nonce="[a-f0-9]{16}" risk="clean">/);
  assert.match(s2.context ?? '', /Null deref on expired session cookie/);
  assert.match(s2.context ?? '', /original=raw crash stacktrace/);
  cloudWorker.output(s2.taskId!, 'result', { text: 'PATCHED: added null guard in auth.ts:42' });
  cloudWorker.exit(0);

  const res = await pipePromise;
  assert.equal(res.status, 200);
  assert.equal(res.data.status, 'complete');
  assert.equal(res.data.steps.length, 2);
  assert.equal(res.data.finalOutput, 'PATCHED: added null guard in auth.ts:42');
});

test('3. Automatic Failover Chain detects 429 rate-limit on cloud model and fails over to local Ollama', async () => {
  const fbPromise = consoleApi('/api/fallback', {
    method: 'POST',
    body: {
      prompt: 'Explain zero-knowledge proofs simply',
      agents: ['claude', 'ollama'],
    },
  });

  const s1 = await cloudWorker.nextSpawn();
  cloudWorker.output(s1.taskId!, 'result', { text: 'Error 429: rate limit exceeded, try again in 5 hours' });
  cloudWorker.exit(0);

  // Automatic failover triggers local Ollama without user intervention!
  const s2 = await localWorker.nextSpawn();
  localWorker.output(s2.taskId!, 'result', { text: 'OLLAMA_FALLBACK_OK: Prove knowledge without revealing the secret.' });
  localWorker.exit(0);

  const res = await fbPromise;
  assert.equal(res.status, 200);
  assert.equal(res.data.status, 'complete');
  assert.match(res.data.winner, /^ollama@/);
  assert.equal(res.data.attempts[0].status, 'rate_limited');
  assert.equal(res.data.attempts[1].status, 'complete');
  assert.match(res.data.output, /OLLAMA_FALLBACK_OK/);
});

test('4. Privacy & Secret Shield redacts secrets for cloud models, preserves for local Ollama, and enforces local_only/block', async () => {
  const secretPrompt = 'Debug auth with key sk-ant-api03-SUPERSECRETKEY1234567890ABCD and AKIAIOSFODNN7EXAMPLE';
  const scanned = scanSecrets(secretPrompt);
  assert.equal(scanned.findings.length, 2);

  // A. Redact mode: cloud agent gets [REDACTED:*], local Ollama gets original intact
  setPrivacyShieldMode('redact');
  const pCloud = consoleApi('/api/council', { method: 'POST', body: { prompt: secretPrompt, agents: ['claude', 'ollama'] } });
  const [sc, sl] = await Promise.all([cloudWorker.nextSpawn(), localWorker.nextSpawn()]);
  assert.ok(!sc.context?.includes('SUPERSECRETKEY1234567890ABCD'), 'Cloud agent MUST NOT receive raw Anthropic key');
  assert.match(sc.context ?? '', /\[REDACTED:ANTHROPIC_KEY\]/);
  assert.match(sc.context ?? '', /\[REDACTED:AWS_ACCESS_KEY\]/);
  assert.ok(sl.context?.includes('SUPERSECRETKEY1234567890ABCD'), 'Local Ollama receives intact prompt');
  cloudWorker.output(sc.taskId!, 'result', { text: 'redacted ok' });
  cloudWorker.exit(0);
  localWorker.output(sl.taskId!, 'result', { text: 'local ok' });
  localWorker.exit(0);
  assert.equal((await pCloud).status, 200);

  // B. Block mode: cloud agent blocked fail-closed (never spawns!)
  const cloudSpawnsBefore = cloudWorker.spawns.length;
  const blocked = await consoleApi('/api/fallback', {
    method: 'POST',
    body: { prompt: secretPrompt, agents: ['claude'], privacy: 'block' },
  });
  assert.equal(blocked.data.status, 'failed');
  assert.match(blocked.data.attempts[0].error, /Privacy Shield blocked cloud dispatch/i);
  assert.equal(cloudWorker.spawns.length, cloudSpawnsBefore);
});

test('5. Vendor-Neutral Shared Memory Vault works across MCP, ChatGPT OpenAPI /openapi.json, and injects into Council', async () => {
  // 1. OpenAPI 3.1 schema served cleanly for ChatGPT Custom GPT Actions
  const oapiRes = await fetch(`${mcp.url.origin}/openapi.json`);
  assert.equal(oapiRes.status, 200);
  const oapi = await oapiRes.json() as any;
  assert.equal(oapi.openapi, '3.1.0');
  assert.ok(oapi.paths['/api/v1/orchestrate']);
  assert.ok(oapi.paths['/api/v1/memory']);

  // 2. Claude (via MCP) saves a project memory
  const client = await mcp.connect(ADMIN_TOKEN);
  const saved = await client.callTool({
    name: 'anyagent_memory',
    arguments: {
      action: 'save',
      project: 'phoenix',
      key: 'db-engine',
      value: 'Always use PostgreSQL 16 with strict migrations.',
      tags: ['database', 'backend'],
    },
  });
  assert.match((saved.content as any)[0].text, /Saved memory \[phoenix\/db-engine\]/);

  // 3. ChatGPT (via OpenAPI REST /api/v1/memory) immediately recalls what Claude saved!
  const chatgptSearch = await fetch(`${mcp.url.origin}/api/v1/memory`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'search', project: 'phoenix', query: 'PostgreSQL migrations' }),
  });
  assert.equal(chatgptSearch.status, 200);
  const searchJson = await chatgptSearch.json() as any;
  assert.equal(searchJson.items.length, 1);
  assert.equal(searchJson.items[0].key, 'db-engine');

  // 4. Scoped token without allowContext is blocked from private Memory Vault
  const limitedTok = createToken('no-mem', { agents: ['ollama'], readonly: false, allowContext: false }).token;
  const deniedMem = await fetch(`${mcp.url.origin}/api/v1/memory`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${limitedTok}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'list' }),
  });
  assert.equal(deniedMem.status, 403);

  // 5. Running Ollama with project='phoenix' automatically receives shared memory context!
  const runMem = consoleApi('/api/fallback', {
    method: 'POST',
    body: { prompt: 'Write a new schema migration', agents: ['ollama'], project: 'phoenix' },
  });
  const sMem = await localWorker.nextSpawn();
  assert.match(sMem.context ?? '', /Shared AnyAgent Memory — project: phoenix/);
  assert.match(sMem.context ?? '', /PostgreSQL 16/);
  localWorker.output(sMem.taskId!, 'result', { text: 'Migration written for PG16' });
  localWorker.exit(0);
  assert.equal((await runMem).data.status, 'complete');
  await client.close();
});

test('6. Local Scheduled Agent Automations match 5-field cron and trigger live runs', async () => {
  // Pure cron matcher verification
  assert.equal(cronMatchesDate('30 9 * * 1-5', new Date(2026, 11, 10, 9, 30)), true); // Thu 09:30
  assert.equal(cronMatchesDate('30 9 * * 1-5', new Date(2026, 11, 10, 10, 30)), false);
  assert.equal(cronMatchesDate('*/15 * * * *', new Date(2026, 11, 10, 14, 45)), true);

  const created = await consoleApi('/api/schedules', {
    method: 'POST',
    body: {
      name: 'Hourly Health Check',
      cronExpr: '0 * * * *',
      kind: 'task',
      payload: { agent: 'ollama', intent: 'Check disk and repo health' },
    },
  });
  assert.equal(created.status, 201);
  const jobId = created.data.job.id as string;

  const runPromise = consoleApi(`/api/schedules/${encodeURIComponent(jobId)}/run`, { method: 'POST' });
  const s = await localWorker.nextSpawn();
  localWorker.output(s.taskId!, 'result', { text: 'HEALTH_OK: 0 failing tests, 42% disk free' });
  localWorker.exit(0);
  const runRes = await runPromise;
  assert.equal(runRes.status, 200);
  assert.equal(runRes.data.status, 'complete');

  const listRes = await consoleApi('/api/schedules');
  const updated = listRes.data.schedules.find((j: any) => j.id === jobId);
  assert.equal(updated.last_status, 'complete');
  assert.match(updated.last_output, /HEALTH_OK/);

  assert.equal((await consoleApi(`/api/schedules/${encodeURIComponent(jobId)}`, { method: 'DELETE' })).status, 200);
});
