import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, verify as cryptoVerify } from 'node:crypto';
import { mkdtempSync, rmSync, statSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import { createWorker } from '../dist/index.js';

async function startMockHub() {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => wss.once('listening', r));
  const addr = wss.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    port,
    wss,
    close: () =>
      new Promise((r) => {
        for (const c of wss.clients) c.terminate();
        wss.close(() => r());
      }),
  };
}

test('createWorker sends activeTaskIds on auth, includes taskId in sendExit, and closes cleanly', async () => {
  const hub = await startMockHub();
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const prevNodeId = process.env.NODE_ID;
  const prevPriv = process.env.PRIVATE_KEY_HEX;
  const prevPair = process.env.PAIR_CODE;
  process.env.NODE_ID = 'node_aabbccdd';
  process.env.PRIVATE_KEY_HEX = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('hex');
  delete process.env.PAIR_CODE;

  let authParams = null;
  let exitParams = null;
  let declared = false;

  const done = new Promise((resolve) => {
    hub.wss.on('connection', (ws) => {
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.method === 'auth') {
          ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'auth_challenge', params: { challenge: 'deadbeef' } }));
        } else if (msg.method === 'auth_response') {
          authParams = msg.params;
          const ok = cryptoVerify(null, Buffer.from(msg.params.challenge, 'hex'), publicKey, Buffer.from(msg.params.signature, 'hex'));
          assert.equal(ok, true);
          ws.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { success: true } }));
        } else if (msg.method === 'declare') {
          declared = true;
          ws.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { accepted: ['test'] } }));
          ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'spawn', params: { binary: 'echo', args: [], taskId: 'task_1' } }));
        } else if (msg.method === 'exit') {
          exitParams = msg.params;
          resolve();
        }
      });
    });
  });

  let killCount = 0;
  const client = createWorker(
    `ws://127.0.0.1:${hub.port}`,
    { name: 'sdk-test', description: '', agents: [{ name: 'test', binary: 'echo', args: [], description: '', capabilities: [] }] },
    {
      onSpawn(params) {
        assert.equal(params.taskId, 'task_1');
        // Simulate Task 2 starting before Task 1's delayed exit fires:
        client.currentTaskId = 'task_2';
        client.sendExit(0, 'task_1');
      },
      onKill() {
        killCount++;
      },
    },
  );

  try {
    await done;
    assert.equal(declared, true);
    assert.deepEqual(authParams.activeTaskIds, []);
    assert.deepEqual(exitParams, { code: 0, taskId: 'task_1' });
    assert.equal(client.currentTaskId, 'task_2', 'delayed sendExit(task_1) must not clear currentTaskId of task_2');

    client.close();
    assert.ok(killCount >= 1, 'close() invokes onKill');
  } finally {
    client.close();
    await hub.close();
    if (prevNodeId === undefined) delete process.env.NODE_ID; else process.env.NODE_ID = prevNodeId;
    if (prevPriv === undefined) delete process.env.PRIVATE_KEY_HEX; else process.env.PRIVATE_KEY_HEX = prevPriv;
    if (prevPair === undefined) delete process.env.PAIR_CODE; else process.env.PAIR_CODE = prevPair;
  }
});

test('createWorker stops reconnecting on 4403 (revoked) and saves paired .env with mode 0600', async () => {
  const hub = await startMockHub();
  const dir = mkdtempSync(join(tmpdir(), 'anyagent-sdk-test-'));
  const prevCwd = process.cwd();
  const prevNodeId = process.env.NODE_ID;
  const prevPriv = process.env.PRIVATE_KEY_HEX;
  const prevPair = process.env.PAIR_CODE;

  process.chdir(dir);
  delete process.env.NODE_ID;
  delete process.env.PRIVATE_KEY_HEX;
  process.env.PAIR_CODE = 'AABBCCDD11223344';

  let connections = 0;
  const pairedAndRevoked = new Promise((resolve) => {
    hub.wss.on('connection', (ws) => {
      connections++;
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.method === 'pair') {
          ws.send(JSON.stringify({
            jsonrpc: '2.0',
            method: 'pair_result',
            params: { success: true, nodeId: 'node_1234abcd' },
          }));
        } else if (msg.method === 'declare') {
          ws.close(4403, 'revoked');
          resolve();
        }
      });
    });
  });

  const client = createWorker(
    `ws://127.0.0.1:${hub.port}`,
    { name: 'pair-test', description: '', agents: [{ name: 'a', binary: 'echo', args: [], description: '', capabilities: [] }] },
  );

  try {
    await pairedAndRevoked;
    const envPath = join(dir, '.env');
    const content = readFileSync(envPath, 'utf-8');
    assert.match(content, /^NODE_ID=node_1234abcd$/m);
    assert.match(content, /^PRIVATE_KEY_HEX=[0-9a-f]+$/m);
    if (process.platform !== 'win32') {
      assert.equal(statSync(envPath).mode & 0o777, 0o600);
    }
    assert.equal(connections, 1);
  } finally {
    client.close();
    process.chdir(prevCwd);
    rmSync(dir, { recursive: true, force: true });
    await hub.close();
    if (prevNodeId === undefined) delete process.env.NODE_ID; else process.env.NODE_ID = prevNodeId;
    if (prevPriv === undefined) delete process.env.PRIVATE_KEY_HEX; else process.env.PRIVATE_KEY_HEX = prevPriv;
    if (prevPair === undefined) delete process.env.PAIR_CODE; else process.env.PAIR_CODE = prevPair;
  }
});
