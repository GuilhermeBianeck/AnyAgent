/**
 * `anyagent wire-mcp` — inject the anyagent entry into an MCP client config.
 *
 * Equivalent to `node hub/dist/tools/wire-mcp.js` but built into the binary.
 *
 *   anyagent wire-mcp --url URL [--token TOK | --token-env VAR | --token-stdin] [--config PATH] [--name NAME] [--print]
 *
 * Also reads ANYAGENT_MCP_TOKEN from the environment if no token flag is passed,
 * avoiding exposing bearer tokens in `ps` output.
 * Auto-detects ~/.claude.json and ~/.cursor/mcp.json; refuses to silently drop
 * credentials into a repo-local ./.mcp.json unless --config is explicitly given.
 * Backs up the original to `<file>.bak` (mode 0600) before writing.
 */

import { readFileSync, writeFileSync, existsSync, copyFileSync, chmodSync, mkdirSync } from 'fs';
import { dirname, join } from 'path';
import { homedir } from 'os';

interface Args {
  url?: string;
  token?: string;
  tokenEnv?: string;
  tokenStdin?: boolean;
  config?: string;
  print?: boolean;
  name?: string;
}

function parseArgs(argv: string[]): Args {
  const out: Args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = argv[i + 1];
    switch (a) {
      case '--url': out.url = next; i++; break;
      case '--token': out.token = next; i++; break;
      case '--token-env': out.tokenEnv = next; i++; break;
      case '--token-stdin': out.tokenStdin = true; break;
      case '--config': out.config = next; i++; break;
      case '--name': out.name = next; i++; break;
      case '--print': out.print = true; break;
      default:
        if (a.startsWith('--')) {
          console.error(`[wire-mcp] unknown flag: ${a}`);
        }
    }
  }
  return out;
}

function candidateConfigs(): Array<{ path: string; client: string }> {
  const home = homedir();
  return [
    { path: join(home, '.claude.json'),           client: 'Claude Code (global)' },
    { path: join(home, '.cursor', 'mcp.json'),    client: 'Cursor (global)' },
  ];
}

function readExistingJsonStrict(p: string): { ok: true; data: Record<string, unknown> } | { ok: false; error: string } {
  if (!existsSync(p)) return { ok: true, data: {} };
  let text: string;
  try {
    text = readFileSync(p, 'utf-8');
  } catch (err) {
    return { ok: false, error: `Failed to read ${p}: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (!text.trim()) return { ok: true, data: {} };
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { ok: true, data: parsed as Record<string, unknown> };
    }
    return { ok: false, error: `Refusing to overwrite ${p}: root JSON value is not an object` };
  } catch (err) {
    return { ok: false, error: `Refusing to overwrite corrupt JSON in ${p}: ${err instanceof Error ? err.message : String(err)}` };
  }
}

function renderSnippet(name: string, url: string, token: string): string {
  return JSON.stringify({
    mcpServers: {
      [name]: {
        type: 'http',
        url,
        headers: { Authorization: `Bearer ${token}` },
      },
    },
  }, null, 2);
}

function resolveToken(args: Args): string | undefined {
  if (args.token) return args.token;
  if (args.tokenEnv) return process.env[args.tokenEnv]?.trim() || undefined;
  if (args.tokenStdin) {
    try {
      return readFileSync(0, 'utf-8').trim() || undefined;
    } catch {
      return undefined;
    }
  }
  return process.env.ANYAGENT_MCP_TOKEN?.trim() || undefined;
}

export async function runWireMcp(argv: string[]): Promise<number> {
  const args = parseArgs(argv);
  const token = resolveToken(args);
  if (!args.url || !token) {
    console.error('[wire-mcp] --url and a token (--token, --token-env VAR, --token-stdin, or ANYAGENT_MCP_TOKEN) are required');
    return 1;
  }
  const name = args.name ?? 'anyagent';

  if (args.print) {
    process.stdout.write(renderSnippet(name, args.url, token) + '\n');
    return 0;
  }

  let target: { path: string; client: string } | null = null;
  if (args.config) {
    target = { path: args.config, client: 'custom' };
  } else {
    for (const c of candidateConfigs()) {
      if (existsSync(c.path)) { target = c; break; }
    }
    if (!target) {
      // Do not silently drop bearer tokens into a repo-local ./.mcp.json that
      // might be committed to git (SEC-16). Exit 2 so callers can guide the user.
      console.error('[wire-mcp] No supported global MCP client config found (~/.claude.json or ~/.cursor/mcp.json).');
      console.error('[wire-mcp] Pass --config /path/to/config.json to write to a specific file, or --print to copy the JSON snippet.');
      return 2;
    }
  }

  const parsed = readExistingJsonStrict(target.path);
  if (!parsed.ok) {
    console.error(`[wire-mcp] ${parsed.error}`);
    return 1;
  }
  const existing = parsed.data;
  const mcpServers = (existing.mcpServers && typeof existing.mcpServers === 'object' && !Array.isArray(existing.mcpServers))
    ? existing.mcpServers as Record<string, unknown>
    : {};

  mkdirSync(dirname(target.path), { recursive: true });

  if (existsSync(target.path)) {
    const bakPath = target.path + '.bak';
    try {
      copyFileSync(target.path, bakPath);
      chmodSync(bakPath, 0o600);
    } catch { /* best effort */ }
  }

  mcpServers[name] = {
    type: 'http',
    url: args.url,
    headers: { Authorization: `Bearer ${token}` },
  };
  existing.mcpServers = mcpServers;

  writeFileSync(target.path, JSON.stringify(existing, null, 2) + '\n', { mode: 0o600 });
  try { chmodSync(target.path, 0o600); } catch { /* best effort on non-POSIX */ }
  console.log(`[wire-mcp] Updated ${target.client}: ${target.path}`);
  console.log(`[wire-mcp] Reopen your MCP client to pick up the new server.`);
  return 0;
}
