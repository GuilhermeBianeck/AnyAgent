import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, statSync, symlinkSync, existsSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runWireMcp } from '../src/commands/wire-mcp.js';
import { runCtl, adminRequest } from '../src/commands/ctl.js';

const require = createRequire(import.meta.url);
const ptyShim = require('../src/node-pty-shim.cjs') as {
  _testHooks: {
    resolveCacheDir: () => string;
    extractBufferToCache: (cacheDir: string, fileName: string, incoming: Buffer, fileMode: number) => string;
  };
};

test('UX-01 & SEC-16: wire-mcp writes type:"http", honors ANYAGENT_MCP_TOKEN, enforces 0600, refuses corrupt JSON', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'anyagent-cli-wire-'));
  const cfgPath = join(dir, 'mcp-client.json');
  const prevEnvTok = process.env.ANYAGENT_MCP_TOKEN;

  try {
    // 1. Writes type: 'http' and preserves existing fields using ANYAGENT_MCP_TOKEN
    writeFileSync(cfgPath, JSON.stringify({ theme: 'dark', mcpServers: { other: { url: 'http://example' } } }), 'utf-8');
    process.env.ANYAGENT_MCP_TOKEN = 'env-secret-tok';
    const rc = await runWireMcp(['--url', 'http://127.0.0.1:3000', '--config', cfgPath]);
    assert.equal(rc, 0);

    const updated = JSON.parse(readFileSync(cfgPath, 'utf-8'));
    assert.equal(updated.theme, 'dark');
    assert.deepEqual(updated.mcpServers.anyagent, {
      type: 'http',
      url: 'http://127.0.0.1:3000/mcp',
      headers: { Authorization: 'Bearer env-secret-tok' },
    });
    assert.ok(existsSync(cfgPath + '.bak'));
    if (process.platform !== 'win32') {
      assert.equal(statSync(cfgPath).mode & 0o777, 0o600);
      assert.equal(statSync(cfgPath + '.bak').mode & 0o777, 0o600);
    }

    // 2. Refuses to overwrite corrupt JSON (leaves file intact)
    const corruptPath = join(dir, 'corrupt.json');
    writeFileSync(corruptPath, '{ broken json', 'utf-8');
    const rcBad = await runWireMcp(['--url', 'http://127.0.0.1:3000', '--config', corruptPath]);
    assert.equal(rcBad, 1);
    assert.equal(readFileSync(corruptPath, 'utf-8'), '{ broken json');

    // 3. Does not silently create ./.mcp.json when no global client config exists
    const fakeHome = join(dir, 'empty-home');
    const prevHome = process.env.HOME;
    const prevCwd = process.cwd();
    writeFileSync(join(dir, '.keep'), '');
    process.env.HOME = fakeHome;
    process.chdir(dir);
    try {
      const rcNoClient = await runWireMcp(['--url', 'http://127.0.0.1:3000']);
      assert.equal(rcNoClient, 2);
      assert.equal(existsSync(join(dir, '.mcp.json')), false, 'must not silently drop token into ./.mcp.json');
    } finally {
      process.env.HOME = prevHome;
      process.chdir(prevCwd);
    }
  } finally {
    if (prevEnvTok === undefined) delete process.env.ANYAGENT_MCP_TOKEN;
    else process.env.ANYAGENT_MCP_TOKEN = prevEnvTok;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SEC-04: node-pty-shim verifies SHA-256 on same-size tamper, rejects symlinks, and uses private 0700 dir', () => {
  const dir = mkdtempSync(join(tmpdir(), 'anyagent-shim-test-'));
  try {
    chmodSync(dir, 0o700);
    const payloadA = Buffer.from('AAAA111122223333');
    const payloadB = Buffer.from('BBBB111122223333'); // exact same byte length!

    const out = ptyShim._testHooks.extractBufferToCache(dir, 'pty.node', payloadA, 0o600);
    assert.deepEqual(readFileSync(out), payloadA);

    // Tamper file on disk with SAME byte size — old size-only check would have loaded tampered binary!
    writeFileSync(out, payloadB);
    const refreshed = ptyShim._testHooks.extractBufferToCache(dir, 'pty.node', payloadA, 0o600);
    assert.deepEqual(readFileSync(refreshed), payloadA, 'SHA-256 mismatch must force atomic rewrite');

    // Symlink at destination must be rejected
    if (process.platform !== 'win32') {
      const symDst = join(dir, 'spawn-helper');
      const target = join(dir, 'evil-target');
      writeFileSync(target, 'evil');
      symlinkSync(target, symDst);
      assert.throws(
        () => ptyShim._testHooks.extractBufferToCache(dir, 'spawn-helper', payloadA, 0o700),
        /Refusing to overwrite symlink/,
      );
    }

    // Default cache dir must be private 0700 and NOT predictable /tmp/anyagent-pty-<nodever>
    const cacheDir = ptyShim._testHooks.resolveCacheDir();
    assert.notEqual(cacheDir, join(tmpdir(), `anyagent-pty-${process.versions.node}`));
    if (process.platform !== 'win32') {
      assert.equal(statSync(cacheDir).mode & 0o077, 0);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('P1.1 anyagent ctl talks over Unix admin.sock for status, pair, and pause', async () => {
  if (process.platform === 'win32') return;
  const dir = mkdtempSync(join(tmpdir(), 'anyagent-ctl-test-'));
  const sockPath = join(dir, 'admin.sock');
  const seen: string[] = [];

  const server = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (req.url === '/v1/status') {
      res.end(JSON.stringify({ version: '1.0.0', paused: false, workers: [] }));
    } else if (req.url === '/v1/pair') {
      res.end(JSON.stringify({ code: 'ABC', uri: 'anyagent://join/xyz', hubFingerprint: 'f'.repeat(64), expiresAt: '2026-12-08T00:00:00Z' }));
    } else if (req.url === '/v1/pause') {
      res.end(JSON.stringify({ ok: true, paused: true }));
    } else {
      res.end(JSON.stringify({ ok: true }));
    }
  });

  await new Promise<void>(r => server.listen(sockPath, () => r()));
  try {
    const rStatus = await adminRequest<{ version: string }>(sockPath, 'GET', '/v1/status');
    assert.equal(rStatus.status, 200);
    assert.equal(rStatus.data.version, '1.0.0');

    const rc1 = await runCtl(['--socket', sockPath, '--json', 'status']);
    assert.equal(rc1, 0);
    const rc2 = await runCtl(['--socket', sockPath, 'pair']);
    assert.equal(rc2, 0);
    const rc3 = await runCtl(['--socket', sockPath, 'pause']);
    assert.equal(rc3, 0);

    assert.ok(seen.includes('GET /v1/status'));
    assert.ok(seen.includes('POST /v1/pair'));
    assert.ok(seen.includes('POST /v1/pause'));
  } finally {
    await new Promise<void>(r => server.close(() => r()));
    rmSync(dir, { recursive: true, force: true });
  }
});
