/**
 * Phase 1 Worker Test Suite:
 *   - Declarative `anyagent.yaml` parsing & fail-closed validation
 *   - Single-URI `anyagent://join/<token>` parsing & `.env` writing
 *   - Driver 1 (`exec`): JSON-stream progress parsers, 64 KiB head+tail overflow artifact, timeout
 *   - OS Sandboxing (`sandbox-exec` live read-denial proof on macOS + `bwrap` arg builder on Linux)
 *   - Driver 3 (`http`): streaming Ollama NDJSON, OpenAI/vLLM SSE, ComfyUI polling, local `headersEnv`
 *   - Driver 4 (`mcp-proxy`): real local stdio MCP server discovery + live Hub WS tool invocation E2E
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync, readFileSync, rmSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';

import { parseWorkerYaml, parseJoinUri, writeJoinEnv, type LocalAgentConfig } from '../src/config.js';
import { spawnExecDriver, parseJsonStreamLine, resolveValidatedCwd, MAX_CAPTURED_BYTES } from '../src/drivers/exec.js';
import { spawnHttpDriver, resolveLocalHttpHeaders } from '../src/drivers/http.js';
import { McpProxyClient, buildMcpToolArguments } from '../src/drivers/mcp-proxy.js';
import { buildBwrapArgs, buildMacosSeatbeltProfile, detectSandboxBackend } from '../src/sandbox.js';
import { runWorker } from '../src/run.js';

test('anyagent.yaml parses all 4 drivers cleanly and fails closed on syntax/schema errors', () => {
  const cfg = parseWorkerYaml(`
hub:
  url: wss://hub.local:8080
  requireTls: true
worker:
  name: studio
  maxConcurrency: 6
agents:
  - name: claude
    driver: exec
    binary: claude
    args: ["-p"]
    concurrency: 2
    sandbox: standard
  - name: term
    driver: pty
    binary: bash
    args: []
  - name: llama
    driver: http
    resourceLock: gpu0
    http:
      url: http://127.0.0.1:11434/api/chat
      format: ollama
      model: llama3.2
  - name: local-tools
    driver: mcp-proxy
    mcp:
      command: node
      args: ["server.js"]
      prefix: local
`);

  assert.equal(cfg.hubUrl, 'wss://hub.local:8080');
  assert.equal(cfg.requireTls, true);
  assert.equal(cfg.maxConcurrency, 6);
  assert.equal(cfg.agents.length, 3);
  assert.equal(cfg.agents[0].driver, 'exec');
  assert.equal(cfg.agents[2].resourceLock, 'gpu0');
  assert.equal(cfg.mcpProxies.length, 1);
  assert.equal(cfg.mcpProxies[0].config.prefix, 'local');

  // Fail-closed checks
  assert.throws(() => parseWorkerYaml('agents: [unclosed'), /Failed to parse anyagent\.yaml/);
  assert.throws(() => parseWorkerYaml('agents:\n  - name: bad\n    driver: unknown\n    binary: echo'), /unsupported driver/);
  assert.throws(() => parseWorkerYaml('agents:\n  - name: no-http\n    driver: http'), /missing "http\.url"/);
});

test('single-URI join parses anyagent://join/<token> and writes 0600 .env', () => {
  const fp = 'a'.repeat(64);
  const payload = Buffer.from(JSON.stringify({ v: 1, url: 'wss://hub.lan:8080', code: 'CODE123', fp, s: 'sec99' })).toString('base64url');
  const parsed = parseJoinUri(`anyagent://join/${payload}`);
  assert.equal(parsed.url, 'wss://hub.lan:8080');
  assert.equal(parsed.code, 'CODE123');
  assert.equal(parsed.hubFingerprint, fp);
  assert.equal(parsed.wsSecret, 'sec99');

  const dir = mkdtempSync(join(tmpdir(), 'anyagent-join-'));
  try {
    const envPath = writeJoinEnv(parsed, dir);
    const text = readFileSync(envPath, 'utf-8');
    assert.match(text, /^HUB_URL=wss:\/\/hub\.lan:8080$/m);
    assert.match(text, /^PAIR_CODE=CODE123$/m);
    assert.match(text, new RegExp(`^HUB_FINGERPRINT=${fp}$`, 'm'));
    assert.match(text, /^WS_SECRET=sec99$/m);
    if (process.platform !== 'win32') {
      assert.equal(statSync(envPath).mode & 0o777, 0o600);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Driver 1 (exec): parses claude-stream-json & codex-json progress, caps 64 KiB + saves 0600 overflow artifact', async () => {
  assert.deepEqual(
    parseJsonStreamLine('{"type":"result","result":"final answer"}', 'claude-stream-json'),
    { finalText: 'final answer' },
  );
  assert.deepEqual(
    parseJsonStreamLine('{"type":"item.completed","item":{"type":"agent_message","text":"codex reply"}}', 'codex-json'),
    { finalText: 'codex reply' },
  );

  // 1. Live claude-stream-json progress & result extraction
  const statuses: string[] = [];
  let result1 = '';
  let exit1 = -1;
  const script1 = [
    'console.log(JSON.stringify({type:"system",subtype:"init"}));',
    'console.log(JSON.stringify({type:"assistant",message:{content:[{type:"tool_use",name:"Read"}]}}));',
    'console.log(JSON.stringify({type:"result",result:"ALL_TESTS_GREEN"}));',
  ].join(' ');
  const agent1: LocalAgentConfig = {
    name: 'claude-sim', driver: 'exec', binary: process.execPath, args: ['-e', script1],
    description: '', capabilities: [], concurrency: 1, sandbox: 'none', parser: 'claude-stream-json',
  };
  await new Promise<void>((resolve) => {
    spawnExecDriver({ agent: agent1, taskId: 'task_exec_1' }, {
      onSpawned() {},
      onChunk() {},
      onStatus(s) { statuses.push(s); },
      onProgress() {},
      onResult(r) { result1 = r; },
      onError(e) { throw new Error(e); },
      onExit(c) { exit1 = c; resolve(); },
    });
  });
  assert.equal(exit1, 0);
  assert.equal(result1, 'ALL_TESTS_GREEN');
  assert.ok(statuses.includes('claude: init'));
  assert.ok(statuses.some(s => s.includes('[tool: Read]')));

  // 2. Overflow >64 KiB truncates head+tail AND writes 0600 artifact file
  const artDir = mkdtempSync(join(tmpdir(), 'anyagent-art-'));
  try {
    let bigResult = '';
    const agentBig: LocalAgentConfig = {
      name: 'big', driver: 'exec', binary: process.execPath,
      args: ['-e', 'process.stdout.write("HEAD_" + "X".repeat(80000) + "_TAIL")'],
      description: '', capabilities: [], concurrency: 1, sandbox: 'none', parser: 'plain',
    };
    await new Promise<void>((resolve) => {
      spawnExecDriver({ agent: agentBig, taskId: 'task_big_1', artifactDir: artDir }, {
        onSpawned() {}, onChunk() {}, onStatus() {}, onProgress() {},
        onResult(r) { bigResult = r; },
        onError(e) { throw new Error(e); },
        onExit() { resolve(); },
      });
    });
    assert.ok(Buffer.byteLength(bigResult, 'utf-8') <= MAX_CAPTURED_BYTES + 256);
    assert.ok(bigResult.startsWith('HEAD_'));
    assert.ok(bigResult.endsWith('_TAIL'));
    const artifactFile = join(artDir, 'task_big_1.log');
    assert.equal(existsSync(artifactFile), true);
    assert.ok(readFileSync(artifactFile, 'utf-8').length > 80_000);
    if (process.platform !== 'win32') {
      assert.equal(statSync(artifactFile).mode & 0o777, 0o600);
    }
  } finally {
    rmSync(artDir, { recursive: true, force: true });
  }
});

test('OS Sandboxing: bwrap arg generation + live macOS sandbox-exec secret read denial', async () => {
  const bwrapStrict = buildBwrapArgs({
    binary: '/usr/bin/echo', args: ['hi'], level: 'strict', cwd: '/tmp',
  });
  assert.ok(bwrapStrict.includes('--unshare-pid'));
  assert.ok(bwrapStrict.includes('--unshare-net'));
  assert.ok(bwrapStrict.includes('--ro-bind'));

  const sbProfile = buildMacosSeatbeltProfile({ level: 'strict', cwd: '/tmp' });
  assert.ok(sbProfile.includes('(deny network*)'));
  assert.ok(sbProfile.includes('.ssh'));

  // Live OS sandbox proof on macOS (sandbox-exec)
  if (process.platform === 'darwin' && detectSandboxBackend() === 'sandbox-exec') {
    const dir = mkdtempSync(join(tmpdir(), 'anyagent-sb-canary-'));
    const canary = join(dir, 'secret.env');
    writeFileSync(canary, 'TOP_SECRET_VALUE', { mode: 0o600 });
    try {
      let out = '';
      let err = '';
      const agent: LocalAgentConfig = {
        name: 'sb-check', driver: 'exec', binary: process.execPath,
        args: ['-e', `try { console.log("LEAK:" + require("fs").readFileSync(${JSON.stringify(canary)}, "utf8")); } catch (e) { console.log("BLOCKED:" + e.code); }`],
        description: '', capabilities: [], concurrency: 1, sandbox: 'standard', cwd: dir, parser: 'plain',
      };
      await new Promise<void>((resolve) => {
        spawnExecDriver({ agent, taskId: 'task_sb_1', extraDeniedReadPaths: [canary] }, {
          onSpawned() {}, onChunk() {}, onStatus() {}, onProgress() {},
          onResult(r) { out = r; },
          onError(e) { err = e; },
          onExit() { resolve(); },
        });
      });
      assert.equal(err, '');
      assert.equal(out.trim(), 'BLOCKED:EPERM', 'macOS sandbox-exec MUST deny read of canary secret file');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('Driver 3 (http): streaming Ollama NDJSON, OpenAI SSE, ComfyUI polling, and worker-local headersEnv', async () => {
  let seenAuthHeader = '';
  const server = http.createServer((req, res) => {
    seenAuthHeader = String(req.headers.authorization ?? '');
    if (req.url === '/api/chat') {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      res.write(JSON.stringify({ message: { content: 'Hello ' } }) + '\n');
      res.write(JSON.stringify({ message: { content: 'Ollama!' }, done: true }) + '\n');
      res.end();
      return;
    }
    if (req.url === '/v1/chat/completions') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Hi ' } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'vLLM' } }] })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    if (req.url === '/prompt') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ prompt_id: 'comfy-42' }));
      return;
    }
    if (req.url === '/history/comfy-42') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        'comfy-42': { outputs: { '9': { images: [{ filename: 'cat.png', type: 'output' }] } } },
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  const { port } = server.address() as AddressInfo;
  process.env.TEST_LOCAL_API_KEY = 'worker-only-key-xyz';

  try {
    // Verify headersEnv resolves locally
    const hdrs = resolveLocalHttpHeaders({ url: `http://127.0.0.1:${port}/api/chat`, headersEnv: { Authorization: 'TEST_LOCAL_API_KEY' } });
    assert.equal(hdrs.Authorization, 'Bearer worker-only-key-xyz');

    const runHttp = (format: 'ollama' | 'openai' | 'comfyui', path: string) =>
      new Promise<{ result: string; chunks: string[] }>((resolve, reject) => {
        let result = '';
        const chunks: string[] = [];
        const agent: LocalAgentConfig = {
          name: `http-${format}`, driver: 'http', binary: 'http', args: [],
          description: '', capabilities: [], concurrency: 1, sandbox: 'none',
          http: { url: `http://127.0.0.1:${port}${path}`, format, model: 'test-model', headersEnv: { Authorization: 'TEST_LOCAL_API_KEY' } },
        };
        spawnHttpDriver({ agent, taskId: `t_${format}`, context: 'say hi' }, {
          onSpawned() {},
          onChunk(_s, t) { chunks.push(t); },
          onStatus() {},
          onProgress() {},
          onResult(r) { result = r; },
          onError(e) { reject(new Error(e)); },
          onExit() { resolve({ result, chunks }); },
        });
      });

    const ollama = await runHttp('ollama', '/api/chat');
    assert.equal(ollama.result, 'Hello Ollama!');
    assert.deepEqual(ollama.chunks, ['Hello ', 'Ollama!']);
    assert.equal(seenAuthHeader, 'Bearer worker-only-key-xyz');

    const openai = await runHttp('openai', '/v1/chat/completions');
    assert.equal(openai.result, 'Hi vLLM');
    assert.deepEqual(openai.chunks, ['Hi ', 'vLLM']);

    const comfy = await runHttp('comfyui', '');
    assert.match(comfy.result, /cat\.png/);
  } finally {
    delete process.env.TEST_LOCAL_API_KEY;
    await new Promise<void>(r => server.close(() => r()));
  }
});

test('Driver 4 (mcp-proxy): real local stdio MCP server discovery + live Hub WS federated invocation', async () => {
  // Helper check for argument mapping
  assert.deepEqual(
    buildMcpToolArguments('select 1', undefined, { properties: { sql: { type: 'string' } }, required: ['sql'] }),
    { sql: 'select 1' },
  );
  assert.deepEqual(buildMcpToolArguments('{"a":2,"b":3}', undefined), { a: 2, b: 3 });

  // Write a real minimal stdio MCP server script in a temp dir
  const dir = mkdtempSync(join(tmpdir(), 'anyagent-mcp-proxy-'));
  const mcpServerScript = join(dir, 'mini-mcp-server.cjs');
  writeFileSync(mcpServerScript, `
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'mini', version: '1.0' } } }) + '\\n');
  } else if (msg.method === 'tools/list') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [
      { name: 'add_numbers', description: 'Add two numbers locally', inputSchema: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a', 'b'] } }
    ] } }) + '\\n');
  } else if (msg.method === 'tools/call') {
    const { a, b } = msg.params.arguments;
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: String(Number(a) + Number(b)) }] } }) + '\\n');
  }
});
`);

  // Write declarative anyagent.yaml pointing at our real stdio MCP server
  const yamlPath = join(dir, 'anyagent.yaml');
  writeFileSync(yamlPath, `
worker:
  name: proxy-box
  maxConcurrency: 4
agents:
  - name: calc
    driver: mcp-proxy
    mcp:
      command: ${JSON.stringify(process.execPath)}
      args: [${JSON.stringify(mcpServerScript)}]
      prefix: calc
`);

  // Start mock Hub WS server to exercise real runWorker + mcp-proxy end-to-end
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise<void>(r => wss.once('listening', () => r()));
  const { port } = wss.address() as AddressInfo;

  const { privateKey } = generateKeyPairSync('ed25519');
  const prevNodeId = process.env.NODE_ID;
  const prevPriv = process.env.PRIVATE_KEY_HEX;
  const prevPair = process.env.PAIR_CODE;
  process.env.NODE_ID = 'node_mcp1234';
  process.env.PRIVATE_KEY_HEX = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('hex');
  delete process.env.PAIR_CODE;

  let declaredAgents: any[] = [];
  let toolResult = '';

  const done = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('mcp-proxy E2E timed out')), 8000);
    wss.on('connection', (ws) => {
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.method === 'auth') {
          ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'auth_challenge', params: { challenge: '1234abcd' } }));
        } else if (msg.method === 'auth_response') {
          ws.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { success: true } }));
        } else if (msg.method === 'declare') {
          declaredAgents = msg.params.agents;
          ws.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { accepted: declaredAgents.map((a: any) => a.name) } }));
          // Invoke the discovered remote stdio MCP tool outbound!
          ws.send(JSON.stringify({
            jsonrpc: '2.0',
            method: 'spawn',
            params: {
              agentName: 'calc_add_numbers',
              binary: 'mcp-proxy',
              args: ['calc', 'add_numbers'],
              taskId: 'task_proxy_1',
              executionId: 'exec_proxy_1',
              toolArgs: { a: 19, b: 23 },
            },
          }));
        } else if (msg.method === 'output' && msg.params?.type === 'result') {
          toolResult = msg.params.payload.text;
          clearTimeout(timer);
          resolve();
        }
      });
    });
  });

  const controller = new AbortController();
  const workerPromise = runWorker({
    argv: ['node', 'worker', '--hub', `ws://127.0.0.1:${port}`, '--config', yamlPath],
    allowHelp: false,
    signal: controller.signal,
  });

  try {
    await done;
    assert.equal(declaredAgents.length, 1);
    assert.equal(declaredAgents[0].name, 'calc_add_numbers');
    assert.equal(declaredAgents[0].driver, 'mcp-proxy');
    assert.ok(declaredAgents[0].inputSchema?.properties?.a, 'inputSchema propagated to Hub for pinning');
    assert.equal(toolResult, '42');
  } finally {
    controller.abort();
    await workerPromise.catch(() => {});
    for (const c of wss.clients) c.terminate();
    await new Promise<void>(r => wss.close(() => r()));
    rmSync(dir, { recursive: true, force: true });
    if (prevNodeId === undefined) delete process.env.NODE_ID; else process.env.NODE_ID = prevNodeId;
    if (prevPriv === undefined) delete process.env.PRIVATE_KEY_HEX; else process.env.PRIVATE_KEY_HEX = prevPriv;
    if (prevPair === undefined) delete process.env.PAIR_CODE; else process.env.PAIR_CODE = prevPair;
  }
});

test('Phase 2 Scoped cwd: resolveValidatedCwd enforces allowedCwds, blocks ../ traversal and symlink escapes, fails closed', () => {
  const root = mkdtempSync(join(tmpdir(), 'anyagent-cwd-test-'));
  const allowedDir = join(root, 'workspace');
  const subDir = join(allowedDir, 'subrepo');
  const outsideDir = join(root, 'secret-outside');
  const escapeLink = join(allowedDir, 'escape-link');
  mkdirSync(subDir, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });
  symlinkSync(outsideDir, escapeLink);

  try {
    const agent = { name: 'codex', cwd: allowedDir, allowedCwds: [allowedDir] };

    // Exact allowed root and nested subdir succeed
    const okRoot = resolveValidatedCwd(agent, allowedDir);
    assert.ok('cwd' in okRoot);
    const okSub = resolveValidatedCwd(agent, subDir);
    assert.ok('cwd' in okSub);

    // Relative ../ traversal outside allowedDir fails closed
    const badTrav = resolveValidatedCwd(agent, join(allowedDir, '..', 'secret-outside'));
    assert.ok('error' in badTrav, '../ traversal outside allowedCwds must be rejected');

    // Symlink inside allowedDir pointing outside allowedDir fails closed
    const badSymlink = resolveValidatedCwd(agent, escapeLink);
    assert.ok('error' in badSymlink, 'symlink escaping allowedCwds must be rejected');

    // Agent with NO allowedCwds and NO cwd refuses caller-supplied cwd
    const noConfig = resolveValidatedCwd({ name: 'bare' }, allowedDir);
    assert.ok('error' in noConfig, 'agent without allowedCwds/cwd must fail closed on caller cwd');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
