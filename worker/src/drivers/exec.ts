/**
 * Driver 1: `exec` (Default Worker Driver — Phase 1, P1.2).
 *
 * Uses `child_process.spawn` (no node-pty / spawn-helper), separate stdout &
 * stderr, clean `stdin.end()`, process-group `SIGTERM -> SIGKILL` escalation,
 * OS sandboxing (`sandbox-exec` / `bwrap`), bounded 64 KiB head+tail capture
 * with `0600` overflow artifact file, and built-in JSON-stream progress parsers
 * for Claude Code (`--output-format stream-json`) and Codex (`exec --json`).
 */

import { spawn } from 'child_process';
import { mkdirSync, writeFileSync, chmodSync, existsSync, realpathSync } from 'fs';
import { homedir } from 'os';
import { dirname, join, resolve, sep } from 'path';
import { sanitizeEnv } from '../terminal.js';
import { wrapWithSandbox } from '../sandbox.js';
import {
  createIsolatedWorktree,
  formatWorktreeReport,
  validateCallerVerifyCmd,
  type WorktreeOutcome,
  type WorktreeSession,
} from '../worktree.js';
import type { LocalAgentConfig } from '../config.js';
import type { DriverCallbacks, DriverHandle } from './types.js';

export const MAX_CAPTURED_BYTES = 64 * 1024;
const MAX_RAW_BUFFER_BYTES = 512 * 1024;
export const VALID_SESSION_ID_RE = /^[A-Za-z0-9_.-]{4,128}$/;

export interface ExecSpawnOptions {
  agent: LocalAgentConfig;
  taskId?: string;
  executionId?: string;
  context?: string;
  cwd?: string;
  worktree?: boolean;
  verifyCmd?: string[];
  basePatch?: string;
  sessionId?: string;
  resumeSessionId?: string;
  killGraceMs?: number;
  artifactDir?: string;
  extraDeniedReadPaths?: string[];
}

export function substitutePromptArgs(args: readonly string[], prompt?: string): { args: string[]; substituted: boolean } {
  const substituted = args.some(a => a.includes('{{prompt}}'));
  if (!substituted) {
    return { args: [...args], substituted: false };
  }
  const promptText = prompt ?? '';
  return {
    args: args.map(a => a.split('{{prompt}}').join(promptText)),
    substituted: true,
  };
}

/**
 * Safely inject a validated native CLI session/thread ID for resume.
 * Rejects any ID not matching `VALID_SESSION_ID_RE` fail-closed.
 */
export function applyResumeArgs(
  agent: Pick<LocalAgentConfig, 'binary' | 'resumeArgs'>,
  baseArgs: readonly string[],
  resumeSessionId?: string,
): string[] {
  const cleanId = typeof resumeSessionId === 'string' ? resumeSessionId.trim() : '';
  if (!cleanId || !VALID_SESSION_ID_RE.test(cleanId)) {
    return [...baseArgs];
  }
  if (agent.resumeArgs && agent.resumeArgs.length > 0) {
    return agent.resumeArgs.map(a => a.split('{{session_id}}').join(cleanId));
  }
  if (baseArgs.some(a => a.includes('{{session_id}}'))) {
    return baseArgs.map(a => a.split('{{session_id}}').join(cleanId));
  }
  const binBase = agent.binary.split(/[\\/]/).pop()?.replace(/\.exe$/i, '').toLowerCase() ?? '';
  if (binBase === 'claude' && !baseArgs.includes('--resume') && !baseArgs.includes('-r')) {
    return ['--resume', cleanId, ...baseArgs];
  }
  if (binBase === 'codex' && baseArgs[0] === 'exec' && baseArgs[1] !== 'resume') {
    return ['exec', 'resume', cleanId, ...baseArgs.slice(1)];
  }
  return [...baseArgs];
}

function canonicalizePathForBoundary(p: string): string {
  const abs = resolve(p);
  if (existsSync(abs)) {
    try { return realpathSync(abs); } catch { return abs; }
  }
  // Walk up to the nearest existing ancestor so symlinked ancestors cannot bypass allowedCwds.
  const trailing: string[] = [];
  let cur = abs;
  while (!existsSync(cur)) {
    const parent = dirname(cur);
    if (parent === cur) return abs;
    trailing.unshift(cur.slice(parent.length).replace(/^[/\\]+/, ''));
    cur = parent;
  }
  try {
    const realBase = realpathSync(cur);
    return join(realBase, ...trailing);
  } catch {
    return abs;
  }
}

/**
 * Validate caller-requested `cwd` fail-closed against the agent's `allowedCwds`
 * (or its configured default `cwd`). Never permits path traversal or symlink
 * escapes outside configured directory roots (Phase 2 — P2.1).
 */
export function resolveValidatedCwd(
  agent: Pick<LocalAgentConfig, 'name' | 'cwd' | 'allowedCwds'>,
  requestedCwd?: string,
): { cwd: string } | { error: string } {
  const defaultCwd = resolve(agent.cwd ?? process.env.HOME ?? homedir());
  if (!requestedCwd) {
    return { cwd: defaultCwd };
  }
  const trimmed = requestedCwd.trim();
  if (!trimmed || trimmed.includes('\0')) {
    return { error: `Invalid cwd requested for agent "${agent.name}"` };
  }
  const rawAllowed = agent.allowedCwds && agent.allowedCwds.length > 0
    ? agent.allowedCwds
    : agent.cwd
      ? [agent.cwd]
      : [];
  if (rawAllowed.length === 0) {
    return { error: `Requested cwd "${trimmed}" denied: agent "${agent.name}" has no allowedCwds configured` };
  }

  const candidate = trimmed.startsWith('/') || /^[A-Za-z]:[\\/]/.test(trimmed)
    ? trimmed
    : resolve(defaultCwd, trimmed);
  const canonTarget = canonicalizePathForBoundary(candidate);
  const canonRoots = rawAllowed.map(canonicalizePathForBoundary);

  const permitted = canonRoots.some(root =>
    canonTarget === root || canonTarget.startsWith(root.endsWith(sep) ? root : root + sep),
  );
  if (!permitted) {
    return { error: `Requested cwd "${trimmed}" is outside allowedCwds for agent "${agent.name}"` };
  }
  return { cwd: canonTarget };
}

export function capHeadTail(text: string, maxBytes = MAX_CAPTURED_BYTES, artifactPath?: string): string {
  const buf = Buffer.from(text, 'utf-8');
  if (buf.length <= maxBytes) return text;
  const note = artifactPath
    ? `\n\n...[truncated ${buf.length - maxBytes} bytes; full output saved to ${artifactPath}]...\n\n`
    : `\n\n...[truncated ${buf.length - maxBytes} bytes]...\n\n`;
  const budget = Math.max(256, maxBytes - Buffer.byteLength(note, 'utf-8'));
  const head = buf.subarray(0, Math.floor(budget / 2)).toString('utf-8');
  const tail = buf.subarray(buf.length - Math.floor(budget / 2)).toString('utf-8');
  return head + note + tail;
}

/**
 * Parse one JSONL event from `claude -p --output-format stream-json` or
 * `codex exec --json`. Returns extracted assistant text / status if recognized.
 */
export function parseJsonStreamLine(
  line: string,
  mode: 'auto' | 'claude-stream-json' | 'codex-json' | 'plain',
): { status?: string; finalText?: string; deltaText?: string; sessionId?: string } | null {
  if (mode === 'plain') return null;
  const trimmed = line.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null;
  let obj: Record<string, unknown>;
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    obj = parsed as Record<string, unknown>;
  } catch {
    return null;
  }

  const rawSid = typeof obj.session_id === 'string'
    ? obj.session_id.trim()
    : typeof obj.thread_id === 'string'
      ? obj.thread_id.trim()
      : '';
  const sessionId = rawSid && VALID_SESSION_ID_RE.test(rawSid) ? rawSid : undefined;

  // Claude Code `--output-format stream-json`
  if (mode === 'claude-stream-json' || mode === 'auto') {
    if (obj.type === 'result' && typeof obj.result === 'string') {
      return { finalText: obj.result, ...(sessionId ? { sessionId } : {}) };
    }
    if (obj.type === 'assistant' && obj.message && typeof obj.message === 'object') {
      const content = (obj.message as Record<string, unknown>).content;
      if (Array.isArray(content)) {
        const texts = content
          .filter((b): b is { type: string; text?: string; name?: string } => Boolean(b && typeof b === 'object'))
          .map(b => (b.type === 'text' ? b.text : b.type === 'tool_use' && b.name ? `[tool: ${b.name}]` : ''))
          .filter(Boolean);
        if (texts.length > 0) return { status: texts[0]!.slice(0, 140), deltaText: texts.join('\n'), ...(sessionId ? { sessionId } : {}) };
      }
    }
    if (obj.type === 'system' && typeof obj.subtype === 'string') {
      return { status: `claude: ${obj.subtype}`, ...(sessionId ? { sessionId } : {}) };
    }
  }

  // Codex `exec --json`
  if (mode === 'codex-json' || mode === 'auto') {
    if (obj.type === 'thread.started') {
      return { status: 'codex: session started', ...(sessionId ? { sessionId } : {}) };
    }
    if (obj.type === 'item.completed' && obj.item && typeof obj.item === 'object') {
      const item = obj.item as Record<string, unknown>;
      if (item.type === 'agent_message' && typeof item.text === 'string') {
        return { finalText: item.text, ...(sessionId ? { sessionId } : {}) };
      }
      if (item.type === 'command_execution' && typeof item.command === 'string') {
        return { status: `running: ${item.command.slice(0, 120)}`, ...(sessionId ? { sessionId } : {}) };
      }
    }
    if (obj.type === 'turn.started') return { status: 'codex: thinking', ...(sessionId ? { sessionId } : {}) };
  }

  return sessionId ? { sessionId } : null;
}

function signalTree(pid: number | undefined, sig: NodeJS.Signals): void {
  if (!pid) return;
  if (process.platform === 'win32') {
    try { process.kill(pid, sig); } catch { /* ignore */ }
    return;
  }
  try {
    process.kill(-pid, sig);
    return;
  } catch {
    // Fallback to direct PID
  }
  try { process.kill(pid, sig); } catch { /* ignore */ }
}

export function spawnExecDriver(opts: ExecSpawnOptions, cb: DriverCallbacks): DriverHandle {
  const { agent, taskId, executionId, context } = opts;
  const validated = resolveValidatedCwd(agent, opts.cwd);
  if ('error' in validated) {
    throw new Error(validated.error);
  }

  // Resolve verifyCommand: hardcoded agent.verifyCommand wins; caller opts.verifyCmd must pass strict allowlist
  const effectiveVerifyCommand = agent.verifyCommand && agent.verifyCommand.length > 0
    ? agent.verifyCommand
    : opts.verifyCmd && opts.verifyCmd.length > 0
      ? validateCallerVerifyCmd(opts.verifyCmd)
      : undefined;

  const hasBasePatch = Boolean(opts.basePatch && opts.basePatch.trim().length > 0);
  const useWorktree = opts.worktree === true || agent.worktree === true || hasBasePatch;
  let wtSession: WorktreeSession | null = null;
  if (useWorktree) {
    wtSession = createIsolatedWorktree(validated.cwd, taskId, { basePatch: opts.basePatch });
  }
  const cwd = wtSession ? wtSession.worktreePath : validated.cwd;
  const resumedArgs = applyResumeArgs(agent, agent.args, opts.resumeSessionId);
  const { args: effectiveArgs, substituted: hasPromptPlaceholder } = substitutePromptArgs(resumedArgs, context);

  let wrapped: ReturnType<typeof wrapWithSandbox>;
  try {
    wrapped = wrapWithSandbox({
      binary: agent.binary,
      args: effectiveArgs,
      level: agent.sandbox,
      cwd,
      allowedCwds: wtSession ? [wtSession.worktreePath, ...(agent.allowedCwds ?? [])] : agent.allowedCwds,
      extraDeniedReadPaths: opts.extraDeniedReadPaths,
      container: agent.container,
      envAllowlist: agent.envAllowlist,
    });
  } catch (err) {
    wtSession?.cleanup();
    throw err;
  }

  const child = spawn(wrapped.command, wrapped.args, {
    cwd,
    env: sanitizeEnv(agent.envAllowlist),
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  });

  let settled = false;
  let forceKillTimer: ReturnType<typeof setTimeout> | null = null;
  let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
  let timedOut = false;
  const killGraceMs = opts.killGraceMs ?? 5000;

  let rawStdout = '';
  let rawStderr = '';
  let stdoutLineBuf = '';
  let parsedFinalText: string | undefined;
  let parsedDeltaChunks: string[] = [];
  let capturedSessionId: string | undefined;
  const parserMode = agent.parser ?? 'auto';

  const cleanupTimersAndSandbox = (): void => {
    if (forceKillTimer) { clearTimeout(forceKillTimer); forceKillTimer = null; }
    if (timeoutTimer) { clearTimeout(timeoutTimer); timeoutTimer = null; }
    wrapped.cleanup();
  };

  const killChild = (): void => {
    if (settled) return;
    signalTree(child.pid, 'SIGTERM');
    if (!forceKillTimer) {
      forceKillTimer = setTimeout(() => {
        forceKillTimer = null;
        if (!settled) signalTree(child.pid, 'SIGKILL');
      }, killGraceMs);
      forceKillTimer.unref?.();
    }
  };

  if (agent.timeoutMs && agent.timeoutMs > 0) {
    timeoutTimer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      killChild();
    }, agent.timeoutMs);
    timeoutTimer.unref?.();
  }

  child.on('spawn', () => {
    cb.onSpawned(child.pid);
    if (!hasPromptPlaceholder && context !== undefined) {
      child.stdin?.write(context.endsWith('\n') ? context : context + '\n');
    }
    child.stdin?.end();
  });

  child.stdout?.on('data', (chunk: Buffer) => {
    const text = chunk.toString('utf-8');
    if (rawStdout.length < MAX_RAW_BUFFER_BYTES) {
      rawStdout += text.slice(0, MAX_RAW_BUFFER_BYTES - rawStdout.length);
    }
    cb.onChunk('stdout', text);

    if (parserMode !== 'plain') {
      stdoutLineBuf += text;
      let nl: number;
      while ((nl = stdoutLineBuf.indexOf('\n')) >= 0) {
        const line = stdoutLineBuf.slice(0, nl);
        stdoutLineBuf = stdoutLineBuf.slice(nl + 1);
        const ev = parseJsonStreamLine(line, parserMode);
        if (ev?.sessionId) capturedSessionId = ev.sessionId;
        if (ev?.status) cb.onStatus(ev.status);
        if (ev?.deltaText) parsedDeltaChunks.push(ev.deltaText);
        if (ev?.finalText) parsedFinalText = ev.finalText;
      }
    }
  });

  child.stderr?.on('data', (chunk: Buffer) => {
    const text = chunk.toString('utf-8');
    if (rawStderr.length < MAX_RAW_BUFFER_BYTES) {
      rawStderr += text.slice(0, MAX_RAW_BUFFER_BYTES - rawStderr.length);
    }
    cb.onChunk('stderr', text);
  });

  child.on('error', (err) => {
    if (settled) return;
    settled = true;
    cleanupTimersAndSandbox();
    if (wtSession) {
      wtSession.cleanup();
      wtSession = null;
    }
    cb.onError(err.message);
    cb.onExit(1);
  });

  child.on('close', (code) => {
    if (settled) return;
    settled = true;
    cleanupTimersAndSandbox();

    // Flush trailing JSONL line if present
    if (parserMode !== 'plain' && stdoutLineBuf.trim()) {
      const ev = parseJsonStreamLine(stdoutLineBuf, parserMode);
      if (ev?.sessionId) capturedSessionId = ev.sessionId;
      if (ev?.finalText) parsedFinalText = ev.finalText;
      else if (ev?.deltaText) parsedDeltaChunks.push(ev.deltaText);
    }

    const exitCode = code ?? (timedOut ? 124 : 1);
    if (timedOut) {
      if (wtSession) {
        wtSession.cleanup();
        wtSession = null;
      }
      cb.onError(`Process timed out after ${agent.timeoutMs}ms`);
      cb.onExit(124);
      return;
    }

    let primaryOutput = (parsedFinalText ?? (parsedDeltaChunks.length > 0 ? parsedDeltaChunks.join('\n') : rawStdout)).trim();
    let finalExit = exitCode;
    let capturedWtOutcome: WorktreeOutcome | undefined;
    if (wtSession) {
      try {
        if (exitCode === 0) {
          const wtOutcome = wtSession.captureDiffAndVerify(effectiveVerifyCommand, agent.envAllowlist);
          capturedWtOutcome = wtOutcome;
          primaryOutput = formatWorktreeReport(primaryOutput, wtOutcome);
          if (wtOutcome.verified && !wtOutcome.verified.passed) {
            finalExit = wtOutcome.verified.exitCode || 1;
          }
        }
      } finally {
        wtSession.cleanup();
        wtSession = null;
      }
    }
    const combined = primaryOutput || rawStderr.trim();

    let artifactPath: string | undefined;
    if (Buffer.byteLength(combined, 'utf-8') > MAX_CAPTURED_BYTES && taskId) {
      try {
        const artDir = opts.artifactDir ?? join(process.cwd(), 'logs', 'artifacts');
        mkdirSync(artDir, { recursive: true, mode: 0o700 });
        const safeId = taskId.replace(/[^A-Za-z0-9_.-]/g, '_');
        artifactPath = join(artDir, `${safeId}.log`);
        writeFileSync(artifactPath, combined, { mode: 0o600 });
        try { chmodSync(artifactPath, 0o600); } catch { /* ignore */ }
      } catch {
        artifactPath = undefined;
      }
    }

    const bounded = capHeadTail(combined, MAX_CAPTURED_BYTES, artifactPath);
    if (finalExit === 0) {
      const resultExtra = (capturedWtOutcome || capturedSessionId)
        ? {
            ...(capturedWtOutcome
              ? {
                  worktreeDiff: capturedWtOutcome.diff,
                  ...(capturedWtOutcome.verifyPassed !== undefined ? { verifyPassed: capturedWtOutcome.verifyPassed } : {}),
                }
              : {}),
            ...(capturedSessionId ? { workerSessionId: capturedSessionId } : {}),
          }
        : undefined;
      cb.onResult(bounded, resultExtra);
    } else {
      cb.onError(bounded ? `Exit ${finalExit}: ${bounded.slice(0, 2048)}` : `Process exited with code ${finalExit}`);
    }
    cb.onExit(finalExit);
  });

  return {
    executionId,
    taskId,
    pid: child.pid,
    kill: killChild,
    write: (data: string) => {
      if (!settled && child.stdin && !child.stdin.writableEnded) {
        child.stdin.write(data);
      }
    },
  };
}
