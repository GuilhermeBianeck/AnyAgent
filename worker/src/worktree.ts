/**
 * Isolated Ephemeral Git Worktree Manager + Deterministic Verification Runner.
 *
 * Solves 2026 multi-agent repo collision & unverified-prose council problems:
 *   - Spins up an isolated `git worktree add --detach` per parallel taskId so
 *     concurrent Claude, Codex, and local Ollama runs never overwrite each other.
 *   - Captures real unified `git diff HEAD` (including newly created files).
 *   - Optionally runs a worker-local allowlisted verification command (e.g.
 *     `["npm", "test"]` or `["pytest"]` — shell: false, zero Hub command injection)
 *     to score every candidate patch with an objective PASS/FAIL verdict.
 *   - Always cleans up the ephemeral worktree cleanly on exit.
 */

import { spawnSync } from 'child_process';
import { copyFileSync, existsSync, openSync, readSync, closeSync, lstatSync, rmSync, writeFileSync, unlinkSync } from 'fs';
import { tmpdir } from 'os';
import { basename, join, resolve } from 'path';
import { randomBytes } from 'crypto';
import { sanitizeEnv } from './terminal.js';

export const MAX_WORKTREE_DIFF_BYTES = 512 * 1024;

export const ALLOWED_VERIFY_RUNNERS = new Set<string>([
  'node',
  'npm',
  'npx',
  'pnpm',
  'yarn',
  'bun',
  'pytest',
  'python',
  'python3',
  'cargo',
  'go',
  'make',
  'ctest',
]);

/**
 * Validate a caller/Hub-supplied `SpawnParams.verifyCmd` fail-closed against
 * the explicit safe test-runner allowlist (`shell: false`).
 * Blocks path traversal / worktree-planted binaries (e.g. `./pytest` or `/tmp/evil/node`).
 */
export function validateCallerVerifyCmd(verifyCmd: string[]): string[] {
  if (!Array.isArray(verifyCmd) || verifyCmd.length === 0) {
    throw new Error('Invalid verifyCmd: expected a non-empty string array');
  }
  for (const part of verifyCmd) {
    if (typeof part !== 'string' || part.includes('\0')) {
      throw new Error('Invalid verifyCmd: elements must be non-NUL strings');
    }
  }
  const rawBin = verifyCmd[0]!.trim();
  if (!rawBin) {
    throw new Error('Invalid verifyCmd: binary (first element) must be non-empty');
  }
  const isNodeExecPath = rawBin === process.execPath;
  if (!isNodeExecPath && (rawBin.includes('/') || rawBin.includes('\\') || rawBin.includes('..'))) {
    throw new Error(`Rejected verifyCmd: "${rawBin}" must be a bare allowlisted test-runner name (not a file path)`);
  }
  const base = basename(rawBin).replace(/\.exe$/i, '');
  if (!ALLOWED_VERIFY_RUNNERS.has(base)) {
    throw new Error(
      `Rejected verifyCmd: "${rawBin}" is not in the safe test-runner allowlist (${[...ALLOWED_VERIFY_RUNNERS].join(', ')})`,
    );
  }
  return [rawBin, ...verifyCmd.slice(1)];
}

function sliceUtf8Clean(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, 'utf-8');
  if (buf.length <= maxBytes) return text;
  // Walk backwards at most 3 bytes if we split a multi-byte UTF-8 sequence
  let end = maxBytes;
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) {
    end--;
  }
  return buf.subarray(0, end).toString('utf-8');
}

export interface WorktreeSession {
  repoRoot: string;
  worktreePath: string;
  basePatchApplied: boolean;
  captureDiffAndVerify(verifyCommand?: string[], envAllowlist?: string[]): WorktreeOutcome;
  cleanup(): void;
}

export interface WorktreeOutcome {
  diff: string;
  changedFiles: string[];
  verifyPassed?: boolean;
  verified?: {
    command: string;
    passed: boolean;
    exitCode: number;
    output: string;
  };
}

export function findGitRoot(cwd: string): string | null {
  const res = spawnSync('git', ['rev-parse', '--show-toplevel'], {
    cwd,
    encoding: 'utf-8',
    timeout: 5000,
  });
  if (res.status !== 0) return null;
  const root = res.stdout.trim();
  return root || null;
}

export interface DirtyPatchCapture {
  patch: string;
  trackedFiles: number;
  untrackedFiles: string[];
  skippedFiles: string[];
}

function isBinaryFilePrefix(filePath: string): boolean {
  let fd = -1;
  try {
    fd = openSync(filePath, 'r');
    const buf = Buffer.alloc(8192);
    const bytesRead = readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, bytesRead).includes(0);
  } catch {
    return true;
  } finally {
    if (fd >= 0) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  }
}

/**
 * Capture tracked, staged, AND newly created untracked local changes into a
 * single unified `git diff HEAD` patch WITHOUT modifying the repo's real `.git/index`.
 * Skips symlinks, directories, binary files, and files exceeding `maxFileBytes`.
 */
export function captureLocalDirtyPatch(
  cwd: string,
  opts?: { maxBytes?: number; maxFileBytes?: number },
): DirtyPatchCapture {
  const maxBytes = opts?.maxBytes ?? MAX_WORKTREE_DIFF_BYTES;
  const maxFileBytes = opts?.maxFileBytes ?? 128 * 1024;
  const repoRoot = findGitRoot(cwd);
  if (!repoRoot) {
    throw new Error(`Cannot capture dirty patch: "${cwd}" is not inside a Git repository`);
  }

  const indexPathRes = spawnSync('git', ['rev-parse', '--git-path', 'index'], {
    cwd: repoRoot,
    encoding: 'utf-8',
    timeout: 5000,
  });
  const realIndexPath = indexPathRes.status === 0 && indexPathRes.stdout.trim()
    ? resolve(repoRoot, indexPathRes.stdout.trim())
    : join(repoRoot, '.git', 'index');

  const tmpIndex = join(tmpdir(), `anyagent-idx-${randomBytes(6).toString('hex')}`);
  const untrackedFiles: string[] = [];
  const skippedFiles: string[] = [];

  try {
    if (existsSync(realIndexPath)) {
      copyFileSync(realIndexPath, tmpIndex);
    }

    const lsRes = spawnSync('git', ['ls-files', '--others', '--exclude-standard', '-z'], {
      cwd: repoRoot,
      encoding: 'utf-8',
      timeout: 10_000,
      maxBuffer: 2 * 1024 * 1024,
    });
    const rawUntracked = lsRes.status === 0 && lsRes.stdout
      ? lsRes.stdout.split('\0').filter(Boolean)
      : [];

    for (const relPath of rawUntracked) {
      const fullPath = join(repoRoot, relPath);
      try {
        const st = lstatSync(fullPath);
        if (!st.isFile() || st.isSymbolicLink() || st.size > maxFileBytes || isBinaryFilePrefix(fullPath)) {
          skippedFiles.push(relPath);
          continue;
        }
        untrackedFiles.push(relPath);
      } catch {
        skippedFiles.push(relPath);
      }
    }

    const gitEnv = { ...process.env, GIT_INDEX_FILE: tmpIndex };
    const trackedStatusRes = spawnSync('git', ['diff', '--name-only', 'HEAD'], {
      cwd: repoRoot,
      env: gitEnv,
      encoding: 'utf-8',
      timeout: 10_000,
    });
    const trackedFiles = trackedStatusRes.status === 0 && trackedStatusRes.stdout.trim()
      ? trackedStatusRes.stdout.trim().split('\n').filter(Boolean).length
      : 0;

    // Stage intent-to-add on the TEMP index only (never touches real `.git/index`)
    const CHUNK_SIZE = 100;
    for (let i = 0; i < untrackedFiles.length; i += CHUNK_SIZE) {
      const chunk = untrackedFiles.slice(i, i + CHUNK_SIZE);
      const addRes = spawnSync('git', ['add', '-N', '--', ...chunk], {
        cwd: repoRoot,
        env: gitEnv,
        encoding: 'utf-8',
        timeout: 10_000,
      });
      if (addRes.status !== 0) {
        throw new Error(`git add -N on temp index failed: ${(addRes.stderr || addRes.stdout).trim()}`);
      }
    }

    const diffRes = spawnSync('git', ['diff', '--no-ext-diff', 'HEAD'], {
      cwd: repoRoot,
      env: gitEnv,
      encoding: 'utf-8',
      timeout: 15_000,
      maxBuffer: Math.max(4 * 1024 * 1024, maxBytes * 4),
    });
    if (diffRes.status !== 0) {
      throw new Error(`git diff HEAD failed: ${(diffRes.stderr || diffRes.stdout).trim()}`);
    }
    const patch = diffRes.stdout || '';
    const patchBytes = Buffer.byteLength(patch, 'utf-8');
    if (patchBytes > maxBytes) {
      throw new Error(`Dirty workspace patch (${patchBytes} bytes) exceeds ${maxBytes}-byte limit`);
    }

    return {
      patch,
      trackedFiles,
      untrackedFiles,
      skippedFiles,
    };
  } finally {
    if (existsSync(tmpIndex)) {
      try { unlinkSync(tmpIndex); } catch { /* ignore */ }
    }
  }
}

export function createIsolatedWorktree(
  cwd: string,
  taskId?: string,
  opts?: { basePatch?: string },
): WorktreeSession {
  const repoRoot = findGitRoot(cwd);
  if (!repoRoot) {
    throw new Error(`Isolated Git worktree requested, but "${cwd}" is not inside a Git repository`);
  }
  const safeId = (taskId ?? 'run').replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 32);
  const worktreePath = join(tmpdir(), `anyagent-wt-${safeId}-${randomBytes(4).toString('hex')}`);

  const add = spawnSync('git', ['worktree', 'add', '--detach', worktreePath, 'HEAD'], {
    cwd: repoRoot,
    encoding: 'utf-8',
    timeout: 15_000,
  });
  if (add.status !== 0) {
    throw new Error(`Failed to create Git worktree: ${(add.stderr || add.stdout).trim()}`);
  }

  let cleaned = false;
  const cleanup = (): void => {
    if (cleaned) return;
    cleaned = true;
    spawnSync('git', ['worktree', 'remove', '--force', worktreePath], {
      cwd: repoRoot,
      encoding: 'utf-8',
      timeout: 10_000,
    });
    if (existsSync(worktreePath)) {
      try { rmSync(worktreePath, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  };

  let basePatchApplied = false;
  if (opts?.basePatch && opts.basePatch.trim().length > 0) {
    if (opts.basePatch.includes('\0')) {
      cleanup();
      throw new Error('Invalid basePatch: contains NUL bytes');
    }
    if (Buffer.byteLength(opts.basePatch, 'utf-8') > MAX_WORKTREE_DIFF_BYTES) {
      cleanup();
      throw new Error(`Invalid basePatch: exceeds ${MAX_WORKTREE_DIFF_BYTES} byte limit`);
    }
    const patchFileName = `.anyagent-base-${randomBytes(4).toString('hex')}.patch`;
    const patchFilePath = join(worktreePath, patchFileName);
    const normalizedPatch = opts.basePatch.endsWith('\n') ? opts.basePatch : opts.basePatch + '\n';
    try {
      writeFileSync(patchFilePath, normalizedPatch, { mode: 0o600 });
      const applyRes = spawnSync('git', ['apply', '--whitespace=nowarn', patchFileName], {
        cwd: worktreePath,
        encoding: 'utf-8',
        timeout: 15_000,
      });
      if (applyRes.status !== 0) {
        throw new Error(
          `Failed to apply basePatch in isolated worktree: ${(applyRes.stderr || applyRes.stdout).trim() || `exit ${applyRes.status}`}`,
        );
      }
      basePatchApplied = true;
    } catch (err) {
      try { unlinkSync(patchFilePath); } catch { /* ignore */ }
      cleanup();
      throw err;
    } finally {
      try { unlinkSync(patchFilePath); } catch { /* ignore */ }
    }
  }

  return {
    repoRoot,
    worktreePath,
    basePatchApplied,
    captureDiffAndVerify(verifyCommand?: string[], envAllowlist?: string[]): WorktreeOutcome {
      // Stage intent-to-add for untracked files inside the ephemeral worktree so `git diff HEAD` captures them
      spawnSync('git', ['add', '-N', '.'], { cwd: worktreePath, encoding: 'utf-8', timeout: 5000 });
      const statusRes = spawnSync('git', ['status', '--short'], { cwd: worktreePath, encoding: 'utf-8', timeout: 5000 });
      const changedFiles = (statusRes.stdout || '')
        .split('\n')
        .map(l => l.trim())
        .filter(Boolean);
      const diffRes = spawnSync('git', ['diff', '--no-ext-diff', 'HEAD'], {
        cwd: worktreePath,
        encoding: 'utf-8',
        timeout: 10_000,
        maxBuffer: 2 * 1024 * 1024,
      });
      const rawDiff = (diffRes.stdout || '').trim();
      const diff = sliceUtf8Clean(rawDiff, MAX_WORKTREE_DIFF_BYTES);

      let verified: WorktreeOutcome['verified'];
      if (verifyCommand && verifyCommand.length > 0) {
        const [vBin, ...vArgs] = verifyCommand;
        const vRes = spawnSync(vBin!, vArgs, {
          cwd: worktreePath,
          env: sanitizeEnv(envAllowlist),
          encoding: 'utf-8',
          timeout: 60_000,
          maxBuffer: 512 * 1024,
        });
        const exitCode = vRes.status ?? 1;
        verified = {
          command: verifyCommand.join(' '),
          passed: exitCode === 0,
          exitCode,
          output: ((vRes.stdout || '') + '\n' + (vRes.stderr || '')).trim().slice(0, 4096),
        };
      }

      return {
        diff,
        changedFiles,
        ...(verified ? { verifyPassed: verified.passed } : {}),
        verified,
      };
    },
    cleanup,
  };
}

export function formatWorktreeReport(primaryOutput: string, outcome: WorktreeOutcome): string {
  const sections: string[] = [];
  if (outcome.verified) {
    sections.push(
      `[WORKTREE VERIFY: ${outcome.verified.passed ? 'PASS' : `FAIL (exit ${outcome.verified.exitCode})`}] \`${outcome.verified.command}\`` +
      (outcome.verified.output ? `\n${outcome.verified.output}` : ''),
    );
  }
  if (primaryOutput.trim()) {
    sections.push(primaryOutput.trim());
  }
  if (outcome.diff) {
    sections.push(`[WORKTREE DIFF (${outcome.changedFiles.length} file(s))]\n${outcome.diff}`);
  }
  return sections.join('\n\n');
}
