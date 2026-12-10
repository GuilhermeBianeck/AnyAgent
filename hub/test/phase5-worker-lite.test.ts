/**
 * Phase 5 (P5.1) Live Cross-Language E2E Test:
 * Spawns the compiled native Rust `anyagent-worker-lite` binary against the
 * REAL Node 22 Hub Gateway and verifies:
 *   1. Single-URI `anyagent://join/<token>` pairing + 0600 credential persistence
 *   2. Mutual Ed25519 signature verification & MITM fingerprint rejection
 *   3. Parallel execution across `exec`, `http` (with worker-local headersEnv),
 *      and `mcp-proxy` (real stdio MCP server) drivers
 *   4. Live resident set size (RSS) strictly < 10 MB!
 */
import './helpers/isolate.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { createJoinOffer } from '../src/join.js';
import { getAllAgents, insertTask } from '../src/db.js';
import { createTaskId, startAgentForTask, waitForTerminal, processNextQueued } from '../src/manager.js';
import { onSessionEnd } from '../src/gateway.js';
import { startGateway, type Gateway } from './helpers/worker.js';

const RUST_BIN = resolve(process.cwd(), '..', 'worker-lite', 'target', 'release', 'anyagent-worker-lite');

let gw: Gateway;

before(async () => {
  process.env.AUTO_APPROVE_LOOPBACK = '1';
  onSessionEnd((nodeId) => { processNextQueued(nodeId); });
  gw = await startGateway();
});

after(async () => {
  await gw.close();
});

test('P5.1 Native Rust `anyagent-worker-lite` live E2E: join, exec + http + mcp-proxy drivers, <10 MB RSS, and MITM block', async (t) => {
  if (!existsSync(RUST_BIN)) {
    t.skip(`Rust release binary not built at ${RUST_BIN}`);
    return;
  }

  const workDir = mkdtempSync(join(tmpdir(), 'anyagent-rust-e2e-'));
  // Local mock Ollama HTTP server verifying worker-local headersEnv secret forwarding
  let seenAuthHeader = '';
  const ollamaMock = http.createServer((req, res) => {
    seenAuthHeader = String(req.headers.authorization ?? '');
    const chunks: Buffer[] = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf-8') || '{}');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ response: `RUST_OLLAMA_OK:${body.prompt}` }));
    });
  });
  await new Promise<void>(r => ollamaMock.listen(0, '127.0.0.1', () => r()));
  const ollamaPort = (ollamaMock.address() as { port: number }).port;

  // Tiny local stdio MCP server for Driver 4 (`mcp-proxy`)
  const mcpScript = join(workDir, 'mini-mcp.mjs');
  writeFileSync(mcpScript, `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'mini', version: '1.0' } } }) + '\\n');
  } else if (msg.method === 'tools/list') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'double', description: 'Double a number', inputSchema: { type: 'object', properties: { n: { type: 'number' } } } }] } }) + '\\n');
  } else if (msg.method === 'tools/call') {
    const n = Number(msg.params?.arguments?.n ?? 21);
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'RUST_MCP_PROXY:' + (n * 2) }] } }) + '\\n');
  }
});
`);

  const yamlPath = join(workDir, 'anyagent.yaml');
  const envPath = join(workDir, '.env');
  writeFileSync(yamlPath, `
worker:
  name: rust-edge-pi
  description: Native Rust edge worker
  maxConcurrency: 4
agents:
  - name: rust_echo
    driver: exec
    binary: /bin/sh
    args: ["-c", "cat"]
    description: Echo stdin via exec
    capabilities: [echo, rust]
    sandbox: none
    concurrency: 2
  - name: rust_llm
    driver: http
    description: Local Ollama HTTP driver
    capabilities: [llm, local]
    http:
      url: http://127.0.0.1:${ollamaPort}/api/generate
      format: ollama
      model: llama3.2
      headersEnv:
        Authorization: LOCAL_OLLAMA_AUTH
  - name: math
    driver: mcp-proxy
    mcp:
      command: ${process.execPath}
      args: ["${mcpScript}"]
      prefix: rustmath
`);

  const offer = createJoinOffer(`ws://127.0.0.1:${gw.port}`, { expiresMinutes: 5 });

  const child = spawn(RUST_BIN, ['join', offer.uri, '--config', yamlPath, '--env', envPath], {
    cwd: workDir,
    env: { ...process.env, LOCAL_OLLAMA_AUTH: 'Bearer edge-local-secret' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderrLog = '';
  child.stderr?.on('data', (d: Buffer) => { stderrLog += d.toString(); });

  try {
    // Wait up to 5s for Rust worker to pair & declare all 3 agents (exec + http + discovered mcp-proxy)
    const deadline = Date.now() + 5000;
    let agents: ReturnType<typeof getAllAgents> = [];
    while (Date.now() < deadline) {
      agents = getAllAgents();
      if (
        agents.some(a => a.name === 'rust_echo') &&
        agents.some(a => a.name === 'rust_llm') &&
        agents.some(a => a.name === 'rustmath_double')
      ) break;
      await new Promise(r => setTimeout(r, 30));
    }
    const echoAgent = agents.find(a => a.name === 'rust_echo');
    const llmAgent = agents.find(a => a.name === 'rust_llm');
    const mcpAgent = agents.find(a => a.name === 'rustmath_double');
    assert.ok(echoAgent, `Expected rust_echo agent; stderr=${stderrLog}`);
    assert.ok(llmAgent, `Expected rust_llm agent; stderr=${stderrLog}`);
    assert.ok(mcpAgent, `Expected rustmath_double mcp-proxy agent; stderr=${stderrLog}`);

    // Verify .env saved with 0600 permissions & NODE_ID persisted
    assert.equal(statSync(envPath).mode & 0o777, 0o600);
    const savedEnv = readFileSync(envPath, 'utf-8');
    assert.match(savedEnv, /^NODE_ID=node_/m);
    assert.match(savedEnv, /^PRIVATE_KEY_HEX=/m);

    // Measure live Resident Set Size (RSS) of running Rust worker
    if (process.platform !== 'win32' && child.pid) {
      const rssKbStr = execFileSync('ps', ['-o', 'rss=', '-p', String(child.pid)], { encoding: 'utf-8' }).trim();
      const rssMb = Number(rssKbStr) / 1024;
      console.log(`[bench] anyagent-worker-lite live RSS = ${rssMb.toFixed(2)} MB (target < 10 MB)`);
      assert.ok(Number.isFinite(rssMb) && rssMb > 0 && rssMb < 10, `Expected Rust worker-lite RSS < 10 MB, got ${rssMb.toFixed(2)} MB`);
    }

    // Dispatch all 3 drivers concurrently!
    const t1 = createTaskId();
    const t2 = createTaskId();
    const t3 = createTaskId();
    insertTask(t1, 'cli', 'hello-rust-exec', 0);
    insertTask(t2, 'cli', 'ping-ollama', 0);
    insertTask(t3, 'cli', 'double 21', 0);

    const w1 = waitForTerminal(t1, 5000);
    const w2 = waitForTerminal(t2, 5000);
    const w3 = waitForTerminal(t3, 5000);

    assert.equal(startAgentForTask(echoAgent, t1, 'hello-rust-exec', 0, 'explicit').outcome, 'started');
    assert.equal(startAgentForTask(llmAgent, t2, 'ping-ollama', 0, 'explicit').outcome, 'started');
    assert.equal(startAgentForTask(mcpAgent, t3, 'double 21', 0, 'explicit', { toolArgs: { n: 21 } }).outcome, 'started');

    const [r1, r2, r3] = await Promise.all([w1, w2, w3]);
    assert.equal(r1?.status, 'complete');
    assert.match(r1?.result_summary ?? '', /hello-rust-exec/);
    assert.equal(r2?.status, 'complete');
    assert.match(r2?.result_summary ?? '', /RUST_OLLAMA_OK:[\s\S]*ping-ollama/);
    assert.equal(seenAuthHeader, 'Bearer edge-local-secret');
    assert.equal(r3?.status, 'complete');
    assert.match(r3?.result_summary ?? '', /RUST_MCP_PROXY:42/);

    // Verify MITM rejection when Hub fingerprint does not match!
    const badEnvPath = join(workDir, '.env.mitm');
    writeFileSync(badEnvPath, savedEnv.replace(/^HUB_FINGERPRINT=.*$/m, `HUB_FINGERPRINT=${'0'.repeat(64)}`), { mode: 0o600 });
    const mitmExit = await new Promise<{ code: number | null; stderr: string }>((resolvePromise) => {
      const mitmChild = spawn(RUST_BIN, ['--config', yamlPath, '--env', badEnvPath], { cwd: workDir });
      let errOut = '';
      mitmChild.stderr?.on('data', (d: Buffer) => { errOut += d.toString(); });
      mitmChild.on('exit', (code) => resolvePromise({ code, stderr: errOut }));
    });
    assert.notEqual(mitmExit.code, 0, 'MITM fingerprint mismatch must exit non-zero');
    assert.match(mitmExit.stderr, /MITM blocked/i);
  } finally {
    child.kill('SIGTERM');
    await new Promise(r => setTimeout(r, 80));
    await new Promise<void>(r => ollamaMock.close(() => r()));
    rmSync(workDir, { recursive: true, force: true });
  }
});
