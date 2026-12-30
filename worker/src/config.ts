/**
 * Declarative `anyagent.yaml` config loader + single-URI Join parser (Phase 1 — P1.2).
 *
 * Precedence:
 *   1. Explicit `--config <path>` or `ANYAGENT_CONFIG`
 *   2. `./anyagent.yaml` or `./anyagent.yml` in cwd
 *   3. Legacy `--agents` / `WORKER_AGENTS` JSON in `.env` (backward compatible)
 *
 * Always fails closed on malformed YAML or schema errors — never silently
 * connects with `agents: []` and wipes Hub registrations.
 */

import { existsSync, readFileSync, writeFileSync, chmodSync } from 'fs';
import { join, resolve } from 'path';
import YAML from 'yaml';
import type { AgentDef, AgentDriver, SandboxLevel } from '@anyagent/sdk';

export interface HttpDriverConfig {
  url: string;
  method?: string;
  format?: 'ollama' | 'openai' | 'comfyui' | 'raw';
  model?: string;
  headers?: Record<string, string>;
  /** Map of HTTP header name -> worker-local env var name (secrets never leave worker). */
  headersEnv?: Record<string, string>;
  stream?: boolean;
}

export interface McpProxyConfig {
  /** Local stdio MCP server command (mutually exclusive with `url`). */
  command?: string;
  args?: string[];
  cwd?: string;
  envAllowlist?: string[];
  /** Local Streamable HTTP MCP server URL (e.g. http://127.0.0.1:8787/mcp). */
  url?: string;
  headersEnv?: Record<string, string>;
  /** Tool name prefix exposed to Hub (defaults to entry `name`). */
  prefix?: string;
}

export interface ContainerSandboxConfig {
  /** OCI container image (e.g. `node:22-alpine`, `python:3.12-slim`). Required when `sandbox: container`. */
  image: string;
  /** Runtime override: auto (default) | docker | podman | container (Apple Containerization microVM). */
  runtime?: 'auto' | 'docker' | 'podman' | 'container';
  /** Network mode (default 'none' for strict egress isolation). */
  network?: 'none' | 'bridge' | 'host';
  /** Memory limit (default '512m'). */
  memory?: string;
  /** CPU quota (default '1.0'). */
  cpus?: string;
  /** Max PIDs inside container (default 128). */
  pidsLimit?: number;
  /** Mount root filesystem read-only (default true). */
  readOnly?: boolean;
  /** Optional read-only extra mounts (`hostPath:containerPath`). */
  extraMounts?: string[];
}

export interface LocalAgentConfig extends AgentDef {
  driver: AgentDriver;
  concurrency: number;
  resourceLock?: string;
  timeoutMs?: number;
  sandbox: SandboxLevel;
  container?: ContainerSandboxConfig;
  cwd?: string;
  allowedCwds?: string[];
  envAllowlist?: string[];
  /** Always isolate executions of this agent inside an ephemeral Git worktree. */
  worktree?: boolean;
  /** Worker-local verification command (argv array, shell: false) run inside worktree after exit. */
  verifyCommand?: string[];
  /** Optional complete argv override used when resuming a native CLI session (`{{session_id}}`, optional `{{prompt}}`). */
  resumeArgs?: string[];
  parser?: 'auto' | 'claude-stream-json' | 'codex-json' | 'plain';
  http?: HttpDriverConfig;
  mcp?: McpProxyConfig;
  /** Internal mapping populated when a tool is discovered via an mcp-proxy entry. */
  mcpProxyKey?: string;
  mcpToolName?: string;
}

export interface LoadedWorkerSettings {
  hubUrl?: string;
  hubFingerprint?: string;
  wsSecret?: string;
  requireTls?: boolean;
  name?: string;
  description?: string;
  maxConcurrency: number;
  agents: LocalAgentConfig[];
  mcpProxies: Array<{ key: string; config: McpProxyConfig; concurrency: number; timeoutMs?: number; sandbox: SandboxLevel }>;
  sourcePath?: string;
  warnings?: string[];
}

export interface ParsedJoinUri {
  url: string;
  code: string;
  hubFingerprint: string;
  wsSecret?: string;
}

const VALID_DRIVERS = new Set<AgentDriver>(['exec', 'pty', 'http', 'mcp-proxy']);
const VALID_SANDBOXES = new Set<SandboxLevel>(['none', 'standard', 'strict', 'container']);
const JOIN_PREFIX = 'anyagent://join/';

const KNOWN_ROOT_KEYS = ['hub', 'worker', 'agents', 'maxConcurrency'] as const;
const KNOWN_HUB_KEYS = ['url', 'fingerprint', 'secret', 'requireTls'] as const;
const KNOWN_WORKER_KEYS = ['name', 'description', 'maxConcurrency'] as const;
const KNOWN_AGENT_KEYS = [
  'name', 'driver', 'binary', 'args', 'description', 'capabilities',
  'contextAware', 'concurrency', 'resourceLock', 'timeoutMs', 'sandbox',
  'container', 'cwd', 'allowedCwds', 'envAllowlist', 'worktree',
  'verifyCommand', 'resumeArgs', 'parser', 'http', 'mcp', 'inputSchema',
] as const;
const KNOWN_HTTP_KEYS = ['url', 'method', 'format', 'model', 'headers', 'headersEnv', 'stream', 'timeoutMs'] as const;
const KNOWN_MCP_KEYS = ['command', 'args', 'cwd', 'envAllowlist', 'url', 'headersEnv', 'prefix', 'capabilities'] as const;
const KNOWN_CONTAINER_KEYS = ['image', 'runtime', 'network', 'memory', 'cpus', 'pidsLimit', 'readOnly', 'extraMounts'] as const;

const KEY_ALIASES: Record<string, string> = {
  ws_secret: 'secret',
  wsSecret: 'secret',
  hub_url: 'url',
  hubUrl: 'url',
  hub_fingerprint: 'fingerprint',
  hubFingerprint: 'fingerprint',
  verify_cmd: 'verifyCommand',
  verifyCmd: 'verifyCommand',
  allowed_cwd: 'allowedCwds',
  env_allow_list: 'envAllowlist',
};

function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[] = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0]!;
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j]!;
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j]! + 1, dp[j - 1]! + 1, prev + cost);
      prev = temp;
    }
  }
  return dp[n]!;
}

export function suggestKnownKey(unknownKey: string, knownKeys: readonly string[]): string | undefined {
  const knownSet = new Set(knownKeys);
  const alias = KEY_ALIASES[unknownKey];
  if (alias && knownSet.has(alias)) return alias;

  // Convert snake_case / kebab-case to camelCase (e.g. allowed_cwds -> allowedCwds, max_concurrency -> maxConcurrency)
  const camel = unknownKey.replace(/[_-]+([a-zA-Z0-9])/g, (_, ch: string) => ch.toUpperCase());
  for (const k of knownKeys) {
    if (k.toLowerCase() === camel.toLowerCase() || k.toLowerCase() === unknownKey.toLowerCase()) {
      return k;
    }
  }

  let bestKey: string | undefined;
  let bestDist = Infinity;
  const lowerUnknown = camel.toLowerCase();
  for (const k of knownKeys) {
    const d = levenshteinDistance(lowerUnknown, k.toLowerCase());
    if (d < bestDist) {
      bestDist = d;
      bestKey = k;
    }
  }
  const maxAllowed = Math.min(3, Math.max(1, Math.floor(unknownKey.length / 3)));
  return bestDist <= maxAllowed ? bestKey : undefined;
}

function collectUnknownKeyWarnings(
  obj: Record<string, unknown>,
  knownKeys: readonly string[],
  scope: string,
  warningsOut: string[],
): void {
  const knownSet = new Set<string>(knownKeys);
  for (const key of Object.keys(obj)) {
    if (knownSet.has(key)) continue;
    const suggestion = suggestKnownKey(key, knownKeys);
    const msg = `[config] Warning: unknown key "${key}" in ${scope}${suggestion ? ` (did you mean "${suggestion}"?)` : ''}`;
    warningsOut.push(msg);
    console.warn(msg);
  }
}

export function parseJoinUri(uri: string): ParsedJoinUri {
  const trimmed = uri.trim();
  if (!trimmed.startsWith(JOIN_PREFIX)) {
    throw new Error(`Invalid join URI: must start with "${JOIN_PREFIX}"`);
  }
  const token = trimmed.slice(JOIN_PREFIX.length);
  if (!token) throw new Error('Invalid join URI: missing token payload');
  let obj: Record<string, unknown>;
  try {
    const parsed = JSON.parse(Buffer.from(token, 'base64url').toString('utf-8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not object');
    }
    obj = parsed as Record<string, unknown>;
  } catch {
    throw new Error('Invalid join URI: malformed payload encoding');
  }
  if (obj.v !== 1 || typeof obj.url !== 'string' || typeof obj.code !== 'string' || typeof obj.fp !== 'string') {
    throw new Error('Invalid join URI: missing required fields (v, url, code, fp)');
  }
  const u = new URL(obj.url);
  if (u.protocol !== 'ws:' && u.protocol !== 'wss:') {
    throw new Error(`Invalid join URI: unsupported protocol "${u.protocol}"`);
  }
  if (!/^[a-fA-F0-9]{64}$/.test(obj.fp)) {
    throw new Error('Invalid join URI: malformed Hub fingerprint');
  }
  return {
    url: obj.url,
    code: obj.code,
    hubFingerprint: obj.fp.toLowerCase(),
    ...(typeof obj.s === 'string' && obj.s ? { wsSecret: obj.s } : {}),
  };
}

/**
 * Write single-URI join credentials (`HUB_URL`, `PAIR_CODE`, `HUB_FINGERPRINT`,
 * optional `WS_SECRET`) to `.env` (mode 0600) cleanly without clobbering other vars.
 */
export function writeJoinEnv(parsed: ParsedJoinUri, targetDir = process.cwd()): string {
  const envPath = join(targetDir, '.env');
  let content = existsSync(envPath) ? readFileSync(envPath, 'utf-8') : '';
  const upsert = (key: string, val: string): void => {
    const re = new RegExp(`^${key}=.*$`, 'm');
    content = re.test(content) ? content.replace(re, `${key}=${val}`) : `${content.replace(/\n*$/, '')}\n${key}=${val}`;
  };
  upsert('HUB_URL', parsed.url);
  upsert('PAIR_CODE', parsed.code);
  upsert('HUB_FINGERPRINT', parsed.hubFingerprint);
  if (parsed.wsSecret) upsert('WS_SECRET', parsed.wsSecret);
  // Remove stale NODE_ID/PRIVATE_KEY_HEX when explicitly joining a new hub
  content = content.replace(/^NODE_ID=.*\n?/gm, '').replace(/^PRIVATE_KEY_HEX=.*\n?/gm, '');
  writeFileSync(envPath, content.replace(/^\n+/, '') + '\n', { mode: 0o600 });
  try { chmodSync(envPath, 0o600); } catch { /* ignore on non-POSIX */ }
  return envPath;
}

function asStringArray(val: unknown, field: string, ctx: string): string[] {
  if (val === undefined) return [];
  if (!Array.isArray(val) || !val.every(x => typeof x === 'string')) {
    throw new Error(`Invalid agent "${ctx}": "${field}" must be an array of strings`);
  }
  return val as string[];
}

export function normalizeAgentEntry(
  entry: unknown,
  idx: number,
  defaultDriver: AgentDriver = 'exec',
  warningsOut?: string[],
): LocalAgentConfig {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new Error(`Invalid agent entry at index ${idx}: expected an object`);
  }
  const a = entry as Record<string, unknown>;
  if (typeof a.name !== 'string' || !a.name.trim()) {
    throw new Error(`Invalid agent entry at index ${idx}: missing non-empty "name"`);
  }
  const name = a.name.trim();
  if (warningsOut) {
    const scope = `agents[${idx}] ("${name}")`;
    collectUnknownKeyWarnings(a, KNOWN_AGENT_KEYS, scope, warningsOut);
    if (a.http && typeof a.http === 'object' && !Array.isArray(a.http)) {
      collectUnknownKeyWarnings(a.http as Record<string, unknown>, KNOWN_HTTP_KEYS, `${scope}.http`, warningsOut);
    }
    if (a.mcp && typeof a.mcp === 'object' && !Array.isArray(a.mcp)) {
      collectUnknownKeyWarnings(a.mcp as Record<string, unknown>, KNOWN_MCP_KEYS, `${scope}.mcp`, warningsOut);
    }
    if (a.container && typeof a.container === 'object' && !Array.isArray(a.container)) {
      collectUnknownKeyWarnings(a.container as Record<string, unknown>, KNOWN_CONTAINER_KEYS, `${scope}.container`, warningsOut);
    }
  }
  const driverRaw = a.driver === undefined ? defaultDriver : a.driver;
  if (typeof driverRaw !== 'string' || !VALID_DRIVERS.has(driverRaw as AgentDriver)) {
    throw new Error(`Invalid agent "${name}": unsupported driver "${String(driverRaw)}" (use exec | pty | http | mcp-proxy)`);
  }
  const driver = driverRaw as AgentDriver;

  const sandboxRaw = a.sandbox === undefined ? 'standard' : a.sandbox;
  if (typeof sandboxRaw !== 'string' || !VALID_SANDBOXES.has(sandboxRaw as SandboxLevel)) {
    throw new Error(`Invalid agent "${name}": invalid sandbox "${String(sandboxRaw)}"`);
  }
  const sandbox = sandboxRaw as SandboxLevel;

  let binary = typeof a.binary === 'string' ? a.binary.trim() : '';
  if (driver === 'exec' || driver === 'pty') {
    if (!binary) throw new Error(`Invalid agent "${name}": missing non-empty "binary"`);
  } else if (driver === 'http') {
    if (!a.http || typeof a.http !== 'object' || typeof (a.http as Record<string, unknown>).url !== 'string') {
      throw new Error(`Invalid http agent "${name}": missing "http.url"`);
    }
    binary = binary || 'http';
  } else if (driver === 'mcp-proxy') {
    const mcp = a.mcp as Record<string, unknown> | undefined;
    if (!mcp || typeof mcp !== 'object' || (!mcp.command && !mcp.url)) {
      throw new Error(`Invalid mcp-proxy agent "${name}": requires "mcp.command" or "mcp.url"`);
    }
    binary = binary || 'mcp-proxy';
  }

  const concurrency = a.concurrency === undefined ? 1 : Number(a.concurrency);
  if (!Number.isFinite(concurrency) || concurrency < 1) {
    throw new Error(`Invalid agent "${name}": "concurrency" must be >= 1`);
  }

  const rawTimeout = a.timeoutMs ?? (a.http && typeof a.http === 'object' ? (a.http as Record<string, unknown>).timeoutMs : undefined);
  const timeoutMs = rawTimeout === undefined ? undefined : Number(rawTimeout);
  if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs < 100)) {
    throw new Error(`Invalid agent "${name}": "timeoutMs" must be >= 100`);
  }

  let container: ContainerSandboxConfig | undefined;
  if (a.container !== undefined) {
    if (!a.container || typeof a.container !== 'object' || Array.isArray(a.container)) {
      throw new Error(`Invalid agent "${name}": "container" must be an object`);
    }
    const c = a.container as Record<string, unknown>;
    const image = typeof c.image === 'string' ? c.image.trim() : '';
    if (!image || !/^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,255}$/.test(image)) {
      throw new Error(`Invalid agent "${name}": invalid container.image "${image}"`);
    }
    const runtime = c.runtime === undefined ? 'auto' : String(c.runtime);
    if (!['auto', 'docker', 'podman', 'container'].includes(runtime)) {
      throw new Error(`Invalid agent "${name}": unsupported container.runtime "${runtime}"`);
    }
    const network = c.network === undefined ? 'none' : String(c.network);
    if (!['none', 'bridge', 'host'].includes(network)) {
      throw new Error(`Invalid agent "${name}": unsupported container.network "${network}"`);
    }
    container = {
      image,
      runtime: runtime as ContainerSandboxConfig['runtime'],
      network: network as ContainerSandboxConfig['network'],
      memory: typeof c.memory === 'string' && c.memory.trim() ? c.memory.trim() : '512m',
      cpus: typeof c.cpus === 'string' && c.cpus.trim() ? c.cpus.trim() : '1.0',
      pidsLimit: typeof c.pidsLimit === 'number' && Number.isFinite(c.pidsLimit) && c.pidsLimit >= 8 ? Math.floor(c.pidsLimit) : 128,
      readOnly: c.readOnly !== false,
      extraMounts: c.extraMounts !== undefined ? asStringArray(c.extraMounts, 'container.extraMounts', name) : undefined,
    };
  }
  if (sandbox === 'container' && !container?.image) {
    throw new Error(`Invalid agent "${name}": sandbox="container" requires container.image`);
  }

  return {
    name,
    driver,
    binary,
    args: asStringArray(a.args, 'args', name),
    description: typeof a.description === 'string' ? a.description : '',
    capabilities: asStringArray(a.capabilities, 'capabilities', name),
    contextAware: typeof a.contextAware === 'boolean' ? a.contextAware : undefined,
    concurrency: Math.min(32, Math.floor(concurrency)),
    resourceLock: typeof a.resourceLock === 'string' && a.resourceLock.trim() ? a.resourceLock.trim() : undefined,
    timeoutMs,
    sandbox,
    container,
    cwd: typeof a.cwd === 'string' && a.cwd.trim() ? a.cwd.trim() : undefined,
    allowedCwds: a.allowedCwds !== undefined ? asStringArray(a.allowedCwds, 'allowedCwds', name) : undefined,
    envAllowlist: a.envAllowlist !== undefined ? asStringArray(a.envAllowlist, 'envAllowlist', name) : undefined,
    worktree: a.worktree === true ? true : undefined,
    verifyCommand: a.verifyCommand !== undefined ? asStringArray(a.verifyCommand, 'verifyCommand', name) : undefined,
    resumeArgs: a.resumeArgs !== undefined ? asStringArray(a.resumeArgs, 'resumeArgs', name) : undefined,
    parser: typeof a.parser === 'string' ? (a.parser as LocalAgentConfig['parser']) : 'auto',
    http: driver === 'http' ? (a.http as HttpDriverConfig) : undefined,
    mcp: driver === 'mcp-proxy' ? (a.mcp as McpProxyConfig) : undefined,
    inputSchema: a.inputSchema && typeof a.inputSchema === 'object' ? (a.inputSchema as Record<string, unknown>) : undefined,
  };
}

export function parseWorkerYaml(yamlText: string): LoadedWorkerSettings {
  let raw: unknown;
  try {
    raw = YAML.parse(yamlText);
  } catch (err) {
    throw new Error(`Failed to parse anyagent.yaml: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid anyagent.yaml: root must be a YAML mapping/object');
  }
  const doc = raw as Record<string, unknown>;
  const warnings: string[] = [];
  collectUnknownKeyWarnings(doc, KNOWN_ROOT_KEYS, 'root', warnings);

  const hub = (doc.hub && typeof doc.hub === 'object' && !Array.isArray(doc.hub) ? doc.hub : {}) as Record<string, unknown>;
  if (doc.hub && typeof doc.hub === 'object' && !Array.isArray(doc.hub)) {
    collectUnknownKeyWarnings(hub, KNOWN_HUB_KEYS, 'hub', warnings);
  }
  const worker = (doc.worker && typeof doc.worker === 'object' && !Array.isArray(doc.worker) ? doc.worker : {}) as Record<string, unknown>;
  if (doc.worker && typeof doc.worker === 'object' && !Array.isArray(doc.worker)) {
    collectUnknownKeyWarnings(worker, KNOWN_WORKER_KEYS, 'worker', warnings);
  }

  const maxConcRaw = worker.maxConcurrency ?? doc.maxConcurrency ?? 4;
  const maxConcurrency = Number(maxConcRaw);
  if (!Number.isFinite(maxConcurrency) || maxConcurrency < 1) {
    throw new Error('Invalid anyagent.yaml: worker.maxConcurrency must be >= 1');
  }

  const rawAgents = doc.agents ?? [];
  if (!Array.isArray(rawAgents)) {
    throw new Error('Invalid anyagent.yaml: "agents" must be a YAML sequence/array');
  }

  const agents: LocalAgentConfig[] = [];
  const mcpProxies: LoadedWorkerSettings['mcpProxies'] = [];

  for (let i = 0; i < rawAgents.length; i++) {
    const normalized = normalizeAgentEntry(rawAgents[i], i, 'exec', warnings);
    if (normalized.driver === 'mcp-proxy' && normalized.mcp) {
      mcpProxies.push({
        key: normalized.name,
        config: { ...normalized.mcp, prefix: normalized.mcp.prefix ?? normalized.name },
        concurrency: normalized.concurrency,
        timeoutMs: normalized.timeoutMs,
        sandbox: normalized.sandbox,
      });
    } else {
      agents.push(normalized);
    }
  }

  return {
    hubUrl: typeof hub.url === 'string' ? hub.url.trim() : undefined,
    hubFingerprint: typeof hub.fingerprint === 'string' ? hub.fingerprint.trim() : undefined,
    wsSecret: typeof hub.secret === 'string' ? hub.secret.trim() : undefined,
    requireTls: typeof hub.requireTls === 'boolean' ? hub.requireTls : undefined,
    name: typeof worker.name === 'string' ? worker.name.trim() : undefined,
    description: typeof worker.description === 'string' ? worker.description.trim() : undefined,
    maxConcurrency: Math.min(64, Math.floor(maxConcurrency)),
    agents,
    mcpProxies,
    warnings,
  };
}

export function loadWorkerYamlIfPresent(explicitPath?: string, cwd = process.cwd()): LoadedWorkerSettings | null {
  const candidates = explicitPath
    ? [resolve(explicitPath)]
    : process.env.ANYAGENT_CONFIG?.trim()
      ? [resolve(process.env.ANYAGENT_CONFIG.trim())]
      : [join(cwd, 'anyagent.yaml'), join(cwd, 'anyagent.yml')];

  for (const p of candidates) {
    if (existsSync(p)) {
      const settings = parseWorkerYaml(readFileSync(p, 'utf-8'));
      settings.sourcePath = p;
      return settings;
    }
  }
  if (explicitPath) {
    throw new Error(`Worker config file not found: ${resolve(explicitPath)}`);
  }
  return null;
}
