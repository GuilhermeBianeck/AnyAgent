/**
 * runWorker() — the worker's actual lifecycle, as an importable function.
 *
 * Split from index.ts so the unified SEA binary (`anyagent worker`) can call
 * into the same code without triggering top-level side effects at import time.
 *
 * Configuration precedence is unchanged from the original index.ts:
 *   CLI args  >  env vars  >  defaults
 *
 * Args can come from process.argv (default) or an explicit argv passed in —
 * the latter is useful if a subcommand wants to strip its own flag first.
 */

import 'dotenv/config';
import { createWorker } from '@anyagent/sdk';
import type { AgentDef, WorkerConfig, SpawnParams } from '@anyagent/sdk';
import { spawnTerminal, TerminalSession } from './terminal.js';

export interface LocalAgentConfig extends AgentDef {
  envAllowlist?: string[];
}

export interface RunWorkerOptions {
  /** argv slice to parse flags from. Defaults to process.argv. */
  argv?: string[];
  /** If set, print help + exit cleanly when --help is passed (default true). */
  allowHelp?: boolean;
  /** Optional abort signal to trigger graceful shutdown programmatically. */
  signal?: AbortSignal;
}

export function parseWorkerAgents(raw: string): LocalAgentConfig[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid WORKER_AGENTS / --agents JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!Array.isArray(parsed)) {
    throw new Error('Invalid WORKER_AGENTS / --agents: expected a JSON array');
  }
  return parsed.map((entry, idx) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`Invalid agent entry at index ${idx}: expected an object`);
    }
    const a = entry as Record<string, unknown>;
    if (typeof a.name !== 'string' || !a.name.trim()) {
      throw new Error(`Invalid agent entry at index ${idx}: missing non-empty "name"`);
    }
    if (typeof a.binary !== 'string' || !a.binary.trim()) {
      throw new Error(`Invalid agent entry "${a.name}": missing non-empty "binary"`);
    }
    if (a.args !== undefined && (!Array.isArray(a.args) || !a.args.every(x => typeof x === 'string'))) {
      throw new Error(`Invalid agent entry "${a.name}": "args" must be an array of strings`);
    }
    if (a.capabilities !== undefined && (!Array.isArray(a.capabilities) || !a.capabilities.every(x => typeof x === 'string'))) {
      throw new Error(`Invalid agent entry "${a.name}": "capabilities" must be an array of strings`);
    }
    if (a.envAllowlist !== undefined && (!Array.isArray(a.envAllowlist) || !a.envAllowlist.every(x => typeof x === 'string'))) {
      throw new Error(`Invalid agent entry "${a.name}": "envAllowlist" must be an array of strings`);
    }
    return {
      name: a.name.trim(),
      binary: a.binary.trim(),
      args: (a.args as string[] | undefined) ?? [],
      description: typeof a.description === 'string' ? a.description : '',
      capabilities: (a.capabilities as string[] | undefined) ?? [],
      contextAware: typeof a.contextAware === 'boolean' ? a.contextAware : undefined,
      envAllowlist: a.envAllowlist as string[] | undefined,
    };
  });
}

function sameStringArray(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/**
 * Worker-local spawn resolution (SEC-03).
 * Never execute arbitrary hub-supplied args or undeclared binaries:
 *   1. If hub supplies `agentName`, resolve that local agent and verify
 *      `binary` and (if present) `args` match the worker's local declaration.
 *   2. Otherwise, require an exact `(binary, args)` match in local config.
 * Always returns copies of the worker-local `binary` and `args`.
 */
export function resolveSpawnSpec(
  localAgents: LocalAgentConfig[],
  params: SpawnParams,
): { agent: LocalAgentConfig; binary: string; args: string[] } | { error: string } {
  const requestedArgs = params.args ?? [];
  if (params.agentName) {
    const match = localAgents.find(a => a.name === params.agentName);
    if (!match) {
      return { error: `Spawn rejected: agent "${params.agentName}" is not declared on this worker` };
    }
    if (params.binary && match.binary !== params.binary) {
      return { error: `Spawn rejected: binary mismatch for agent "${params.agentName}"` };
    }
    if (params.args !== undefined && !sameStringArray(match.args, requestedArgs)) {
      return { error: `Spawn rejected: args mismatch for agent "${params.agentName}"` };
    }
    return { agent: match, binary: match.binary, args: [...match.args] };
  }

  const exact = localAgents.find(a => a.binary === params.binary && sameStringArray(a.args, requestedArgs));
  if (!exact) {
    return { error: `Spawn rejected: (${params.binary}, args) does not match any declared agent on this worker` };
  }
  return { agent: exact, binary: exact.binary, args: [...exact.args] };
}

function getArg(argv: string[], flag: string): string | undefined {
  const idx = argv.indexOf(flag);
  return idx !== -1 && idx + 1 < argv.length ? argv[idx + 1] : undefined;
}

export async function runWorker(opts: RunWorkerOptions = {}): Promise<void> {
  const argv = opts.argv ?? process.argv;
  const allowHelp = opts.allowHelp !== false;

  // --doctor is handled upstream (worker/src/index.ts) or via `anyagent doctor`.
  // Help flag
  if (allowHelp && (argv.includes('--help') || argv.includes('-h'))) {
    console.log(`
AnyAgent Worker — connect this machine to your hub

Usage:
  anyagent worker [options]                 (single-binary form)
  node worker/dist/index.js [options]       (source form)

Options:
  --hub <url>       Hub WebSocket URL (default: ws://localhost:8080)
  --pair <code>     Pairing code from /pair command (first-time only)
  --secret <token>  WS_SECRET to match hub (if hub requires it)
  --name <name>     Worker display name
  --desc <text>     Worker description
  --agents <json>   Agent declarations as JSON array
  --doctor          Self-check: validate env, agents, hub DNS, and exit
  -h, --help        Show this help

Environment variables (overridden by CLI args):
  HUB_URL, PAIR_CODE, WS_SECRET, WORKER_NAME, WORKER_DESCRIPTION, WORKER_AGENTS

Example:
  anyagent worker --hub ws://192.168.1.5:8080 --pair ABC123 --name my-server \\
    --agents '[{"name":"claude","binary":"claude","args":[],"capabilities":["coding"]}]'
`);
    return;
  }

  const HUB_URL = getArg(argv, '--hub') ?? process.env.HUB_URL ?? 'ws://localhost:8080';
  const PAIR_CODE = getArg(argv, '--pair') ?? process.env.PAIR_CODE;
  const WS_SECRET = getArg(argv, '--secret') ?? process.env.WS_SECRET;
  const WORKER_NAME = getArg(argv, '--name') ?? process.env.WORKER_NAME ?? '';
  const WORKER_DESC = getArg(argv, '--desc') ?? process.env.WORKER_DESCRIPTION ?? '';
  const WORKER_AGENTS_RAW = getArg(argv, '--agents') ?? process.env.WORKER_AGENTS;

  if (PAIR_CODE) process.env.PAIR_CODE = PAIR_CODE;
  if (WS_SECRET) process.env.WS_SECRET = WS_SECRET;

  let localAgents: LocalAgentConfig[] = [];
  if (WORKER_AGENTS_RAW) {
    // Fail closed on malformed JSON instead of connecting with agents: [] and
    // wiping registered agents on the hub (UX-14).
    localAgents = parseWorkerAgents(WORKER_AGENTS_RAW);
  }

  // Strip worker-local envAllowlist before declaring to the hub.
  const config: WorkerConfig = {
    name: WORKER_NAME,
    description: WORKER_DESC,
    agents: localAgents.map(({ envAllowlist: _envAllowlist, ...wireAgent }) => wireAgent),
  };

  let activeTerminal: TerminalSession | null = null;

  console.log(`[worker] Connecting to hub: ${HUB_URL}`);
  console.log(`[worker] Declared agents: ${localAgents.map(a => `${a.name}(${a.binary})`).join(', ') || '(none)'}`);

  const worker = createWorker(HUB_URL, config, {
    onSpawn(params: SpawnParams) {
      const resolved = resolveSpawnSpec(localAgents, params);
      if ('error' in resolved) {
        console.warn(`[worker] ${resolved.error}`);
        worker.sendSpawnResult(false, undefined, resolved.error);
        return;
      }

      const spawnedTaskId = params.taskId;
      try {
        const session = spawnTerminal(
          resolved.binary,
          resolved.args,
          (data: Buffer) => worker.sendRawOutput(data),
          (code: number) => {
            if (activeTerminal === session) {
              activeTerminal = null;
            }
            worker.sendExit(code, spawnedTaskId);
          },
          { envAllowlist: resolved.agent.envAllowlist },
        );
        activeTerminal = session;
        worker.sendSpawnResult(true, session.pid);
        if (params.context) {
          session.write(params.context + '\n');
          // One-shot MCP/A2A tasks expect stdin EOF (Ctrl+D) so CLIs like
          // `claude -p` and `codex exec -` start processing. Interactive TTY
          // sessions (`params.interactive === true`) stay open for follow-up input.
          if (!params.interactive) {
            session.write('\x04');
          }
        }
      } catch (err: unknown) {
        // Surface the real error so SEA-asset-load / binary-missing failures
        // don't look like generic "Spawn failed" in the hub. Report once via
        // spawn_result (hub marks the task failed and drains the queue).
        const msg = err instanceof Error ? err.message : String(err);
        console.error('[worker] spawn error:', msg);
        if (err instanceof Error && err.stack) console.error(err.stack);
        worker.sendSpawnResult(false, undefined, msg);
      }
    },

    onKill() {
      if (activeTerminal) {
        activeTerminal.kill();
        activeTerminal = null;
      }
    },

    onResize(cols: number, rows: number) {
      activeTerminal?.resize(cols, rows);
    },

    onInput(data: string) {
      activeTerminal?.write(data);
    },
  });

  // Resolve cleanly on SIGINT/SIGTERM (or opts.signal) and tear down both
  // the active child PTY and WebSocket client so the process exits promptly (RT-06).
  await new Promise<void>((resolvePromise) => {
    let settled = false;
    const shutdown = (): void => {
      if (settled) return;
      settled = true;
      process.off('SIGINT', shutdown);
      process.off('SIGTERM', shutdown);
      opts.signal?.removeEventListener('abort', shutdown);
      if (activeTerminal) {
        activeTerminal.kill();
        activeTerminal = null;
      }
      worker.close();
      resolvePromise();
    };
    if (opts.signal?.aborted) {
      shutdown();
      return;
    }
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    opts.signal?.addEventListener('abort', shutdown, { once: true });
  });
}
