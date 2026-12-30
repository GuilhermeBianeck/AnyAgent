/**
 * AnyAgent Wave 7.1 CLI Tests:
 *   - `anyagent ctl apply <taskId> --branch [NAME]` validates branch name, pre-checks patch
 *     before creating branch (no half-baked branch on conflict), and applies cleanly including
 *     newly created nested untracked files.
 *   - `anyagent ctl council --sync --verify "<cmd>"` captures local dirty patch (tracked + untracked)
 *     and posts `worktree: true`, `basePatch`, and `verifyCmd` to `/v1/council`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import http from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runCtl } from '../src/commands/ctl.js';

function initRepo(dir: string): (args: string[]) => string {
  const git = (args: string[]) => {
    const r = spawnSync('git', args, { cwd: dir, encoding: 'utf-8' });
    assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
    return r.stdout;
  };
  git(['init']);
  git(['config', 'user.email', 'test@anyagent.local']);
  git(['config', 'user.name', 'AnyAgent Test']);
  writeFileSync(join(dir, 'app.txt'), 'hello\n');
  git(['add', '.']);
  git(['commit', '-m', 'init']);
  return git;
}

test('Wave 7.1: ctl apply --branch pre-checks before branching, rejects bad/existing branches, and applies new untracked files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'anyagent-ctl-branch-'));
  const repoDir = join(root, 'repo');
  mkdirSync(repoDir, { recursive: true });
  const git = initRepo(repoDir);
  const sockPath = join(root, 'admin.sock');

  const goodPatch = [
    'diff --git a/app.txt b/app.txt',
    'index ce01362..2c9c78f 100644',
    '--- a/app.txt',
    '+++ b/app.txt',
    '@@ -1 +1 @@',
    '-hello',
    '+hello from remote',
    'diff --git a/nested/newfile.txt b/nested/newfile.txt',
    'new file mode 100644',
    'index 0000000..e69de29',
    '--- /dev/null',
    '+++ b/nested/newfile.txt',
    '@@ -0,0 +1 @@',
    '+brand new file',
    '',
  ].join('\n');

  const conflictPatch = [
    'diff --git a/app.txt b/app.txt',
    '--- a/app.txt',
    '+++ b/app.txt',
    '@@ -1 +1 @@',
    '-DOES_NOT_MATCH',
    '+broken',
    '',
  ].join('\n');

  const server = http.createServer((req, res) => {
    if (req.url === '/v1/tasks/task_good/diff') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ diff: goodPatch }));
      return;
    }
    if (req.url === '/v1/tasks/task_conflict/diff') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ diff: conflictPatch }));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  });
  await new Promise<void>(r => server.listen(sockPath, () => r()));

  try {
    const startBranch = git(['rev-parse', '--abbrev-ref', 'HEAD']).trim();

    // 1. Conflicting patch MUST fail WITHOUT creating the requested branch
    const badCode = await runCtl(['--sock', sockPath, '--json', 'apply', 'task_conflict', '--cwd', repoDir, '--branch', 'should-not-exist']);
    assert.equal(badCode, 1);
    assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD']).trim(), startBranch);
    const branchListAfterFail = git(['branch', '--list', 'should-not-exist']).trim();
    assert.equal(branchListAfterFail, '', 'Conflict must never leave behind a newly created branch');

    // 2. Invalid git branch name rejected fail-closed
    const invalidCode = await runCtl(['--sock', sockPath, '--json', 'apply', 'task_good', '--cwd', repoDir, '--branch', 'bad..branch name']);
    assert.equal(invalidCode, 1);

    // 3. Clean apply onto new branch (including nested new untracked file)
    const okCode = await runCtl(['--sock', sockPath, '--json', 'apply', 'task_good', '--cwd', repoDir, '--branch', 'fix-remote']);
    assert.equal(okCode, 0);
    assert.equal(git(['rev-parse', '--abbrev-ref', 'HEAD']).trim(), 'fix-remote');
    assert.equal(readFileSync(join(repoDir, 'app.txt'), 'utf-8'), 'hello from remote\n');
    assert.ok(existsSync(join(repoDir, 'nested', 'newfile.txt')));
    assert.equal(readFileSync(join(repoDir, 'nested', 'newfile.txt'), 'utf-8'), 'brand new file\n');

    // 4. Attempting to reuse an existing branch fails cleanly
    const dupCode = await runCtl(['--sock', sockPath, '--json', 'apply', 'task_good', '--cwd', repoDir, '--branch', 'fix-remote']);
    assert.equal(dupCode, 1);
  } finally {
    await new Promise<void>(r => server.close(() => r()));
    rmSync(root, { recursive: true, force: true });
  }
});

test('Wave 7.1: ctl council --sync --verify captures dirty tracked+untracked files and posts them to /v1/council', async () => {
  const root = mkdtempSync(join(tmpdir(), 'anyagent-ctl-council-'));
  const repoDir = join(root, 'repo');
  mkdirSync(repoDir, { recursive: true });
  initRepo(repoDir);
  const sockPath = join(root, 'admin.sock');

  // Dirty tracked + untracked file
  writeFileSync(join(repoDir, 'app.txt'), 'hello dirty\n');
  writeFileSync(join(repoDir, 'extra.txt'), 'untracked note\n');

  let receivedBody: Record<string, any> | null = null;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      if (req.url === '/v1/council' && req.method === 'POST') {
        receivedBody = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as Record<string, any>;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'orch_test', status: 'complete', responses: [] }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise<void>(r => server.listen(sockPath, () => r()));

  try {
    const code = await runCtl([
      '--sock', sockPath, '--json',
      'council', 'fix the bug',
      '--agents', 'claude,codex',
      '--cwd', repoDir,
      '--sync',
      '--verify', 'node test.mjs',
      '--timeout', '15000',
    ]);
    assert.equal(code, 0);
    assert.ok(receivedBody, 'Expected POST /v1/council body');
    assert.equal(receivedBody.prompt, 'fix the bug');
    assert.deepEqual(receivedBody.agents, ['claude', 'codex']);
    assert.equal(receivedBody.worktree, true);
    assert.deepEqual(receivedBody.verifyCmd, ['node', 'test.mjs']);
    assert.equal(receivedBody.timeoutMs, 15000);
    assert.match(String(receivedBody.basePatch ?? ''), /hello dirty/);
    assert.match(String(receivedBody.basePatch ?? ''), /extra\.txt/);
  } finally {
    await new Promise<void>(r => server.close(() => r()));
    rmSync(root, { recursive: true, force: true });
  }
});
