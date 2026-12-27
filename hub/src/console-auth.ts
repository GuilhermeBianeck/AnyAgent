/**
 * Pragmatic Tiered Authentication for AnyAgent Operator Console (Phase 4 — P4.1).
 *
 * Designed specifically to work across localhost, LAN (`192.168.x.x`, `*.local`),
 * Linux Firefox, and Tailscale WITHOUT requiring HTTPS WebAuthn lockouts:
 *   1. Single-use CLI Magic Link (`anyagent ctl console-link`) → 7–30 day sliding
 *      `HttpOnly; SameSite=Strict` HMAC-signed cookie (adds `Secure` on HTTPS).
 *   2. Operator `MCP_TOKEN` login (constant-time SHA-256 comparison).
 *   3. Zero-click Tailscale proxy auth (`Tailscale-User-Login`) ONLY when
 *      `UI_TRUST_TAILSCALE_PROXY=1` AND TCP peer is strictly loopback.
 *   4. Optional WebAuthn Passkeys + mutation-only step-up (`UI_REQUIRE_STEPUP=1`).
 */

import {
  createHash, createHmac, createPublicKey, generateKeyPairSync,
  randomBytes, timingSafeEqual, verify as cryptoVerify,
} from 'crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'fs';
import { dirname, join } from 'path';
import type { IncomingMessage } from 'http';
import {
  insertConsoleSession, getConsoleSessionByHash, slideConsoleSession,
  markConsoleSessionSteppedUp, revokeConsoleSession,
  insertConsolePasskey, getConsolePasskey, listConsolePasskeys, updateConsolePasskeyCounter,
} from './db.js';
import { getHubIdentity } from './hub-identity.js';
import { dataDir } from './paths.js';
import { resolvePrincipalRole, type RbacRole } from './enterprise-auth.js';

export const SESSION_COOKIE_NAME = 'anyagent_console_sid';
const MAGIC_LINK_TTL_MS = 5 * 60 * 1000;
const STEP_UP_WINDOW_MS = 10 * 60 * 1000;
const CHALLENGE_TTL_MS = 5 * 60 * 1000;

export interface ConsolePrincipal {
  principal: string;
  role: RbacRole;
  authMethod: 'magic_link' | 'admin_token' | 'tailscale' | 'passkey' | 'oidc' | 'saml';
  sessionHash?: string;
  expiresAt: string;
  steppedUp: boolean;
}

interface PendingMagicLink {
  expiresAt: number;
  label: string;
}

interface PendingChallenge {
  challenge: string;
  expiresAt: number;
  purpose: 'register' | 'login' | 'step_up';
}

const magicLinks = new Map<string, PendingMagicLink>();
const webauthnChallenges = new Map<string, PendingChallenge>();

function sha256Hex(v: string): string {
  return createHash('sha256').update(v).digest('hex');
}

function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

function cookieSigningKey(): Buffer {
  // Derive deterministic session MAC key from Hub's persistent 0600 Ed25519 identity
  const hubKeyPath = join(dataDir(), 'hub-key.json');
  getHubIdentity(); // ensure hub-key.json exists
  let seed = getHubIdentity().fingerprint;
  if (existsSync(hubKeyPath)) {
    try {
      const parsed = JSON.parse(readFileSync(hubKeyPath, 'utf-8')) as { privateKeyHex?: string };
      if (parsed.privateKeyHex) seed = parsed.privateKeyHex;
    } catch { /* fallback to fingerprint */ }
  }
  return createHash('sha256').update(`anyagent-console-cookie-v1:${seed}`).digest();
}

export function sessionTtlMs(): number {
  const daysRaw = parseInt(process.env.UI_SESSION_DAYS ?? '14', 10);
  const days = Number.isFinite(daysRaw) ? Math.max(1, Math.min(30, daysRaw)) : 14;
  return days * 24 * 60 * 60 * 1000;
}

export function isStepUpRequired(): boolean {
  return process.env.UI_REQUIRE_STEPUP === '1';
}

export function isTailscaleProxyTrusted(): boolean {
  return process.env.UI_TRUST_TAILSCALE_PROXY === '1';
}

function isStrictLoopbackPeer(addr: string | undefined): boolean {
  if (!addr) return false;
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function signCookieValue(rawSessionId: string): string {
  const mac = createHmac('sha256', cookieSigningKey()).update(rawSessionId).digest('base64url');
  return `${rawSessionId}.${mac}`;
}

function verifyCookieValue(signed: string): string | null {
  const dot = signed.lastIndexOf('.');
  if (dot <= 0) return null;
  const raw = signed.slice(0, dot);
  const mac = signed.slice(dot + 1);
  const expected = createHmac('sha256', cookieSigningKey()).update(raw).digest('base64url');
  return safeEqual(mac, expected) ? raw : null;
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

export function buildSessionCookie(rawSessionId: string, secure: boolean): string {
  const maxAgeS = Math.floor(sessionTtlMs() / 1000);
  const parts = [
    `${SESSION_COOKIE_NAME}=${signCookieValue(rawSessionId)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAgeS}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function buildLogoutCookie(secure: boolean): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    'Max-Age=0',
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

/** Issue a single-use 5-minute magic login link for the Operator Console. */
export function createMagicLink(baseUrl: string, label = 'operator'): { url: string; token: string; expiresAt: string } {
  // Prune expired tokens
  const now = Date.now();
  for (const [k, v] of magicLinks) {
    if (v.expiresAt <= now) magicLinks.delete(k);
  }
  const token = `aaml_${randomBytes(24).toString('base64url')}`;
  const expiresMs = now + MAGIC_LINK_TTL_MS;
  magicLinks.set(sha256Hex(token), { expiresAt: expiresMs, label });
  const cleanBase = baseUrl.replace(/\/+$/, '');
  return {
    url: `${cleanBase}/auth/magic?token=${encodeURIComponent(token)}`,
    token,
    expiresAt: new Date(expiresMs).toISOString(),
  };
}

/** Atomically consume a magic link token and mint a sliding Console session. */
export function consumeMagicLink(token: string): { rawSessionId: string; principal: ConsolePrincipal } | null {
  const hash = sha256Hex(token.trim());
  const entry = magicLinks.get(hash);
  if (!entry) return null;
  magicLinks.delete(hash); // strictly single-use
  if (entry.expiresAt <= Date.now()) return null;
  return createConsoleSession(entry.label, 'magic_link', true);
}

/** Constant-time check for Hub adminToken (`MCP_TOKEN`). */
export function verifyAdminToken(presented: string, adminToken?: string): boolean {
  if (!adminToken || !presented) return false;
  return safeEqual(presented.trim(), adminToken);
}

/** Verify Hub adminToken (`MCP_TOKEN`) login and mint a sliding Console session. */
export function loginWithAdminToken(
  presented: string,
  adminToken?: string,
): { rawSessionId: string; principal: ConsolePrincipal } | null {
  if (!verifyAdminToken(presented, adminToken)) return null;
  return createConsoleSession('admin', 'admin_token', true);
}

export function createConsoleSession(
  principal: string,
  authMethod: ConsolePrincipal['authMethod'],
  steppedUp = false,
  explicitRole?: RbacRole,
): { rawSessionId: string; principal: ConsolePrincipal } {
  const rawSessionId = `aacs_${randomBytes(32).toString('base64url')}`;
  const sessionHash = sha256Hex(rawSessionId);
  const now = Date.now();
  const expiresAt = new Date(now + sessionTtlMs()).toISOString();
  const steppedUpUntil = steppedUp ? new Date(now + STEP_UP_WINDOW_MS).toISOString() : null;
  const role = explicitRole ?? resolvePrincipalRole(principal, 'admin');
  insertConsoleSession({
    session_sha256: sessionHash,
    principal,
    auth_method: authMethod,
    expires_at: expiresAt,
    stepped_up_until: steppedUpUntil,
  });
  return {
    rawSessionId,
    principal: {
      principal,
      role,
      authMethod,
      sessionHash,
      expiresAt,
      steppedUp,
    },
  };
}

export function revokeSessionFromRequest(req: IncomingMessage): void {
  const cookies = parseCookies(req.headers.cookie);
  const signed = cookies[SESSION_COOKIE_NAME];
  if (!signed) return;
  const raw = verifyCookieValue(signed);
  if (!raw) return;
  revokeConsoleSession(sha256Hex(raw));
}

export function stepUpSession(sessionHash: string): string {
  const until = new Date(Date.now() + STEP_UP_WINDOW_MS).toISOString();
  markConsoleSessionSteppedUp(sessionHash, until);
  return until;
}

/**
 * Resolve authenticated Operator Console principal from an incoming HTTP request.
 * Supports:
 *   1. Valid sliding HMAC-signed `HttpOnly; SameSite=Strict` cookie in SQLite.
 *   2. Zero-click `Tailscale-User-Login` when `UI_TRUST_TAILSCALE_PROXY=1` AND
 *      TCP remote address is strictly loopback (blocks remote header spoofing!).
 */
export function resolveConsoleSession(req: IncomingMessage): ConsolePrincipal | null {
  const cookies = parseCookies(req.headers.cookie);
  const signed = cookies[SESSION_COOKIE_NAME];
  if (signed) {
    const raw = verifyCookieValue(signed);
    if (raw) {
      const hash = sha256Hex(raw);
      const row = getConsoleSessionByHash(hash);
      if (row && Date.parse(row.expires_at) > Date.now()) {
        // Slide session expiration forward if more than 1 hour elapsed since last refresh
        const nextExp = new Date(Date.now() + sessionTtlMs()).toISOString();
        if (Date.parse(nextExp) - Date.parse(row.expires_at) > 3600_000) {
          slideConsoleSession(hash, nextExp);
        }
        const steppedUp = Boolean(row.stepped_up_until && Date.parse(row.stepped_up_until) > Date.now());
        const fallbackRole: RbacRole = row.auth_method === 'oidc' || row.auth_method === 'saml' ? 'viewer' : 'admin';
        return {
          principal: row.principal,
          role: resolvePrincipalRole(row.principal, fallbackRole),
          authMethod: row.auth_method as ConsolePrincipal['authMethod'],
          sessionHash: hash,
          expiresAt: row.expires_at,
          steppedUp,
        };
      }
    }
  }

  // Zero-click Tailscale Serve reverse-proxy auth (strictly loopback peer only!)
  if (isTailscaleProxyTrusted() && isStrictLoopbackPeer(req.socket?.remoteAddress)) {
    const tsUser = typeof req.headers['tailscale-user-login'] === 'string'
      ? req.headers['tailscale-user-login'].trim()
      : '';
    if (tsUser) {
      const allowedList = (process.env.UI_TAILSCALE_ALLOWED_USERS ?? '')
        .split(',')
        .map(s => s.trim().toLowerCase())
        .filter(Boolean);
      if (allowedList.length === 0 || allowedList.includes(tsUser.toLowerCase())) {
        const tsPrincipal = `tailscale:${tsUser}`;
        return {
          principal: tsPrincipal,
          role: resolvePrincipalRole(tsPrincipal, 'admin'),
          authMethod: 'tailscale',
          expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
          steppedUp: true,
        };
      }
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// Optional WebAuthn Passkeys (HTTPS / localhost)
// ---------------------------------------------------------------------------

export function issueWebAuthnChallenge(purpose: 'register' | 'login' | 'step_up'): { challengeId: string; challenge: string } {
  const now = Date.now();
  for (const [k, v] of webauthnChallenges) {
    if (v.expiresAt <= now) webauthnChallenges.delete(k);
  }
  const challengeId = randomBytes(12).toString('hex');
  const challenge = randomBytes(32).toString('base64url');
  webauthnChallenges.set(challengeId, { challenge, expiresAt: now + CHALLENGE_TTL_MS, purpose });
  return { challengeId, challenge };
}

export function consumeWebAuthnChallenge(challengeId: string, expectedPurpose: PendingChallenge['purpose']): string | null {
  const entry = webauthnChallenges.get(challengeId);
  if (!entry) return null;
  webauthnChallenges.delete(challengeId);
  if (entry.expiresAt <= Date.now() || entry.purpose !== expectedPurpose) return null;
  return entry.challenge;
}

const LOOPBACK_HOSTNAME_SET = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

function extractHostParts(rawHost: string): { hostname: string; port: string } | null {
  const trimmed = rawHost.trim().toLowerCase();
  if (!trimmed) return null;
  try {
    const u = new URL(`http://${trimmed}`);
    return { hostname: u.hostname.toLowerCase(), port: u.port };
  } catch {
    return null;
  }
}

function isOriginAllowedForHost(clientOrigin: string | undefined, expectedHost?: string): boolean {
  if (!clientOrigin) return !expectedHost;
  let parsed: URL;
  try {
    parsed = new URL(clientOrigin);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (!expectedHost) return true;
  const exp = extractHostParts(expectedHost);
  if (!exp) return false;
  const actualHost = parsed.hostname.toLowerCase();
  if (actualHost === exp.hostname && parsed.port === exp.port) return true;
  if (
    LOOPBACK_HOSTNAME_SET.has(actualHost) &&
    LOOPBACK_HOSTNAME_SET.has(exp.hostname) &&
    parsed.port === exp.port
  ) {
    return true;
  }
  return false;
}

function isRpIdHashValidForHost(rpIdHash: Buffer, expectedHost?: string): boolean {
  if (!expectedHost) return true;
  const exp = extractHostParts(expectedHost);
  if (!exp) return false;
  const candidates = LOOPBACK_HOSTNAME_SET.has(exp.hostname)
    ? ['localhost', '127.0.0.1', '::1', exp.hostname]
    : [exp.hostname];
  for (const candidate of candidates) {
    const expectedHash = createHash('sha256').update(candidate).digest();
    if (rpIdHash.length === expectedHash.length && timingSafeEqual(rpIdHash, expectedHash)) {
      return true;
    }
  }
  return false;
}

export function registerPasskeyCredential(params: {
  challengeId: string;
  credentialId: string;
  publicKeySpkiBase64: string;
  clientDataJSONBase64: string;
  label?: string;
  expectedHost?: string;
}): { ok: boolean; error?: string } {
  const expectedChallenge = consumeWebAuthnChallenge(params.challengeId, 'register');
  if (!expectedChallenge) return { ok: false, error: 'Invalid or expired registration challenge' };
  try {
    const clientData = JSON.parse(Buffer.from(params.clientDataJSONBase64, 'base64url').toString('utf-8')) as {
      type?: string; challenge?: string; origin?: string;
    };
    if (clientData.type !== 'webauthn.create' || clientData.challenge !== expectedChallenge) {
      return { ok: false, error: 'WebAuthn clientDataJSON challenge/type mismatch' };
    }
    if (!isOriginAllowedForHost(clientData.origin, params.expectedHost)) {
      return { ok: false, error: 'WebAuthn clientDataJSON origin mismatch' };
    }
    // Validate SPKI DER public key parses cleanly
    const spkiBuf = Buffer.from(params.publicKeySpkiBase64, 'base64url');
    createPublicKey({ key: spkiBuf, format: 'der', type: 'spki' });
    insertConsolePasskey({
      credential_id: params.credentialId,
      public_key_spki: spkiBuf.toString('base64url'),
      counter: 0,
      label: (params.label ?? 'Passkey').slice(0, 64),
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Invalid passkey registration payload' };
  }
}

export function verifyPasskeyAssertion(params: {
  challengeId: string;
  purpose: 'login' | 'step_up';
  credentialId: string;
  authenticatorDataBase64: string;
  clientDataJSONBase64: string;
  signatureBase64: string;
  expectedHost?: string;
}): { ok: boolean; error?: string; label?: string } {
  const expectedChallenge = consumeWebAuthnChallenge(params.challengeId, params.purpose);
  if (!expectedChallenge) return { ok: false, error: 'Invalid or expired assertion challenge' };
  const cred = getConsolePasskey(params.credentialId);
  if (!cred) return { ok: false, error: 'Unknown passkey credential' };

  try {
    const clientDataBytes = Buffer.from(params.clientDataJSONBase64, 'base64url');
    const clientData = JSON.parse(clientDataBytes.toString('utf-8')) as { type?: string; challenge?: string; origin?: string };
    if (clientData.type !== 'webauthn.get' || clientData.challenge !== expectedChallenge) {
      return { ok: false, error: 'WebAuthn assertion challenge mismatch' };
    }
    if (!isOriginAllowedForHost(clientData.origin, params.expectedHost)) {
      return { ok: false, error: 'WebAuthn assertion origin mismatch' };
    }
    const authData = Buffer.from(params.authenticatorDataBase64, 'base64url');
    if (authData.length < 37) return { ok: false, error: 'Malformed authenticatorData' };
    if (!isRpIdHashValidForHost(authData.subarray(0, 32), params.expectedHost)) {
      return { ok: false, error: 'WebAuthn rpIdHash mismatch' };
    }
    const flags = authData[32];
    if ((flags & 0x01) === 0) return { ok: false, error: 'User presence flag not set' };
    const signCount = authData.readUInt32BE(33);
    if (cred.counter > 0 && signCount > 0 && signCount <= cred.counter) {
      return { ok: false, error: 'Passkey signCount regression (possible cloned authenticator)' };
    }

    const clientDataHash = createHash('sha256').update(clientDataBytes).digest();
    const signedPayload = Buffer.concat([authData, clientDataHash]);
    const pubKey = createPublicKey({
      key: Buffer.from(cred.public_key_spki, 'base64url'),
      format: 'der',
      type: 'spki',
    });
    const sigBuf = Buffer.from(params.signatureBase64, 'base64url');
    // Support ES256 (ECDSA P-256) and Ed25519 keys cleanly
    const alg = pubKey.asymmetricKeyType === 'ed25519' ? null : 'sha256';
    const valid = cryptoVerify(alg, signedPayload, pubKey, sigBuf);
    if (!valid) return { ok: false, error: 'Passkey signature verification failed' };
    if (signCount > cred.counter) updateConsolePasskeyCounter(cred.credential_id, signCount);
    return { ok: true, label: cred.label };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Passkey verification error' };
  }
}

export function getRegisteredPasskeysSummary(): Array<{ id: string; label: string; createdAt: string }> {
  return listConsolePasskeys().map(p => ({ id: p.credential_id, label: p.label, createdAt: p.created_at }));
}

// ---------------------------------------------------------------------------
// VAPID P-256 Keypair for Standard Web Push Notifications (0600 persisted)
// ---------------------------------------------------------------------------

interface StoredVapidKeys {
  publicKey: string;  // uncompressed 65-byte P-256 key in base64url
  privateKey: string; // raw 32-byte scalar in base64url
  createdAt: string;
}

let cachedVapid: StoredVapidKeys | null = null;
let cachedVapidPath: string | null = null;

export function getOrCreateVapidPublicKey(): string {
  const p = join(dataDir(), 'vapid-key.json');
  if (cachedVapid && cachedVapidPath === p) return cachedVapid.publicKey;
  if (existsSync(p)) {
    try {
      const parsed = JSON.parse(readFileSync(p, 'utf-8')) as Partial<StoredVapidKeys>;
      if (parsed.publicKey && parsed.privateKey) {
        cachedVapid = { publicKey: parsed.publicKey, privateKey: parsed.privateKey, createdAt: parsed.createdAt ?? '' };
        cachedVapidPath = p;
        return cachedVapid.publicKey;
      }
    } catch { /* regenerate */ }
  }
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pubJwk = publicKey.export({ format: 'jwk' }) as { x?: string; y?: string };
  const privJwk = privateKey.export({ format: 'jwk' }) as { d?: string };
  const rawPub = Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(pubJwk.x ?? '', 'base64url'),
    Buffer.from(pubJwk.y ?? '', 'base64url'),
  ]);
  const stored: StoredVapidKeys = {
    publicKey: rawPub.toString('base64url'),
    privateKey: privJwk.d ?? '',
    createdAt: new Date().toISOString(),
  };
  mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
  writeFileSync(p, JSON.stringify(stored, null, 2) + '\n', { mode: 0o600 });
  try { chmodSync(p, 0o600); } catch { /* ignore */ }
  cachedVapid = stored;
  cachedVapidPath = p;
  return stored.publicKey;
}
