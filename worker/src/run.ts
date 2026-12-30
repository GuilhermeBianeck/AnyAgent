/**
 * runWorker() — Universal 4-Driver Worker Lifecycle (Phase 1 — P1.2).
 *
 * Configuration precedence:
 *   CLI args  >  anyagent.yaml (if present)  >  env vars (.env)  >  defaults
 *
 * Drivers:
 *   - exec (default for anyagent.yaml): child_process.spawn + OS sandbox + JSON-stream progress
 *   - pty  (default for legacy WORKER_AGENTS JSON so existing raw-TTY flows keep working seamlessly):
 *          node-pty + resize + interactive sessions
 *   - http: native streaming Ollama / OpenAI-compat / ComfyUI / REST
 *   - mcp-proxy: outbound remote stdio / localhost HTTP MCP tool federation
 */

import 'dotenv/config';
import { createWorker } from '@anyagent/sdk';
import type { WorkerConfig, SpawnParams, AgentDriver } from '@anyagent/sdk';
import {
  loadWorkerYamlIfPresent,
  normalizeAgentEntry,
  parseJoinUri,
  writeJoinEnv,
  type LocalAgentConfig,
} from './config.js';
import { applyRecipesToYaml } from './recipes.js';
import { spawnExecDriver } from './drivers/exec.js';
import { spawnPtyDriver } from './drivers/pty.js';
import { spawnHttpDriver } from './drivers/http.js';
import { McpProxyClient } from './drivers/mcp-proxy.js';
import type { DriverCallbacks, DriverHandle } from './drivers/types.js';

export type { LocalAgentConfig };

export interface RunWorkerOptions {
  /** argv slice to parse flags from. Defaults to process.argv. */
  argv?: string[];
  /** If set, print help + exit cleanly when --help is passed (default true). */
  allowHelp?: boolean;
  /** Optional abort signal to trigger graceful shutdown programmatically. */
  signal?: AbortSignal;
}

/**
 * Parse legacy `WORKER_AGENTS` / `--agents` JSON array (fail-closed, UX-14).
 * Defaults legacy entries without an explicit `driver` field to `'pty'` so
 * existing raw-TTY deployments & tests stay 100% backward compatible, while
 * `anyagent.yaml` entries default to `'exec'`.
 */
export function parseWorkerAgents(raw: string, defaultDriver: AgentDriver = 'pty'): LocalAgentConfig[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid WORKER_AGENTS / --agents JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!Array.isArray(parsed)) {
    throw new Error('Invalid WORKER_AGENTS / --agents: expected a JSON array');
  }
  return parsed.map((entry, idx) => normalizeAgentEntry(entry, idx, defaultDriver));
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

/**
 * Look up a specific active DriverHandle by `taskId` or `executionId`.
 * When `taskId` or `executionId` is supplied, returns ONLY the matching handle
 * (or `undefined` if already exited) so PTY stdin / Ctrl+C never broadcasts
 * across unrelated concurrent tasks.
 */
export function findScopedHandle(
  activeHandles: ReadonlyMap<string, DriverHandle>,
  taskId?: string,
  executionId?: string,
): { key: string; handle: DriverHandle } | undefined {
  if (executionId) {
    const direct = activeHandles.get(executionId);
    if (direct) return { key: executionId, handle: direct };
    for (const [key, handle] of activeHandles) {
      if (handle.executionId === executionId) return { key, handle };
    }
  }
  if (taskId) {
    const direct = activeHandles.get(taskId);
    if (direct) return { key: taskId, handle: direct };
    for (const [key, handle] of activeHandles) {
      if (handle.taskId === taskId) return { key, handle };
    }
  }
  return undefined;
}

/**
 * Route incoming PTY stdin data to active handle(s).
 * Strictly task-scoped whenever `taskId` or `executionId` is provided.
 */
export function routeStdinToHandles(
  activeHandles: ReadonlyMap<string, DriverHandle>,
  data: string,
  taskId?: string,
  executionId?: string,
): number {
  if (taskId || executionId) {
    const found = findScopedHandle(activeHandles, taskId, executionId);
    if (!found) return 0;
    found.handle.write?.(data);
    return 1;
  }
  let count = 0;
  for (const h of activeHandles.values()) {
    if (h.write) {
      h.write(data);
      count++;
    }
  }
  return count;
}

export async function runWorker(opts: RunWorkerOptions = {}): Promise<void> {
  const argv = opts.argv ?? process.argv;
  const allowHelp = opts.allowHelp !== false;

  // Handle `worker join anyagent://join/<token> [--recipe ollama,codex]` (single-URI onboarding, P1.2 + P3.2)
  const joinIdx = argv.indexOf('join');
  const recipeFlag = getArg(argv, '--recipe');
  const configPathArg = getArg(argv, '--config');
  if (joinIdx >= 0 && argv[joinIdx + 1]?.startsWith('anyagent://join/')) {
    const uri = argv[joinIdx + 1];
    const parsed = parseJoinUri(uri);
    const envPath = writeJoinEnv(parsed);
    process.env.HUB_URL = parsed.url;
    process.env.PAIR_CODE = parsed.code;
    process.env.HUB_FINGERPRINT = parsed.hubFingerprint;
    if (parsed.wsSecret) process.env.WS_SECRET = parsed.wsSecret;
    delete process.env.NODE_ID;
    delete process.env.PRIVATE_KEY_HEX;
    console.log(`[worker] Configured join offer from ${parsed.url} (fingerprint ${parsed.hubFingerprint.slice(0, 12)}…) in ${envPath}`);
    if (recipeFlag) {
      const targetYaml = configPathArg ?? 'anyagent.yaml';
      const names = recipeFlag.split(',').map(s => s.trim()).filter(Boolean);
      const applied = applyRecipesToYaml(names, targetYaml, {
        hubUrl: parsed.url,
        hubFingerprint: parsed.hubFingerprint,
      });
      console.log(`[worker] Applied verified recipe(s) [${applied.appliedRecipes.join(', ')}] → ${applied.path}`);
    }
    if (argv.includes('--no-start')) return;
  } else if (recipeFlag && !argv.includes('--help') && !argv.includes('-h')) {
    const targetYaml = configPathArg ?? 'anyagent.yaml';
    const names = recipeFlag.split(',').map(s => s.trim()).filter(Boolean);
    const applied = applyRecipesToYaml(names, targetYaml);
    console.log(`[worker] Applied verified recipe(s) [${applied.appliedRecipes.join(', ')}] → ${applied.path}`);
  }

  // Help flag
  if (allowHelp && (argv.includes('--help') || argv.includes('-h'))) {
    console.log(`
AnyAgent Worker — connect this machine to your hub

Usage:
  anyagent worker [options]                 (single-binary form)
  anyagent worker join anyagent://join/...  (single-URI pairing + start)
  node worker/dist/index.js [options]       (source form)

Options:
  --config <path>   Path to declarative anyagent.yaml (default: ./anyagent.yaml)
  --recipe <a,b>    Apply SHA-256 verified recipes (e.g. ollama,codex) into anyagent.yaml
  --hub <url>       Hub WebSocket URL (default: ws://localhost:8080)
  --pair <code>     Pairing code from hub (first-time only)
  --secret <token>  WS_SECRET to match hub (if hub requires it)
  --name <name>     Worker display name
  --desc <text>     Worker description
  --agents <json>   Legacy agent declarations as JSON array
  --doctor          Self-check: validate config, sandbox, agents, hub DNS, and exit
  -h, --help        Show this help

Environment variables:
  ANYAGENT_CONFIG, HUB_URL, HUB_FINGERPRINT, PAIR_CODE, WS_SECRET, REQUIRE_TLS,
  WORKER_NAME, WORKER_DESCRIPTION, WORKER_AGENTS, WORKER_ENV_ALLOWLIST
`);
    return;
  }

  const yamlSettings = loadWorkerYamlIfPresent(configPathArg);

  const HUB_URL = getArg(argv, '--hub') ?? process.env.HUB_URL ?? yamlSettings?.hubUrl ?? 'ws://localhost:8080';
  const PAIR_CODE = getArg(argv, '--pair') ?? process.env.PAIR_CODE;
  const WS_SECRET = getArg(argv, '--secret') ?? process.env.WS_SECRET ?? yamlSettings?.wsSecret;
  const WORKER_NAME = getArg(argv, '--name') ?? process.env.WORKER_NAME ?? yamlSettings?.name ?? '';
  const WORKER_DESC = getArg(argv, '--desc') ?? process.env.WORKER_DESCRIPTION ?? yamlSettings?.description ?? '';
  const WORKER_AGENTS_RAW = getArg(argv, '--agents') ?? process.env.WORKER_AGENTS;

  if (PAIR_CODE) process.env.PAIR_CODE = PAIR_CODE;
  if (WS_SECRET) process.env.WS_SECRET = WS_SECRET;

  let localAgents: LocalAgentConfig[] = [];
  const mcpProxies = new Map<string, McpProxyClient>();

  if (yamlSettings) {
    console.log(`[worker] Loaded declarative config: ${yamlSettings.sourcePath}`);
    localAgents = [...yamlSettings.agents];
    // Initialize any mcp-proxy entries and discover their local MCP tools
    for (const proxySpec of yamlSettings.mcpProxies) {
      const proxy = new McpProxyClient(proxySpec);
      mcpProxies.set(proxySpec.key, proxy);
      const discovered = await proxy.discoverAgents();
      console.log(`[worker] mcp-proxy "${proxySpec.key}" discovered ${discovered.length} tool(s): ${discovered.map(d => d.name).join(', ') || '(none)'}`);
      localAgents.push(...discovered);
    }
  } else if (WORKER_AGENTS_RAW) {
    // Fail closed on malformed JSON instead of connecting with agents: [] (UX-14).
    localAgents = parseWorkerAgents(WORKER_AGENTS_RAW, 'pty');
  }

  // Strip worker-local fields (envAllowlist, http secrets, mcp command, cwd) before declaring to Hub.
  const toWireAgents = (list: LocalAgentConfig[]): WorkerConfig['agents'] =>
    list.map((a) => ({
      name: a.name,
      binary: a.binary,
      args: a.args,
      description: a.description,
      capabilities: a.capabilities,
      contextAware: a.contextAware,
      driver: a.driver,
      concurrency: a.concurrency,
      resourceLock: a.resourceLock,
      sandbox: a.sandbox,
      inputSchema: a.inputSchema,
    }));

  const config: WorkerConfig = {
    name: WORKER_NAME,
    description: WORKER_DESC,
    maxConcurrency: yamlSettings?.maxConcurrency ?? 1,
    hubFingerprint: process.env.HUB_FINGERPRINT ?? yamlSettings?.hubFingerprint,
    requireTls: yamlSettings?.requireTls,
    agents: toWireAgents(localAgents),
  };

  // Multi-slot active executions map (key = executionId || taskId || 'default')
  const activeHandles = new Map<string, DriverHandle>();

  console.log(`[worker] Connecting to hub: ${HUB_URL} (maxConcurrency=${config.maxConcurrency})`);
  console.log(`[worker] Declared agents: ${localAgents.map(a => `${a.name}[${a.driver}]`).join(', ') || '(none)'}`);

  const worker = createWorker(HUB_URL, config, {
    onSpawn(params: SpawnParams) {
      const resolved = resolveSpawnSpec(localAgents, params);
      if ('error' in resolved) {
        console.warn(`[worker] ${resolved.error}`);
        worker.sendSpawnResult(false, undefined, resolved.error, params.taskId, params.executionId);
        return;
      }

      const { agent } = resolved;
      const spawnedTaskId = params.taskId;
      const spawnedExecId = params.executionId;
      const handleKey = spawnedExecId ?? spawnedTaskId ?? 'default';

      let exited = false;
      const callbacks: DriverCallbacks = {
        onSpawned(pid) {
          worker.sendSpawnResult(true, pid, undefined, spawnedTaskId, spawnedExecId);
        },
        onChunk(stream, text) {
          if (spawnedTaskId && agent.driver !== 'pty') {
            worker.sendChunk(spawnedTaskId, stream, text, spawnedExecId);
          }
        },
        onRawOutput(buf) {
          worker.sendRawOutput(buf);
        },
        onStatus(text) {
          worker.sendStatus(text, spawnedTaskId, spawnedExecId);
        },
        onProgress(current, total, label) {
          worker.sendProgress(current, total, label, spawnedTaskId, spawnedExecId);
        },
        onResult(markdown, extra) {
          worker.sendResult(markdown, spawnedTaskId, spawnedExecId, extra);
        },
        onError(message) {
          worker.sendError(message, spawnedTaskId, spawnedExecId);
        },
        onExit(code) {
          if (exited) return;
          exited = true;
          activeHandles.delete(handleKey);
          worker.sendExit(code, spawnedTaskId, spawnedExecId);
        },
      };

      try {
        let handle: DriverHandle;
        const normalizedVerifyCmd = Array.isArray(params.verifyCmd)
          ? params.verifyCmd
          : typeof params.verifyCmd === 'string' && params.verifyCmd.trim()
            ? params.verifyCmd.trim().split(/\s+/)
            : undefined;
        if (agent.driver === 'exec') {
          handle = spawnExecDriver(
            {
              agent,
              taskId: spawnedTaskId,
              executionId: spawnedExecId,
              context: params.context,
              cwd: params.cwd,
              worktree: params.worktree,
              verifyCmd: normalizedVerifyCmd,
              basePatch: params.basePatch,
              sessionId: params.sessionId,
              resumeSessionId: params.resumeSessionId,
            },
            callbacks,
          );
        } else if (agent.driver === 'pty') {
          handle = spawnPtyDriver(
            { agent, taskId: spawnedTaskId, executionId: spawnedExecId, context: params.context, cwd: params.cwd, interactive: params.interactive },
            callbacks,
          );
        } else if (agent.driver === 'http') {
          handle = spawnHttpDriver(
            { agent, taskId: spawnedTaskId, executionId: spawnedExecId, context: params.context, toolArgs: params.toolArgs },
            callbacks,
          );
        } else if (agent.driver === 'mcp-proxy') {
          const proxy = agent.mcpProxyKey ? mcpProxies.get(agent.mcpProxyKey) : undefined;
          if (!proxy) throw new Error(`No mcp-proxy server initialized for "${agent.name}"`);
          handle = proxy.invokeTool(
            agent,
            { taskId: spawnedTaskId, executionId: spawnedExecId, context: params.context, toolArgs: params.toolArgs },
            callbacks,
          );
        } else {
          throw new Error(`Unsupported driver: ${String(agent.driver)}`);
        }
        activeHandles.set(handleKey, handle);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error('[worker] spawn error:', msg);
        if (err instanceof Error && err.stack) console.error(err.stack);
        worker.sendSpawnResult(false, undefined, msg, spawnedTaskId, spawnedExecId);
      }
    },

    onKill(executionId?: string, taskId?: string) {
      if (executionId || taskId) {
        const found = findScopedHandle(activeHandles, taskId, executionId);
        if (found) {
          activeHandles.delete(found.key);
          found.handle.kill();
        }
        return;
      }
      for (const [k, h] of [...activeHandles]) {
        activeHandles.delete(k);
        h.kill();
      }
    },

    onResize(cols: number, rows: number, executionId?: string, taskId?: string) {
      if (executionId || taskId) {
        findScopedHandle(activeHandles, taskId, executionId)?.handle.resize?.(cols, rows);
        return;
      }
      for (const h of activeHandles.values()) {
        h.resize?.(cols, rows);
      }
    },

    onInput(data: string, taskId?: string, executionId?: string) {
      routeStdinToHandles(activeHandles, data, taskId, executionId);
    },
  });

  // Resolve cleanly on SIGINT/SIGTERM (or opts.signal) and tear down all active
  // executions, MCP proxy children, and WebSocket client promptly (RT-06).
  await new Promise<void>((resolvePromise) => {
    let settled = false;
    const shutdown = (): void => {
      if (settled) return;
      settled = true;
      process.off('SIGINT', shutdown);
      process.off('SIGTERM', shutdown);
      opts.signal?.removeEventListener('abort', shutdown);
      for (const [k, h] of [...activeHandles]) {
        activeHandles.delete(k);
        h.kill();
      }
      for (const proxy of mcpProxies.values()) {
        proxy.close();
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
