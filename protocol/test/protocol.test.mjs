import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PROTOCOL_VERSION,
  WS_CLOSE_CODES,
  formatJoinUri,
  parseJoinUri,
  isValidAgentName,
  isValidHubFingerprint,
} from '../dist/index.js';

test('@anyagent/protocol constants and join URI round-trip', () => {
  assert.equal(PROTOCOL_VERSION, 3);
  assert.equal(WS_CLOSE_CODES.REVOKED, 4403);
  assert.equal(WS_CLOSE_CODES.SUPERSEDED, 4409);

  const fp = 'a'.repeat(64);
  const uri = formatJoinUri({
    url: 'wss://hub.local:8080',
    code: 'PAIR1234',
    fp,
    wsSecret: 'sec_xyz',
  });
  assert.ok(uri.startsWith('anyagent://join/'));

  const parsed = parseJoinUri(uri);
  assert.deepEqual(parsed, {
    v: 1,
    url: 'wss://hub.local:8080',
    code: 'PAIR1234',
    fp,
    s: 'sec_xyz',
    wsSecret: 'sec_xyz',
  });

  assert.equal(isValidAgentName('claude-code_1.0'), true);
  assert.equal(isValidAgentName('../evil'), false);
  assert.equal(isValidHubFingerprint(fp), true);
  assert.equal(isValidHubFingerprint('short'), false);
  assert.throws(() => parseJoinUri('https://not-anyagent'), /expected prefix/i);
});
