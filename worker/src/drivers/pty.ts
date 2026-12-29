/**
 * Driver 2: `pty` (Interactive Terminal Driver — Phase 1, P1.2).
 *
 * Wraps hardened `spawnTerminal()` (`node-pty`, `spawn-helper` +x repair,
 * process-group `SIGTERM -> SIGKILL`), supports `resize`, and honors
 * `interactive: true` (never sends premature Ctrl+D EOF on attached sessions).
 */

import { spawnTerminal } from '../terminal.js';
import { resolveValidatedCwd } from './exec.js';
import type { LocalAgentConfig } from '../config.js';
import type { DriverCallbacks, DriverHandle } from './types.js';

export interface PtySpawnOptions {
  agent: LocalAgentConfig;
  taskId?: string;
  executionId?: string;
  context?: string;
  cwd?: string;
  interactive?: boolean;
  killGraceMs?: number;
}

/**
 * Strip a leading `[Current task]\n` header when there is no prior conversation
 * context (`[Operator context]` or `[Recent tasks]`) so interactive PTY `read`
 * prompts receive only the clean user intent line.
 */
export function normalizePtyInitialContext(context: string): string {
  return context.replace(/^\s*\[Current task\]\r?\n/, '');
}

export function spawnPtyDriver(opts: PtySpawnOptions, cb: DriverCallbacks): DriverHandle {
  const { agent, taskId, executionId, context, interactive } = opts;
  const validated = resolveValidatedCwd(agent, opts.cwd);
  if ('error' in validated) {
    throw new Error(validated.error);
  }
  const session = spawnTerminal(
    agent.binary,
    [...agent.args],
    (buf: Buffer) => {
      cb.onRawOutput?.(buf);
      cb.onChunk('tty', buf.toString('utf-8'));
    },
    (code: number) => {
      cb.onExit(code);
    },
    {
      envAllowlist: agent.envAllowlist,
      cwd: validated.cwd,
      killGraceMs: opts.killGraceMs,
    },
  );

  cb.onSpawned(session.pid);

  if (context) {
    const cleanInitial = normalizePtyInitialContext(context);
    if (cleanInitial) {
      session.write(cleanInitial.endsWith('\n') ? cleanInitial : cleanInitial + '\n');
    }
    if (!interactive) {
      session.write('\x04');
    }
  }

  return {
    executionId,
    taskId,
    pid: session.pid,
    kill: () => session.kill(),
    write: (data: string) => session.write(data),
    resize: (cols: number, rows: number) => session.resize(cols, rows),
  };
}
