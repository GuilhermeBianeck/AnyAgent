/**
 * Unified Worker Self-Check — `anyagent doctor [PATH]`, `anyagent worker --doctor`,
 * or `node worker/dist/index.js --doctor`.
 *
 * Accepts:
 *   - A directory (auto-detecting `anyagent.yaml` / `anyagent.yml` + `.env` inside it)
 *   - A `.yaml` / `.yml` file (validating YAML + sibling `.env` if present)
 *   - A `.env` file (validating `.env` + sibling `anyagent.yaml` if present)
 *   - No argument (auto-probing `./`, `./worker`, `~/.anyagent/worker`)
 *
 * Validates YAML schema + unknown-key warnings, `.env` credentials/pair code,
 * Hub DNS resolution, OS sandbox backend, declared binaries on PATH, and HTTP
 * endpoint reachability without crashing with `EISDIR` or `WORKER_AGENTS not set`.
 */

import { existsSync, accessSync, constants, statSync, readFileSync } from 'fs';
import { dirname, isAbsolute, join, resolve, delimiter } from 'path';
import { homedir } from 'os';
import { createRequire } from 'module';
import { spawnSync } from 'child_process';
import { lookup } from 'dns';
import { promisify } from 'util';
import { parseWorkerYaml, type LoadedWorkerSettings } from './config.js';
import { detectSandboxBackend } from './sandbox.js';

const SAFE_BINARY_RE = /^[A-Za-z0-9._/@:+\\-]+$/;

function isExecutableFile(filePath: string): boolean {
  try {
    const st = statSync(filePath);
    if (!st.isFile()) return false;
    if (process.platform === 'win32') return true;
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Pure-Node PATH lookup (SEC-20): no shell, no `which` flag injection, and no
 * execution of untrusted agent binaries with `--version`.
 */
export function resolveExecutableOnPath(binary: string): string | null {
  if (!binary || binary.startsWith('-') || !SAFE_BINARY_RE.test(binary)) {
    return null;
  }
  const exts = process.platform === 'win32'
    ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
    : [''];

  if (isAbsolute(binary) || binary.includes('/') || binary.includes('\\')) {
    for (const ext of exts) {
      const candidate = binary + ext;
      if (isExecutableFile(candidate)) return candidate;
    }
    return null;
  }

  const dirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, binary + ext);
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return null;
}

const lookupAsync = promisify(lookup);

const BOLD = '\x1b[1m';
const GREEN = '\x1b[32m';
const RED = '\x1b[31m';
const YELLOW = '\x1b[33m';
const DIM = '\x1b[2m';
const RESET = '\x1b[0m';

function ok(label: string, detail = ''): void {
  console.log(`  ${GREEN}✓${RESET} ${label}${detail ? ` ${DIM}${detail}${RESET}` : ''}`);
}
function warn(label: string, detail = ''): void {
  console.log(`  ${YELLOW}⚠${RESET} ${label}${detail ? ` ${DIM}${detail}${RESET}` : ''}`);
}
function fail(label: string, detail = ''): void {
  console.log(`  ${RED}✗${RESET} ${label}${detail ? ` ${DIM}${detail}${RESET}` : ''}`);
}

function parseDotenvFile(envPath: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of readFileSync(envPath, 'utf-8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(trimmed);
    if (m) {
      out[m[1]!] = m[2]!.trim().replace(/^(['"])(.*)\1$/, '$2');
    }
  }
  return out;
}

function findYamlInDir(dir: string): string | undefined {
  for (const name of ['anyagent.yaml', 'anyagent.yml']) {
    const p = join(dir, name);
    try {
      if (existsSync(p) && statSync(p).isFile()) return p;
    } catch { /* ignore */ }
  }
  return undefined;
}

function findEnvInDir(dir: string): string | undefined {
  const p = join(dir, '.env');
  try {
    if (existsSync(p) && statSync(p).isFile()) return p;
  } catch { /* ignore */ }
  return undefined;
}

export interface DoctorOptions {
  targetPath?: string;
  argv?: string[];
  skipHttpProbe?: boolean;
}

function extractTargetFromArgv(argv: string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--config' && i + 1 < argv.length) {
      return argv[i + 1];
    }
    if (a.startsWith('--config=')) {
      return a.slice('--config='.length);
    }
  }
  return argv.find(a => !a.startsWith('-'));
}

function resolveDoctorTargets(explicitTarget?: string): {
  label: string;
  yamlPath?: string;
  envPath?: string;
} | { error: string } {
  if (explicitTarget) {
    const abs = resolve(explicitTarget);
    if (!existsSync(abs)) {
      return { error: `No worker config found at ${abs}` };
    }
    const st = statSync(abs);
    if (st.isDirectory()) {
      const yamlPath = findYamlInDir(abs);
      const envPath = findEnvInDir(abs);
      if (!yamlPath && !envPath) {
        return { error: `Directory ${abs} contains neither anyagent.yaml nor .env` };
      }
      return { label: abs, yamlPath, envPath };
    }
    if (abs.endsWith('.yaml') || abs.endsWith('.yml')) {
      return {
        label: abs,
        yamlPath: abs,
        envPath: findEnvInDir(dirname(abs)),
      };
    }
    return {
      label: abs,
      yamlPath: findYamlInDir(dirname(abs)),
      envPath: abs,
    };
  }

  if (process.env.ANYAGENT_CONFIG?.trim()) {
    return resolveDoctorTargets(process.env.ANYAGENT_CONFIG.trim());
  }

  const candidateDirs = [
    process.cwd(),
    resolve(process.cwd(), 'worker'),
    join(homedir(), '.anyagent', 'worker'),
  ];
  for (const dir of candidateDirs) {
    const yamlPath = findYamlInDir(dir);
    const envPath = findEnvInDir(dir);
    if (yamlPath || envPath) {
      return { label: dir, yamlPath, envPath };
    }
  }
  return {
    error: 'No worker config found (probed ./, ./worker, and ~/.anyagent/worker for anyagent.yaml or .env)',
  };
}

async function probeHttpReachable(rawUrl: string): Promise<{ ok: boolean; detail: string }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, detail: 'malformed URL' };
  }
  // Probe origin with GET so we do not trigger heavy POST inference calls
  const probeUrl = `${parsed.protocol}//${parsed.host}/`;
  try {
    const res = await fetch(probeUrl, {
      method: 'GET',
      signal: AbortSignal.timeout(1500),
    });
    return { ok: true, detail: `reachable (${probeUrl} → HTTP ${res.status})` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, detail: `Warning: endpoint unreachable (${probeUrl}: ${msg})` };
  }
}

export async function runDoctor(input?: string | string[] | DoctorOptions): Promise<number> {
  let explicitTarget: string | undefined;
  let skipHttpProbe = false;
  if (typeof input === 'string') {
    explicitTarget = input;
  } else if (Array.isArray(input)) {
    if (input.includes('--help') || input.includes('-h')) {
      console.log('Usage: anyagent doctor [PATH_TO_DIR_OR_YAML_OR_ENV]');
      return 0;
    }
    explicitTarget = extractTargetFromArgv(input);
  } else if (input && typeof input === 'object') {
    skipHttpProbe = Boolean(input.skipHttpProbe);
    explicitTarget = input.targetPath ?? (input.argv ? extractTargetFromArgv(input.argv) : undefined);
  }

  const resolved = resolveDoctorTargets(explicitTarget);
  if ('error' in resolved) {
    console.error(`[doctor] ${resolved.error}`);
    console.error('[doctor] usage: anyagent doctor [path/to/worker-dir | anyagent.yaml | .env]');
    return 1;
  }

  console.log(`${BOLD}AnyAgent Worker — doctor${RESET} ${DIM}(${resolved.label})${RESET}`);
  let failed = 0;

  // 1. Load .env if present (without mutating global process.env)
  let fileEnv: Record<string, string> = {};
  if (resolved.envPath) {
    fileEnv = parseDotenvFile(resolved.envPath);
    ok('.env present', resolved.envPath);
  } else if (resolved.yamlPath) {
    warn('.env not present', 'optional with anyagent.yaml until paired');
  } else {
    fail('.env missing', 'run ./add-worker.sh or anyagent worker join <URI>');
    failed++;
  }

  const effectiveEnv: Record<string, string | undefined> = explicitTarget
    ? { ...fileEnv }
    : { ...process.env, ...fileEnv };

  // 2. Parse anyagent.yaml if present
  let yamlCfg: LoadedWorkerSettings | null = null;
  if (resolved.yamlPath) {
    try {
      yamlCfg = parseWorkerYaml(readFileSync(resolved.yamlPath, 'utf-8'));
      yamlCfg.sourcePath = resolved.yamlPath;
      ok(
        'anyagent.yaml parses',
        `${resolved.yamlPath} (${yamlCfg.agents.length} agent(s), ${yamlCfg.mcpProxies.length} mcp-proxy, maxConcurrency=${yamlCfg.maxConcurrency})`,
      );
      for (const w of yamlCfg.warnings ?? []) {
        warn('YAML config warning', w);
      }
    } catch (err) {
      fail('anyagent.yaml invalid', err instanceof Error ? err.message : String(err));
      failed++;
    }
  }

  // 3. Credentials or pair code
  const nodeId = effectiveEnv.NODE_ID;
  const privKey = effectiveEnv.PRIVATE_KEY_HEX;
  const pair = effectiveEnv.PAIR_CODE;
  if (nodeId && privKey) {
    ok('Credentials', `NODE_ID=${nodeId}`);
  } else if (pair) {
    warn('No saved credentials — will pair on first run', `PAIR_CODE=${pair.slice(0, 6)}…`);
  } else if (yamlCfg) {
    warn('No saved credentials yet', 'pair via "anyagent worker join <URI>" or set PAIR_CODE');
  } else {
    fail('No NODE_ID/PRIVATE_KEY_HEX and no PAIR_CODE — worker cannot connect');
    failed++;
  }

  // 4. Hub URL resolves
  const hubUrl = effectiveEnv.HUB_URL ?? yamlCfg?.hubUrl ?? 'ws://localhost:8080';
  try {
    const u = new URL(hubUrl);
    if (u.protocol !== 'ws:' && u.protocol !== 'wss:') {
      fail('HUB_URL has unsupported protocol', hubUrl);
      failed++;
    } else if (u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '::1') {
      ok('Hub URL resolves', `${hubUrl} (loopback)`);
    } else {
      try {
        const res = await lookupAsync(u.hostname);
        ok('Hub URL resolves', `${hubUrl} → ${res.address}`);
      } catch {
        warn('Cannot resolve hub host right now', hubUrl);
      }
    }
  } catch {
    fail('HUB_URL is malformed', hubUrl);
    failed++;
  }

  // 5. Validate declared agents (YAML or legacy WORKER_AGENTS)
  const rawAgents = effectiveEnv.WORKER_AGENTS;
  let declaredAgents: Array<{
    name: string;
    binary: string;
    driver?: string;
    args?: string[];
    httpUrl?: string;
  }> = [];

  if (yamlCfg) {
    declaredAgents = yamlCfg.agents.map(a => ({
      name: a.name,
      binary: a.binary,
      driver: a.driver,
      args: a.args,
      httpUrl: a.http?.url,
    }));
    for (const p of yamlCfg.mcpProxies) {
      if (p.config.command) {
        const found = resolveExecutableOnPath(p.config.command);
        if (found) ok(`mcp-proxy:${p.key} → ${p.config.command}`, found);
        else warn(`mcp-proxy:${p.key} → ${p.config.command}`, 'Warning: binary NOT found on PATH');
      } else if (p.config.url) {
        if (!skipHttpProbe) {
          const probe = await probeHttpReachable(p.config.url);
          if (probe.ok) ok(`mcp-proxy:${p.key} → ${p.config.url}`, probe.detail);
          else warn(`mcp-proxy:${p.key} → ${p.config.url}`, probe.detail);
        } else {
          ok(`mcp-proxy:${p.key} → ${p.config.url}`, 'HTTP endpoint');
        }
      }
    }
  } else if (!resolved.yamlPath) {
    if (!rawAgents) {
      fail('Neither anyagent.yaml nor WORKER_AGENTS set', 'the worker has nothing to expose');
      failed++;
    } else {
      try {
        const parsed = JSON.parse(rawAgents);
        if (!Array.isArray(parsed)) throw new Error('not array');
        declaredAgents = parsed as Array<{ name: string; binary: string; driver?: string; args?: string[] }>;
        ok('WORKER_AGENTS parses', `${declaredAgents.length} agent(s)`);
      } catch {
        fail('WORKER_AGENTS is not valid JSON');
        failed++;
        declaredAgents = [];
      }
    }
  }

  for (const agent of declaredAgents) {
    if (agent.driver === 'http') {
      if (agent.httpUrl && !skipHttpProbe) {
        const probe = await probeHttpReachable(agent.httpUrl);
        if (probe.ok) ok(`${agent.name} → [http] ${agent.httpUrl}`, probe.detail);
        else warn(`${agent.name} → [http] ${agent.httpUrl}`, probe.detail);
      } else {
        ok(`${agent.name} → [http]`, agent.httpUrl ?? agent.binary);
      }
      continue;
    }
    if (agent.driver === 'mcp-proxy') {
      ok(`${agent.name} → [mcp-proxy]`, agent.binary);
      continue;
    }
    const resolvedBin = resolveExecutableOnPath(agent.binary);
    if (resolvedBin) {
      ok(`${agent.name} → ${agent.binary}`, resolvedBin);
    } else if (yamlCfg) {
      warn(`${agent.name} → ${agent.binary}`, 'Warning: binary not found on PATH');
    } else {
      fail(`${agent.name} → ${agent.binary}`, 'NOT executable on PATH (or invalid binary name)');
      failed++;
    }
  }

  // 5b. OS Sandbox capability check
  const sbBackend = detectSandboxBackend();
  if (sbBackend !== 'none') {
    ok('OS sandbox available', sbBackend);
  } else {
    warn(
      'OS sandbox backend unavailable',
      process.platform === 'linux' ? 'install bubblewrap (bwrap) for standard/strict isolation' : 'unsupported platform',
    );
  }

  // 5c. If any agent uses ollama CLI binary directly, verify daemon reachability
  const ollamaModels = declaredAgents
    .filter(a => a.binary === 'ollama')
    .map(a => (a.args && a.args.length > 1 ? a.args[1] : undefined))
    .filter((m): m is string => !!m);
  if (ollamaModels.length > 0) {
    const probe = spawnSync('ollama', ['list'], { encoding: 'utf-8', timeout: 3000 });
    if (probe.status === 0) {
      const available = probe.stdout
        .split('\n')
        .slice(1)
        .map(line => line.trim().split(/\s+/)[0])
        .filter(Boolean);
      ok('ollama server reachable', `${available.length} model(s) installed`);
      for (const model of ollamaModels) {
        if (available.includes(model)) {
          ok('  ollama model ready', model);
        } else {
          warn('  ollama model not downloaded', `run: ollama pull ${model}`);
        }
      }
    } else {
      const errCode = (probe.error as NodeJS.ErrnoException | undefined)?.code;
      const hint = errCode === 'ENOENT'
        ? 'ollama binary missing'
        : 'is `ollama serve` running? (brew services start ollama, or `ollama serve &`)';
      warn('ollama server unreachable', hint);
    }
  }

  // 6. node-pty spawn-helper executable check on Unix (RT-01)
  if (process.platform !== 'win32') {
    try {
      const req = createRequire(import.meta.url);
      const pkgPath = req.resolve('node-pty/package.json');
      const helperPath = join(dirname(pkgPath), 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper');
      if (existsSync(helperPath)) {
        if (isExecutableFile(helperPath)) {
          ok('node-pty spawn-helper executable', helperPath);
        } else {
          fail('node-pty spawn-helper missing +x bit', `run: chmod +x "${helperPath}"`);
          failed++;
        }
      }
    } catch {
      // Skip when bundled in SEA or node-pty layout differs
    }
  }

  // 7. WS_SECRET consistency hint
  if (effectiveEnv.WS_SECRET || yamlCfg?.wsSecret) {
    ok('WS_SECRET set', 'make sure it matches the hub');
  } else {
    warn('WS_SECRET not set', 'only OK if the hub also has no secret');
  }

  console.log('');
  if (failed === 0) {
    console.log(`${GREEN}${BOLD}All checks passed.${RESET}`);
    return 0;
  }
  console.log(`${RED}${BOLD}${failed} check(s) failed.${RESET} Fix the issues above and re-run.`);
  return 1;
}
