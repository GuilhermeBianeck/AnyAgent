/**
 * `anyagent ctl` — Headless CLI client over `$ANYAGENT_HUB_DIR/run/admin.sock` (Phase 1 — P1.1).
 *
 * Works cleanly when the Hub runs headless under systemd, launchd, or Docker
 * without fighting for stdin/TTY. Supports `--json` and `--socket <path>`.
 */

import { spawnSync } from 'child_process';
import { randomBytes } from 'crypto';
import { existsSync, unlinkSync, writeFileSync } from 'fs';
import { request } from 'http';
import { homedir, tmpdir } from 'os';
import { join, resolve } from 'path';
import { captureLocalDirtyPatch } from '../../../worker/src/worktree.js';

interface GlobalOpts {
  socketPath: string;
  json: boolean;
}

/**
 * Resolve Hub `admin.sock` path when `--socket` / `--sock` is not explicitly given.
 * Probes in order:
 *   1. `ANYAGENT_ADMIN_SOCK` (if set)
 *   2. `$ANYAGENT_HUB_DIR/run/admin.sock` (if `ANYAGENT_HUB_DIR` is set)
 *   3. `./run/admin.sock`
 *   4. `./anyagent-hub/run/admin.sock`
 *   5. `~/.anyagent/hub/run/admin.sock`
 *   6. `./hub/run/admin.sock`
 * Picking the first existing socket file on disk.
 */
export function resolveDefaultSocketPath(opts?: {
  cwd?: string;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
}): string {
  const cwd = resolve(opts?.cwd ?? process.cwd());
  const home = resolve(opts?.homeDir ?? homedir());
  const env = opts?.env ?? process.env;

  if (env.ANYAGENT_ADMIN_SOCK?.trim()) {
    return resolve(cwd, env.ANYAGENT_ADMIN_SOCK.trim());
  }

  const candidates: string[] = [];
  if (env.ANYAGENT_HUB_DIR?.trim()) {
    candidates.push(join(resolve(cwd, env.ANYAGENT_HUB_DIR.trim()), 'run', 'admin.sock'));
  }
  candidates.push(
    join(cwd, 'run', 'admin.sock'),
    join(cwd, 'anyagent-hub', 'run', 'admin.sock'),
    join(home, '.anyagent', 'hub', 'run', 'admin.sock'),
    join(cwd, 'hub', 'run', 'admin.sock'),
  );

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  if (env.ANYAGENT_HUB_DIR?.trim()) {
    return candidates[0]!;
  }
  return join(home, '.anyagent', 'hub', 'run', 'admin.sock');
}

export function parseGlobalFlags(
  argv: string[],
  resolveOpts?: { cwd?: string; homeDir?: string; env?: NodeJS.ProcessEnv },
): { opts: GlobalOpts; rest: string[] } {
  const baseCwd = resolve(resolveOpts?.cwd ?? process.cwd());
  let explicitSocket: string | undefined;
  let json = false;
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--json') {
      json = true;
    } else if ((a === '--socket' || a === '--sock') && i + 1 < argv.length) {
      explicitSocket = resolve(baseCwd, argv[++i]!);
    } else if (a.startsWith('--socket=')) {
      explicitSocket = resolve(baseCwd, a.slice('--socket='.length));
    } else if (a.startsWith('--sock=')) {
      explicitSocket = resolve(baseCwd, a.slice('--sock='.length));
    } else {
      rest.push(a);
    }
  }
  return {
    opts: {
      socketPath: explicitSocket ?? resolveDefaultSocketPath(resolveOpts),
      json,
    },
    rest,
  };
}

export function extractWorktreeDiff(text: string): string | null {
  if (!text) return null;
  const markerMatch = /\[WORKTREE DIFF[^\]]*\]\r?\n([\s\S]+)$/.exec(text);
  if (markerMatch && markerMatch[1]?.trim()) {
    return markerMatch[1].trimEnd() + '\n';
  }
  const gitIdx = text.indexOf('diff --git ');
  if (gitIdx >= 0) {
    return text.slice(gitIdx).trimEnd() + '\n';
  }
  return null;
}

export async function adminRequest<T = unknown>(
  socketPath: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; data: T }> {
  return new Promise((resolvePromise, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    const req = request(
      {
        socketPath,
        path,
        method,
        agent: false,
        headers: payload
          ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), Connection: 'close' }
          : { Connection: 'close' },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf-8');
          let data: unknown = text;
          try { data = text ? JSON.parse(text) : {}; } catch { /* leave as text */ }
          resolvePromise({ status: res.statusCode ?? 0, data: data as T });
        });
      },
    );
    req.on('error', (err) => {
      reject(new Error(`Cannot connect to Hub admin socket (${socketPath}): ${err.message}`));
    });
    if (payload) req.write(payload);
    req.end();
  });
}

function streamEvents(socketPath: string, jsonMode: boolean): Promise<number> {
  return new Promise((resolvePromise, reject) => {
    const req = request({ socketPath, path: '/v1/events', method: 'GET' }, (res) => {
      if ((res.statusCode ?? 0) !== 200) {
        reject(new Error(`SSE stream failed with status ${res.statusCode}`));
        return;
      }
      let buf = '';
      res.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf-8');
        let idx: number;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const dataLine = block.split('\n').find(l => l.startsWith('data: '));
          if (!dataLine) continue;
          const raw = dataLine.slice(6);
          if (jsonMode) {
            process.stdout.write(raw + '\n');
          } else {
            try {
              const env = JSON.parse(raw) as { timestamp?: string; event?: string; data?: unknown };
              process.stdout.write(`${env.timestamp ?? ''} [${env.event ?? 'event'}] ${JSON.stringify(env.data ?? env)}\n`);
            } catch {
              process.stdout.write(raw + '\n');
            }
          }
        }
      });
      res.on('end', () => resolvePromise(0));
    });
    req.on('error', (err) => reject(new Error(`Cannot connect to Hub admin socket (${socketPath}): ${err.message}`)));
    const stop = (): void => { req.destroy(); resolvePromise(0); };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    req.end();
  });
}

function printCtlHelp(): void {
  process.stdout.write(`anyagent ctl — control a running AnyAgent Hub over admin.sock

USAGE
  anyagent ctl [--socket|--sock PATH] [--json] <subcommand> [args...]

SUBCOMMANDS
  status                             Hub status, fleet summary, active slots
  workers                            List paired workers and concurrency slots
  agents                             List approved agents with drivers and sandboxes
  run <agent|route> <intent...>      Dispatch a task (--wait <ms>, --sync, --worktree, --verify <cmd>, --cwd <dir>, --session <id>)
  tasks [--limit N]                  List recent tasks
  task <task_id>                     Show a single task
  apply <task_id> [--cwd DIR] [--check] [--branch [NAME]]
                                     Fetch worktree unified diff and apply via git apply (optionally on a new branch)
  cancel <task_id>                   Cancel a queued, pending, or running task
  approvals                          List pending approval tasks + global mode
  approve <task_id> [approve|deny|trust]
  policy [list|add|delete]           Manage declarative approval policies
  review [list|approve|reject]       Inspect and approve/reject quarantined agents
  pair [--hub-url ws://...]          Generate a single-use anyagent://join/<token> URI
  token [list|create|revoke]         Manage scoped MCP/A2A bearer tokens
  revoke <node_id>                   Revoke and disconnect a worker
  audit [--limit N]                  Show recent MCP/A2A audit records
  logs [-f]                          Stream live EventBus events (SSE)
  console-link [--url http://...]    Mint a one-time Operator Console magic login link
  council <prompt...> [--agents a,b] [--judge j] [--project p] [--sync] [--worktree] [--verify "<cmd>"] [--cwd DIR] [--timeout MS]
                                     Run Multi-Model Council in parallel (+ optional Judge & dirty-tree sync)
  fallback <prompt...> --agents a,b  Run prompt with automatic failover chain
  memory [list|save|search|delete]   Manage cross-model local Shared Memory Vault
  schedule [list|add|run|delete]     Manage local Scheduled Agent Cron Jobs
  privacy [off|warn|redact|pseudonymize|local_only|block]
                                     Get or set Privacy & Secret Shield mode
  receipts [list|verify]             List or cryptographically verify Ed25519 receipt chain
  pause | resume | panic             Pause/resume dispatch or panic-kill all tasks
`);
}

function getFlag(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined;
}

function splitVerifyCommand(raw: string): string[] {
  const tokens: string[] = [];
  const re = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    tokens.push((m[1] !== undefined ? m[1].replace(/\\(["\\])/g, '$1') : m[2] ?? m[3]) ?? '');
  }
  return tokens.filter(Boolean);
}

export async function runCtl(argv: string[]): Promise<number> {
  const { opts, rest } = parseGlobalFlags(argv);
  const cmd = rest[0];
  const args = rest.slice(1);

  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') {
    printCtlHelp();
    return 0;
  }

  const out = (data: unknown, status = 200): number => {
    if (opts.json) {
      process.stdout.write(JSON.stringify(data, null, 2) + '\n');
    } else {
      process.stdout.write(typeof data === 'string' ? data + '\n' : JSON.stringify(data, null, 2) + '\n');
    }
    return status >= 400 ? 1 : 0;
  };

  switch (cmd) {
    case 'status': {
      const r = await adminRequest<Record<string, unknown>>(opts.socketPath, 'GET', '/v1/status');
      return out(r.data, r.status);
    }

    case 'workers': {
      const r = await adminRequest<{ workers: Array<Record<string, unknown>> }>(opts.socketPath, 'GET', '/v1/workers');
      if (opts.json || r.status >= 400) return out(r.data, r.status);
      if (r.data.workers.length === 0) return out('No workers paired.');
      const lines = r.data.workers.map(w =>
        `${w.online ? '●' : '○'} ${w.alias} (${w.nodeId}) slots=${w.activeSlots}/${w.maxConcurrency} ${w.name ? `— ${w.name}` : ''}`.trim()
      );
      return out(lines.join('\n'));
    }

    case 'agents': {
      const r = await adminRequest<{ agents: Array<Record<string, unknown>> }>(opts.socketPath, 'GET', '/v1/agents');
      if (opts.json || r.status >= 400) return out(r.data, r.status);
      if (r.data.agents.length === 0) return out('No approved agents.');
      const lines = r.data.agents.map(a =>
        `${a.online ? '●' : '○'} ${a.name}@${a.nodeAlias} [${a.driver}/${a.sandbox}] conc=${a.concurrency}${a.resourceLock ? ` lock=${a.resourceLock}` : ''} — ${a.description}`
      );
      return out(lines.join('\n'));
    }

    case 'run': {
      const agent = args[0];
      if (!agent) {
        console.error('Usage: anyagent ctl run <agent|route> <intent...> [--wait <ms>] [--sync] [--worktree] [--verify <cmd>] [--cwd <dir>] [--session <id>]');
        return 1;
      }
      const waitStr = getFlag(args, '--wait');
      const timeoutMs = waitStr ? parseInt(waitStr, 10) : 0;
      const syncDirty = args.includes('--sync');
      const worktree = syncDirty || args.includes('--worktree');
      const verifyRaw = getFlag(args, '--verify');
      const verifyCmd = verifyRaw ? splitVerifyCommand(verifyRaw) : undefined;
      const cwdArg = getFlag(args, '--cwd');
      const sessionId = getFlag(args, '--session');
      const intentParts: string[] = [];
      for (let i = 1; i < args.length; i++) {
        if (['--wait', '--verify', '--cwd', '--session'].includes(args[i]!)) { i++; continue; }
        if (args[i] === '--sync' || args[i] === '--worktree') continue;
        intentParts.push(args[i]!);
      }
      const intent = intentParts.join(' ').trim();
      if (!intent) {
        console.error('Usage: anyagent ctl run <agent|route> <intent...> [--wait <ms>] [--sync] [--worktree] [--verify <cmd>] [--cwd <dir>] [--session <id>]');
        return 1;
      }
      let basePatch: string | undefined;
      if (syncDirty) {
        const cap = captureLocalDirtyPatch(cwdArg ? resolve(cwdArg) : process.cwd());
        if (cap.patch.trim()) basePatch = cap.patch;
      }
      const r = await adminRequest(opts.socketPath, 'POST', '/v1/tasks', {
        agent,
        intent,
        timeoutMs,
        ...(cwdArg ? { cwd: cwdArg } : {}),
        ...(sessionId ? { sessionId } : {}),
        ...(worktree ? { worktree: true } : {}),
        ...(verifyCmd && verifyCmd.length > 0 ? { verifyCmd } : {}),
        ...(basePatch ? { basePatch } : {}),
      });
      return out(r.data, r.status);
    }

    case 'tasks': {
      const limit = getFlag(args, '--limit') ?? '20';
      const r = await adminRequest(opts.socketPath, 'GET', `/v1/tasks?limit=${encodeURIComponent(limit)}`);
      return out(r.data, r.status);
    }

    case 'task': {
      if (!args[0]) { console.error('Usage: anyagent ctl task <task_id>'); return 1; }
      const r = await adminRequest(opts.socketPath, 'GET', `/v1/tasks/${encodeURIComponent(args[0])}`);
      return out(r.data, r.status);
    }

    case 'apply': {
      const checkOnly = args.includes('--check');
      const targetCwd = resolve(getFlag(args, '--cwd') ?? process.cwd());
      let requestedBranch: string | undefined;
      let createBranch = false;
      const positional: string[] = [];
      for (let i = 0; i < args.length; i++) {
        const tok = args[i]!;
        if (tok === '--cwd') { i++; continue; }
        if (tok === '--check') continue;
        if (tok.startsWith('--branch=')) {
          createBranch = true;
          requestedBranch = tok.slice('--branch='.length).trim();
          continue;
        }
        if (tok === '--branch') {
          createBranch = true;
          const next = args[i + 1];
          if (next && !next.startsWith('-')) {
            // Disambiguate `apply --branch my-fix task_123` vs `apply task_123 --branch` vs `apply task_123 --branch my-fix`
            if (positional.length >= 1 || i + 2 < args.length) {
              requestedBranch = next.trim();
              i++;
            }
          }
          continue;
        }
        positional.push(tok);
      }
      const taskId = positional[0];
      if (!taskId) {
        console.error('Usage: anyagent ctl apply <task_id> [--cwd <dir>] [--check] [--branch [name]]');
        return 1;
      }

      const branchName = createBranch
        ? (requestedBranch || `anyagent/${taskId.replace(/[^A-Za-z0-9._/-]/g, '-')}`)
        : undefined;

      if (branchName !== undefined) {
        const refCheck = spawnSync('git', ['check-ref-format', '--branch', branchName], {
          cwd: targetCwd,
          encoding: 'utf-8',
        });
        if (refCheck.status !== 0) {
          const errMsg = `Invalid branch name "${branchName}": ${(refCheck.stderr || refCheck.stdout).trim()}`;
          if (opts.json) return out({ ok: false, taskId, cwd: targetCwd, branch: branchName, error: errMsg }, 400);
          console.error(`[ctl] ${errMsg}`);
          return 1;
        }
        const existsRes = spawnSync('git', ['show-ref', '--verify', '--quiet', `refs/heads/${branchName}`], {
          cwd: targetCwd,
          encoding: 'utf-8',
        });
        if (existsRes.status === 0) {
          const errMsg = `Branch "${branchName}" already exists in ${targetCwd}`;
          if (opts.json) return out({ ok: false, taskId, cwd: targetCwd, branch: branchName, error: errMsg }, 409);
          console.error(`[ctl] ${errMsg}`);
          return 1;
        }
      }

      let diffText: string | null = null;
      // 1. Try dedicated /v1/tasks/<taskId>/diff endpoint first
      const diffRes = await adminRequest<unknown>(opts.socketPath, 'GET', `/v1/tasks/${encodeURIComponent(taskId)}/diff`);
      if (diffRes.status === 200 && diffRes.data) {
        if (typeof diffRes.data === 'string' && diffRes.data.trim()) {
          diffText = diffRes.data;
        } else if (typeof diffRes.data === 'object') {
          const obj = diffRes.data as Record<string, unknown>;
          const raw = obj.worktreeDiff ?? obj.worktree_diff ?? obj.diff;
          if (typeof raw === 'string' && raw.trim()) diffText = raw;
        }
      }

      // 2. Fall back to /v1/tasks/<taskId> (structured worktreeDiff or [WORKTREE DIFF] section)
      if (!diffText) {
        const taskRes = await adminRequest<Record<string, unknown>>(opts.socketPath, 'GET', `/v1/tasks/${encodeURIComponent(taskId)}`);
        if (taskRes.status >= 400) {
          return out(taskRes.data, taskRes.status);
        }
        const taskObj = (taskRes.data?.task && typeof taskRes.data.task === 'object'
          ? taskRes.data.task
          : taskRes.data) as Record<string, unknown>;
        const direct = taskObj.worktreeDiff ?? taskObj.worktree_diff ?? taskObj.diff;
        if (typeof direct === 'string' && direct.trim()) {
          diffText = direct;
        } else {
          const summary = typeof taskObj.result_summary === 'string'
            ? taskObj.result_summary
            : typeof taskObj.result === 'string'
              ? taskObj.result
              : '';
          diffText = extractWorktreeDiff(summary);
        }
      }

      if (!diffText || !diffText.trim()) {
        if (opts.json) {
          return out({ ok: false, taskId, error: 'No worktree diff found on task' }, 404);
        }
        console.error(`[ctl] No worktree diff found for task "${taskId}".`);
        return 1;
      }

      const normalizedDiff = diffText.endsWith('\n') ? diffText : diffText + '\n';
      const tmpPatch = join(tmpdir(), `anyagent-apply-${randomBytes(6).toString('hex')}.patch`);
      try {
        writeFileSync(tmpPatch, normalizedDiff, { mode: 0o600 });
        // Always pre-flight check before creating any branch or modifying the working tree
        const preCheckOut = spawnSync('git', ['apply', '--check', '--whitespace=nowarn', tmpPatch], {
          cwd: targetCwd,
          encoding: 'utf-8',
        });
        if (preCheckOut.status !== 0) {
          const errMsg = (preCheckOut.stderr || preCheckOut.stdout || 'git apply --check failed').trim();
          if (opts.json) {
            return out({ ok: false, taskId, cwd: targetCwd, ...(branchName ? { branch: branchName } : {}), check: checkOnly, error: errMsg }, 409);
          }
          console.error(`[ctl] git apply failed in ${targetCwd}: ${errMsg}`);
          return 1;
        }

        if (!checkOnly) {
          if (branchName) {
            const brOut = spawnSync('git', ['checkout', '-b', branchName], { cwd: targetCwd, encoding: 'utf-8' });
            if (brOut.status !== 0) {
              const errMsg = (brOut.stderr || brOut.stdout || 'git checkout -b failed').trim();
              if (opts.json) {
                return out({ ok: false, taskId, cwd: targetCwd, branch: branchName, error: errMsg }, 409);
              }
              console.error(`[ctl] Failed to create branch "${branchName}": ${errMsg}`);
              return 1;
            }
          }
          const applyOut = spawnSync('git', ['apply', '--whitespace=nowarn', tmpPatch], {
            cwd: targetCwd,
            encoding: 'utf-8',
          });
          if (applyOut.status !== 0) {
            const errMsg = (applyOut.stderr || applyOut.stdout || 'git apply failed').trim();
            if (opts.json) {
              return out({ ok: false, taskId, cwd: targetCwd, ...(branchName ? { branch: branchName } : {}), check: false, error: errMsg }, 409);
            }
            console.error(`[ctl] git apply failed in ${targetCwd}: ${errMsg}`);
            return 1;
          }
        }
      } finally {
        try { unlinkSync(tmpPatch); } catch { /* ignore */ }
      }

      if (opts.json) {
        return out({
          ok: true,
          taskId,
          cwd: targetCwd,
          ...(branchName ? { branch: branchName } : {}),
          check: checkOnly,
        }, 200);
      }
      return out(
        checkOnly
          ? `Patch check passed for task ${taskId} in ${targetCwd}${branchName ? ` (target branch: ${branchName})` : ''}`
          : `Applied patch from task ${taskId} in ${targetCwd}${branchName ? ` on new branch ${branchName}` : ''}`,
      );
    }

    case 'cancel': {
      if (!args[0]) { console.error('Usage: anyagent ctl cancel <task_id>'); return 1; }
      const r = await adminRequest(opts.socketPath, 'POST', `/v1/tasks/${encodeURIComponent(args[0])}/cancel`);
      return out(r.data, r.status);
    }

    case 'approvals': {
      const r = await adminRequest(opts.socketPath, 'GET', '/v1/approvals');
      return out(r.data, r.status);
    }

    case 'approve': {
      if (!args[0]) { console.error('Usage: anyagent ctl approve <task_id> [approve|deny|trust]'); return 1; }
      const decision = args[1] ?? 'approve';
      const r = await adminRequest(opts.socketPath, 'POST', `/v1/tasks/${encodeURIComponent(args[0])}/approve`, { decision });
      return out(r.data, r.status);
    }

    case 'policy': {
      const sub = args[0] ?? 'list';
      if (sub === 'list') {
        const r = await adminRequest(opts.socketPath, 'GET', '/v1/policies');
        return out(r.data, r.status);
      }
      if (sub === 'add') {
        const action = args[1];
        if (action !== 'allow' && action !== 'require_approval' && action !== 'deny') {
          console.error('Usage: anyagent ctl policy add <allow|require_approval|deny> [--surface S] [--agent A] [--principal P] [--priority N] [--desc D]');
          return 1;
        }
        const r = await adminRequest(opts.socketPath, 'POST', '/v1/policies', {
          action,
          surface: getFlag(args, '--surface') ?? '*',
          agentPattern: getFlag(args, '--agent') ?? '*',
          principalPattern: getFlag(args, '--principal') ?? '*',
          priority: parseInt(getFlag(args, '--priority') ?? '100', 10),
          description: getFlag(args, '--desc') ?? '',
        });
        return out(r.data, r.status);
      }
      if (sub === 'delete' && args[1]) {
        const r = await adminRequest(opts.socketPath, 'DELETE', `/v1/policies/${encodeURIComponent(args[1])}`);
        return out(r.data, r.status);
      }
      console.error('Usage: anyagent ctl policy [list | add ... | delete <id>]');
      return 1;
    }

    case 'review': {
      const sub = args[0] ?? 'list';
      if (sub === 'list') {
        const r = await adminRequest(opts.socketPath, 'GET', '/v1/reviews');
        return out(r.data, r.status);
      }
      if ((sub === 'approve' || sub === 'reject') && args[1]) {
        const r = await adminRequest(
          opts.socketPath,
          'POST',
          `/v1/reviews/${encodeURIComponent(args[1])}/${sub}`,
          args[2] ? { definitionHash: args[2] } : {},
        );
        return out(r.data, r.status);
      }
      console.error('Usage: anyagent ctl review [list | approve <id> [hash] | reject <id> [hash]]');
      return 1;
    }

    case 'pair': {
      const hubUrl = getFlag(args, '--hub-url');
      const r = await adminRequest<{ code: string; uri: string; hubFingerprint: string; expiresAt: string }>(
        opts.socketPath,
        'POST',
        '/v1/pair',
        hubUrl ? { hubUrl } : {},
      );
      if (opts.json || r.status >= 400) return out(r.data, r.status);
      return out(
        `Pair code:   ${r.data.code}\nJoin URI:    ${r.data.uri}\nFingerprint: ${r.data.hubFingerprint}\nExpires:     ${r.data.expiresAt}\n\nOn worker:\n  anyagent worker join ${r.data.uri}`
      );
    }

    case 'token': {
      const sub = args[0] ?? 'list';
      if (sub === 'list') {
        const r = await adminRequest(opts.socketPath, 'GET', '/v1/tokens');
        return out(r.data, r.status);
      }
      if (sub === 'create' && args[1]) {
        const agentsRaw = getFlag(args, '--agents');
        const r = await adminRequest(opts.socketPath, 'POST', '/v1/tokens', {
          label: args[1],
          agents: agentsRaw ? agentsRaw.split(',').map(s => s.trim()).filter(Boolean) : undefined,
          readonly: args.includes('--readonly'),
          allowContext: args.includes('--allow-context'),
        });
        return out(r.data, r.status);
      }
      if (sub === 'revoke' && args[1]) {
        const r = await adminRequest(opts.socketPath, 'DELETE', `/v1/tokens/${encodeURIComponent(args[1])}`);
        return out(r.data, r.status);
      }
      console.error('Usage: anyagent ctl token [list | create <label> [--agents a,b] [--readonly] [--allow-context] | revoke <label>]');
      return 1;
    }

    case 'revoke': {
      if (!args[0]) { console.error('Usage: anyagent ctl revoke <node_id>'); return 1; }
      const r = await adminRequest(opts.socketPath, 'POST', `/v1/workers/${encodeURIComponent(args[0])}/revoke`);
      return out(r.data, r.status);
    }

    case 'audit': {
      const limit = getFlag(args, '--limit') ?? '50';
      const r = await adminRequest(opts.socketPath, 'GET', `/v1/audit?limit=${encodeURIComponent(limit)}`);
      return out(r.data, r.status);
    }

    case 'logs': {
      return await streamEvents(opts.socketPath, opts.json);
    }

    case 'console-link': {
      const baseUrl = getFlag(args, '--url');
      const r = await adminRequest<{ url?: string; expiresAt?: string; error?: string }>(
        opts.socketPath,
        'POST',
        '/v1/console/magic-link',
        baseUrl ? { baseUrl } : {},
      );
      if (opts.json || r.status >= 400) return out(r.data, r.status);
      console.log(`Console login link (single-use, expires ${r.data.expiresAt ?? ''}):`);
      console.log(`  ${r.data.url ?? ''}`);
      return 0;
    }

    case 'council': {
      const agentsRaw = getFlag(args, '--agents');
      const judge = getFlag(args, '--judge');
      const project = getFlag(args, '--project');
      const cwdArg = getFlag(args, '--cwd');
      const verifyRaw = getFlag(args, '--verify');
      const timeoutStr = getFlag(args, '--timeout');
      const syncDirty = args.includes('--sync');
      const worktree = syncDirty || args.includes('--worktree');
      const verifyCmd = verifyRaw ? splitVerifyCommand(verifyRaw) : undefined;
      const timeoutMs = timeoutStr ? parseInt(timeoutStr, 10) : undefined;
      const promptParts: string[] = [];
      for (let i = 0; i < args.length; i++) {
        if (['--agents', '--judge', '--project', '--cwd', '--verify', '--timeout'].includes(args[i]!)) { i++; continue; }
        if (args[i] === '--sync' || args[i] === '--worktree') continue;
        promptParts.push(args[i]!);
      }
      const prompt = promptParts.join(' ').trim();
      if (!prompt) {
        console.error('Usage: anyagent ctl council <prompt...> [--agents a,b] [--judge j] [--sync] [--worktree] [--verify "<cmd>"] [--cwd dir] [--timeout ms]');
        return 1;
      }
      let basePatch: string | undefined;
      if (syncDirty) {
        const cap = captureLocalDirtyPatch(cwdArg ? resolve(cwdArg) : process.cwd());
        if (cap.patch.trim()) basePatch = cap.patch;
      }
      const r = await adminRequest(opts.socketPath, 'POST', '/v1/council', {
        prompt,
        agents: agentsRaw ? agentsRaw.split(',').map(s => s.trim()).filter(Boolean) : undefined,
        judge,
        project,
        ...(cwdArg ? { cwd: cwdArg } : {}),
        ...(worktree ? { worktree: true } : {}),
        ...(verifyCmd && verifyCmd.length > 0 ? { verifyCmd } : {}),
        ...(basePatch ? { basePatch } : {}),
        ...(timeoutMs && Number.isFinite(timeoutMs) ? { timeoutMs } : {}),
      });
      return out(r.data, r.status);
    }

    case 'fallback': {
      const agentsRaw = getFlag(args, '--agents');
      const project = getFlag(args, '--project');
      const promptParts: string[] = [];
      for (let i = 0; i < args.length; i++) {
        if (['--agents', '--project'].includes(args[i])) { i++; continue; }
        promptParts.push(args[i]);
      }
      const prompt = promptParts.join(' ').trim();
      if (!prompt) { console.error('Usage: anyagent ctl fallback <prompt...> [--agents a,b]'); return 1; }
      const r = await adminRequest(opts.socketPath, 'POST', '/v1/fallback', {
        prompt,
        agents: agentsRaw ? agentsRaw.split(',').map(s => s.trim()).filter(Boolean) : undefined,
        project,
      });
      return out(r.data, r.status);
    }

    case 'memory': {
      const sub = args[0] ?? 'list';
      const project = getFlag(args, '--project') ?? 'default';
      if (sub === 'list') {
        const r = await adminRequest(opts.socketPath, 'GET', `/v1/memory?project=${encodeURIComponent(project)}`);
        return out(r.data, r.status);
      }
      if (sub === 'search' && args[1]) {
        const r = await adminRequest(opts.socketPath, 'GET', `/v1/memory?project=${encodeURIComponent(project)}&q=${encodeURIComponent(args[1])}`);
        return out(r.data, r.status);
      }
      if (sub === 'save' && args[1] && args[2]) {
        const tagsRaw = getFlag(args, '--tags');
        const r = await adminRequest(opts.socketPath, 'POST', '/v1/memory', {
          project,
          key: args[1],
          value: args[2],
          tags: tagsRaw ? tagsRaw.split(',').map(s => s.trim()).filter(Boolean) : [],
        });
        return out(r.data, r.status);
      }
      if (sub === 'delete' && args[1]) {
        const r = await adminRequest(opts.socketPath, 'DELETE', `/v1/memory?project=${encodeURIComponent(project)}&key=${encodeURIComponent(args[1])}`);
        return out(r.data, r.status);
      }
      console.error('Usage: anyagent ctl memory [list|search <q>|save <key> <value>|delete <key>] [--project p]');
      return 1;
    }

    case 'schedule': {
      const sub = args[0] ?? 'list';
      if (sub === 'list') {
        const r = await adminRequest(opts.socketPath, 'GET', '/v1/schedules');
        return out(r.data, r.status);
      }
      if (sub === 'add' && args[1] && args[2]) {
        const kind = getFlag(args, '--kind') ?? 'task';
        const agent = getFlag(args, '--agent') ?? 'route';
        const prompt = getFlag(args, '--prompt') ?? args.slice(3).join(' ');
        const r = await adminRequest(opts.socketPath, 'POST', '/v1/schedules', {
          name: args[1],
          cronExpr: args[2],
          kind,
          payload: { agent, intent: prompt, prompt },
        });
        return out(r.data, r.status);
      }
      if (sub === 'run' && args[1]) {
        const r = await adminRequest(opts.socketPath, 'POST', `/v1/schedules/${encodeURIComponent(args[1])}/run`);
        return out(r.data, r.status);
      }
      if (sub === 'delete' && args[1]) {
        const r = await adminRequest(opts.socketPath, 'DELETE', `/v1/schedules/${encodeURIComponent(args[1])}`);
        return out(r.data, r.status);
      }
      console.error('Usage: anyagent ctl schedule [list|add <name> "<cron>" --prompt "..."|run <id>|delete <id>]');
      return 1;
    }

    case 'privacy': {
      if (!args[0]) {
        const r = await adminRequest(opts.socketPath, 'GET', '/v1/privacy');
        return out(r.data, r.status);
      }
      const r = await adminRequest(opts.socketPath, 'POST', '/v1/privacy', { mode: args[0] });
      return out(r.data, r.status);
    }

    case 'receipts': {
      const sub = args[0] ?? 'verify';
      if (sub === 'verify') {
        const r = await adminRequest(opts.socketPath, 'POST', '/v1/receipts/verify');
        return out(r.data, r.status);
      }
      const r = await adminRequest(opts.socketPath, 'GET', '/v1/receipts');
      return out(r.data, r.status);
    }

    case 'pause':
    case 'resume':
    case 'panic': {
      const r = await adminRequest(opts.socketPath, 'POST', `/v1/${cmd}`);
      return out(r.data, r.status);
    }

    default:
      console.error(`[ctl] Unknown subcommand "${cmd}". Run "anyagent ctl --help".`);
      return 1;
  }
}
