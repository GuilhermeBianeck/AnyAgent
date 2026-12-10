/**
 * Hub Ed25519 Identity (Phase 1 — P1.2).
 *
 * Persists a stable Ed25519 keypair at `$ANYAGENT_HUB_DIR/data/hub-key.json`
 * (mode 0600) so workers can pin the Hub's fingerprint during pairing and verify
 * Hub signatures on every subsequent reconnect (true mutual Ed25519 auth).
 */

import { createHash, createPublicKey, generateKeyPairSync, sign as cryptoSign, verify as cryptoVerify } from 'crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'fs';
import { dirname, join } from 'path';
import { dataDir } from './paths.js';

interface StoredHubKey {
  publicKeyHex: string;
  privateKeyHex: string;
  fingerprint: string;
  createdAt: string;
}

export interface HubIdentity {
  publicKeyHex: string;
  fingerprint: string;
}

let cachedKey: StoredHubKey | null = null;
let cachedPath: string | null = null;

export function fingerprintFromSpkiHex(publicKeyHex: string): string {
  return createHash('sha256').update(Buffer.from(publicKeyHex, 'hex')).digest('hex');
}

function loadOrCreateHubKey(): StoredHubKey {
  const keyPath = join(dataDir(), 'hub-key.json');
  if (cachedKey && cachedPath === keyPath) return cachedKey;

  if (existsSync(keyPath)) {
    try {
      const parsed = JSON.parse(readFileSync(keyPath, 'utf-8')) as Partial<StoredHubKey>;
      if (parsed.publicKeyHex && parsed.privateKeyHex) {
        const fingerprint = fingerprintFromSpkiHex(parsed.publicKeyHex);
        cachedKey = {
          publicKeyHex: parsed.publicKeyHex,
          privateKeyHex: parsed.privateKeyHex,
          fingerprint,
          createdAt: parsed.createdAt ?? new Date().toISOString(),
        };
        cachedPath = keyPath;
        try { chmodSync(keyPath, 0o600); } catch { /* ignore on non-POSIX */ }
        return cachedKey;
      }
    } catch {
      // Corrupt key file — regenerate below
    }
  }

  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyHex = publicKey.export({ type: 'spki', format: 'der' }).toString('hex');
  const privateKeyHex = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('hex');
  const key: StoredHubKey = {
    publicKeyHex,
    privateKeyHex,
    fingerprint: fingerprintFromSpkiHex(publicKeyHex),
    createdAt: new Date().toISOString(),
  };

  mkdirSync(dirname(keyPath), { recursive: true, mode: 0o700 });
  writeFileSync(keyPath, JSON.stringify(key, null, 2) + '\n', { mode: 0o600 });
  try { chmodSync(keyPath, 0o600); } catch { /* ignore on non-POSIX */ }

  cachedKey = key;
  cachedPath = keyPath;
  return key;
}

export function getHubIdentity(): HubIdentity {
  const k = loadOrCreateHubKey();
  return { publicKeyHex: k.publicKeyHex, fingerprint: k.fingerprint };
}

export function signHubNonce(clientNonce: string): string {
  const k = loadOrCreateHubKey();
  const payload = /^[0-9a-fA-F]+$/.test(clientNonce) && clientNonce.length % 2 === 0
    ? Buffer.from(clientNonce, 'hex')
    : Buffer.from(clientNonce, 'utf-8');
  return cryptoSign(null, payload, {
    key: Buffer.from(k.privateKeyHex, 'hex'),
    format: 'der',
    type: 'pkcs8',
  }).toString('hex');
}

export function verifyHubSignature(
  publicKeyHex: string,
  expectedFingerprint: string,
  clientNonce: string,
  signatureHex: string,
): boolean {
  try {
    if (fingerprintFromSpkiHex(publicKeyHex).toLowerCase() !== expectedFingerprint.trim().toLowerCase()) {
      return false;
    }
    const payload = /^[0-9a-fA-F]+$/.test(clientNonce) && clientNonce.length % 2 === 0
      ? Buffer.from(clientNonce, 'hex')
      : Buffer.from(clientNonce, 'utf-8');
    return cryptoVerify(
      null,
      payload,
      { key: Buffer.from(publicKeyHex, 'hex'), format: 'der', type: 'spki' },
      Buffer.from(signatureHex, 'hex'),
    );
  } catch {
    return false;
  }
}

export interface HubPublicJwk {
  kty: 'OKP';
  crv: 'Ed25519';
  x: string;
  kid: string;
  use: 'sig';
  alg: 'EdDSA';
}

/** Export the Hub's Ed25519 public key as a standard RFC 8037 OKP JWK. */
export function getHubPublicJwk(): HubPublicJwk {
  const k = loadOrCreateHubKey();
  const keyObj = createPublicKey({
    key: Buffer.from(k.publicKeyHex, 'hex'),
    format: 'der',
    type: 'spki',
  });
  const jwk = keyObj.export({ format: 'jwk' }) as { x?: string };
  return {
    kty: 'OKP',
    crv: 'Ed25519',
    x: jwk.x ?? '',
    kid: k.fingerprint.slice(0, 16),
    use: 'sig',
    alg: 'EdDSA',
  };
}

export function getHubJwks(): { keys: HubPublicJwk[] } {
  return { keys: [getHubPublicJwk()] };
}

/**
 * Produce an RFC 7515 Flattened JWS detached signature (EdDSA / Ed25519) over
 * a UTF-8 canonical payload, matching A2A v1.0 AgentCardSignature §8.4.1.
 */
export function signJwsDetached(
  canonicalPayload: string,
  extraProtected?: Record<string, unknown>,
): { protected: string; signature: string } {
  const k = loadOrCreateHubKey();
  const protectedHeader = {
    alg: 'EdDSA',
    kid: k.fingerprint.slice(0, 16),
    typ: 'JOSE',
    ...extraProtected,
  };
  const protectedB64 = Buffer.from(JSON.stringify(protectedHeader), 'utf-8').toString('base64url');
  const payloadB64 = Buffer.from(canonicalPayload, 'utf-8').toString('base64url');
  const signingInput = Buffer.from(`${protectedB64}.${payloadB64}`, 'ascii');
  const sig = cryptoSign(null, signingInput, {
    key: Buffer.from(k.privateKeyHex, 'hex'),
    format: 'der',
    type: 'pkcs8',
  });
  return {
    protected: protectedB64,
    signature: sig.toString('base64url'),
  };
}

/**
 * Produce an RFC 7515 Compact JWS (EdDSA) over arbitrary payload bytes (used
 * for signed A2A push webhook notifications).
 */
export function signJwsCompact(payload: string | Buffer): string {
  const k = loadOrCreateHubKey();
  const protectedHeader = {
    alg: 'EdDSA',
    kid: k.fingerprint.slice(0, 16),
    typ: 'JOSE',
  };
  const protectedB64 = Buffer.from(JSON.stringify(protectedHeader), 'utf-8').toString('base64url');
  const payloadB64 = (Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf-8')).toString('base64url');
  const signingInput = Buffer.from(`${protectedB64}.${payloadB64}`, 'ascii');
  const sig = cryptoSign(null, signingInput, {
    key: Buffer.from(k.privateKeyHex, 'hex'),
    format: 'der',
    type: 'pkcs8',
  }).toString('base64url');
  return `${protectedB64}.${payloadB64}.${sig}`;
}

/** Sign an arbitrary UTF-8 canonical string using the Hub's persistent Ed25519 key (hex output). */
export function signHubPayloadHex(canonicalUtf8: string): string {
  const k = loadOrCreateHubKey();
  return cryptoSign(null, Buffer.from(canonicalUtf8, 'utf-8'), {
    key: Buffer.from(k.privateKeyHex, 'hex'),
    format: 'der',
    type: 'pkcs8',
  }).toString('hex');
}

/** Verify an Ed25519 hex signature over a UTF-8 canonical string against an SPKI DER public key hex. */
export function verifyHubPayloadHex(
  canonicalUtf8: string,
  signatureHex: string,
  publicKeyHex = getHubIdentity().publicKeyHex,
): boolean {
  try {
    return cryptoVerify(
      null,
      Buffer.from(canonicalUtf8, 'utf-8'),
      { key: Buffer.from(publicKeyHex, 'hex'), format: 'der', type: 'spki' },
      Buffer.from(signatureHex, 'hex'),
    );
  } catch {
    return false;
  }
}
