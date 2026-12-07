/**
 * Worker self-check — `npm run doctor` (or `node dist/index.js --doctor`).
 *
 * Answers the operator's "is this machine set up correctly?" question without
 * waiting for a task to fail:
 *   - Do we have credentials, or just a pair code?
 *   - Is each declared agent's binary actually on PATH?
 *   - Do those binaries answer to --version within a short timeout?
 *   - Can we resolve the hub's hostname?
 *
 * Exits 0 on clean, 1 on any failure — usable from systemd ExecStartPre.
 */

import { existsSync, accessSync, constants, statSync } from 'fs';
import { dirname, isAbsolute, join, delimiter } from 'path';
import { createRequire } from 'module';
import { spawnSync } from 'child_process';
import { lookup } from 'dns';
import { promisify } from 'util';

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

export async function runDoctor(): Promise<number> {
  console.log(`${BOLD}AnyAgent Worker — doctor${RESET}`);
  let failed = 0;

  // 1. .env present
  const envPath = join(process.cwd(), '.env');
  if (existsSync(envPath)) ok('.env present', envPath);
  else { fail('.env missing', 'run ./add-worker.sh to create one'); failed++; }

  // 2. Credentials or pair code
  const nodeId = process.env.NODE_ID;
  const privKey = process.env.PRIVATE_KEY_HEX;
  const pair = process.env.PAIR_CODE;
  if (nodeId && privKey) {
    ok('Credentials', `NODE_ID=${nodeId}`);
  } else if (pair) {
    warn('No saved credentials — will pair on first run', `PAIR_CODE=${pair.slice(0, 6)}…`);
  } else {
    fail('No NODE_ID/PRIVATE_KEY_HEX and no PAIR_CODE — worker cannot connect');
    failed++;
  }

  // 3. Hub URL resolves
  const hubUrl = process.env.HUB_URL ?? 'ws://localhost:8080';
  try {
    const u = new URL(hubUrl);
    try {
      const res = await lookupAsync(u.hostname);
      ok('Hub URL resolves', `${hubUrl} → ${res.address}`);
    } catch {
      fail('Cannot resolve hub host', hubUrl);
      failed++;
    }
  } catch {
    fail('HUB_URL is malformed', hubUrl);
    failed++;
  }

  // 4. WORKER_AGENTS parses + each binary is on PATH
  const rawAgents = process.env.WORKER_AGENTS;
  let declaredAgents: Array<{ name: string; binary: string; args?: string[] }> = [];
  if (!rawAgents) {
    fail('WORKER_AGENTS not set', 'the worker has nothing to expose');
    failed++;
  } else {
    try {
      declaredAgents = JSON.parse(rawAgents) as Array<{ name: string; binary: string; args?: string[] }>;
      ok('WORKER_AGENTS parses', `${declaredAgents.length} agent(s)`);
    } catch {
      fail('WORKER_AGENTS is not valid JSON');
      failed++;
      declaredAgents = [];
    }
    for (const agent of declaredAgents) {
      const resolved = resolveExecutableOnPath(agent.binary);
      if (resolved) {
        ok(`${agent.name} → ${agent.binary}`, resolved);
      } else {
        fail(`${agent.name} → ${agent.binary}`, 'NOT executable on PATH (or invalid binary name)');
        failed++;
      }
    }

    // 4b. If any agent uses ollama, the ollama server must be reachable.
    // `ollama list` hits the daemon on 127.0.0.1:11434 and exits 0 when it
    // can connect. Non-zero usually means `ollama serve` isn't running — very
    // common failure mode where the binary is present but spawns time out.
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
        // Cross-check every declared model is actually downloaded locally. A
        // missing model means the first spawn will stall downloading gigabytes
        // or fail outright — better to surface it up front.
        for (const model of ollamaModels) {
          if (available.includes(model)) {
            ok(`  ollama model ready`, model);
          } else {
            warn(`  ollama model not downloaded`, `run: ollama pull ${model}`);
          }
        }
      } else {
        // spawnSync's error.code is not in the base Error typings
        const errCode = (probe.error as NodeJS.ErrnoException | undefined)?.code;
        const hint = errCode === 'ENOENT'
          ? 'ollama binary missing'
          : 'is `ollama serve` running? (brew services start ollama, or `ollama serve &`)';
        fail('ollama server unreachable', hint);
        failed++;
      }
    }
  }

  // 5. node-pty spawn-helper executable check on Unix (RT-01)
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
      // Skip if node-pty layout differs
    }
  }

  // 6. WS_SECRET consistency hint
  if (process.env.WS_SECRET) {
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
