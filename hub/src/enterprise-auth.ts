/**
 * Opt-in Multi-User RBAC (`admin` | `operator` | `viewer`) & Enterprise SSO
 * (OIDC Authorization Code + PKCE S256 + JWKS JWT verification, plus SAML 2.0
 * XML RSA-SHA256 Assertion Consumer) (Phase 5 — P5.2).
 *
 * Solo mode requires ZERO configuration: single-operator sessions (`magic_link`,
 * `admin_token`, `passkey`, `tailscale`) default to `admin` unless an explicit
 * role binding is recorded in SQLite `rbac_roles`.
 */

import {
  createHash, createPublicKey, randomBytes, verify as cryptoVerify,
  type JsonWebKey,
} from 'crypto';
import { getRbacRole, upsertRbacRole, listRbacRoles, deleteRbacRole } from './db.js';

export type RbacRole = 'viewer' | 'operator' | 'admin';

const ROLE_RANK: Record<RbacRole, number> = {
  viewer: 1,
  operator: 2,
  admin: 3,
};

export function isValidRole(r: string): r is RbacRole {
  return r === 'viewer' || r === 'operator' || r === 'admin';
}

export function hasRequiredRole(actual: RbacRole, required: RbacRole): boolean {
  return ROLE_RANK[actual] >= ROLE_RANK[required];
}

export function resolvePrincipalRole(principal: string, fallback: RbacRole = 'admin'): RbacRole {
  const bound = getRbacRole(principal);
  if (bound && isValidRole(bound.role)) return bound.role;
  return fallback;
}

export function setPrincipalRole(principal: string, role: RbacRole, provider = 'local'): void {
  upsertRbacRole(principal.trim(), role, provider);
}

export function removePrincipalRole(principal: string): boolean {
  return deleteRbacRole(principal.trim());
}

export function getAllRbacRoles() {
  return listRbacRoles();
}

// ---------------------------------------------------------------------------
// OIDC Authorization Code + PKCE (S256) + JWKS ID Token Verification
// ---------------------------------------------------------------------------

export interface OidcConfig {
  issuer: string;
  clientId: string;
  clientSecret?: string;
  redirectUri: string;
  scopes: string;
  roleClaim: string;
  adminGroups: string[];
  operatorGroups: string[];
  defaultRole: RbacRole;
}

export function getOidcConfig(): OidcConfig | null {
  const issuer = process.env.OIDC_ISSUER?.trim();
  const clientId = process.env.OIDC_CLIENT_ID?.trim();
  const redirectUri = process.env.OIDC_REDIRECT_URI?.trim();
  if (!issuer || !clientId || !redirectUri) return null;
  const parseList = (v?: string) => (v ?? '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  const defRole = process.env.OIDC_DEFAULT_ROLE?.trim() ?? 'viewer';
  return {
    issuer: issuer.replace(/\/+$/, ''),
    clientId,
    clientSecret: process.env.OIDC_CLIENT_SECRET?.trim() || undefined,
    redirectUri,
    scopes: process.env.OIDC_SCOPES?.trim() || 'openid profile email groups',
    roleClaim: process.env.OIDC_ROLE_CLAIM?.trim() || 'groups',
    adminGroups: parseList(process.env.OIDC_ADMIN_GROUPS || 'anyagent-admins,admins'),
    operatorGroups: parseList(process.env.OIDC_OPERATOR_GROUPS || 'anyagent-operators,operators'),
    defaultRole: isValidRole(defRole) ? defRole : 'viewer',
  };
}

interface PendingOidcFlow {
  codeVerifier: string;
  nonce: string;
  expiresAt: number;
}

interface OidcDiscoveryDoc {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
}

const pendingOidcFlows = new Map<string, PendingOidcFlow>();

function sha256Base64Url(input: string): string {
  return createHash('sha256').update(input, 'ascii').digest('base64url');
}

export async function fetchOidcDiscovery(issuer: string): Promise<OidcDiscoveryDoc> {
  const url = `${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`;
  const res = await fetch(url, { signal: AbortSignal.timeout(8_000) });
  if (!res.ok) throw new Error(`OIDC discovery failed (${res.status}) at ${url}`);
  return (await res.json()) as OidcDiscoveryDoc;
}

export async function startOidcAuthorization(cfg: OidcConfig): Promise<{ authorizationUrl: string; state: string }> {
  const now = Date.now();
  for (const [k, v] of pendingOidcFlows) {
    if (v.expiresAt <= now) pendingOidcFlows.delete(k);
  }
  const disc = await fetchOidcDiscovery(cfg.issuer);
  const state = randomBytes(16).toString('base64url');
  const nonce = randomBytes(16).toString('base64url');
  const codeVerifier = randomBytes(32).toString('base64url');
  const codeChallenge = sha256Base64Url(codeVerifier);
  pendingOidcFlows.set(state, { codeVerifier, nonce, expiresAt: now + 5 * 60_000 });

  const u = new URL(disc.authorization_endpoint);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', cfg.clientId);
  u.searchParams.set('redirect_uri', cfg.redirectUri);
  u.searchParams.set('scope', cfg.scopes);
  u.searchParams.set('state', state);
  u.searchParams.set('nonce', nonce);
  u.searchParams.set('code_challenge', codeChallenge);
  u.searchParams.set('code_challenge_method', 'S256');
  return { authorizationUrl: u.toString(), state };
}

export function mapClaimsToRole(claims: Record<string, unknown>, cfg: Pick<OidcConfig, 'roleClaim' | 'adminGroups' | 'operatorGroups' | 'defaultRole'>): RbacRole {
  const raw = claims[cfg.roleClaim];
  const values: string[] = Array.isArray(raw)
    ? raw.map(v => String(v).trim().toLowerCase())
    : typeof raw === 'string'
      ? raw.split(',').map(v => v.trim().toLowerCase())
      : [];
  if (values.some(v => v === 'admin' || cfg.adminGroups.includes(v))) return 'admin';
  if (values.some(v => v === 'operator' || cfg.operatorGroups.includes(v))) return 'operator';
  return cfg.defaultRole;
}

export function verifyJwtWithJwks(
  jwt: string,
  jwks: { keys: Array<JsonWebKey & { kid?: string; alg?: string }> },
  expected: { issuer: string; audience: string; nonce?: string },
): Record<string, unknown> {
  const parts = jwt.split('.');
  if (parts.length !== 3) throw new Error('Malformed JWT');
  const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf-8')) as { alg?: string; kid?: string };
  const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf-8')) as Record<string, unknown>;
  const sig = Buffer.from(parts[2], 'base64url');
  const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`, 'ascii');

  const candidateKey = jwks.keys.find(k => !header.kid || k.kid === header.kid) ?? jwks.keys[0];
  if (!candidateKey) throw new Error('No matching JWK found in OIDC JWKS');

  const pubKey = createPublicKey({ key: candidateKey, format: 'jwk' });
  const alg = header.alg ?? 'RS256';
  let valid = false;
  if (alg === 'EdDSA') {
    valid = cryptoVerify(null, signingInput, pubKey, sig);
  } else if (alg === 'ES256') {
    valid = cryptoVerify('sha256', signingInput, { key: pubKey, dsaEncoding: 'ieee-p1363' }, sig);
  } else if (alg === 'RS256') {
    valid = cryptoVerify('sha256', signingInput, pubKey, sig);
  } else {
    throw new Error(`Unsupported JWT algorithm "${alg}"`);
  }
  if (!valid) throw new Error('OIDC ID Token signature verification failed');

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp === 'number' && payload.exp < nowSec - 30) {
    throw new Error('OIDC ID Token expired');
  }
  const iss = String(payload.iss ?? '').replace(/\/+$/, '');
  if (iss !== expected.issuer.replace(/\/+$/, '')) {
    throw new Error(`OIDC issuer mismatch: expected ${expected.issuer}, got ${iss}`);
  }
  const aud = payload.aud;
  const audOk = Array.isArray(aud) ? aud.includes(expected.audience) : aud === expected.audience;
  if (!audOk) {
    throw new Error('OIDC audience mismatch');
  }
  if (expected.nonce && payload.nonce !== expected.nonce) {
    throw new Error('OIDC nonce mismatch');
  }
  return payload;
}

export async function completeOidcCallback(
  cfg: OidcConfig,
  code: string,
  state: string,
): Promise<{ principal: string; role: RbacRole; claims: Record<string, unknown> }> {
  const flow = pendingOidcFlows.get(state);
  pendingOidcFlows.delete(state);
  if (!flow || flow.expiresAt <= Date.now()) {
    throw new Error('Invalid or expired OIDC state');
  }
  const disc = await fetchOidcDiscovery(cfg.issuer);

  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: cfg.redirectUri,
    client_id: cfg.clientId,
    code_verifier: flow.codeVerifier,
  });
  if (cfg.clientSecret) form.set('client_secret', cfg.clientSecret);

  const tokRes = await fetch(disc.token_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: form.toString(),
    signal: AbortSignal.timeout(8_000),
  });
  if (!tokRes.ok) {
    throw new Error(`OIDC token exchange failed (${tokRes.status})`);
  }
  const tokJson = (await tokRes.json()) as { id_token?: string };
  if (!tokJson.id_token) throw new Error('OIDC token response missing id_token');

  const jwksRes = await fetch(disc.jwks_uri, { signal: AbortSignal.timeout(8_000) });
  if (!jwksRes.ok) throw new Error(`OIDC JWKS fetch failed (${jwksRes.status})`);
  const jwks = (await jwksRes.json()) as { keys: Array<JsonWebKey & { kid?: string; alg?: string }> };

  const claims = verifyJwtWithJwks(tokJson.id_token, jwks, {
    issuer: cfg.issuer,
    audience: cfg.clientId,
    nonce: flow.nonce,
  });

  const subject = String(claims.email ?? claims.preferred_username ?? claims.sub ?? '').trim();
  if (!subject) throw new Error('OIDC ID Token missing email/sub claim');
  const principal = `oidc:${subject}`;
  const mappedRole = mapClaimsToRole(claims, cfg);
  const role = resolvePrincipalRole(principal, mappedRole);
  upsertRbacRole(principal, role, 'oidc');
  return { principal, role, claims };
}

// ---------------------------------------------------------------------------
// SAML 2.0 Assertion Consumer (XML RSA-SHA256 signature verification)
// ---------------------------------------------------------------------------

export interface SamlConfig {
  idpCertPem: string;
  entityId: string;
  roleAttr: string;
  defaultRole: RbacRole;
}

export function getSamlConfig(): SamlConfig | null {
  const cert = process.env.SAML_IDP_CERT_PEM?.trim();
  if (!cert) return null;
  const defRole = process.env.SAML_DEFAULT_ROLE?.trim() ?? 'viewer';
  return {
    idpCertPem: cert.replace(/\\n/g, '\n'),
    entityId: process.env.SAML_ENTITY_ID?.trim() || 'urn:anyagent:console',
    roleAttr: process.env.SAML_ROLE_ATTR?.trim() || 'Role',
    defaultRole: isValidRole(defRole) ? defRole : 'viewer',
  };
}

const MAX_SAML_XML_BYTES = 262_144;
const SAML_REPLAY_TTL_MS = 24 * 60 * 60 * 1000;
const SAML_REPLAY_MAX_ENTRIES = 4096;
const consumedSamlAssertions = new Map<string, number>();

export function resetSamlReplayCacheForTest(): void {
  consumedSamlAssertions.clear();
}

function checkAndRecordSamlReplay(keys: string[], expiresAtMs: number): void {
  const now = Date.now();
  for (const [k, exp] of consumedSamlAssertions) {
    if (exp <= now) consumedSamlAssertions.delete(k);
  }
  for (const k of keys) {
    const existingExp = consumedSamlAssertions.get(k);
    if (existingExp && existingExp > now) {
      throw new Error('SAML Assertion replay detected');
    }
  }
  const ttl = Math.min(Math.max(expiresAtMs, now + 300_000), now + SAML_REPLAY_TTL_MS);
  for (const k of keys) {
    consumedSamlAssertions.set(k, ttl);
  }
  while (consumedSamlAssertions.size > SAML_REPLAY_MAX_ENTRIES) {
    const oldest = consumedSamlAssertions.keys().next().value;
    if (oldest === undefined) break;
    consumedSamlAssertions.delete(oldest);
  }
}

/**
 * Verify a base64-encoded SAML 2.0 Response containing an RSA-SHA256 XML Signature
 * over the `<SignedInfo>` element and matching SHA-256 `<DigestValue>` over the
 * `<Assertion>` payload (excluding `<Signature>`), with XXE, XSW, and replay defenses.
 */
export function verifySamlResponse(
  samlResponseBase64: string,
  cfg: SamlConfig,
): { principal: string; role: RbacRole; nameId: string } {
  const trimmedB64 = samlResponseBase64.trim();
  if (!trimmedB64 || trimmedB64.length > MAX_SAML_XML_BYTES * 2) {
    throw new Error('SAML Response missing or exceeds size limit');
  }
  const xmlBuf = Buffer.from(trimmedB64, 'base64');
  if (xmlBuf.length === 0 || xmlBuf.length > MAX_SAML_XML_BYTES) {
    throw new Error('Decoded SAML XML exceeds size limit');
  }
  const xml = xmlBuf.toString('utf-8');

  // 0. Block XXE / DTD / ENTITY declarations fail-closed
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(xml)) {
    throw new Error('SAML XML DTD/ENTITY declarations are forbidden');
  }

  // XSW protection: reject responses carrying multiple <Assertion> blocks
  const allAssertions = [...xml.matchAll(/<(?:[a-zA-Z0-9_-]+:)?Assertion\b[\s\S]*?<\/(?:[a-zA-Z0-9_-]+:)?Assertion>/g)];
  if (allAssertions.length === 0) throw new Error('SAML Response missing <Assertion>');
  if (allAssertions.length > 1) {
    throw new Error('Multiple SAML Assertions rejected (XML Signature Wrapping protection)');
  }
  const assertionXml = allAssertions[0][0];

  const allSignatures = [...assertionXml.matchAll(/<(?:[a-zA-Z0-9_-]+:)?Signature\b[\s\S]*?<\/(?:[a-zA-Z0-9_-]+:)?Signature>/g)];
  if (allSignatures.length === 0) throw new Error('SAML Assertion missing <Signature>');
  if (allSignatures.length > 1) {
    throw new Error('Multiple <Signature> elements inside Assertion rejected');
  }
  const sigXml = allSignatures[0][0];

  const signedInfoMatch = sigXml.match(/<(?:[a-zA-Z0-9_-]+:)?SignedInfo\b[\s\S]*?<\/(?:[a-zA-Z0-9_-]+:)?SignedInfo>/);
  const sigValMatch = sigXml.match(/<(?:[a-zA-Z0-9_-]+:)?SignatureValue\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?SignatureValue>/);
  const digestValMatch = sigXml.match(/<(?:[a-zA-Z0-9_-]+:)?DigestValue\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?DigestValue>/);
  if (!signedInfoMatch || !sigValMatch || !digestValMatch) {
    throw new Error('Malformed SAML XML Signature structure');
  }

  // If <Reference URI="#..."> specifies an explicit fragment ID, verify <Assertion ID="..."> matches it
  const refTagMatch = signedInfoMatch[0].match(/<(?:[a-zA-Z0-9_-]+:)?Reference\b([^>]*)>/);
  const assertionOpenTag = assertionXml.match(/^<(?:[a-zA-Z0-9_-]+:)?Assertion\b([^>]*)>/);
  const assertionId = assertionOpenTag?.[1]?.match(/\bID="([^"]+)"/)?.[1]?.trim();
  if (refTagMatch) {
    const refUri = refTagMatch[1].match(/\bURI="([^"]*)"/)?.[1];
    if (refUri !== undefined && refUri !== '') {
      if (!refUri.startsWith('#') || !assertionId || refUri.slice(1) !== assertionId) {
        throw new Error('SAML Reference URI does not match signed Assertion ID');
      }
    }
  }

  // 1. Verify SHA-256 digest of Assertion without embedded <Signature>
  const strippedAssertion = assertionXml.replace(sigXml, '');
  const computedDigest = createHash('sha256').update(strippedAssertion, 'utf-8').digest('base64');
  const presentedDigest = digestValMatch[1].replace(/\s+/g, '');
  if (computedDigest !== presentedDigest) {
    throw new Error('SAML Assertion DigestValue mismatch');
  }

  // 2. Verify RSA-SHA256 signature over <SignedInfo>
  const sigBytes = Buffer.from(sigValMatch[1].replace(/\s+/g, ''), 'base64');
  const verified = cryptoVerify('sha256', Buffer.from(signedInfoMatch[0], 'utf-8'), cfg.idpCertPem, sigBytes);
  if (!verified) {
    throw new Error('SAML XML SignatureValue verification failed');
  }

  // 3. Extract ALL claims strictly from `strippedAssertion` (never from unverified <ds:Object> inside <Signature>!)
  let notAfterMs = Date.now() + 300_000;
  const condMatch = strippedAssertion.match(/<(?:[a-zA-Z0-9_-]+:)?Conditions\b([^>]*)>/);
  if (condMatch) {
    const notBefore = condMatch[1].match(/\bNotBefore="([^"]+)"/);
    if (notBefore && Date.parse(notBefore[1]) > Date.now() + 30_000) {
      throw new Error('SAML Assertion not yet valid (NotBefore)');
    }
    const notAfter = condMatch[1].match(/\bNotOnOrAfter="([^"]+)"/);
    if (notAfter) {
      const parsed = Date.parse(notAfter[1]);
      if (!Number.isFinite(parsed) || parsed <= Date.now()) {
        throw new Error('SAML Assertion expired (NotOnOrAfter)');
      }
      notAfterMs = parsed;
    }
  }
  const audMatch = strippedAssertion.match(/<(?:[a-zA-Z0-9_-]+:)?Audience\b[^>]*>([^<]+)<\/(?:[a-zA-Z0-9_-]+:)?Audience>/);
  if (audMatch && audMatch[1].trim() !== cfg.entityId) {
    throw new Error(`SAML Audience mismatch: expected ${cfg.entityId}, got ${audMatch[1].trim()}`);
  }

  // 4. Extract NameID + Role attribute strictly from strippedAssertion
  const nameIdMatch = strippedAssertion.match(/<(?:[a-zA-Z0-9_-]+:)?NameID\b[^>]*>([^<]+)<\/(?:[a-zA-Z0-9_-]+:)?NameID>/);
  if (!nameIdMatch || !nameIdMatch[1].trim()) {
    throw new Error('SAML Assertion missing NameID');
  }

  // 5. Enforce single-use anti-replay check on verified assertion hash + optional ID
  const assertionHash = createHash('sha256').update(assertionXml, 'utf-8').digest('hex');
  const replayKeys = [`hash:${assertionHash}`];
  if (assertionId) replayKeys.push(`id:${assertionId}`);
  checkAndRecordSamlReplay(replayKeys, notAfterMs);

  const nameId = nameIdMatch[1].trim();
  const principal = `saml:${nameId}`;

  let mappedRole: RbacRole = cfg.defaultRole;
  const attrRe = new RegExp(`<(?:[a-zA-Z0-9_-]+:)?Attribute\\b[^>]*Name="${cfg.roleAttr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_-]+:)?Attribute>`, 'i');
  const attrMatch = strippedAssertion.match(attrRe);
  if (attrMatch) {
    const vals = [...attrMatch[1].matchAll(/<(?:[a-zA-Z0-9_-]+:)?AttributeValue\b[^>]*>([^<]+)<\/(?:[a-zA-Z0-9_-]+:)?AttributeValue>/g)]
      .map(m => m[1].trim().toLowerCase());
    if (vals.includes('admin')) mappedRole = 'admin';
    else if (vals.includes('operator')) mappedRole = 'operator';
    else if (vals.includes('viewer')) mappedRole = 'viewer';
  }
  const role = resolvePrincipalRole(principal, mappedRole);
  upsertRbacRole(principal, role, 'saml');
  return { principal, role, nameId };
}
