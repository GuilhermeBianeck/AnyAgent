/**
 * Single-use Join URI generator & parser (Phase 1 — P1.2).
 *
 * Encodes Hub URL, single-use pairing code, pinned Hub Ed25519 fingerprint,
 * and optional WS secret into an opaque `anyagent://join/<base64url>` URI so
 * workers can join in one command:
 *
 *   anyagent worker join anyagent://join/<token>
 */

import { randomBytes } from 'crypto';
import { insertPairCode } from './db.js';
import { getHubIdentity } from './hub-identity.js';

export interface JoinUriPayload {
  v: 1;
  url: string;
  code: string;
  fp: string;
  s?: string;
}

export interface ParsedJoinUri {
  url: string;
  code: string;
  hubFingerprint: string;
  wsSecret?: string;
}

const JOIN_PREFIX = 'anyagent://join/';

export function encodeJoinUri(payload: JoinUriPayload): string {
  const token = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  return `${JOIN_PREFIX}${token}`;
}

export function parseJoinUri(uri: string): ParsedJoinUri {
  const trimmed = uri.trim();
  if (!trimmed.startsWith(JOIN_PREFIX)) {
    throw new Error(`Invalid join URI: must start with "${JOIN_PREFIX}"`);
  }
  const token = trimmed.slice(JOIN_PREFIX.length);
  if (!token) throw new Error('Invalid join URI: missing payload');
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(token, 'base64url').toString('utf-8'));
  } catch {
    throw new Error('Invalid join URI: malformed payload encoding');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid join URI: expected JSON object');
  }
  const obj = raw as Partial<JoinUriPayload>;
  if (obj.v !== 1 || typeof obj.url !== 'string' || typeof obj.code !== 'string' || typeof obj.fp !== 'string') {
    throw new Error('Invalid join URI: missing required fields (v, url, code, fp)');
  }
  const u = new URL(obj.url);
  if (u.protocol !== 'ws:' && u.protocol !== 'wss:') {
    throw new Error(`Invalid join URI: unsupported Hub protocol "${u.protocol}"`);
  }
  if (!/^[a-fA-F0-9]{64}$/.test(obj.fp)) {
    throw new Error('Invalid join URI: malformed Hub fingerprint');
  }
  return {
    url: obj.url,
    code: obj.code,
    hubFingerprint: obj.fp.toLowerCase(),
    ...(typeof obj.s === 'string' && obj.s ? { wsSecret: obj.s } : {}),
  };
}

export function createJoinOffer(
  hubUrl: string,
  opts?: { wsSecret?: string; expiresMinutes?: number },
): { code: string; uri: string; expiresAt: Date; hubFingerprint: string } {
  const code = randomBytes(16).toString('hex').toUpperCase();
  const expiresAt = new Date(Date.now() + (opts?.expiresMinutes ?? 10) * 60 * 1000);
  insertPairCode(code, expiresAt, '');
  const { fingerprint } = getHubIdentity();
  const uri = encodeJoinUri({
    v: 1,
    url: hubUrl,
    code,
    fp: fingerprint,
    ...(opts?.wsSecret ? { s: opts.wsSecret } : {}),
  });
  return { code, uri, expiresAt, hubFingerprint: fingerprint };
}
