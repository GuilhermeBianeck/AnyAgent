/**
 * `anyagent quickstart` — one-command local hub + worker bootstrap.
 *
 * Generates WS_SECRET + MCP_TOKEN, writes hub/.env with AUTO_APPROVE_LOOPBACK=1,
 * starts the hub (and local worker when an AI CLI is detected on PATH), and
 * wires the MCP client config. Ctrl+C stops both processes cleanly.
 */

import { randomBytes } from 'crypto';
import { writeFileSync, readFileSync, existsSync, mkdirSync, chmodSync } from 'fs';
import { join, resolve } from 'path';
import { spawn, spawnSync } from 'child_process';
import { runWireMcp } from './wire-mcp.js';

/**
 * Presets — map a detected AI CLI binary to its default capabilities and
 * one-shot print-mode arguments (UX-02). Matches add-worker.sh.
 */
const AGENT_PRESETS: Record<string, { caps: string[]; args: string[] }> = {
  claude: { caps: ['coding', 'refactoring', 'testing', 'shell'], args: ['-p'] },
  codex:  { caps: ['coding', 'review', 'refactoring'],           args: ['exec', '--skip-git-repo-check', '-'] },
  aider:  { caps: ['coding', 'git', 'refactoring'],              args: ['--yes', '--no-pretty'] },
  ollama: { caps: ['llm', 'chat', 'local'],                      args: [] },
  gemini: { caps: ['coding', 'chat'],                            args: ['-p'] },
  bash:   { caps: ['shell', 'scripts', 'ops'],                   args: [] },
};

// Never auto-expose raw shell (`bash`) without explicit `--binary bash` or `--allow-shell` (SEC-07).
const CANDIDATES = ['claude', 'codex', 'aider', 'ollama', 'gemini'] as const;

function sanitizeModelId(model: string): string {
  return model.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'model';
}

function probeOllamaModel(): string | null {
  const probe = spawnSync('ollama', ['list'], { encoding: 'utf-8', timeout: 2500 });
  if (probe.status !== 0 || !probe.stdout) return null;
  const lines = probe.stdout.split('\n').slice(1).map(l => l.trim()).filter(Boolean);
  if (lines.length === 0) return null;
  const firstModel = lines[0].split(/\s+/)[0];
  return firstModel || null;
}

function whichBinary(allowShell: boolean): string | null {
  const whichCmd = process.platform === 'win32' ? 'where' : 'which';
  const list: readonly string[] = allowShell ? [...CANDIDATES, 'bash'] : CANDIDATES;
  for (const bin of list) {
    const r = spawnSync(whichCmd, [bin], { encoding: 'utf-8' });
    if (r.status === 0 && r.stdout.trim()) return bin;
  }
  return null;
}

/**
 * Build argv for re-execing ourselves with a subcommand.
 */
function selfExecArgs(sub: string, extra: string[] = []): string[] {
  let isSea = false;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const sea = require('node:sea') as { isSea?: () => boolean };
    isSea = typeof sea.isSea === 'function' ? sea.isSea() : false;
  } catch { /* pre-22 or no SEA — treat as non-SEA */ }
  return isSea ? [sub, ...extra] : [process.argv[1]!, sub, ...extra];
}

async function waitForHealth(port: number, timeoutMs = 5000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, {
        signal: AbortSignal.timeout(500),
      });
      if (res.ok) return true;
    } catch {
      // Not listening yet
    }
    await new Promise(r => setTimeout(r, 200));
  }
  return false;
}

interface Args {
  wire: boolean;
  config?: string;
  port?: number;
  wsPort?: number;
  hubDir: string;
  workerDir: string;
  /** Skip local worker spawn even if an AI CLI is on PATH. */
  hubOnly: boolean;
  /** Force a specific binary instead of PATH-autodetect. */
  binary?: string;
  /** Opt in to bash fallback if no AI CLI is installed. */
  allowShell: boolean;
}

function parseArgs(argv: string[]): Args {
  const hubDir = resolve(process.env.ANYAGENT_HUB_DIR ?? './anyagent-hub');
  const out: Args = {
    wire: true,
    hubDir,
    workerDir: resolve('./anyagent-worker'),
    hubOnly: false,
    allowShell: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = argv[i + 1];
    switch (a) {
      case '--no-wire':     out.wire = false; break;
      case '--config':      out.config = next; i++; break;
      case '--port':        out.port = parseInt(next, 10); i++; break;
      case '--ws-port':     out.wsPort = parseInt(next, 10); i++; break;
      case '--dir':         out.hubDir = resolve(next); i++; break;
      case '--worker-dir':  out.workerDir = resolve(next); i++; break;
      case '--hub-only':    out.hubOnly = true; break;
      case '--binary':      out.binary = next; i++; break;
      case '--allow-shell': out.allowShell = true; break;
    }
  }
  return out;
}

function rand(): string {
  return randomBytes(24).toString('hex');
}

export async function runQuickstart(argv: string[]): Promise<number> {
  const args = parseArgs(argv);
  const mcpPort = args.port ?? 3000;
  const wsPort = args.wsPort ?? 8080;

  // 1. Ensure the hub directory exists with data/ + logs/
  mkdirSync(join(args.hubDir, 'data'), { recursive: true, mode: 0o700 });
  mkdirSync(join(args.hubDir, 'logs'), { recursive: true, mode: 0o700 });

  // 2. Generate or reuse config
  const envPath = join(args.hubDir, '.env');
  let mcpToken: string;
  let wsSecret: string;
  if (existsSync(envPath)) {
    const text = readFileSync(envPath, 'utf-8');
    const mToken = text.match(/^MCP_TOKEN=(.+)$/m);
    const mSecret = text.match(/^WS_SECRET=(.+)$/m);
    mcpToken = mToken ? mToken[1].trim() : rand();
    wsSecret = mSecret ? mSecret[1].trim() : '';
    console.log(`[quickstart] reusing existing ${envPath}`);
  } else {
    mcpToken = rand();
    wsSecret = rand();
    const envBody = [
      'ALLOWED_USER_ID=0',
      `WS_PORT=${wsPort}`,
      `WS_SECRET=${wsSecret}`,
      `MCP_PORT=${mcpPort}`,
      `MCP_TOKEN=${mcpToken}`,
      'AUTO_APPROVE_LOOPBACK=1',
      '',
    ].join('\n');
    writeFileSync(envPath, envBody, { mode: 0o600 });
    chmodSync(envPath, 0o600);
    console.log(`[quickstart] wrote ${envPath}`);
  }

  // 3. Wire MCP config (optional)
  if (args.wire) {
    const wireArgs = ['--url', `http://127.0.0.1:${mcpPort}`, '--token', mcpToken];
    if (args.config) wireArgs.push('--config', args.config);
    const rc = await runWireMcp(wireArgs);
    if (rc === 2) {
      console.log('[quickstart] Paste this into your MCP client config (or re-run with --config <path>):');
      await runWireMcp(['--url', `http://127.0.0.1:${mcpPort}`, '--token', mcpToken, '--print']);
    } else if (rc !== 0) {
      console.error('[quickstart] wire-mcp failed; continuing with hub start');
    }
  }

  // 4. Detect an AI CLI for the local worker, unless --hub-only / no-binary.
  let workerSpec: { name: string; binary: string; args: string[]; caps: string[]; desc: string } | null = null;
  if (!args.hubOnly) {
    const binary = args.binary ?? whichBinary(args.allowShell);
    if (binary === 'ollama') {
      const model = probeOllamaModel();
      if (!model) {
        console.warn('[quickstart] ollama found on PATH, but no local models are downloaded (`ollama pull llama3.2`). Skipping local worker.');
      } else {
        workerSpec = {
          name: `ollama-${sanitizeModelId(model)}`,
          binary: 'ollama',
          args: ['run', model],
          caps: ['llm', 'chat', 'local', model.split(':')[0] ?? 'ollama'],
          desc: `ollama ${model} on localhost`,
        };
      }
    } else if (binary) {
      const preset = AGENT_PRESETS[binary] ?? { caps: ['general'], args: [] };
      workerSpec = {
        name: binary,
        binary,
        args: [...preset.args],
        caps: [...preset.caps],
        desc: `${binary} on localhost`,
      };
    }

    if (workerSpec) {
      mkdirSync(args.workerDir, { recursive: true, mode: 0o700 });
      const workerEnvPath = join(args.workerDir, '.env');
      if (!existsSync(workerEnvPath)) {
        const agents = JSON.stringify([{
          name: workerSpec.name,
          binary: workerSpec.binary,
          args: workerSpec.args,
          description: workerSpec.desc,
          capabilities: workerSpec.caps,
        }]);
        writeFileSync(workerEnvPath, [
          `HUB_URL=ws://127.0.0.1:${wsPort}`,
          `WS_SECRET=${wsSecret}`,
          `WORKER_NAME=${workerSpec.name}-local`,
          'WORKER_DESCRIPTION=Quickstart local worker',
          `WORKER_AGENTS=${agents}`,
          '',
        ].join('\n'), { mode: 0o600 });
        chmodSync(workerEnvPath, 0o600);
      }
    }
  }

  // 5. Start the hub as a child process.
  console.log('');
  console.log(`[quickstart] starting hub (Ctrl+C to stop)...`);
  console.log(`[quickstart] MCP endpoint: http://127.0.0.1:${mcpPort}`);

  const hubChild = spawn(process.execPath, selfExecArgs('hub'), {
    stdio: 'inherit',
    env: { ...process.env, ANYAGENT_HUB_DIR: args.hubDir },
  });

  // 6. Wait for /health before generating pair code + starting local worker (UX-03).
  let workerChild: ReturnType<typeof spawn> | null = null;
  if (workerSpec) {
    const healthy = await waitForHealth(mcpPort, 5000);
    if (!healthy) {
      console.error(`[quickstart] Hub did not respond on http://127.0.0.1:${mcpPort}/health within 5s — skipping local worker.`);
    } else {
      const pairResult = spawnSync(process.execPath, selfExecArgs('pair'), {
        env: { ...process.env, ANYAGENT_HUB_DIR: args.hubDir },
        encoding: 'utf-8',
      });
      const code = pairResult.stdout.trim();
      if (!/^[A-F0-9]{32}$/.test(code)) {
        console.error('[quickstart] Failed to generate pair code — skipping local worker.');
      } else {
        const workerEnvPath = join(args.workerDir, '.env');
        const text = readFileSync(workerEnvPath, 'utf-8');
        const hasCreds = /^NODE_ID=.+$/m.test(text) && /^PRIVATE_KEY_HEX=.+$/m.test(text);
        if (!hasCreds) {
          const withCode = /^PAIR_CODE=.*/m.test(text)
            ? text.replace(/^PAIR_CODE=.*/m, `PAIR_CODE=${code}`)
            : text + `PAIR_CODE=${code}\n`;
          writeFileSync(workerEnvPath, withCode, { mode: 0o600 });
          chmodSync(workerEnvPath, 0o600);
        }
        console.log(`[quickstart] starting local worker (${workerSpec.name})...`);
        workerChild = spawn(process.execPath, selfExecArgs('worker'), {
          stdio: 'inherit',
          cwd: args.workerDir,
        });
      }
    }
  } else {
    console.log(`[quickstart] No AI CLI detected on PATH. Worker not started.`);
    console.log(`[quickstart] To add a worker yourself (read WS_SECRET from ${envPath}):`);
    console.log(`   anyagent worker --hub ws://127.0.0.1:${wsPort} --secret <WS_SECRET> --pair $(ANYAGENT_HUB_DIR=${args.hubDir} anyagent pair) --agents '[{"name":"claude","binary":"claude","args":["-p"],"capabilities":["coding"]}]'`);
  }

  return new Promise<number>((resolvePromise) => {
    const forward = (sig: NodeJS.Signals): void => {
      hubChild.kill(sig);
      workerChild?.kill(sig);
    };
    process.on('SIGINT', forward);
    process.on('SIGTERM', forward);
    hubChild.on('exit', (code) => {
      workerChild?.kill('SIGTERM');
      resolvePromise(code ?? 0);
    });
  });
}
