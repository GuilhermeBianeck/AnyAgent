/**
 * wire-mcp — add AnyAgent to an MCP client's config.
 *
 * Detects common global config locations for Claude Code (~/.claude.json) and
 * Cursor (~/.cursor/mcp.json). Backs up the original (config.bak, mode 0600)
 * before writing. Refuses to silently write admin tokens into repo-local
 * ./.mcp.json unless --config is explicitly specified.
 *
 * Usage:
 *   ANYAGENT_MCP_TOKEN=... node dist/tools/wire-mcp.js --url http://localhost:3000
 *   node dist/tools/wire-mcp.js --url http://localhost:3000 --token MCP_TOKEN
 *   node dist/tools/wire-mcp.js --url ... --token-env MCP_TOKEN --config /path/to/file
 *   node dist/tools/wire-mcp.js --url ... --token-stdin --print
 *
 * Exit 0 on success (wrote or printed), 1 on error, 2 if no client detected
 * and --print wasn't passed (so the caller can print guidance).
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

function parseArgs(): Args {
  const out: Args = {};
  const argv = process.argv.slice(2);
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
    }
  }
  return out;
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

// Well-known global MCP client config locations, in preferred order.
// We update the FIRST one that exists — don't touch all of them.
function candidateConfigs(): Array<{ path: string; client: string }> {
  const home = homedir();
  return [
    { path: join(home, '.claude.json'),                   client: 'Claude Code (global)' },
    { path: join(home, '.cursor', 'mcp.json'),            client: 'Cursor (global)' },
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
        // `type` is REQUIRED for Claude Code to recognize an HTTP server.
        // Without it, the CLI treats the entry as stdio and silently ignores
        // it at session start. Confirmed against `claude mcp add --transport http`
        // which writes the same shape.
        type: 'http',
        url,
        headers: { Authorization: `Bearer ${token}` },
      },
    },
  }, null, 2);
}

async function main(): Promise<void> {
  const args = parseArgs();
  const token = resolveToken(args);
  if (!args.url || !token) {
    console.error('[wire-mcp] --url and a token (--token, --token-env VAR, --token-stdin, or ANYAGENT_MCP_TOKEN) are required');
    process.exit(1);
  }
  const name = args.name ?? 'anyagent';

  // --print: just emit the snippet for humans to copy
  if (args.print) {
    process.stdout.write(renderSnippet(name, args.url, token) + '\n');
    return;
  }

  // Pick target config: explicit --config, else first global client config that exists.
  let target: { path: string; client: string } | null = null;
  if (args.config) {
    target = { path: args.config, client: 'custom' };
  } else {
    for (const c of candidateConfigs()) {
      if (existsSync(c.path)) { target = c; break; }
    }
    if (!target) {
      // Refuse to silently drop bearer tokens into a repo-local ./.mcp.json (SEC-16).
      console.error('[wire-mcp] No supported global MCP client config found (~/.claude.json or ~/.cursor/mcp.json).');
      console.error('[wire-mcp] Pass --config /path/to/config.json to write to a specific file, or --print to copy the JSON snippet.');
      process.exit(2);
    }
  }

  const parsed = readExistingJsonStrict(target.path);
  if (!parsed.ok) {
    console.error(`[wire-mcp] ${parsed.error}`);
    process.exit(1);
  }
  const existing = parsed.data;
  const mcpServers = (existing.mcpServers && typeof existing.mcpServers === 'object' && !Array.isArray(existing.mcpServers))
    ? existing.mcpServers as Record<string, unknown>
    : {};

  mkdirSync(dirname(target.path), { recursive: true });

  // Back up the original IFF it existed, before we overwrite
  if (existsSync(target.path)) {
    const bakPath = target.path + '.bak';
    try {
      copyFileSync(target.path, bakPath);
      chmodSync(bakPath, 0o600);
    } catch { /* best effort */ }
  }

  mcpServers[name] = {
    // `type: 'http'` is required — see renderSnippet() for the rationale.
    type: 'http',
    url: args.url,
    headers: { Authorization: `Bearer ${token}` },
  };
  existing.mcpServers = mcpServers;

  writeFileSync(target.path, JSON.stringify(existing, null, 2) + '\n', { mode: 0o600 });
  try { chmodSync(target.path, 0o600); } catch { /* best effort on non-POSIX */ }
  console.log(`[wire-mcp] Updated ${target.client}: ${target.path}`);
  console.log(`[wire-mcp] Reopen your MCP client to pick up the new server.`);
}

main().catch((err) => {
  console.error('[wire-mcp]', err instanceof Error ? err.message : err);
  process.exit(1);
});
