import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { parseWorkerAgents, resolveSpawnSpec, runWorker } from '../src/run.js';
import { sanitizeEnv, spawnTerminal } from '../src/terminal.js';
import { resolveExecutableOnPath } from '../src/doctor.js';
test('SEC-03: resolveSpawnSpec enforces worker-local (binary, args) and rejects hub-injected args', () => {
    const local = parseWorkerAgents(JSON.stringify([
        { name: 'claude', binary: 'claude', args: ['-p'], capabilities: ['coding'] },
        { name: 'echoer', binary: 'node', args: ['-e', 'console.log(1)'], capabilities: ['ops'] },
    ]));
    // Exact match by agentName succeeds and returns a defensive copy of local args
    const ok = resolveSpawnSpec(local, { agentName: 'claude', binary: 'claude', args: ['-p'] });
    assert.ok(!('error' in ok));
    assert.equal(ok.binary, 'claude');
    assert.deepEqual(ok.args, ['-p']);
    // Compromised hub injecting extra CLI flags is rejected!
    const injected = resolveSpawnSpec(local, {
        agentName: 'claude',
        binary: 'claude',
        args: ['-p', '--dangerously-skip-permissions'],
    });
    assert.ok('error' in injected);
    // Compromised hub without agentName trying to run declared binary with arbitrary args is rejected!
    const legacyInjected = resolveSpawnSpec(local, {
        binary: 'node',
        args: ['-e', 'require("child_process").execSync("id")'],
    });
    assert.ok('error' in legacyInjected);
    // Exact legacy match without agentName works
    const legacyOk = resolveSpawnSpec(local, { binary: 'node', args: ['-e', 'console.log(1)'] });
    assert.ok(!('error' in legacyOk));
    assert.equal(legacyOk.agent.name, 'echoer');
    // Undeclared binary rejected
    const undeclared = resolveSpawnSpec(local, { binary: 'rm', args: ['-rf', '/'] });
    assert.ok('error' in undeclared);
});
test('UX-14: parseWorkerAgents fails closed on malformed JSON or missing required fields', () => {
    assert.throws(() => parseWorkerAgents('{bad json'), /Invalid WORKER_AGENTS/);
    assert.throws(() => parseWorkerAgents('{}'), /expected a JSON array/);
    assert.throws(() => parseWorkerAgents('[{"binary":"echo"}]'), /missing non-empty "name"/);
    assert.throws(() => parseWorkerAgents('[{"name":"x","binary":"echo","args":[123]}]'), /array of strings/);
});
test('SEC-07: sanitizeEnv uses safe allowlist and never leaks host or AnyAgent secrets', () => {
    const fakeEnv = {
        PATH: '/usr/bin:/bin',
        HOME: '/home/tester',
        LC_ALL: 'en_US.UTF-8',
        XDG_CONFIG_HOME: '/home/tester/.config',
        ANTHROPIC_API_KEY: 'sk-ant-allowed',
        PRIVATE_KEY_HEX: 'deadbeef',
        WS_SECRET: 'ws-top-secret',
        MCP_TOKEN: 'mcp-top-secret',
        BOT_TOKEN: 'bot-top-secret',
        AWS_SECRET_ACCESS_KEY: 'aws-secret',
        SSH_AUTH_SOCK: '/tmp/ssh.sock',
        GH_TOKEN: 'ghp_secret',
        CUSTOM_OPT_IN: 'yes',
    };
    const cleaned = sanitizeEnv(['CUSTOM_OPT_IN', 'PRIVATE_KEY_HEX', 'WS_SECRET'], fakeEnv);
    assert.equal(cleaned.PATH, '/usr/bin:/bin');
    assert.equal(cleaned.HOME, '/home/tester');
    assert.equal(cleaned.LC_ALL, 'en_US.UTF-8');
    assert.equal(cleaned.XDG_CONFIG_HOME, '/home/tester/.config');
    assert.equal(cleaned.ANTHROPIC_API_KEY, 'sk-ant-allowed');
    assert.equal(cleaned.CUSTOM_OPT_IN, 'yes');
    // Host secrets stripped by default
    assert.equal(cleaned.AWS_SECRET_ACCESS_KEY, undefined);
    assert.equal(cleaned.SSH_AUTH_SOCK, undefined);
    assert.equal(cleaned.GH_TOKEN, undefined);
    // Core AnyAgent secrets NEVER passed even if explicitly listed in envAllowlist
    assert.equal(cleaned.PRIVATE_KEY_HEX, undefined);
    assert.equal(cleaned.WS_SECRET, undefined);
    assert.equal(cleaned.MCP_TOKEN, undefined);
    assert.equal(cleaned.BOT_TOKEN, undefined);
});
test('SEC-20: resolveExecutableOnPath rejects flag-like/invalid binaries and finds node', () => {
    assert.equal(resolveExecutableOnPath('--version'), null);
    assert.equal(resolveExecutableOnPath('-a'), null);
    assert.equal(resolveExecutableOnPath('node;rm -rf /'), null);
    assert.ok(resolveExecutableOnPath(process.execPath), 'absolute node path resolves');
});
test('RT-08: spawnTerminal kill() escalates to SIGKILL for SIGHUP/SIGTERM-ignoring processes', async () => {
    if (process.platform === 'win32')
        return;
    let ready = false;
    let exitCode = null;
    let resolveReady;
    let resolveExit;
    const readyPromise = new Promise(r => { resolveReady = r; });
    const exitPromise = new Promise(r => { resolveExit = r; });
    const session = spawnTerminal(process.execPath, ['-e', 'process.on("SIGTERM", () => {}); process.on("SIGHUP", () => {}); console.log("TRAPPED"); setInterval(() => {}, 10000);'], (buf) => {
        if (!ready && buf.toString('utf-8').includes('TRAPPED')) {
            ready = true;
            resolveReady();
        }
    }, (code) => {
        exitCode = code;
        resolveExit();
    }, { killGraceMs: 250 });
    await readyPromise;
    const t0 = Date.now();
    session.kill();
    await exitPromise;
    const elapsed = Date.now() - t0;
    assert.notEqual(exitCode, null);
    assert.ok(elapsed < 2500, `expected SIGKILL escalation within 2.5s, took ${elapsed}ms`);
});
test('RT-06 & V13: live worker spawns real PTY, streams binary output + taskId exit, and exits cleanly in <500ms', async () => {
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise(r => wss.once('listening', () => r()));
    const { port } = wss.address();
    const { privateKey } = generateKeyPairSync('ed25519');
    const prevNodeId = process.env.NODE_ID;
    const prevPriv = process.env.PRIVATE_KEY_HEX;
    const prevPair = process.env.PAIR_CODE;
    process.env.NODE_ID = 'node_11223344';
    process.env.PRIVATE_KEY_HEX = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('hex');
    delete process.env.PAIR_CODE;
    const rawChunks = [];
    let exitMsg = null;
    let rejectedTamper = false;
    const taskDone = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('live worker E2E timed out')), 8000);
        wss.on('connection', (ws) => {
            ws.on('message', (data, isBinary) => {
                if (isBinary) {
                    rawChunks.push(Buffer.isBuffer(data) ? data : Buffer.from(data));
                    return;
                }
                const msg = JSON.parse(data.toString());
                if (msg.method === 'auth') {
                    ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'auth_challenge', params: { challenge: 'cafebabe' } }));
                }
                else if (msg.method === 'auth_response') {
                    ws.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { success: true } }));
                }
                else if (msg.method === 'declare') {
                    ws.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { accepted: ['node-echo'] } }));
                    // First send a tampered spawn with extra args -> worker MUST reject (SEC-03)
                    ws.send(JSON.stringify({
                        jsonrpc: '2.0',
                        method: 'spawn',
                        params: { agentName: 'node-echo', binary: process.execPath, args: ['-e', 'console.log("PWNED")'], taskId: 'task_bad' },
                    }));
                }
                else if (msg.method === 'spawn_result' && !msg.params?.success) {
                    rejectedTamper = true;
                    // Now send the valid declared spawn
                    ws.send(JSON.stringify({
                        jsonrpc: '2.0',
                        method: 'spawn',
                        params: {
                            agentName: 'node-echo',
                            binary: process.execPath,
                            args: ['-e', 'console.log("LIVE_PTY_OUTPUT_OK")'],
                            taskId: 'task_live_1',
                        },
                    }));
                }
                else if (msg.method === 'exit') {
                    exitMsg = msg.params;
                    clearTimeout(timer);
                    resolve();
                }
            });
        });
    });
    const controller = new AbortController();
    const agentsJson = JSON.stringify([{
            name: 'node-echo',
            binary: process.execPath,
            args: ['-e', 'console.log("LIVE_PTY_OUTPUT_OK")'],
            description: 'test node echo',
            capabilities: ['test'],
        }]);
    const workerPromise = runWorker({
        argv: ['node', 'worker', '--hub', `ws://127.0.0.1:${port}`, '--name', 'live-test', '--agents', agentsJson],
        allowHelp: false,
        signal: controller.signal,
    });
    try {
        await taskDone;
        assert.equal(rejectedTamper, true, 'tampered args must be rejected before valid spawn');
        const outputText = Buffer.concat(rawChunks).toString('utf-8');
        assert.ok(outputText.includes('LIVE_PTY_OUTPUT_OK'), `expected PTY output, got: ${JSON.stringify(outputText)}`);
        assert.deepEqual(exitMsg, { code: 0, taskId: 'task_live_1' });
        // RT-06: shutdown finishes in <500ms
        const t0 = Date.now();
        controller.abort();
        await workerPromise;
        assert.ok(Date.now() - t0 < 500, 'worker shutdown should resolve promptly');
    }
    finally {
        controller.abort();
        await workerPromise.catch(() => { });
        for (const c of wss.clients)
            c.terminate();
        await new Promise(r => wss.close(() => r()));
        if (prevNodeId === undefined)
            delete process.env.NODE_ID;
        else
            process.env.NODE_ID = prevNodeId;
        if (prevPriv === undefined)
            delete process.env.PRIVATE_KEY_HEX;
        else
            process.env.PRIVATE_KEY_HEX = prevPriv;
        if (prevPair === undefined)
            delete process.env.PAIR_CODE;
        else
            process.env.PAIR_CODE = prevPair;
    }
});
