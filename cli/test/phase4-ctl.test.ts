/**
 * Phase 4 CLI test: `anyagent ctl console-link` over Unix admin.sock.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runCtl, adminRequest } from '../src/commands/ctl.js';

test('P4.1 `anyagent ctl console-link` requests /v1/console/magic-link over admin.sock', async () => {
  if (process.platform === 'win32') return;
  const dir = mkdtempSync(join(tmpdir(), 'anyagent-ctl-p4-'));
  const sockPath = join(dir, 'admin.sock');
  const receivedBodies: Array<Record<string, unknown>> = [];

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      if (req.method === 'POST' && req.url === '/v1/console/magic-link') {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf-8') || '{}') as Record<string, unknown>;
        receivedBodies.push(body);
        const base = typeof body.baseUrl === 'string' ? body.baseUrl : 'http://127.0.0.1:3030';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          url: `${base}/auth/magic?token=aaml_test_token`,
          token: 'aaml_test_token',
          expiresAt: '2026-12-10T23:00:00.000Z',
        }));
        return;
      }
      res.writeHead(404);
      res.end('{}');
    });
  });

  await new Promise<void>(r => server.listen(sockPath, () => r()));
  try {
    const direct = await adminRequest<{ url: string; token: string }>(
      sockPath,
      'POST',
      '/v1/console/magic-link',
      { baseUrl: 'http://192.168.1.50:3030' },
    );
    assert.equal(direct.status, 200);
    assert.equal(direct.data.url, 'http://192.168.1.50:3030/auth/magic?token=aaml_test_token');

    const rcJson = await runCtl(['--socket', sockPath, '--json', 'console-link', '--url', 'http://192.168.1.50:3030']);
    assert.equal(rcJson, 0);
    const rcPretty = await runCtl(['--socket', sockPath, 'console-link']);
    assert.equal(rcPretty, 0);

    assert.equal(receivedBodies.length, 3);
    assert.equal(receivedBodies[1].baseUrl, 'http://192.168.1.50:3030');
    assert.equal(receivedBodies[2].baseUrl, undefined);
  } finally {
    await new Promise<void>(r => server.close(() => r()));
    rmSync(dir, { recursive: true, force: true });
  }
});
