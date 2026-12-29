/**
 * AnyAgent v1.1.0 Waves 2 & 3 Worker Unit Tests:
 *   1. Embedded recipes fallback (`globalThis.__ANYAGENT_EMBEDDED_RECIPES__`) + fixed official recipes
 *   2. `{{prompt}}` placeholder substitution in `exec` driver (`shell: false`, zero shell injection, no duplicate stdin)
 *   3. Cross-machine dirty-tree `basePatch` sync + `verifyCmd` allowlist + uncapped 512 KiB `worktreeDiff`
 *   4. Task-scoped PTY `stdin` routing (no broadcast across concurrent PTY tasks) + bare `[Current task]` stripping
 *   5. Unknown / `snake_case` / typo YAML key warnings (`did you mean "..."?`)
 *   6. macOS Seatbelt `$HOME` write-trap defense + coding CLI state dir allowlist
 *   7. Unified `runDoctor` on YAML directory, `.yaml` file, and `.env` file
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';

import { parseWorkerYaml } from '../src/config.js';
import { runDoctor } from '../src/doctor.js';
import { spawnExecDriver, MAX_CAPTURED_BYTES } from '../src/drivers/exec.js';
import { normalizePtyInitialContext, spawnPtyDriver } from '../src/drivers/pty.js';
import { loadVerifiedRecipe, verifyAllRecipes, type EmbeddedRecipesPayload } from '../src/recipes.js';
import { routeStdinToHandles, runWorker } from '../src/run.js';
import { buildMacosSeatbeltProfile } from '../src/sandbox.js';
import { validateCallerVerifyCmd } from '../src/worktree.js';

const RECIPES_DIR = resolve(process.cwd(), '..', 'recipes');

test('v1.1.0 Recipes: official recipes use fixed non-hanging args, llama3.2 default, and embedded SEA fallback works outside repo', () => {
  const aider = loadVerifiedRecipe('aider', RECIPES_DIR);
  assert.deepEqual(aider.agents[0]?.args, ['--yes-always', '--no-auto-commits', '--message', '{{prompt}}']);

  const goose = loadVerifiedRecipe('goose', RECIPES_DIR);
  assert.deepEqual(goose.agents[0]?.args, ['run', '--no-session', '--text', '{{prompt}}']);

  const gemini = loadVerifiedRecipe('gemini-cli', RECIPES_DIR);
  assert.deepEqual(gemini.agents[0]?.args, ['-p', '{{prompt}}']);

  const codex = loadVerifiedRecipe('codex', RECIPES_DIR);
  assert.deepEqual(codex.agents[0]?.args, ['exec', '--full-auto', '--skip-git-repo-check', '-']);

  const claude = loadVerifiedRecipe('claude-code', RECIPES_DIR);
  assert.deepEqual(claude.agents[0]?.args, ['-p', '--permission-mode', 'acceptEdits']);

  const ollama = loadVerifiedRecipe('ollama', RECIPES_DIR);
  assert.equal((ollama.agents[0]?.http as { model?: string })?.model, 'llama3.2');

  // Test standalone embedded recipes fallback from an isolated /tmp directory with no recipes/ on disk
  const outsideDir = mkdtempSync(join(tmpdir(), 'anyagent-embedded-recipes-'));
  const prevCwd = process.cwd();
  const prevEnv = process.env.ANYAGENT_RECIPES_DIR;
  const g = globalThis as { __ANYAGENT_EMBEDDED_RECIPES__?: EmbeddedRecipesPayload };
  const prevGlobal = g.__ANYAGENT_EMBEDDED_RECIPES__;

  try {
    const manifestRaw = readFileSync(join(RECIPES_DIR, 'manifest.json'), 'utf-8');
    const parsedManifest = JSON.parse(manifestRaw) as { recipes: Record<string, { file: string }> };
    const files: Record<string, string> = {};
    for (const entry of Object.values(parsedManifest.recipes)) {
      files[entry.file] = readFileSync(join(RECIPES_DIR, entry.file), 'utf-8');
    }
    g.__ANYAGENT_EMBEDDED_RECIPES__ = { manifestRaw, files };
    delete process.env.ANYAGENT_RECIPES_DIR;
    process.chdir(outsideDir);

    const verified = verifyAllRecipes();
    assert.equal(verified.ok, true, `Embedded recipes verify failed: ${verified.errors.join('; ')}`);
    assert.equal(verified.checked.length, 10);
  } finally {
    process.chdir(prevCwd);
    if (prevEnv === undefined) delete process.env.ANYAGENT_RECIPES_DIR;
    else process.env.ANYAGENT_RECIPES_DIR = prevEnv;
    if (prevGlobal === undefined) delete g.__ANYAGENT_EMBEDDED_RECIPES__;
    else g.__ANYAGENT_EMBEDDED_RECIPES__ = prevGlobal;
    rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('v1.1.0 Exec {{prompt}} substitution: passes prompt safely via shell:false argv without shell injection or duplicate stdin', async () => {
  const script = [
    'const fs = require("fs");',
    'const stdinData = fs.readFileSync(0, "utf8");',
    'console.log(JSON.stringify({ argPrompt: process.argv[1], stdinLen: stdinData.length }));',
  ].join(' ');

  // Include shell metacharacters & JS String.replace `$&` hazards to prove zero injection / corruption
  const trickyPrompt = 'Fix $(touch /tmp/pwned) `whoami` $& $$ "quoted"';

  let rawResult = '';
  let exitCode = -1;
  await new Promise<void>((resolvePromise, reject) => {
    spawnExecDriver(
      {
        agent: {
          name: 'prompt-arg-agent',
          driver: 'exec',
          binary: process.execPath,
          args: ['-e', script, '{{prompt}}'],
          description: 'tests {{prompt}} argv substitution',
          capabilities: ['coding'],
          concurrency: 1,
          sandbox: 'none',
          parser: 'plain',
        },
        taskId: 'task_prompt_arg',
        context: trickyPrompt,
      },
      {
        onSpawned() {},
        onChunk() {},
        onStatus() {},
        onProgress() {},
        onResult(r) { rawResult = r; },
        onError(e) { reject(new Error(e)); },
        onExit(c) { exitCode = c; resolvePromise(); },
      },
    );
  });

  assert.equal(exitCode, 0);
  const parsed = JSON.parse(rawResult) as { argPrompt: string; stdinLen: number };
  assert.equal(parsed.argPrompt, trickyPrompt, '{{prompt}} must receive literal prompt text intact');
  assert.equal(parsed.stdinLen, 0, 'stdin must be closed immediately with 0 bytes when {{prompt}} is used');
});

test('v1.1.0 Worktree basePatch + verifyCmd allowlist + uncapped (>64 KiB) worktreeDiff payload', async () => {
  if (process.platform === 'win32') return;

  // 1. Caller verifyCmd allowlist validation
  assert.deepEqual(validateCallerVerifyCmd(['node', 'test.mjs']), ['node', 'test.mjs']);
  assert.deepEqual(validateCallerVerifyCmd(['pytest', '-q']), ['pytest', '-q']);
  assert.throws(() => validateCallerVerifyCmd(['sh', '-c', 'echo pwned']), /not in the safe test-runner allowlist/);
  assert.throws(() => validateCallerVerifyCmd(['./node', 'test.mjs']), /bare allowlisted test-runner name/);
  assert.throws(() => validateCallerVerifyCmd(['/tmp/evil/pytest']), /bare allowlisted test-runner name/);

  // 2. Dirty-tree basePatch sync + large (> 75 KiB) uncapped worktreeDiff
  const repoDir = mkdtempSync(join(tmpdir(), 'anyagent-basepatch-'));
  try {
    const git = (args: string[]) => {
      const r = spawnSync('git', args, { cwd: repoDir, encoding: 'utf-8' });
      assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
      return r.stdout;
    };
    git(['init']);
    git(['config', 'user.email', 'test@anyagent.local']);
    git(['config', 'user.name', 'AnyAgent Test']);
    writeFileSync(join(repoDir, 'app.mjs'), 'export const baseVal = 1;\nexport const agentVal = 0;\n');
    writeFileSync(
      join(repoDir, 'verify.mjs'),
      `import assert from 'node:assert/strict'; import { baseVal, agentVal } from './app.mjs'; assert.equal(baseVal, 10); assert.equal(agentVal, 32); console.log('DIRTY_SYNC_OK');\n`,
    );
    git(['add', '.']);
    git(['commit', '-m', 'initial commit']);

    // Simulate caller's uncommitted dirty edit (baseVal: 1 -> 10), compute unified diff, then revert repoDir to clean HEAD
    writeFileSync(join(repoDir, 'app.mjs'), 'export const baseVal = 10;\nexport const agentVal = 0;\n');
    const callerDirtyPatch = git(['diff', 'HEAD']);
    git(['checkout', '--', 'app.mjs']);
    assert.match(readFileSync(join(repoDir, 'app.mjs'), 'utf-8'), /baseVal = 1;/);

    // Agent runs in isolated worktree WITH callerDirtyPatch pre-applied, updates agentVal: 0 -> 32,
    // AND writes a 75 KiB generated file so total diff exceeds 64 KiB MAX_CAPTURED_BYTES!
    const agentScript = [
      'const fs = require("fs");',
      'const cur = fs.readFileSync("app.mjs", "utf8");',
      'if (!cur.includes("baseVal = 10")) process.exit(2);',
      'fs.writeFileSync("app.mjs", cur.replace("agentVal = 0", "agentVal = 32"));',
      'const bigLines = Array.from({ length: 1600 }, (_, i) => `export const line_${i} = "${"A".repeat(36)}";`).join("\\n") + "\\n";',
      'fs.writeFileSync("generated_big.mjs", bigLines);',
      'console.log("AGENT_PATCHED_ON_TOP_OF_DIRTY_BASE");',
    ].join(' ');

    let resultText = '';
    let resultExtra: { worktreeDiff?: string; verifyPassed?: boolean } | undefined;
    let exitCode = -1;

    await new Promise<void>((resolvePromise, reject) => {
      spawnExecDriver(
        {
          agent: {
            name: 'cross-machine-coder',
            driver: 'exec',
            binary: process.execPath,
            args: ['-e', agentScript],
            description: 'applies delta on top of basePatch',
            capabilities: ['coding'],
            concurrency: 1,
            sandbox: 'none',
            cwd: repoDir,
            allowedCwds: [repoDir],
          },
          taskId: 'task_dirty_sync',
          worktree: true,
          basePatch: callerDirtyPatch,
          verifyCmd: [process.execPath, 'verify.mjs'],
        },
        {
          onSpawned() {},
          onChunk() {},
          onStatus() {},
          onProgress() {},
          onResult(txt, extra) {
            resultText = txt;
            resultExtra = extra;
          },
          onError(msg) { reject(new Error(msg)); },
          onExit(code) { exitCode = code; resolvePromise(); },
        },
      );
    });

    assert.equal(exitCode, 0);
    assert.equal(resultExtra?.verifyPassed, true);
    assert.ok(resultExtra?.worktreeDiff, 'result payload must include structured worktreeDiff');
    // Text summary is capped at 64 KiB, whereas structured worktreeDiff is UNCAPPED (> 70 KiB)!
    assert.ok(Buffer.byteLength(resultText, 'utf-8') <= MAX_CAPTURED_BYTES + 256);
    assert.ok(
      Buffer.byteLength(resultExtra!.worktreeDiff!, 'utf-8') > 70 * 1024,
      `worktreeDiff must not be truncated at 64 KiB (got ${Buffer.byteLength(resultExtra!.worktreeDiff!, 'utf-8')} bytes)`,
    );
    assert.ok(!resultExtra!.worktreeDiff!.includes('...[truncated'), 'worktreeDiff must never contain capHeadTail truncation markers');

    // Prove the uncapped worktreeDiff applies cleanly via `git apply` onto the clean repo!
    const patchTmp = join(tmpdir(), `verify-apply-${Date.now()}.patch`);
    writeFileSync(patchTmp, resultExtra!.worktreeDiff! + '\n');
    try {
      const checkApply = spawnSync('git', ['apply', '--check', patchTmp], { cwd: repoDir, encoding: 'utf-8' });
      assert.equal(checkApply.status, 0, `git apply --check failed on uncapped worktreeDiff: ${checkApply.stderr}`);
    } finally {
      rmSync(patchTmp, { force: true });
    }
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }
});

test('v1.1.0 Task-Scoped PTY stdin & clean initial prompt: never broadcasts to sibling PTY tasks and strips bare [Current task]', async () => {
  // 1. Bare `[Current task]\n` stripping vs multi-turn context preservation
  assert.equal(normalizePtyInitialContext('[Current task]\nhello world'), 'hello world');
  assert.equal(
    normalizePtyInitialContext('[Recent tasks]\n- prior -> complete: done\n\n[Current task]\nfollow up'),
    '[Recent tasks]\n- prior -> complete: done\n\n[Current task]\nfollow up',
  );

  // 2. Unit check on routeStdinToHandles with executionId-keyed multi-slot handles
  const inboxA: string[] = [];
  const inboxB: string[] = [];
  const handles = new Map([
    ['exec_a', { executionId: 'exec_a', taskId: 'task_a', kill() {}, write: (d: string) => inboxA.push(d) }],
    ['exec_b', { executionId: 'exec_b', taskId: 'task_b', kill() {}, write: (d: string) => inboxB.push(d) }],
  ]);

  assert.equal(routeStdinToHandles(handles, 'only-for-b\n', 'task_b'), 1);
  assert.deepEqual(inboxA, [], 'task_a must NOT receive stdin scoped to task_b');
  assert.deepEqual(inboxB, ['only-for-b\n']);

  assert.equal(routeStdinToHandles(handles, '\x03', 'task_nonexistent'), 0);
  assert.deepEqual(inboxA, [], 'Ctrl+C for exited task must never broadcast to running tasks');

  // 3. Live PTY `read` check confirming `[Current task]\n` does not get consumed as first line
  if (process.platform !== 'win32') {
    let ptyCaptured = '';
    await new Promise<void>((resolvePromise) => {
      spawnPtyDriver(
        {
          agent: {
            name: 'read-prompt',
            driver: 'pty',
            binary: '/bin/sh',
            args: ['-c', 'IFS= read -r line; echo "GOT:$line"'],
            description: '',
            capabilities: [],
            concurrency: 1,
            sandbox: 'none',
          },
          taskId: 'task_pty_clean',
          context: '[Current task]\nactual_user_answer',
          interactive: true,
        },
        {
          onSpawned() {},
          onChunk(_s, txt) { ptyCaptured += txt; },
          onStatus() {},
          onProgress() {},
          onResult() {},
          onError() {},
          onExit() { resolvePromise(); },
        },
      );
    });
    assert.match(ptyCaptured, /GOT:actual_user_answer/);
    assert.ok(!ptyCaptured.includes('GOT:[Current task]'));
  }

  // 4. End-to-end WebSocket `stdin` RPC scoping with 2 concurrent tasks on runWorker
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise<void>(r => wss.once('listening', () => r()));
  const { port } = wss.address() as AddressInfo;

  const { privateKey } = generateKeyPairSync('ed25519');
  const prevNodeId = process.env.NODE_ID;
  const prevPriv = process.env.PRIVATE_KEY_HEX;
  process.env.NODE_ID = 'node_scopedstdin';
  process.env.PRIVATE_KEY_HEX = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('hex');

  const dir = mkdtempSync(join(tmpdir(), 'anyagent-scoped-stdin-'));
  const yamlPath = join(dir, 'anyagent.yaml');
  const readerScript = 'process.stdin.setEncoding("utf8"); process.stdin.on("data", d => { if (d.includes("PING_B")) { console.log("PONG_FROM_STDIN"); process.exit(0); } });';
  writeFileSync(yamlPath, `
worker:
  name: dual-pty
  maxConcurrency: 4
agents:
  - name: pty-waiter
    driver: pty
    binary: ${JSON.stringify(process.execPath)}
    args: ["-e", ${JSON.stringify(readerScript)}]
    concurrency: 2
    sandbox: none
`);

  const spawnedTasks = new Set<string>();
  const exitedTasks: string[] = [];
  let ttyLog = '';

  const finishedB = new Promise<void>((resolvePromise, reject) => {
    const timer = setTimeout(() => reject(new Error('scoped stdin WS E2E timed out')), 8000);
    wss.on('connection', (ws) => {
      ws.on('message', (data, isBinary) => {
        if (isBinary) {
          ttyLog += (Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer)).toString('utf-8');
          return;
        }
        const msg = JSON.parse(data.toString());
        if (msg.method === 'auth') {
          ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'auth_challenge', params: { challenge: 'deadbeef' } }));
        } else if (msg.method === 'auth_response') {
          ws.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { success: true } }));
        } else if (msg.method === 'declare') {
          ws.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { accepted: ['pty-waiter'] } }));
          for (const id of ['A', 'B']) {
            ws.send(JSON.stringify({
              jsonrpc: '2.0',
              method: 'spawn',
              params: {
                agentName: 'pty-waiter',
                binary: process.execPath,
                args: ['-e', readerScript],
                taskId: `task_${id}`,
                executionId: `exec_${id}`,
                interactive: true,
              },
            }));
          }
        } else if (msg.method === 'spawn_result' && msg.params?.success) {
          spawnedTasks.add(String(msg.params.taskId));
          if (spawnedTasks.size === 2) {
            // Send PING_B scoped strictly to task_B! task_A must remain running (not exit).
            ws.send(JSON.stringify({
              jsonrpc: '2.0',
              method: 'stdin',
              params: { taskId: 'task_B', data: 'PING_B\n' },
            }));
          }
        } else if (msg.method === 'exit') {
          exitedTasks.push(String(msg.params?.taskId));
          if (msg.params?.taskId === 'task_B') {
            clearTimeout(timer);
            setTimeout(resolvePromise, 150);
          }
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
    await finishedB;
    assert.deepEqual(exitedTasks, ['task_B'], 'Only task_B should receive PING_B and exit; task_A must stay untouched');
    assert.match(ttyLog, /PONG_FROM_STDIN/);
  } finally {
    controller.abort();
    await workerPromise.catch(() => {});
    for (const c of wss.clients) c.terminate();
    await new Promise<void>(r => wss.close(() => r()));
    rmSync(dir, { recursive: true, force: true });
    if (prevNodeId === undefined) delete process.env.NODE_ID; else process.env.NODE_ID = prevNodeId;
    if (prevPriv === undefined) delete process.env.PRIVATE_KEY_HEX; else process.env.PRIVATE_KEY_HEX = prevPriv;
  }
});

test('v1.1.0 Strict YAML unknown/snake_case key warnings + macOS Seatbelt $HOME trap defense + unified runDoctor on YAML dir', async () => {
  // 1. Unknown / snake_case / typo YAML keys emit loud warnings with "did you mean ...?"
  const parsed = parseWorkerYaml(`
worker:
  name: devbox
  max_concurrency: 8
agents:
  - name: codex
    driver: exec
    binary: codex
    args: ["exec", "-"]
    allowed_cwds: ["/tmp"]
    timeout_ms: 5000
    verify_command: ["npm", "test"]
    resource_lock: gpu0
    capabilites: ["coding"]
`);
  const warnings = parsed.warnings ?? [];
  assert.equal(warnings.length, 6);
  assert.ok(warnings.some(w => w.includes('"max_concurrency"') && w.includes('did you mean "maxConcurrency"?')));
  assert.ok(warnings.some(w => w.includes('"allowed_cwds"') && w.includes('did you mean "allowedCwds"?')));
  assert.ok(warnings.some(w => w.includes('"timeout_ms"') && w.includes('did you mean "timeoutMs"?')));
  assert.ok(warnings.some(w => w.includes('"verify_command"') && w.includes('did you mean "verifyCommand"?')));
  assert.ok(warnings.some(w => w.includes('"resource_lock"') && w.includes('did you mean "resourceLock"?')));
  assert.ok(warnings.some(w => w.includes('"capabilites"') && w.includes('did you mean "capabilities"?')));

  // 2. macOS Seatbelt $HOME trap defense
  const fakeHome = '/Users/testoperator';
  const profileAtHome = buildMacosSeatbeltProfile({
    level: 'standard',
    cwd: fakeHome,
    allowedCwds: [fakeHome, '/Users/testoperator/myproj'],
    homeDir: fakeHome,
  });
  assert.ok(
    !profileAtHome.includes(`(allow file-write* (subpath "${fakeHome}"))`),
    'Seatbelt must NEVER grant file-write* on entire $HOME even when cwd === $HOME or allowedCwds contains $HOME',
  );
  assert.ok(profileAtHome.includes(`(allow file-write* (subpath "/Users/testoperator/myproj"))`));
  assert.ok(profileAtHome.includes(`(allow file-write* (subpath "${fakeHome}/.claude"))`));
  assert.ok(profileAtHome.includes(`(allow file-write* (subpath "${fakeHome}/.codex"))`));
  assert.ok(profileAtHome.includes(`(allow file-write* (subpath "${fakeHome}/.gemini"))`));
  assert.ok(profileAtHome.includes(`(allow file-write* (subpath "${fakeHome}/.config/goose"))`));
  assert.ok(!profileAtHome.includes('LaunchAgents'));
  assert.ok(!profileAtHome.includes('.zshrc'));

  // 3. Unified runDoctor on a directory containing anyagent.yaml (without WORKER_AGENTS!)
  const docDir = mkdtempSync(join(tmpdir(), 'anyagent-doctor-dir-'));
  try {
    writeFileSync(
      join(docDir, 'anyagent.yaml'),
      `
worker:
  name: doc-test
  maxConcurrency: 2
agents:
  - name: node-ok
    driver: exec
    binary: ${JSON.stringify(process.execPath)}
    args: ["-v"]
  - name: missing-cli
    driver: exec
    binary: definitely-not-installed-binary-xyz
    args: []
`,
    );
    writeFileSync(join(docDir, '.env'), 'HUB_URL=ws://127.0.0.1:8080\nPAIR_CODE=ABCDEF123456\nWS_SECRET=sec\n');

    // Directory target, YAML file target, and .env file target must all succeed without EISDIR or WORKER_AGENTS error
    assert.equal(await runDoctor({ targetPath: docDir, skipHttpProbe: true }), 0);
    assert.equal(await runDoctor({ targetPath: join(docDir, 'anyagent.yaml'), skipHttpProbe: true }), 0);
    assert.equal(await runDoctor({ targetPath: join(docDir, '.env'), skipHttpProbe: true }), 0);
  } finally {
    rmSync(docDir, { recursive: true, force: true });
  }
});
