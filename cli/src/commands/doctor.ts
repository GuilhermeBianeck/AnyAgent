/**
 * `anyagent doctor` — validate a worker's config without needing to start it.
 *
 * Mirrors the worker-side `--doctor` using pure-Node PATH lookup (no flag
 * injection or execution of untrusted agent binaries, SEC-20).
 */

import { existsSync, readFileSync, statSync, accessSync, constants } from 'fs';
import { spawnSync } from 'child_process';
import { lookup } from 'dns';
import { promisify } from 'util';
import { resolve, isAbsolute, join, delimiter } from 'path';

const lookupAsync = promisify(lookup);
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

function resolveExecutableOnPath(binary: string): string | null {
  if (!binary || binary.startsWith('-') || !SAFE_BINARY_RE.test(binary)) {
    return null;
  }
  const exts = process.platform === 'win32'
    ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
    : [''];
  if (isAbsolute(binary) || binary.includes('/') || binary.includes('\\')) {
    for (const ext of exts) {
      if (isExecutableFile(binary + ext)) return binary + ext;
    }
    return null;
  }
  for (const dir of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const candidate = join(dir, binary + ext);
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return null;
}

export async function runDoctor(argv: string[]): Promise<number> {
  const envPath = resolve(argv[0] ?? 'worker/.env');
  if (!existsSync(envPath)) {
    console.error(`[doctor] no config at ${envPath}`);
    console.error(`[doctor] usage: anyagent doctor [path/to/worker/.env]`);
    return 1;
  }

  // Parse .env manually (don't pollute this process's env)
  const env: Record<string, string> = {};
  for (const line of readFileSync(envPath, 'utf-8').split('\n')) {
    const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$/i.exec(line);
    if (m) env[m[1]] = m[2].trim();
  }

  let failed = 0;
  const ok = (label: string, detail = ''): void => { console.log(`  ✓ ${label}${detail ? '  ' + detail : ''}`); };
  const warn = (label: string, detail = ''): void => { console.log(`  ⚠ ${label}${detail ? '  ' + detail : ''}`); };
  const fail = (label: string, detail = ''): void => { console.log(`  ✗ ${label}${detail ? '  ' + detail : ''}`); failed++; };

  console.log(`anyagent doctor — ${envPath}`);

  // 1. Credentials or pair code
  if (env.NODE_ID && env.PRIVATE_KEY_HEX) ok('Credentials', `NODE_ID=${env.NODE_ID}`);
  else if (env.PAIR_CODE) warn('No saved credentials — will pair on first run', `PAIR_CODE=${env.PAIR_CODE.slice(0, 6)}…`);
  else fail('No NODE_ID/PRIVATE_KEY_HEX and no PAIR_CODE — worker cannot connect');

  // 2. Hub URL resolves
  const hubUrl = env.HUB_URL ?? 'ws://localhost:8080';
  try {
    const u = new URL(hubUrl);
    try {
      const res = await lookupAsync(u.hostname);
      ok('Hub URL resolves', `${hubUrl} → ${res.address}`);
    } catch {
      fail('Cannot resolve hub host', hubUrl);
    }
  } catch {
    fail('HUB_URL is malformed', hubUrl);
  }

  // 3. WORKER_AGENTS parses + each binary is executable on PATH
  if (!env.WORKER_AGENTS) {
    fail('WORKER_AGENTS not set');
  } else {
    try {
      const agents = JSON.parse(env.WORKER_AGENTS) as Array<{ name: string; binary: string; args?: string[] }>;
      ok('WORKER_AGENTS parses', `${agents.length} agent(s)`);
      for (const a of agents) {
        const found = resolveExecutableOnPath(a.binary);
        if (found) {
          ok(`${a.name} → ${a.binary}`, found);
        } else {
          fail(`${a.name} → ${a.binary}`, 'NOT executable on PATH (or invalid binary name)');
        }
      }

      const ollamaModels = agents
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
            if (available.includes(model)) ok('  ollama model ready', model);
            else warn('  ollama model not downloaded', `run: ollama pull ${model}`);
          }
        } else {
          fail('ollama server unreachable', 'is `ollama serve` running?');
        }
      }
    } catch {
      fail('WORKER_AGENTS is not valid JSON');
    }
  }

  // 4. WS_SECRET hint
  if (env.WS_SECRET) ok('WS_SECRET set', 'verify it matches the hub');
  else warn('WS_SECRET not set', 'only OK if the hub has no secret');

  console.log('');
  if (failed === 0) {
    console.log('All checks passed.');
    return 0;
  }
  console.log(`${failed} check(s) failed.`);
  return 1;
}
