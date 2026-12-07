import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, statSync, symlinkSync, existsSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runWireMcp } from '../src/commands/wire-mcp.js';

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
      url: 'http://127.0.0.1:3000',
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
