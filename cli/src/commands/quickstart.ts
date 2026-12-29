/**
 * `anyagent quickstart` — one-command local hub + worker bootstrap.
 *
 * Stores hub & worker state cleanly under `~/.anyagent` (`~/.anyagent/hub` and
 * `~/.anyagent/worker`) by default instead of polluting `process.cwd()`, sets
 * `cwd` + `allowedCwds` for Day-1 coding CLI calls, uses fixed headless CLI args
 * (`{{prompt}}` / `--permission-mode acceptEdits` / `--full-auto`), merges newly
 * discovered agents on re-run, and wires MCP client config (`.../mcp`).
 */

import { randomBytes } from 'crypto';
import { writeFileSync, readFileSync, existsSync, mkdirSync, chmodSync } from 'fs';
import { homedir } from 'os';
import { join, resolve } from 'path';
import { spawn, spawnSync } from 'child_process';
import YAML from 'yaml';
import { runWireMcp } from './wire-mcp.js';
import { adminRequest } from './ctl.js';

/**
 * Presets — map a detected AI CLI binary to its default capabilities, headless
 * args matching official recipes, and Privacy-Shield-safe descriptions (never
 * putting `"localhost"` or `"local"` on cloud-backed CLIs!).
 */
const AGENT_PRESETS: Record<string, { caps: string[]; args: string[]; description: string }> = {
  claude: {
    caps: ['coding', 'refactoring', 'testing', 'git', 'review'],
    args: ['-p', '--permission-mode', 'acceptEdits'],
    description: 'Claude Code CLI coding agent',
  },
  codex: {
    caps: ['coding', 'review', 'refactoring', 'testing', 'patch'],
    args: ['exec', '--full-auto', '--skip-git-repo-check', '-'],
    description: 'OpenAI Codex CLI coding agent',
  },
  aider: {
    caps: ['coding', 'git', 'patch', 'refactoring'],
    args: ['--yes-always', '--no-auto-commits', '--message', '{{prompt}}'],
    description: 'Aider git-native CLI coding agent',
  },
  gemini: {
    caps: ['coding', 'chat', 'research', 'analysis'],
    args: ['-p', '{{prompt}}'],
    description: 'Google Gemini CLI coding and research agent',
  },
  goose: {
    caps: ['coding', 'automation', 'research'],
    args: ['run', '--no-session', '--text', '{{prompt}}'],
    description: 'Block Goose developer CLI agent',
  },
  ollama: {
    caps: ['llm', 'chat', 'local'],
    args: [],
    description: 'Local Ollama CLI model runner',
  },
  bash: {
    caps: ['shell', 'scripts', 'ops'],
    args: [],
    description: 'Bash shell script runner',
  },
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
  cwd?: string;
  allowedCwds?: string[];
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
  includeOpenAi?: boolean;
  noOpenAi?: boolean;
  launchCwd?: string;
  homeDir?: string;
  ollamaModelsOverride?: string[];
  installedBinariesOverride?: string[];
  env?: NodeJS.ProcessEnv;
} = {}): Promise<DiscoveredQuickstartAgent[]> {
  const out: DiscoveredQuickstartAgent[] = [];
  const env = opts.env ?? process.env;
  const launchCwd = resolve(opts.launchCwd ?? process.cwd());
  const home = resolve(opts.homeDir ?? homedir());
  const defaultAllowedCwds = [...new Set([launchCwd, home])];

  const isInstalled = (b: string) =>
    opts.installedBinariesOverride ? opts.installedBinariesOverride.includes(b) : hasBinaryOnPath(b);

  if (opts.explicitBinary) {
    const preset = AGENT_PRESETS[opts.explicitBinary] ?? {
      caps: ['general'],
      args: [],
      description: `${opts.explicitBinary} CLI agent`,
    };
    out.push({
      name: opts.explicitBinary,
      driver: 'exec',
      binary: opts.explicitBinary,
      args: [...preset.args],
      description: preset.description,
      capabilities: [...preset.caps],
      concurrency: 2,
      sandbox: 'standard',
      cwd: launchCwd,
      allowedCwds: defaultAllowedCwds,
    });
    return out;
  }

  for (const bin of CANDIDATES) {
    if (!isInstalled(bin)) continue;
    const preset = AGENT_PRESETS[bin]!;
    out.push({
      name: bin,
      driver: 'exec',
      binary: bin,
      args: [...preset.args],
      description: preset.description,
      capabilities: [...preset.caps],
      concurrency: 2,
      sandbox: 'standard',
      cwd: launchCwd,
      allowedCwds: defaultAllowedCwds,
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

  const hasOpenAiKey = Boolean(env.OPENAI_API_KEY?.trim());
  if (!opts.noOpenAi && (opts.includeOpenAi || hasOpenAiKey)) {
    if (hasOpenAiKey) {
      console.log('[quickstart] Detected OPENAI_API_KEY -> exposing chatgpt[http]');
    }
    out.push({
      name: 'chatgpt',
      driver: 'http',
      description: 'OpenAI ChatGPT HTTP model',
      capabilities: ['llm', 'chat', 'coding', 'reasoning'],
      concurrency: 4,
      http: {
        url: 'https://api.openai.com/v1/chat/completions',
        format: 'openai',
        model: env.OPENAI_MODEL?.trim() || 'gpt-4o-mini',
        headersEnv: { Authorization: 'OPENAI_API_KEY' },
      },
    });
  }

  if (out.length === 0 && opts.allowShell && isInstalled('bash')) {
    out.push({
      name: 'bash',
      driver: 'exec',
      binary: 'bash',
      args: [],
      description: 'Bash shell script runner',
      capabilities: ['shell', 'scripts', 'ops'],
      concurrency: 1,
      sandbox: 'standard',
      cwd: launchCwd,
      allowedCwds: defaultAllowedCwds,
    });
  }

  return out;
}

export function renderQuickstartYaml(agents: DiscoveredQuickstartAgent[]): string {
  const lines: string[] = [
    'worker:',
    '  name: local-workstation',
    '  description: Auto-discovered multi-model fleet',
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
    if (a.driver === 'exec') {
      lines.push(`    sandbox: ${a.sandbox ?? 'standard'}`);
      if (a.cwd) lines.push(`    cwd: ${JSON.stringify(a.cwd)}`);
      if (a.allowedCwds && a.allowedCwds.length > 0) {
        lines.push(`    allowedCwds: ${JSON.stringify(a.allowedCwds)}`);
      }
    }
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
 * Merge newly discovered local agents into an existing `anyagent.yaml` on re-run
 * without clobbering user customizations, ensuring startup logs match declared agents.
 */
export function mergeQuickstartYaml(
  existingYamlText: string,
  discovered: DiscoveredQuickstartAgent[],
): { yamlText: string; addedNames: string[]; allNames: string[] } {
  let doc: Record<string, unknown> = {};
  try {
    const parsed = YAML.parse(existingYamlText);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      doc = parsed as Record<string, unknown>;
    }
  } catch {
    const fresh = renderQuickstartYaml(discovered);
    return {
      yamlText: fresh,
      addedNames: discovered.map(d => d.name),
      allNames: discovered.map(d => d.name),
    };
  }

  const existingAgents = Array.isArray(doc.agents)
    ? [...(doc.agents as Array<Record<string, unknown>>)]
    : [];
  const existingByName = new Map<string, Record<string, unknown>>();
  for (const entry of existingAgents) {
    if (entry && typeof entry.name === 'string') {
      existingByName.set(entry.name, entry);
    }
  }

  const addedNames: string[] = [];
  for (const d of discovered) {
    const existing = existingByName.get(d.name);
    if (!existing) {
      const serialized: Record<string, unknown> = {
        name: d.name,
        driver: d.driver,
        ...(d.binary ? { binary: d.binary } : {}),
        ...(d.args && d.args.length > 0 ? { args: d.args } : {}),
        description: d.description,
        capabilities: d.capabilities,
        concurrency: d.concurrency ?? 2,
        ...(d.driver === 'exec' ? { sandbox: d.sandbox ?? 'standard' } : {}),
        ...(d.cwd ? { cwd: d.cwd } : {}),
        ...(d.allowedCwds && d.allowedCwds.length > 0 ? { allowedCwds: d.allowedCwds } : {}),
        ...(d.http ? { http: d.http } : {}),
      };
      existingAgents.push(serialized);
      existingByName.set(d.name, serialized);
      addedNames.push(d.name);
    } else if (d.driver === 'exec' && d.cwd) {
      // Ensure current launchCwd is included in allowedCwds when re-running from a new project dir
      const curAllowed = Array.isArray(existing.allowedCwds)
        ? (existing.allowedCwds as unknown[]).filter((x): x is string => typeof x === 'string')
        : [];
      if (curAllowed.length > 0 && !curAllowed.includes(d.cwd)) {
        existing.allowedCwds = [...new Set([...curAllowed, d.cwd])];
        addedNames.push(`${d.name}:cwd`);
      }
    }
  }

  doc.worker = doc.worker && typeof doc.worker === 'object'
    ? doc.worker
    : { name: 'local-workstation', description: 'Auto-discovered multi-model fleet', maxConcurrency: 4 };
  doc.agents = existingAgents;

  const allNames = existingAgents
    .map(a => (typeof a?.name === 'string' ? a.name : ''))
    .filter(Boolean);

  return {
    yamlText: addedNames.length > 0 ? YAML.stringify(doc) : existingYamlText,
    addedNames: addedNames.filter(n => !n.endsWith(':cwd')),
    allNames,
  };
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

export interface QuickstartArgs {
  wire: boolean;
  config?: string;
  port?: number;
  wsPort?: number;
  baseDir: string;
  hubDir: string;
  workerDir: string;
  hubOnly: boolean;
  binary?: string;
  allowShell: boolean;
  includeOpenAi: boolean;
  noOpenAi: boolean;
}

export function parseQuickstartArgs(argv: string[], home = homedir(), env: NodeJS.ProcessEnv = process.env): QuickstartArgs {
  let baseDir = join(home, '.anyagent');
  let explicitHubDir: string | undefined = env.ANYAGENT_HUB_DIR?.trim() ? resolve(env.ANYAGENT_HUB_DIR.trim()) : undefined;
  let explicitWorkerDir: string | undefined;

  const out: QuickstartArgs = {
    wire: true,
    baseDir,
    hubDir: explicitHubDir ?? join(baseDir, 'hub'),
    workerDir: join(baseDir, 'worker'),
    hubOnly: false,
    allowShell: false,
    includeOpenAi: false,
    noOpenAi: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = argv[i + 1];
    switch (a) {
      case '--no-wire':        out.wire = false; break;
      case '--config':         out.config = next; i++; break;
      case '--port':           out.port = parseInt(next, 10); i++; break;
      case '--ws-port':        out.wsPort = parseInt(next, 10); i++; break;
      case '--dir': {
        baseDir = resolve(next);
        out.baseDir = baseDir;
        // Support legacy hub-only directory if `.env` already sits directly inside `--dir`
        if (existsSync(join(baseDir, '.env')) && !existsSync(join(baseDir, 'hub'))) {
          explicitHubDir = baseDir;
        } else {
          explicitHubDir = join(baseDir, 'hub');
        }
        i++;
        break;
      }
      case '--worker-dir':     explicitWorkerDir = resolve(next); i++; break;
      case '--hub-only':       out.hubOnly = true; break;
      case '--binary':         out.binary = next; i++; break;
      case '--allow-shell':    out.allowShell = true; break;
      case '--include-openai': out.includeOpenAi = true; break;
      case '--no-openai':      out.noOpenAi = true; break;
    }
  }

  out.hubDir = explicitHubDir ?? join(baseDir, 'hub');
  out.workerDir = explicitWorkerDir ?? join(baseDir, 'worker');
  return out;
}

function rand(): string {
  return randomBytes(24).toString('hex');
}

export async function runQuickstart(argv: string[]): Promise<number> {
  const args = parseQuickstartArgs(argv);
  const mcpPort = args.port ?? 3000;
  const wsPort = args.wsPort ?? 8080;
  const launchCwd = process.cwd();

  // 1. Ensure the hub directory exists with data/ + logs/ under ~/.anyagent/hub (or --dir)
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

  // 3. Auto-discover ALL local AI CLIs, running Ollama models & optional HTTP models.
  const discovered = args.hubOnly
    ? []
    : await discoverLocalAgents({
        explicitBinary: args.binary,
        allowShell: args.allowShell,
        includeOpenAi: args.includeOpenAi,
        noOpenAi: args.noOpenAi,
        launchCwd,
      });

  // 4. Wire MCP config (`http://127.0.0.1:<port>/mcp`, creating ~/.claude.json if claude CLI is installed)
  if (args.wire) {
    const mcpEndpointUrl = `http://127.0.0.1:${mcpPort}/mcp`;
    const wireArgs = ['--url', mcpEndpointUrl, '--token', mcpToken];
    if (args.config) {
      wireArgs.push('--config', args.config);
    } else if (hasBinaryOnPath('claude') || discovered.some(d => d.binary === 'claude')) {
      wireArgs.push('--create');
    }
    const rc = await runWireMcp(wireArgs);
    if (rc === 2) {
      console.log('[quickstart] Paste this into your MCP client config (or re-run with --config <path>):');
      await runWireMcp(['--url', mcpEndpointUrl, '--token', mcpToken, '--print']);
    } else if (rc !== 0) {
      console.error('[quickstart] wire-mcp failed; continuing with hub start');
    }
  }

  let effectiveAgentNames = discovered.map(d => d.name);
  if (discovered.length > 0 || existsSync(join(args.workerDir, 'anyagent.yaml'))) {
    mkdirSync(args.workerDir, { recursive: true, mode: 0o700 });
    const workerYamlPath = join(args.workerDir, 'anyagent.yaml');
    if (!existsSync(workerYamlPath)) {
      writeFileSync(workerYamlPath, renderQuickstartYaml(discovered), { mode: 0o600 });
      chmodSync(workerYamlPath, 0o600);
    } else {
      const merged = mergeQuickstartYaml(readFileSync(workerYamlPath, 'utf-8'), discovered);
      if (merged.yamlText !== readFileSync(workerYamlPath, 'utf-8')) {
        writeFileSync(workerYamlPath, merged.yamlText, { mode: 0o600 });
        chmodSync(workerYamlPath, 0o600);
        if (merged.addedNames.length > 0) {
          console.log(`[quickstart] merged newly discovered agent(s) into ${workerYamlPath}: ${merged.addedNames.join(', ')}`);
        }
      }
      effectiveAgentNames = merged.allNames;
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
    } else {
      let envText = readFileSync(workerEnvPath, 'utf-8');
      const upsert = (k: string, v: string) => {
        const re = new RegExp(`^${k}=.*$`, 'm');
        envText = re.test(envText) ? envText.replace(re, `${k}=${v}`) : `${envText.trimEnd()}\n${k}=${v}\n`;
      };
      upsert('HUB_URL', `ws://127.0.0.1:${wsPort}`);
      if (wsSecret) upsert('WS_SECRET', wsSecret);
      writeFileSync(workerEnvPath, envText, { mode: 0o600 });
      chmodSync(workerEnvPath, 0o600);
    }
  }

  // 5. Start the hub as a headless child process so TTY REPL never collides with quickstart logs.
  console.log('');
  console.log('[quickstart] starting hub (Ctrl+C to stop)...');
  console.log(`[quickstart] State dir:        ${args.baseDir}`);
  console.log(`[quickstart] MCP endpoint:     http://127.0.0.1:${mcpPort}/mcp`);
  console.log(`[quickstart] ChatGPT OpenAPI:  http://127.0.0.1:${mcpPort}/openapi.json`);

  const hubChild = spawn(process.execPath, selfExecArgs('hub'), {
    stdio: 'inherit',
    env: {
      ...process.env,
      ANYAGENT_HUB_DIR: args.hubDir,
      ANYAGENT_HEADLESS: '1',
    },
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
        console.log('[quickstart] Operator Console (Council, Pipelines, Memory, Live PTY):');
        console.log(`  ${linkRes.data.url}`);
        console.log('');
      }
    } catch { /* admin socket optional on Windows */ }
  }

  if (!args.hubOnly && effectiveAgentNames.length > 0) {
    if (!healthy) {
      console.error(`[quickstart] Hub did not respond on http://127.0.0.1:${mcpPort}/health within 6s — skipping local worker.`);
    } else {
      const pairResult = spawnSync(process.execPath, selfExecArgs('pair'), {
        env: { ...process.env, ANYAGENT_HUB_DIR: args.hubDir, ANYAGENT_HEADLESS: '1' },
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
        console.log(`[quickstart] starting local multi-model worker (${effectiveAgentNames.join(', ')})...`);
        workerChild = spawn(process.execPath, selfExecArgs('worker'), {
          stdio: 'inherit',
          cwd: args.workerDir,
          env: { ...process.env },
        });
      }
    }
  } else if (!args.hubOnly) {
    console.log('[quickstart] No local AI CLI or Ollama models detected.');
    console.log('[quickstart] Install Ollama, Claude Code, Codex, or Gemini CLI — or pair a remote worker in the Operator Console!');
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
