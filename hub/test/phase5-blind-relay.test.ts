/**
 * Phase 5 (P5.3) Zero-Knowledge Blind E2E Wakeup Relay Test Suite.
 */
import './helpers/isolate.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createBlindRelayPlugin,
  decryptBlindEnvelope,
  deriveBlindChannelId,
  encryptBlindEnvelope,
  generateX25519Keypair,
} from '../src/plugins/blind-relay.js';
import { eventBus } from '../src/event-bus.js';
import { startBlindRelayServer } from '../../relay/src/index.mjs';

test('P5.3 Zero-Knowledge Blind Relay: X25519+HKDF+AES-256-GCM E2E, zero plaintext leakage, SSE stream, and tamper/AAD defense', async () => {
  const relay = await startBlindRelayServer({ port: 0, host: '127.0.0.1', publishToken: 'relay-pub-tok' });
  const kp = generateX25519Keypair();
  const channelId = deriveBlindChannelId(kp.publicKeyBase64Url);

  try {
    // 1. Relay strictly rejects payloads with extra plaintext metadata
    const leakRes = await fetch(`${relay.url}/v1/channels/${channelId}/envelopes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer relay-pub-tok' },
      body: JSON.stringify({
        v: 1,
        alg: 'X25519-HKDF-SHA256-AES256GCM',
        epk: 'abc',
        nonce: 'def',
        ciphertext: 'ghi',
        tag: 'jkl',
        plaintextIntent: 'MUST_BE_REJECTED',
      }),
    });
    assert.equal(leakRes.status, 400);

    // Unauthorized publish rejected
    const unauthRes = await fetch(`${relay.url}/v1/channels/${channelId}/envelopes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ v: 1 }),
    });
    assert.equal(unauthRes.status, 401);

    // 2. Open companion SSE stream on the opaque channel
    const sseAbort = new AbortController();
    const sseRes = await fetch(`${relay.url}/v1/channels/${channelId}/stream`, { signal: sseAbort.signal });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body!.getReader();
    const dec = new TextDecoder();

    const nextEnvelope = async (): Promise<any> => {
      let buf = '';
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let idx: number;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          if (block.includes('event: envelope')) {
            const dl = block.split('\n').find(l => l.startsWith('data: '));
            if (dl) return JSON.parse(dl.slice(6));
          }
        }
      }
      throw new Error('Timed out waiting for blind relay SSE envelope');
    };

    // 3. Start Hub blind-relay EventBus plugin & emit secret approval event
    const plugin = createBlindRelayPlugin({
      relayUrl: relay.url,
      recipientPublicKey: kp.publicKeyBase64Url,
      channelId,
      publishToken: 'relay-pub-tok',
    });
    await plugin.start();
    const envPromise = nextEnvelope();

    const secretIntent = 'SUPER_SECRET_DEPLOYMENT_KEY_ROTATION_9941';
    eventBus.emit('approval.changed', {
      taskId: 'task_zk_42',
      status: 'pending',
      agentName: 'prod-deployer',
      intent: secretIntent,
    });

    const delivered = await envPromise;
    await plugin.stop();
    sseAbort.abort();

    // 4. Verify ZERO plaintext appears anywhere in relay RAM storage!
    const rawDump = JSON.stringify(relay.inspectRawStorage());
    assert.ok(!rawDump.includes(secretIntent), 'Plaintext intent MUST NEVER appear in relay storage');
    assert.ok(!rawDump.includes('prod-deployer'), 'Agent name MUST NEVER appear in relay storage');
    assert.ok(!rawDump.includes('task_zk_42'), 'Task ID MUST NEVER appear in relay storage');

    // 5. Companion decrypts exact JSON payload with its X25519 private key
    const decrypted = decryptBlindEnvelope<{ kind: string; taskId: string; agent: string; intent: string }>(
      delivered.envelope,
      kp.privateKeyBase64Url,
      channelId,
    );
    assert.equal(decrypted.kind, 'approval_pending');
    assert.equal(decrypted.taskId, 'task_zk_42');
    assert.equal(decrypted.agent, 'prod-deployer');
    assert.equal(decrypted.intent, secretIntent);

    // 6. Wrong channelId (AAD mismatch) or wrong private key MUST fail decryption!
    assert.throws(() => decryptBlindEnvelope(delivered.envelope, kp.privateKeyBase64Url, 'wrong_channel_id_0000'));
    const otherKp = generateX25519Keypair();
    assert.throws(() => decryptBlindEnvelope(delivered.envelope, otherKp.privateKeyBase64Url, channelId));

    // Direct crypto tamper test
    const directEnv = encryptBlindEnvelope({ ok: true }, kp.publicKeyBase64Url, channelId);
    const tampered = { ...directEnv, ciphertext: directEnv.ciphertext.slice(0, -2) + 'AA' };
    assert.throws(() => decryptBlindEnvelope(tampered, kp.privateKeyBase64Url, channelId));
  } finally {
    await relay.close();
  }
});
