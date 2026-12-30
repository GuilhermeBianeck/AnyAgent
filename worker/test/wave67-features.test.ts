/**
 * AnyAgent Waves 6 & 7 Worker Tests:
 *   1. JSONL `session_id` (Claude) / `thread_id` (Codex) extraction + `applyResumeArgs` safe injection
 *   2. `exec` driver end-to-end emits `workerSessionId` and invokes `--resume <id>` cleanly (`shell: false`)
 *   3. `captureLocalDirtyPatch()` captures tracked + staged + nested untracked files WITHOUT mutating `.git/index`,
 *      skips binary files, and applies cleanly into `createIsolatedWorktree()`
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { applyResumeArgs, parseJsonStreamLine, spawnExecDriver } from '../src/drivers/exec.js';
import { captureLocalDirtyPatch, createIsolatedWorktree } from '../src/worktree.js';

test('Wave 6.3: applyResumeArgs & parseJsonStreamLine handle Claude, Codex, custom resumeArgs, and reject bad session IDs', () => {
  // Extraction
  assert.equal(
    parseJsonStreamLine('{"type":"result","session_id":"claude_sess_99","result":"done"}', 'auto')?.sessionId,
    'claude_sess_99',
  );
  assert.equal(
    parseJsonStreamLine('{"type":"thread.started","thread_id":"codex_thr_88"}', 'auto')?.sessionId,
    'codex_thr_88',
  );
  assert.equal(
    parseJsonStreamLine('{"type":"result","session_id":"bad;rm -rf /","result":"done"}', 'auto')?.sessionId,
    undefined,
  );

  // Injection
  assert.deepEqual(
    applyResumeArgs({ binary: '/usr/local/bin/claude' }, ['-p', '--permission-mode', 'acceptEdits'], 'sess_abc-123'),
    ['--resume', 'sess_abc-123', '-p', '--permission-mode', 'acceptEdits'],
  );
  assert.deepEqual(
    applyResumeArgs({ binary: 'codex' }, ['exec', '--full-auto', '-'], 'thr_xyz-789'),
    ['exec', 'resume', 'thr_xyz-789', '--full-auto', '-'],
  );
  assert.deepEqual(
    applyResumeArgs(
      { binary: 'custom-cli', resumeArgs: ['run', '--resume', '{{session_id}}', '--quiet'] },
      ['run'],
      'custom_1234',
    ),
    ['run', '--resume', 'custom_1234', '--quiet'],
  );
  // Invalid ID rejected fail-closed
  assert.deepEqual(
    applyResumeArgs({ binary: 'claude' }, ['-p'], 'bad id;whoami'),
    ['-p'],
  );
});

test('Wave 6.3: spawnExecDriver extracts workerSessionId and applies resumeArgs on next call', async () => {
  const script = [
    'const idx = process.argv.indexOf("--resume");',
    'const resumed = idx >= 0 ? process.argv[idx + 1] : "none";',
    'console.log(JSON.stringify({ type: "result", session_id: "sess_live_555", result: `resumed=${resumed}` }));',
  ].join(' ');

  const runOnce = (resumeSessionId?: string) =>
    new Promise<{ text: string; extra?: { workerSessionId?: string } }>((resolvePromise, reject) => {
      let text = '';
      let extra: { workerSessionId?: string } | undefined;
      spawnExecDriver(
        {
          agent: {
            name: 'mock-claude',
            driver: 'exec',
            binary: process.execPath,
            args: ['-e', script],
            resumeArgs: ['-e', script, '--', '--resume', '{{session_id}}'],
            description: 'mock resume agent',
            capabilities: ['coding'],
            concurrency: 1,
            sandbox: 'none',
            parser: 'claude-stream-json',
          },
          taskId: 'task_resume_test',
          context: 'hi',
          resumeSessionId,
        },
        {
          onSpawned() {},
          onChunk() {},
          onStatus() {},
          onProgress() {},
          onResult(r, e) { text = r; extra = e; },
          onError(e) { reject(new Error(e)); },
          onExit(c) {
            if (c !== 0) reject(new Error(`exit ${c}`));
            else resolvePromise({ text, extra });
          },
        },
      );
    });

  const t1 = await runOnce();
  assert.equal(t1.text, 'resumed=none');
  assert.equal(t1.extra?.workerSessionId, 'sess_live_555');

  const t2 = await runOnce(t1.extra?.workerSessionId);
  assert.equal(t2.text, 'resumed=sess_live_555');
  assert.equal(t2.extra?.workerSessionId, 'sess_live_555');
});

test('Wave 7.1: captureLocalDirtyPatch captures tracked + staged + nested untracked files without mutating .git/index and skips binaries', () => {
  const repoDir = mkdtempSync(join(tmpdir(), 'anyagent-dirty-untracked-'));
  try {
    const git = (args: string[]) => {
      const r = spawnSync('git', args, { cwd: repoDir, encoding: 'utf-8' });
      assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
      return r.stdout;
    };
    git(['init']);
    git(['config', 'user.email', 'test@anyagent.local']);
    git(['config', 'user.name', 'AnyAgent Test']);
    writeFileSync(join(repoDir, 'tracked.txt'), 'line 1\nline 2\n');
    writeFileSync(join(repoDir, 'staged.txt'), 'orig\n');
    git(['add', '.']);
    git(['commit', '-m', 'init']);

    // 1. Tracked unstaged modification
    writeFileSync(join(repoDir, 'tracked.txt'), 'line 1\nline 2 modified\n');
    // 2. Staged modification
    writeFileSync(join(repoDir, 'staged.txt'), 'orig staged\n');
    git(['add', 'staged.txt']);
    // 3. Newly created untracked text file inside nested dir
    mkdirSync(join(repoDir, 'src', 'new_dir'), { recursive: true });
    writeFileSync(join(repoDir, 'src', 'new_dir', 'helper.ts'), 'export const hello = "world";\n');
    // 4. Untracked binary file (must be skipped cleanly)
    writeFileSync(join(repoDir, 'blob.bin'), Buffer.from([0x00, 0x01, 0x02, 0xff]));

    const statusBefore = git(['status', '--short']);
    const captured = captureLocalDirtyPatch(repoDir);
    const statusAfter = git(['status', '--short']);

    // Real `.git/index` MUST NOT be mutated (untracked files stay `??`, not `A `)
    assert.equal(statusAfter, statusBefore, 'captureLocalDirtyPatch must never mutate real .git/index');
    assert.ok(statusAfter.includes('?? src/'));
    assert.equal(captured.trackedFiles, 2);
    assert.deepEqual(captured.untrackedFiles, ['src/new_dir/helper.ts']);
    assert.deepEqual(captured.skippedFiles, ['blob.bin']);
    assert.match(captured.patch, /line 2 modified/);
    assert.match(captured.patch, /orig staged/);
    assert.match(captured.patch, /src\/new_dir\/helper\.ts/);

    // Verify patch applies cleanly inside an isolated ephemeral worktree
    const wt = createIsolatedWorktree(repoDir, 'task_untracked_wt', { basePatch: captured.patch });
    try {
      assert.ok(existsSync(join(wt.worktreePath, 'src', 'new_dir', 'helper.ts')));
      assert.equal(readFileSync(join(wt.worktreePath, 'src', 'new_dir', 'helper.ts'), 'utf-8'), 'export const hello = "world";\n');
      assert.match(readFileSync(join(wt.worktreePath, 'tracked.txt'), 'utf-8'), /line 2 modified/);
      assert.match(readFileSync(join(wt.worktreePath, 'staged.txt'), 'utf-8'), /orig staged/);
    } finally {
      wt.cleanup();
    }
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }
});
