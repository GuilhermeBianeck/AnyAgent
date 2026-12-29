/**
 * AnyAgent v1.1.0 Waves 2 & 3 CLI Tests:
 *   - `anyagent ctl` socket discovery order + `--socket` / `--sock` anywhere in argv
 *   - `anyagent ctl apply <taskId> [--cwd <dir>] [--check]` over `admin.sock`
 *   - `anyagent doctor <dir>` & `anyagent worker --doctor <dir>` on YAML directory
 *   - `quickstart` `~/.anyagent` defaults, `cwd` + `allowedCwds`, Privacy-Shield-safe descriptions,
 *     `mergeQuickstartYaml` re-run merge, and `wire-mcp` `/mcp` URL normalization + `--create`
 *   - `packaging/sea/install.sh` compressed `.tar.gz` + `--with-lite` + raw binary fallback
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import http from 'node:http';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  extractWorktreeDiff,
  parseGlobalFlags,
  resolveDefaultSocketPath,
  runCtl,
} from '../src/commands/ctl.js';
import { runDoctor } from '../src/commands/doctor.js';
import { runWorkerCommand } from '../src/commands/worker.js';
import {
  discoverLocalAgents,
  mergeQuickstartYaml,
  parseQuickstartArgs,
  renderQuickstartYaml,
} from '../src/commands/quickstart.js';
import { normalizeMcpUrl, runWireMcp } from '../src/commands/wire-mcp.js';

test('v1.1.0 ctl socket discovery: probes documented order and accepts --socket / --sock anywhere in argv', () => {
  const root = mkdtempSync(join(tmpdir(), 'anyagent-ctl-probe-'));
  const fakeCwd = join(root, 'workspace');
  const fakeHome = join(root, 'home');
  mkdirSync(fakeCwd, { recursive: true });
  mkdirSync(fakeHome, { recursive: true });

  const touchSock = (p: string) => {
    mkdirSync(resolve(p, '..'), { recursive: true });
    writeFileSync(p, '');
  };

  try {
    // Fallback when nothing exists points to ~/.anyagent/hub/run/admin.sock
    assert.equal(
      resolveDefaultSocketPath({ cwd: fakeCwd, homeDir: fakeHome, env: {} }),
      join(fakeHome, '.anyagent', 'hub', 'run', 'admin.sock'),
    );

    // 5. ./hub/run/admin.sock
    const s5 = join(fakeCwd, 'hub', 'run', 'admin.sock');
    touchSock(s5);
    assert.equal(resolveDefaultSocketPath({ cwd: fakeCwd, homeDir: fakeHome, env: {} }), s5);

    // 4. ~/.anyagent/hub/run/admin.sock beats ./hub/run/admin.sock
    const s4 = join(fakeHome, '.anyagent', 'hub', 'run', 'admin.sock');
    touchSock(s4);
    assert.equal(resolveDefaultSocketPath({ cwd: fakeCwd, homeDir: fakeHome, env: {} }), s4);

    // 3. ./anyagent-hub/run/admin.sock beats ~/.anyagent/hub/run/admin.sock
    const s3 = join(fakeCwd, 'anyagent-hub', 'run', 'admin.sock');
    touchSock(s3);
    assert.equal(resolveDefaultSocketPath({ cwd: fakeCwd, homeDir: fakeHome, env: {} }), s3);

    // 2. ./run/admin.sock beats ./anyagent-hub/run/admin.sock
    const s2 = join(fakeCwd, 'run', 'admin.sock');
    touchSock(s2);
    assert.equal(resolveDefaultSocketPath({ cwd: fakeCwd, homeDir: fakeHome, env: {} }), s2);

    // 1. $ANYAGENT_HUB_DIR/run/admin.sock beats ./run/admin.sock
    const customHub = join(root, 'custom-hub');
    const s1 = join(customHub, 'run', 'admin.sock');
    touchSock(s1);
    assert.equal(
      resolveDefaultSocketPath({ cwd: fakeCwd, homeDir: fakeHome, env: { ANYAGENT_HUB_DIR: customHub } }),
      s1,
    );

    // 0. ANYAGENT_ADMIN_SOCK wins unconditionally
    const s0 = join(root, 'override.sock');
    assert.equal(
      resolveDefaultSocketPath({
        cwd: fakeCwd,
        homeDir: fakeHome,
        env: { ANYAGENT_ADMIN_SOCK: s0, ANYAGENT_HUB_DIR: customHub },
      }),
      s0,
    );

    // --socket and --sock work BOTH before and after subcommand!
    const before = parseGlobalFlags(['--sock', s0, 'status'], { cwd: fakeCwd, homeDir: fakeHome, env: {} });
    assert.equal(before.opts.socketPath, s0);
    assert.deepEqual(before.rest, ['status']);

    const after = parseGlobalFlags(['status', '--socket', s0, '--json'], { cwd: fakeCwd, homeDir: fakeHome, env: {} });
    assert.equal(after.opts.socketPath, s0);
    assert.equal(after.opts.json, true);
    assert.deepEqual(after.rest, ['status']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('v1.1.0 `anyagent ctl apply <taskId> [--cwd <dir>] [--check]` fetches diff over admin.sock and runs git apply', async () => {
  if (process.platform === 'win32') return;
  const dir = mkdtempSync(join(tmpdir(), 'anyagent-ctl-apply-'));
  const repoDir = join(dir, 'repo');
  const sockPath = join(dir, 'admin.sock');
  mkdirSync(repoDir, { recursive: true });

  const git = (args: string[]) => {
    const r = spawnSync('git', args, { cwd: repoDir, encoding: 'utf-8' });
    assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
    return r.stdout;
  };
  git(['init']);
  git(['config', 'user.email', 'test@anyagent.local']);
  git(['config', 'user.name', 'AnyAgent Test']);
  writeFileSync(join(repoDir, 'hello.txt'), 'before\n');
  git(['add', '.']);
  git(['commit', '-m', 'init']);

  writeFileSync(join(repoDir, 'hello.txt'), 'after_patch\n');
  const realDiff = git(['diff', 'HEAD']);
  git(['checkout', '--', 'hello.txt']);

  assert.equal(
    extractWorktreeDiff(`Done!\n\n[WORKTREE DIFF (1 file(s))]\n${realDiff}`)?.trim(),
    realDiff.trim(),
  );

  const server = http.createServer((req, res) => {
    if (req.url === '/v1/tasks/task_diff_endpoint/diff') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ worktreeDiff: realDiff }));
      return;
    }
    if (req.url === '/v1/tasks/task_summary_fallback/diff') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
      return;
    }
    if (req.url === '/v1/tasks/task_summary_fallback') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        task: {
          task_id: 'task_summary_fallback',
          result_summary: `[WORKTREE VERIFY: PASS] \`npm test\`\n\n[WORKTREE DIFF (1 file(s))]\n${realDiff}`,
        },
      }));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end('{}');
  });

  await new Promise<void>(r => server.listen(sockPath, () => r()));
  try {
    // 1. --check dry-run validates without mutating working tree
    const checkRc = await runCtl(['apply', 'task_diff_endpoint', '--cwd', repoDir, '--check', '--sock', sockPath]);
    assert.equal(checkRc, 0);
    assert.equal(readFileSync(join(repoDir, 'hello.txt'), 'utf-8'), 'before\n');

    // 2. Fallback to /v1/tasks/<id> [WORKTREE DIFF] extraction + live apply
    const applyRc = await runCtl(['apply', 'task_summary_fallback', '--cwd', repoDir, '--socket', sockPath]);
    assert.equal(applyRc, 0);
    assert.equal(readFileSync(join(repoDir, 'hello.txt'), 'utf-8'), 'after_patch\n');
  } finally {
    await new Promise<void>(r => server.close(() => r()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v1.1.0 CLI doctor & worker --doctor succeed on YAML directory without EISDIR or WORKER_AGENTS errors', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'anyagent-cli-doc-'));
  try {
    writeFileSync(
      join(dir, 'anyagent.yaml'),
      `
worker:
  name: cli-doc-worker
  maxConcurrency: 2
agents:
  - name: local-node
    driver: exec
    binary: ${JSON.stringify(process.execPath)}
    args: ["-v"]
`,
    );
    assert.equal(await runDoctor([dir]), 0);
    assert.equal(await runWorkerCommand(['--doctor', dir]), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v1.1.0 quickstart & wire-mcp: ~/.anyagent state dir, cwd+allowedCwds, Privacy-Shield descriptions, re-run merge, and /mcp URL', async () => {
  assert.equal(normalizeMcpUrl('http://127.0.0.1:3000'), 'http://127.0.0.1:3000/mcp');
  assert.equal(normalizeMcpUrl('http://127.0.0.1:3000/'), 'http://127.0.0.1:3000/mcp');
  assert.equal(normalizeMcpUrl('http://127.0.0.1:3000/mcp'), 'http://127.0.0.1:3000/mcp');

  const parsedArgs = parseQuickstartArgs([], '/Users/alice', {});
  assert.equal(parsedArgs.hubDir, '/Users/alice/.anyagent/hub');
  assert.equal(parsedArgs.workerDir, '/Users/alice/.anyagent/worker');

  const discovered1 = await discoverLocalAgents({
    installedBinariesOverride: ['claude', 'aider', 'goose'],
    ollamaModelsOverride: [],
    launchCwd: '/Users/alice/proj',
    homeDir: '/Users/alice',
    env: {},
  });
  assert.equal(discovered1.length, 3);
  for (const agent of discovered1) {
    assert.equal(agent.cwd, '/Users/alice/proj');
    assert.deepEqual(agent.allowedCwds, ['/Users/alice/proj', '/Users/alice']);
    assert.ok(!agent.description.toLowerCase().includes('localhost'), `description must not mislead Privacy Shield: ${agent.description}`);
    assert.ok(!agent.description.toLowerCase().includes('local'), `cloud CLI description must not contain "local": ${agent.description}`);
  }
  assert.deepEqual(discovered1.find(a => a.name === 'claude')?.args, ['-p', '--permission-mode', 'acceptEdits']);
  assert.deepEqual(discovered1.find(a => a.name === 'aider')?.args, ['--yes-always', '--no-auto-commits', '--message', '{{prompt}}']);
  assert.deepEqual(discovered1.find(a => a.name === 'goose')?.args, ['run', '--no-session', '--text', '{{prompt}}']);

  // Re-run merge adds newly installed codex + ollama without losing existing claude entry
  const initialYaml = renderQuickstartYaml([discovered1[0]!]);
  const discovered2 = await discoverLocalAgents({
    installedBinariesOverride: ['claude', 'codex'],
    ollamaModelsOverride: ['llama3.2'],
    launchCwd: '/Users/alice/proj2',
    homeDir: '/Users/alice',
    env: {},
  });
  const merged = mergeQuickstartYaml(initialYaml, discovered2);
  assert.deepEqual(merged.addedNames, ['codex', 'ollama']);
  assert.deepEqual(merged.allNames, ['claude', 'codex', 'ollama']);
  assert.match(merged.yamlText, /proj2/);

  // wire-mcp --create creates ~/.claude.json when absent
  const tmpHome = mkdtempSync(join(tmpdir(), 'anyagent-wire-create-'));
  const prevHome = process.env.HOME;
  process.env.HOME = tmpHome;
  try {
    const rc = await runWireMcp(['--url', 'http://127.0.0.1:3000', '--token', 'tok123', '--create']);
    assert.equal(rc, 0);
    const createdPath = join(tmpHome, '.claude.json');
    assert.equal(existsSync(createdPath), true);
    const json = JSON.parse(readFileSync(createdPath, 'utf-8'));
    assert.equal(json.mcpServers.anyagent.url, 'http://127.0.0.1:3000/mcp');
  } finally {
    process.env.HOME = prevHome;
    rmSync(tmpHome, { recursive: true, force: true });
  }
});

test('v1.1.0 packaging/sea/install.sh extracts .tar.gz + installs --with-lite and falls back to raw binary', () => {
  if (process.platform === 'win32') return;
  const osName = process.platform === 'darwin' ? 'darwin' : process.platform === 'linux' ? 'linux' : '';
  const archName = process.arch === 'arm64' ? 'arm64' : process.arch === 'x64' ? 'x64' : '';
  if (!osName || !archName) return;

  const triple = `${osName}-${archName}`;
  const installScript = resolve(process.cwd(), '..', 'packaging', 'sea', 'install.sh');
  const root = mkdtempSync(join(tmpdir(), 'anyagent-installer-test-'));

  const sha256File = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');

  try {
    // Case A: Compressed .tar.gz release + --with-lite
    const relA = join(root, 'release-tar');
    const stageA = join(root, 'stage-a');
    const binDirA = join(root, 'bin-a');
    mkdirSync(relA, { recursive: true });
    mkdirSync(stageA, { recursive: true });

    writeFileSync(join(stageA, `anyagent-${triple}`), '#!/bin/sh\necho "anyagent 1.1.0-tar"\n', { mode: 0o755 });
    writeFileSync(join(stageA, `anyagent-worker-lite-${triple}`), '#!/bin/sh\necho "worker-lite 1.1.0"\n', { mode: 0o755 });

    const mainTar = join(relA, `anyagent-${triple}.tar.gz`);
    const liteTar = join(relA, `anyagent-worker-lite-${triple}.tar.gz`);
    assert.equal(spawnSync('tar', ['-czf', mainTar, '-C', stageA, `anyagent-${triple}`]).status, 0);
    assert.equal(spawnSync('tar', ['-czf', liteTar, '-C', stageA, `anyagent-worker-lite-${triple}`]).status, 0);
    writeFileSync(`${mainTar}.sha256`, `${sha256File(mainTar)}  anyagent-${triple}.tar.gz\n`);
    writeFileSync(`${liteTar}.sha256`, `${sha256File(liteTar)}  anyagent-worker-lite-${triple}.tar.gz\n`);

    const runA = spawnSync('bash', [installScript, '--with-lite'], {
      encoding: 'utf-8',
      env: {
        ...process.env,
        ANYAGENT_BIN_DIR: binDirA,
        ANYAGENT_RELEASE_BASE_URL: `file://${relA}`,
        ANYAGENT_VERSION: 'v1.1.0',
      },
    });
    assert.equal(runA.status, 0, `install.sh (.tar.gz + --with-lite) failed:\n${runA.stdout}\n${runA.stderr}`);
    assert.equal(existsSync(join(binDirA, 'anyagent')), true);
    assert.equal(existsSync(join(binDirA, 'anyagent-worker-lite')), true);
    assert.match(spawnSync(join(binDirA, 'anyagent'), ['--version'], { encoding: 'utf-8' }).stdout, /1\.1\.0-tar/);

    // Case B: v1.0.1 fallback when .tar.gz does not exist (raw binary)
    const relB = join(root, 'release-raw');
    const binDirB = join(root, 'bin-b');
    mkdirSync(relB, { recursive: true });
    const rawBin = join(relB, `anyagent-${triple}`);
    writeFileSync(rawBin, '#!/bin/sh\necho "anyagent 1.0.1-raw"\n', { mode: 0o755 });
    chmodSync(rawBin, 0o755);
    writeFileSync(`${rawBin}.sha256`, `${sha256File(rawBin)}  anyagent-${triple}\n`);

    const runB = spawnSync('bash', [installScript], {
      encoding: 'utf-8',
      env: {
        ...process.env,
        ANYAGENT_BIN_DIR: binDirB,
        ANYAGENT_RELEASE_BASE_URL: `file://${relB}`,
        ANYAGENT_VERSION: 'v1.0.1',
      },
    });
    assert.equal(runB.status, 0, `install.sh (raw fallback) failed:\n${runB.stdout}\n${runB.stderr}`);
    assert.match(spawnSync(join(binDirB, 'anyagent'), ['--version'], { encoding: 'utf-8' }).stdout, /1\.0\.1-raw/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
