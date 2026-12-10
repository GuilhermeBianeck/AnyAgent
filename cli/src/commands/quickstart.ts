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
import { adminRequest } from './ctl.js';

/**
 * Presets — map a detected AI CLI binary to its default capabilities and
 * one-shot print-mode arguments (UX-02). Matches add-worker.sh.
 */
const AGENT_PRESETS: Record<string, { caps: string[]; args: string[] }> = {
  claude: { caps: ['coding', 'refactoring', 'testing', 'shell'], args: ['-p'] },
  codex:  { caps: ['coding', 'review', 'refactoring'],           args: ['exec', '--skip-git-repo-check', '-'] },
  aider:  { caps: ['coding', 'git', 'refactoring'],              args: ['--yes', '--no-pretty'] },
  ollama: { caps: ['llm', 'chat', 'local'],                      args: [] },
  gemini: { caps: ['coding', 'chat', 'research'],                args: ['-p'] },
  goose:  { caps: ['coding', 'automation', 'mcp'],               args: ['run', '--text'] },
  bash:   { caps: ['shell', 'scripts', 'ops'],                   args: [] },
};

// Never auto-expose raw shell (`bash`) without explicit `--binary bash` or `--allow-shell` (SEC-07).
const CANDIDATES = ['claude', 'codex', 'gemini', 'aider', 'goose'] as const;

export interface DiscoveredQuickstartAgent {
  name: string;
  driver: 'exec' | 'http';
  binary?: string;
  args?: string[];
  description: string;
  capabilities: string[];
  concurrency?: number;
  sandbox?: 'none' | 'standard';
  http?: {
    url: string;
    format: 'ollama' | 'openai';
    model: string;
    headersEnv?: Record<string, string>;
  };
}

function sanitizeModelId(model: string): string {
  return model.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'model';
}

async function probeLocalOllamaModels(): Promise<string[]> {
  try {
    const res = await fetch('http://127.0.0.1:11434/api/tags', { signal: AbortSignal.timeout(1200) });
    if (res.ok) {
      const json = (await res.json()) as { models?: Array<{ name?: string }> };
      const names = (json.models ?? []).map(m => m.name?.trim()).filter((x): x is string => Boolean(x));
      if (names.length > 0) return names.slice(0, 3);
    }
  } catch { /* fallback to CLI */ }
  const probe = spawnSync('ollama', ['list'], { encoding: 'utf-8', timeout: 2000 });
  if (probe.status !== 0 || !probe.stdout) return [];
  return probe.stdout
    .split('\n')
    .slice(1)
    .map(l => l.trim().split(/\s+/)[0])
    .filter((x): x is string => Boolean(x))
    .slice(0, 3);
}

function hasBinaryOnPath(bin: string): boolean {
  const whichCmd = process.platform === 'win32' ? 'where' : 'which';
  const r = spawnSync(whichCmd, [bin], { encoding: 'utf-8' });
  return r.status === 0 && Boolean(r.stdout.trim());
}

/**
 * Discover ALL available local AI CLIs, local Ollama models, and optional API-key
 * HTTP models so `anyagent quickstart` launches a real multi-model fleet on Day 1.
 */
export async function discoverLocalAgents(opts: {
  explicitBinary?: string;
  allowShell?: boolean;
  ollamaModelsOverride?: string[];
  installedBinariesOverride?: string[];
  env?: NodeJS.ProcessEnv;
} = {}): Promise<DiscoveredQuickstartAgent[]> {
  const out: DiscoveredQuickstartAgent[] = [];
  const env = opts.env ?? process.env;
  const isInstalled = (b: string) =>
    opts.installedBinariesOverride ? opts.installedBinariesOverride.includes(b) : hasBinaryOnPath(b);

  if (opts.explicitBinary) {
    const preset = AGENT_PRESETS[opts.explicitBinary] ?? { caps: ['general'], args: [] };
    out.push({
      name: opts.explicitBinary,
      driver: 'exec',
      binary: opts.explicitBinary,
      args: [...preset.args],
      description: `${opts.explicitBinary} on localhost`,
      capabilities: [...preset.caps],
      concurrency: 2,
      sandbox: 'standard',
    });
    return out;
  }

  for (const bin of CANDIDATES) {
    if (!isInstalled(bin)) continue;
    const preset = AGENT_PRESETS[bin] ?? { caps: ['general'], args: [] };
    out.push({
      name: bin,
      driver: 'exec',
      binary: bin,
      args: [...preset.args],
      description: `${bin} CLI on localhost`,
      capabilities: [...preset.caps],
      concurrency: 2,
      sandbox: 'standard',
    });
  }

  const ollamaModels = opts.ollamaModelsOverride ?? (await probeLocalOllamaModels());
  for (const model of ollamaModels.slice(0, 2)) {
    out.push({
      name: ollamaModels.length === 1 ? 'ollama' : `ollama_${sanitizeModelId(model)}`,
      driver: 'http',
      description: `Local Ollama (${model}) — 100% private, $0`,
      capabilities: ['llm', 'chat', 'local', 'private', model.split(':')[0] ?? 'ollama'],
      concurrency: 2,
      http: {
        url: 'http://127.0.0.1:11434/api/generate',
        format: 'ollama',
        model,
      },
    });
  }

  if (env.OPENAI_API_KEY?.trim()) {
    out.push({
      name: 'chatgpt',
      driver: 'http',
      description: 'OpenAI ChatGPT API (local headersEnv key)',
      capabilities: ['llm', 'chat', 'coding', 'reasoning'],
      concurrency: 4,
      http: {
        url: 'https://api.openai.com/v1/chat/completions',
        format: 'openai',
        model: env.OPENAI_MODEL?.trim() || 'gpt-4o-mini',
        headersEnv: { Authorization: 'OPENAI_BEARER_HEADER' },
      },
    });
  }

  if (out.length === 0 && opts.allowShell && isInstalled('bash')) {
    out.push({
      name: 'bash',
      driver: 'exec',
      binary: 'bash',
      args: [],
      description: 'bash on localhost',
      capabilities: ['shell', 'scripts', 'ops'],
      concurrency: 1,
      sandbox: 'standard',
    });
  }

  return out;
}

export function renderQuickstartYaml(agents: DiscoveredQuickstartAgent[]): string {
  const lines: string[] = [
    'worker:',
    '  name: local-workstation',
    '  description: Auto-discovered multi-model local fleet',
    '  maxConcurrency: 4',
    'agents:',
  ];
  for (const a of agents) {
    lines.push(`  - name: ${JSON.stringify(a.name)}`);
    lines.push(`    driver: ${a.driver}`);
    if (a.binary) lines.push(`    binary: ${JSON.stringify(a.binary)}`);
    if (a.args && a.args.length > 0) lines.push(`    args: ${JSON.stringify(a.args)}`);
    lines.push(`    description: ${JSON.stringify(a.description)}`);
    lines.push(`    capabilities: ${JSON.stringify(a.capabilities)}`);
    lines.push(`    concurrency: ${a.concurrency ?? 2}`);
    if (a.driver === 'exec') lines.push(`    sandbox: ${a.sandbox ?? 'standard'}`);
    if (a.http) {
      lines.push('    http:');
      lines.push(`      url: ${JSON.stringify(a.http.url)}`);
      lines.push(`      format: ${a.http.format}`);
      lines.push(`      model: ${JSON.stringify(a.http.model)}`);
      if (a.http.headersEnv) {
        lines.push('      headersEnv:');
        for (const [k, v] of Object.entries(a.http.headersEnv)) {
          lines.push(`        ${k}: ${JSON.stringify(v)}`);
        }
      }
    }
  }
  return lines.join('\n') + '\n';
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

  // 4. Auto-discover ALL local AI CLIs, running Ollama models & optional HTTP models.
  const discovered = args.hubOnly
    ? []
    : await discoverLocalAgents({ explicitBinary: args.binary, allowShell: args.allowShell });

  if (discovered.length > 0) {
    mkdirSync(args.workerDir, { recursive: true, mode: 0o700 });
    const workerYamlPath = join(args.workerDir, 'anyagent.yaml');
    if (!existsSync(workerYamlPath)) {
      writeFileSync(workerYamlPath, renderQuickstartYaml(discovered), { mode: 0o600 });
      chmodSync(workerYamlPath, 0o600);
    }
    const workerEnvPath = join(args.workerDir, '.env');
    if (!existsSync(workerEnvPath)) {
      writeFileSync(workerEnvPath, [
        `HUB_URL=ws://127.0.0.1:${wsPort}`,
        `WS_SECRET=${wsSecret}`,
        'WORKER_NAME=local-workstation',
        'WORKER_DESCRIPTION=Quickstart multi-model local fleet',
        '',
      ].join('\n'), { mode: 0o600 });
      chmodSync(workerEnvPath, 0o600);
    }
  }

  // 5. Start the hub as a child process.
  console.log('');
  console.log(`[quickstart] starting hub (Ctrl+C to stop)...`);
  console.log(`[quickstart] MCP endpoint:     http://127.0.0.1:${mcpPort}/mcp`);
  console.log(`[quickstart] ChatGPT OpenAPI:  http://127.0.0.1:${mcpPort}/openapi.json`);

  const hubChild = spawn(process.execPath, selfExecArgs('hub'), {
    stdio: 'inherit',
    env: { ...process.env, ANYAGENT_HUB_DIR: args.hubDir },
  });

  // 6. Wait for /health, mint 1-click Operator Console link, and launch multi-model worker.
  let workerChild: ReturnType<typeof spawn> | null = null;
  const healthy = await waitForHealth(mcpPort, 6000);
  if (healthy) {
    const sockPath = join(args.hubDir, 'run', 'admin.sock');
    try {
      const linkRes = await adminRequest<{ url?: string }>(sockPath, 'POST', '/v1/console/magic-link', {});
      if (linkRes.status === 200 && linkRes.data?.url) {
        console.log('');
        console.log(`[quickstart] Operator Console (Council, Pipelines, Memory, Live PTY):`);
        console.log(`  ${linkRes.data.url}`);
        console.log('');
      }
    } catch { /* admin socket optional on Windows */ }
  }

  if (discovered.length > 0) {
    if (!healthy) {
      console.error(`[quickstart] Hub did not respond on http://127.0.0.1:${mcpPort}/health within 6s — skipping local worker.`);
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
        const workerEnv: NodeJS.ProcessEnv = { ...process.env };
        if (process.env.OPENAI_API_KEY?.trim()) {
          workerEnv.OPENAI_BEARER_HEADER = `Bearer ${process.env.OPENAI_API_KEY.trim()}`;
        }
        console.log(`[quickstart] starting local multi-model worker (${discovered.map(d => d.name).join(', ')})...`);
        workerChild = spawn(process.execPath, selfExecArgs('worker'), {
          stdio: 'inherit',
          cwd: args.workerDir,
          env: workerEnv,
        });
      }
    }
  } else {
    console.log(`[quickstart] No local AI CLI or Ollama models detected.`);
    console.log(`[quickstart] Install Ollama, Claude Code, Codex, or Gemini CLI — or pair a remote worker in the Operator Console!`);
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
