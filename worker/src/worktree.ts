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
import { existsSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { randomBytes } from 'crypto';
import { sanitizeEnv } from './terminal.js';

export interface WorktreeSession {
  repoRoot: string;
  worktreePath: string;
  captureDiffAndVerify(verifyCommand?: string[], envAllowlist?: string[]): WorktreeOutcome;
  cleanup(): void;
}

export interface WorktreeOutcome {
  diff: string;
  changedFiles: string[];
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

export function createIsolatedWorktree(cwd: string, taskId?: string): WorktreeSession {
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
  return {
    repoRoot,
    worktreePath,
    captureDiffAndVerify(verifyCommand?: string[], envAllowlist?: string[]): WorktreeOutcome {
      // Stage intent-to-add for untracked files inside the ephemeral worktree so `git diff HEAD` captures them
      spawnSync('git', ['add', '-N', '.'], { cwd: worktreePath, encoding: 'utf-8', timeout: 5000 });
      const statusRes = spawnSync('git', ['status', '--short'], { cwd: worktreePath, encoding: 'utf-8', timeout: 5000 });
      const changedFiles = (statusRes.stdout || '')
        .split('\n')
        .map(l => l.trim())
        .filter(Boolean);
      const diffRes = spawnSync('git', ['diff', 'HEAD'], {
        cwd: worktreePath,
        encoding: 'utf-8',
        timeout: 10_000,
        maxBuffer: 1024 * 1024,
      });
      const diff = (diffRes.stdout || '').trim();

      let verified: WorktreeOutcome['verified'];
      if (verifyCommand && verifyCommand.length > 0) {
        const [vBin, ...vArgs] = verifyCommand;
        const vRes = spawnSync(vBin, vArgs, {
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

      return { diff, changedFiles, verified };
    },
    cleanup() {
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
    },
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
