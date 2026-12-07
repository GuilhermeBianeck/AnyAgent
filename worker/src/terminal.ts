import * as pty from 'node-pty';
import { homedir } from 'os';
import { existsSync, statSync, chmodSync } from 'fs';
import { dirname, join } from 'path';
import { createRequire } from 'module';

export interface TerminalSession {
  pid: number;
  resize: (cols: number, rows: number) => void;
  kill: () => void;
  write: (data: string) => void;
}

export interface SpawnTerminalOptions {
  envAllowlist?: string[];
  killGraceMs?: number;
  cwd?: string;
}

// Secrets that must NEVER reach child processes, even if listed in an allowlist.
const FORBIDDEN_ENV_KEYS = new Set([
  'PRIVATE_KEY_HEX',
  'PAIR_CODE',
  'NODE_ID',
  'HUB_URL',
  'WS_SECRET',
  'MCP_TOKEN',
  'BOT_TOKEN',
  'WORKER_AGENTS',
]);

// Minimal safe allowlist passed to spawned agent processes (SEC-07).
// Host credentials (AWS_*, SSH_AUTH_SOCK, GH_TOKEN, NPM_TOKEN, etc.) are
// stripped unless explicitly opted in via per-agent `envAllowlist` or
// `WORKER_ENV_ALLOWLIST`.
const DEFAULT_ENV_ALLOWLIST = new Set([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TERM',
  'COLORTERM',
  'LANG',
  'TMPDIR',
  'TEMP',
  'TMP',
  'TZ',
  'NO_COLOR',
  'FORCE_COLOR',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'OLLAMA_HOST',
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'SYSTEMROOT',
  'COMSPEC',
  'PATHEXT',
  'APPDATA',
  'LOCALAPPDATA',
  'USERPROFILE',
]);

const ALLOWED_ENV_PREFIXES = ['LC_', 'XDG_'];

export function sanitizeEnv(
  extraAllowlist: string[] = [],
  sourceEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const globalExtra = (sourceEnv.WORKER_ENV_ALLOWLIST ?? '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  const allowed = new Set<string>([...DEFAULT_ENV_ALLOWLIST, ...globalExtra, ...extraAllowlist]);
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value === undefined) continue;
    if (FORBIDDEN_ENV_KEYS.has(key)) continue;
    const prefixAllowed = ALLOWED_ENV_PREFIXES.some(p => key.startsWith(p));
    if (allowed.has(key) || prefixAllowed) {
      env[key] = value;
    }
  }
  return env;
}

let spawnHelperChecked = false;

/**
 * npm tarball extraction on macOS/Linux can drop the +x bit on node-pty's
 * prebuilt spawn-helper, making every pty.spawn() fail with posix_spawnp failed.
 * Check once and repair mode to 0755 when running outside SEA (RT-01).
 */
export function ensureSpawnHelperExecutable(): void {
  if (spawnHelperChecked || process.platform === 'win32') return;
  spawnHelperChecked = true;
  try {
    const req = createRequire(import.meta.url);
    const pkgPath = req.resolve('node-pty/package.json');
    const helperPath = join(dirname(pkgPath), 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper');
    if (existsSync(helperPath)) {
      const mode = statSync(helperPath).mode;
      if ((mode & 0o111) === 0) {
        chmodSync(helperPath, 0o755);
      }
    }
  } catch {
    // Under SEA bundle or custom layout, node-pty-shim handles spawn-helper mode.
  }
}

function signalProcessGroup(pid: number, ptyProcess: pty.IPty, signal: NodeJS.Signals): void {
  if (process.platform === 'win32') {
    try { ptyProcess.kill(); } catch { /* ignore */ }
    return;
  }
  // node-pty runs children in their own session/process group (setsid); signal
  // the negative PID first so grandchildren and SIGHUP-trapping shells die too.
  try {
    process.kill(-pid, signal);
    return;
  } catch {
    // Fall back to direct PID / pty.kill if process group is already gone.
  }
  try { ptyProcess.kill(signal); } catch { /* ignore */ }
  try { process.kill(pid, signal); } catch { /* ignore */ }
}

export function spawnTerminal(
  binary: string,
  args: string[],
  onData: (data: Buffer) => void,
  onExit: (code: number) => void,
  options: SpawnTerminalOptions = {},
): TerminalSession {
  ensureSpawnHelperExecutable();

  const ptyProcess = pty.spawn(binary, args, {
    name: 'xterm-256color',
    cols: 80,
    rows: 24,
    cwd: options.cwd ?? process.env.HOME ?? homedir(),
    env: sanitizeEnv(options.envAllowlist),
  });

  let exited = false;
  let forceKillTimer: ReturnType<typeof setTimeout> | null = null;
  const killGraceMs = options.killGraceMs ?? 2000;

  ptyProcess.onData((data: string) => {
    onData(Buffer.from(data));
  });

  ptyProcess.onExit(({ exitCode }) => {
    exited = true;
    if (forceKillTimer) {
      clearTimeout(forceKillTimer);
      forceKillTimer = null;
    }
    onExit(exitCode ?? 0);
  });

  return {
    pid: ptyProcess.pid,
    resize: (cols: number, rows: number) => {
      if (!exited) ptyProcess.resize(cols, rows);
    },
    kill: () => {
      if (exited) return;
      signalProcessGroup(ptyProcess.pid, ptyProcess, 'SIGTERM');
      if (!forceKillTimer) {
        forceKillTimer = setTimeout(() => {
          forceKillTimer = null;
          if (!exited) {
            signalProcessGroup(ptyProcess.pid, ptyProcess, 'SIGKILL');
          }
        }, killGraceMs);
        forceKillTimer.unref?.();
      }
    },
    write: (data: string) => {
      if (!exited) ptyProcess.write(data);
    },
  };
}
