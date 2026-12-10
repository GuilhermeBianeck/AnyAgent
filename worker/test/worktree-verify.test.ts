/**
 * Moat #4: Isolated Ephemeral Git Worktree Parallelism + Unified Diff +
 * Deterministic Verification Command (`worker/src/worktree.ts` & `exec.ts`).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { spawnExecDriver } from '../src/drivers/exec.js';

function runExec(opts: Parameters<typeof spawnExecDriver>[0]): Promise<{ exitCode: number; result: string; error: string }> {
  return new Promise((resolve) => {
    let result = '';
    let error = '';
    spawnExecDriver(opts, {
      onSpawned() {},
      onChunk() {},
      onStatus() {},
      onProgress() {},
      onResult(txt) { result = txt; },
      onError(msg) { error = msg; },
      onExit(code) { resolve({ exitCode: code, result, error }); },
    });
  });
}

test('Moat #4: parallel isolated Git worktrees capture real unified diffs, run deterministic verifyCommand, and keep main repo spotless', async () => {
  if (process.platform === 'win32') return;
  const repoDir = mkdtempSync(join(tmpdir(), 'anyagent-wt-repo-'));
  try {
    // Initialize a real Git repo with a buggy math module and a real test suite
    const git = (args: string[]) => {
      const r = spawnSync('git', args, { cwd: repoDir, encoding: 'utf-8' });
      assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
    };
    git(['init']);
    git(['config', 'user.email', 'test@anyagent.local']);
    git(['config', 'user.name', 'AnyAgent Test']);
    writeFileSync(join(repoDir, 'math.mjs'), 'export const add = (a, b) => a - b;\n');
    writeFileSync(
      join(repoDir, 'test.mjs'),
      `import assert from 'node:assert/strict'; import { add } from './math.mjs'; assert.equal(add(2, 3), 5); console.log('UNIT_TESTS_PASSED');\n`,
    );
    git(['add', '.']);
    git(['commit', '-m', 'init buggy repo']);

    // Run TWO candidate agents IN PARALLEL on the EXACT same repository inside isolated Git worktrees!
    const [goodCandidate, badCandidate] = await Promise.all([
      runExec({
        agent: {
          name: 'good-fixer',
          driver: 'exec',
          binary: '/bin/sh',
          args: ['-c', `printf 'export const add = (a, b) => a + b;\n' > math.mjs && echo 'Fixed add()'`],
          description: 'Writes passing fix',
          capabilities: ['coding'],
          concurrency: 2,
          sandbox: 'none',
          cwd: repoDir,
          allowedCwds: [repoDir],
          worktree: true,
          verifyCommand: [process.execPath, 'test.mjs'],
        },
        taskId: 'task_wt_good',
      }),
      runExec({
        agent: {
          name: 'bad-fixer',
          driver: 'exec',
          binary: '/bin/sh',
          args: ['-c', `printf 'export const add = (a, b) => a * b;\n' > math.mjs && echo 'Wrong fix'`],
          description: 'Writes failing fix',
          capabilities: ['coding'],
          concurrency: 2,
          sandbox: 'none',
          cwd: repoDir,
          allowedCwds: [repoDir],
          worktree: true,
          verifyCommand: [process.execPath, 'test.mjs'],
        },
        taskId: 'task_wt_bad',
      }),
    ]);

    // Good candidate passes deterministic tests & returns real unified git diff!
    assert.equal(goodCandidate.exitCode, 0);
    assert.match(goodCandidate.result, /\[WORKTREE VERIFY: PASS\]/);
    assert.match(goodCandidate.result, /UNIT_TESTS_PASSED/);
    assert.match(goodCandidate.result, /diff --git a\/math\.mjs b\/math\.mjs/);
    assert.match(goodCandidate.result, /\+export const add = \(a, b\) => a \+ b;/);

    // Bad candidate is objectively scored FAIL by deterministic test verifier!
    assert.notEqual(badCandidate.exitCode, 0);
    assert.match(badCandidate.error, /\[WORKTREE VERIFY: FAIL/);

    // Original repository working tree MUST remain 100% untouched & zero leftover worktrees!
    assert.equal(readFileSync(join(repoDir, 'math.mjs'), 'utf-8'), 'export const add = (a, b) => a - b;\n');
    const st = spawnSync('git', ['status', '--short'], { cwd: repoDir, encoding: 'utf-8' });
    assert.equal(st.stdout.trim(), '');
    const wtList = spawnSync('git', ['worktree', 'list'], { cwd: repoDir, encoding: 'utf-8' });
    assert.equal(wtList.stdout.trim().split('\n').length, 1, 'All ephemeral worktrees must be cleaned up');
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }
});
