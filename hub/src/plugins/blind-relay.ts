/**
 * Zero-Knowledge Blind E2E Wakeup Relay Publisher & Cryptographic Codec (Phase 5 — P5.3).
 *
 * Encrypts Hub wakeup notifications (`approval.changed`, `agent.quarantined`,
 * `worker.presence`) end-to-end using ephemeral X25519 ECDH + HKDF-SHA256 +
 * AES-256-GCM (`anyagent-e2e-v1`) BEFORE sending to a blind relay.
 *
 * Byte-for-byte compatible with Apple `CryptoKit` (`Curve25519.KeyAgreement` +
 * `HKDF<SHA256>` + `AES.GCM`) and Android/Kotlin `BlindRelayCrypto`.
 */

import {
  createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey,
  diffieHellman, generateKeyPairSync, hkdfSync, randomBytes,
} from 'crypto';
import { eventBus } from '../event-bus.js';
import type { ChatPlugin } from './types.js';

// Standard RFC 8410 ASN.1 DER prefixes for X25519 keys
const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');
const X25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');

export interface BlindRelayEnvelope {
  v: 1;
  alg: 'X25519-HKDF-SHA256-AES256GCM';
  epk: string;
  nonce: string;
  ciphertext: string;
  tag: string;
}

export interface X25519RawKeypair {
  publicKeyBase64Url: string;
  privateKeyBase64Url: string;
}

export function generateX25519Keypair(): X25519RawKeypair {
  const { publicKey, privateKey } = generateKeyPairSync('x25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' }) as Buffer;
  const pkcs8 = privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer;
  return {
    publicKeyBase64Url: spki.subarray(spki.length - 32).toString('base64url'),
    privateKeyBase64Url: pkcs8.subarray(pkcs8.length - 32).toString('base64url'),
  };
}

export function decodeRawKey32(encoded: string): Buffer {
  const clean = encoded.trim();
  const buf = /^[a-fA-F0-9]{64}$/.test(clean)
    ? Buffer.from(clean, 'hex')
    : Buffer.from(clean, 'base64url');
  if (buf.length !== 32) {
    throw new Error(`Expected 32-byte raw X25519 key, got ${buf.length} bytes`);
  }
  return buf;
}

export function deriveBlindChannelId(recipientPubKeyEncoded: string): string {
  const rawPub = decodeRawKey32(recipientPubKeyEncoded);
  return createHash('sha256')
    .update(Buffer.concat([Buffer.from('anyagent-channel-v1:', 'utf-8'), rawPub]))
    .digest('hex')
    .slice(0, 32);
}

/**
 * Encrypt a JSON wakeup payload into an opaque `anyagent-e2e-v1` envelope.
 */
export function encryptBlindEnvelope(
  payload: Record<string, unknown>,
  recipientPubKeyEncoded: string,
  channelId: string,
): BlindRelayEnvelope {
  const recipientRaw = decodeRawKey32(recipientPubKeyEncoded);
  const recipientKey = createPublicKey({
    key: Buffer.concat([X25519_SPKI_PREFIX, recipientRaw]),
    format: 'der',
    type: 'spki',
  });

  const eph = generateKeyPairSync('x25519');
  const ephSpki = eph.publicKey.export({ format: 'der', type: 'spki' }) as Buffer;
  const epkRaw = ephSpki.subarray(ephSpki.length - 32);

  const sharedSecret = diffieHellman({
    privateKey: eph.privateKey,
    publicKey: recipientKey,
  });

  const aesKey = Buffer.from(
    hkdfSync(
      'sha256',
      sharedSecret,
      epkRaw,
      Buffer.from(`anyagent-blind-relay-v1:${channelId}`, 'utf-8'),
      32,
    ),
  );

  const nonce = randomBytes(12);
  const aad = Buffer.from(`anyagent-e2e-v1:${channelId}`, 'utf-8');
  const cipher = createCipheriv('aes-256-gcm', aesKey, nonce);
  cipher.setAAD(aad);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf-8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  return {
    v: 1,
    alg: 'X25519-HKDF-SHA256-AES256GCM',
    epk: epkRaw.toString('base64url'),
    nonce: nonce.toString('base64url'),
    ciphertext: ciphertext.toString('base64url'),
    tag: tag.toString('base64url'),
  };
}

/**
 * Decrypt an opaque `anyagent-e2e-v1` envelope using the companion's raw 32-byte X25519 private key.
 */
export function decryptBlindEnvelope<T = Record<string, unknown>>(
  envelope: BlindRelayEnvelope,
  recipientPrivKeyEncoded: string,
  channelId: string,
): T {
  const privRaw = decodeRawKey32(recipientPrivKeyEncoded);
  const privKey = createPrivateKey({
    key: Buffer.concat([X25519_PKCS8_PREFIX, privRaw]),
    format: 'der',
    type: 'pkcs8',
  });
  const epkRaw = decodeRawKey32(envelope.epk);
  const epkKey = createPublicKey({
    key: Buffer.concat([X25519_SPKI_PREFIX, epkRaw]),
    format: 'der',
    type: 'spki',
  });

  const sharedSecret = diffieHellman({ privateKey: privKey, publicKey: epkKey });
  const aesKey = Buffer.from(
    hkdfSync(
      'sha256',
      sharedSecret,
      epkRaw,
      Buffer.from(`anyagent-blind-relay-v1:${channelId}`, 'utf-8'),
      32,
    ),
  );

  const nonce = Buffer.from(envelope.nonce, 'base64url');
  const ciphertext = Buffer.from(envelope.ciphertext, 'base64url');
  const tag = Buffer.from(envelope.tag, 'base64url');
  const aad = Buffer.from(`anyagent-e2e-v1:${channelId}`, 'utf-8');

  const decipher = createDecipheriv('aes-256-gcm', aesKey, nonce);
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf-8');
  return JSON.parse(plain) as T;
}

export interface BlindRelayPluginConfig {
  relayUrl: string;
  recipientPublicKey: string;
  channelId?: string;
  publishToken?: string;
}

export function createBlindRelayPlugin(cfg: BlindRelayPluginConfig): ChatPlugin {
  const unsubs: Array<() => void> = [];
  const channelId = cfg.channelId?.trim() || deriveBlindChannelId(cfg.recipientPublicKey);
  const endpoint = `${cfg.relayUrl.replace(/\/+$/, '')}/v1/channels/${encodeURIComponent(channelId)}/envelopes`;

  const publish = async (payload: Record<string, unknown>): Promise<void> => {
    const envelope = encryptBlindEnvelope(
      { ...payload, ts: new Date().toISOString() },
      cfg.recipientPublicKey,
      channelId,
    );
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (cfg.publishToken) headers.Authorization = `Bearer ${cfg.publishToken}`;
    await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(envelope),
      signal: AbortSignal.timeout(8_000),
    }).catch(() => { /* best effort */ });
  };

  return {
    name: 'blind-relay',
    async start() {
      unsubs.push(
        eventBus.on('approval.changed', (evt) => {
          if (evt.status !== 'pending') return;
          void publish({
            kind: 'approval_pending',
            taskId: evt.taskId,
            agent: evt.agentName ?? 'agent',
            intent: (evt.intent ?? '').slice(0, 200),
          });
        }),
        eventBus.on('agent.quarantined', (evt) => {
          void publish({
            kind: 'agent_quarantined',
            nodeId: evt.nodeId,
            agent: evt.name,
            changed: evt.changed ?? [],
          });
        }),
        eventBus.on('worker.presence', (evt) => {
          if (evt.online) return;
          void publish({
            kind: 'worker_offline',
            nodeId: evt.nodeId,
            alias: evt.alias ?? evt.nodeId,
          });
        }),
      );
    },
    async stop() {
      while (unsubs.length > 0) unsubs.pop()?.();
    },
  };
}
