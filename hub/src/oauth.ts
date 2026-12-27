/**
 * Self-Hosted OAuth 2.1 + PKCE Authorization Server (Phase 2 — P2.2).
 *
 * Zero-dependency implementation for MCP & A2A clients that speak OAuth 2.1:
 *   GET  /.well-known/oauth-protected-resource  (RFC 9728)
 *   GET  /.well-known/oauth-authorization-server (RFC 8414)
 *   POST /oauth/register                         (RFC 7591 Dynamic Client Registration)
 *   GET  /oauth/authorize                        (Consent form / validation)
 *   POST /oauth/authorize                        (Operator-authenticated PKCE code grant)
 *   POST /oauth/token                            (PKCE S256 verification + refresh rotation)
 *
 * Security invariants:
 *   - PKCE `S256` is mandatory (missing or `plain` code_challenge is rejected).
 *   - Authorization codes are single-use, 5-minute TTL, stored SHA-256 hashed.
 *   - Refresh tokens are single-use and rotated on every refresh.
 *   - Redirect URIs must be loopback HTTP, HTTPS, or native custom URI schemes.
 *   - Issuing a grant ALWAYS requires proving Hub operator adminToken.
 */

import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import type { IncomingMessage, ServerResponse } from 'http';
import {
  insertOAuthClient, getOAuthClient, insertOAuthCode, consumeOAuthCode,
  insertOAuthToken, getOAuthTokenByHash, revokeOAuthToken,
  type OAuthTokenRow,
} from './db.js';
import {
  API_SECURITY_HEADERS, OAUTH_FORM_SECURITY_HEADERS, extractClientIp,
  oauthAuthFailLimiter, oauthRegisterLimiter,
} from './http-security.js';
import type { TokenScope } from './tokens.js';

export const OAUTH_PROTECTED_RESOURCE_PATH = '/.well-known/oauth-protected-resource';
export const OAUTH_AUTH_SERVER_PATH = '/.well-known/oauth-authorization-server';
export const OAUTH_REGISTER_PATH = '/oauth/register';
export const OAUTH_AUTHORIZE_PATH = '/oauth/authorize';
export const OAUTH_TOKEN_PATH = '/oauth/token';

const SUPPORTED_SCOPES = ['mcp:read', 'mcp:run', 'mcp:context', 'a2a:invoke'] as const;
const ACCESS_TOKEN_TTL_S = 3600;
const REFRESH_TOKEN_TTL_S = 30 * 24 * 3600;
const AUTH_CODE_TTL_S = 300;
const PKCE_RE = /^[A-Za-z0-9_-]{43,128}$/;

export function oauthEnabled(): boolean {
  return process.env.OAUTH_ENABLED !== '0';
}

function sha256Hex(v: string): string {
  return createHash('sha256').update(v).digest('hex');
}

function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

function isValidRedirectUri(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.hash) return false; // OAuth 2.1 forbids fragment in redirect_uri
    if (u.protocol === 'https:') return true;
    if (u.protocol === 'http:') {
      const h = u.hostname.toLowerCase();
      return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1';
    }
    // Allow native app custom URI schemes (e.g. cursor://, vscode://, claude://) but block dangerous schemes
    if (/^[a-z][a-z0-9+.-]*:$/.test(u.protocol) && !['javascript:', 'data:', 'file:', 'vbscript:'].includes(u.protocol)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function buildProtectedResourceMetadata(baseUrl: string): Record<string, unknown> {
  return {
    resource: `${baseUrl}/mcp`,
    authorization_servers: [baseUrl],
    bearer_methods_supported: ['header'],
    scopes_supported: [...SUPPORTED_SCOPES],
  };
}

export function buildAuthorizationServerMetadata(baseUrl: string): Record<string, unknown> {
  return {
    issuer: baseUrl,
    authorization_endpoint: `${baseUrl}${OAUTH_AUTHORIZE_PATH}`,
    token_endpoint: `${baseUrl}${OAUTH_TOKEN_PATH}`,
    registration_endpoint: `${baseUrl}${OAUTH_REGISTER_PATH}`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    scopes_supported: [...SUPPORTED_SCOPES],
  };
}

function oauthError(res: ServerResponse, status: number, error: string, description: string, extraHeaders?: Record<string, string>): void {
  res.writeHead(status, {
    ...API_SECURITY_HEADERS,
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    ...(extraHeaders ?? {}),
  });
  res.end(JSON.stringify({ error, error_description: description }));
}

interface PendingOAuthCsrf {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  expiresAt: number;
}

const OAUTH_CSRF_TTL_MS = 10 * 60_000;
const OAUTH_CSRF_MAX = 2048;
const oauthCsrfTokens = new Map<string, PendingOAuthCsrf>();

function issueOAuthCsrfToken(clientId: string, redirectUri: string, codeChallenge: string): string {
  const now = Date.now();
  for (const [k, v] of oauthCsrfTokens) {
    if (v.expiresAt <= now) oauthCsrfTokens.delete(k);
  }
  const token = `oacsrf_${randomBytes(24).toString('base64url')}`;
  oauthCsrfTokens.set(sha256Hex(token), {
    clientId,
    redirectUri,
    codeChallenge,
    expiresAt: now + OAUTH_CSRF_TTL_MS,
  });
  while (oauthCsrfTokens.size > OAUTH_CSRF_MAX) {
    const oldest = oauthCsrfTokens.keys().next().value;
    if (oldest === undefined) break;
    oauthCsrfTokens.delete(oldest);
  }
  return token;
}

function consumeOAuthCsrfToken(
  presented: string,
  clientId: string,
  redirectUri: string,
  codeChallenge: string,
): boolean {
  if (!presented) return false;
  const hash = sha256Hex(presented.trim());
  const entry = oauthCsrfTokens.get(hash);
  if (!entry) return false;
  oauthCsrfTokens.delete(hash);
  if (entry.expiresAt <= Date.now()) return false;
  return (
    entry.clientId === clientId &&
    entry.redirectUri === redirectUri &&
    entry.codeChallenge === codeChallenge
  );
}

function isSameOriginFormRequest(req: IncomingMessage): boolean {
  const host = req.headers.host?.trim().toLowerCase();
  if (!host) return false;
  const origin = req.headers.origin?.trim();
  if (origin) {
    try {
      return new URL(origin).host.toLowerCase() === host;
    } catch {
      return false;
    }
  }
  const referer = req.headers.referer?.trim();
  if (referer) {
    try {
      return new URL(referer).host.toLowerCase() === host;
    } catch {
      return false;
    }
  }
  return true;
}

function parseScopeFlags(scopeStr: string): { normalized: string; readonly: boolean; allowContext: boolean } {
  const parts = scopeStr.split(/\s+/).map(s => s.trim()).filter(Boolean);
  const valid = parts.filter((p): p is (typeof SUPPORTED_SCOPES)[number] =>
    (SUPPORTED_SCOPES as readonly string[]).includes(p),
  );
  const chosen = valid.length > 0 ? [...new Set(valid)] : ['mcp:read', 'mcp:run'];
  const readonly = !chosen.includes('mcp:run') && !chosen.includes('a2a:invoke');
  const allowContext = chosen.includes('mcp:context');
  return { normalized: chosen.join(' '), readonly, allowContext };
}

async function parseFormOrJsonBody(req: IncomingMessage, maxBytes = 65_536): Promise<Record<string, unknown> | null> {
  const raw = await new Promise<string | null>((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let overflow = false;
    req.on('data', (c: Buffer) => {
      if (overflow) return;
      size += c.length;
      if (size > maxBytes) { overflow = true; req.resume(); resolve(null); return; }
      chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    });
    req.on('end', () => { if (!overflow) resolve(Buffer.concat(chunks).toString('utf-8')); });
    req.on('error', () => resolve(null));
  });
  if (raw === null) return null;
  const ct = (req.headers['content-type'] ?? '').toLowerCase();
  if (ct.includes('application/x-www-form-urlencoded')) {
    const params = new URLSearchParams(raw);
    const out: Record<string, unknown> = {};
    for (const [k, v] of params.entries()) out[k] = v;
    return out;
  }
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function rowToScope(row: OAuthTokenRow): TokenScope {
  let agents: TokenScope['agents'] = '*';
  if (row.agents !== '*') {
    try { agents = JSON.parse(row.agents) as string[]; } catch { agents = []; }
  }
  return {
    token: row.label,
    agents,
    readonly: row.readonly === 1,
    allowContext: row.allow_context === 1,
  };
}

/** Resolve an OAuth 2.1 opaque access token (`aat_oa_...`) to a Hub TokenScope. */
export function resolveOAuthAccessToken(presented: string): TokenScope | null {
  if (!oauthEnabled() || !presented.startsWith('aat_oa_')) return null;
  const row = getOAuthTokenByHash(sha256Hex(presented), 'access');
  if (!row) return null;
  if (Date.parse(row.expires_at) <= Date.now()) return null;
  return rowToScope(row);
}

/**
 * Handle all OAuth 2.1 discovery & grant routes. Returns `true` if handled.
 */
export async function handleOAuthRequest(
  req: IncomingMessage,
  res: ServerResponse,
  baseUrl: string,
  adminToken?: string,
): Promise<boolean> {
  if (!oauthEnabled()) return false;
  const fullUrl = req.url ?? '/';
  const path = fullUrl.split('?')[0];
  const method = req.method ?? 'GET';

  if (method === 'GET' && (path === OAUTH_PROTECTED_RESOURCE_PATH || path === `${OAUTH_PROTECTED_RESOURCE_PATH}/mcp`)) {
    res.writeHead(200, { ...API_SECURITY_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' });
    res.end(JSON.stringify(buildProtectedResourceMetadata(baseUrl)));
    return true;
  }

  if (method === 'GET' && path === OAUTH_AUTH_SERVER_PATH) {
    res.writeHead(200, { ...API_SECURITY_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' });
    res.end(JSON.stringify(buildAuthorizationServerMetadata(baseUrl)));
    return true;
  }

  const clientIp = extractClientIp(req);

  // Dynamic Client Registration (RFC 7591) — rate-limited per IP against SQLite table flooding
  if (path === OAUTH_REGISTER_PATH) {
    if (method !== 'POST') {
      res.writeHead(405, { ...API_SECURITY_HEADERS, Allow: 'POST', 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Method not allowed' }));
      return true;
    }
    const rl = oauthRegisterLimiter.isBlocked(clientIp);
    if (rl.blocked) {
      oauthError(res, 429, 'slow_down', 'Too many dynamic client registrations from this IP', { 'Retry-After': String(rl.retryAfterSec) });
      return true;
    }
    oauthRegisterLimiter.record(clientIp);
    const body = await parseFormOrJsonBody(req);
    if (!body) {
      oauthError(res, 400, 'invalid_client_metadata', 'Request body must be valid JSON');
      return true;
    }
    const redirectUris = Array.isArray(body.redirect_uris) ? body.redirect_uris.filter((u): u is string => typeof u === 'string') : [];
    if (redirectUris.length === 0 || redirectUris.length > 16 || !redirectUris.every(isValidRedirectUri)) {
      oauthError(res, 400, 'invalid_redirect_uri', 'redirect_uris must be a non-empty array (max 16) of loopback HTTP, HTTPS, or native app URIs');
      return true;
    }
    const clientName = typeof body.client_name === 'string' ? body.client_name.slice(0, 120) : 'mcp-client';
    const scopeInfo = parseScopeFlags(typeof body.scope === 'string' ? body.scope : 'mcp:read mcp:run');
    const clientId = `aac_${randomBytes(12).toString('hex')}`;
    insertOAuthClient({
      client_id: clientId,
      client_name: clientName,
      redirect_uris: JSON.stringify(redirectUris),
      grant_types: JSON.stringify(['authorization_code', 'refresh_token']),
      scope: scopeInfo.normalized,
    });
    res.writeHead(201, { ...API_SECURITY_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({
      client_id: clientId,
      client_name: clientName,
      redirect_uris: redirectUris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: scopeInfo.normalized,
    }));
    return true;
  }

  // Authorization Endpoint (GET consent form with anti-clickjacking CSP + single-use CSRF token, POST operator approval)
  if (path === OAUTH_AUTHORIZE_PATH) {
    if (method === 'GET') {
      const parsed = new URL(fullUrl, baseUrl);
      const clientId = parsed.searchParams.get('client_id') ?? '';
      const redirectUri = parsed.searchParams.get('redirect_uri') ?? '';
      const responseType = parsed.searchParams.get('response_type') ?? '';
      const codeChallenge = parsed.searchParams.get('code_challenge') ?? '';
      const codeChallengeMethod = parsed.searchParams.get('code_challenge_method') ?? '';
      const scope = parsed.searchParams.get('scope') ?? 'mcp:read mcp:run';
      const state = parsed.searchParams.get('state') ?? '';

      const err = validateAuthorizeParams(clientId, redirectUri, responseType, codeChallenge, codeChallengeMethod);
      if (err) {
        oauthError(res, 400, err.code, err.desc);
        return true;
      }
      const client = getOAuthClient(clientId)!;
      const csrfToken = issueOAuthCsrfToken(clientId, redirectUri, codeChallenge);
      res.writeHead(200, {
        ...OAUTH_FORM_SECURITY_HEADERS,
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(`<!doctype html><html><head><meta charset="utf-8"><title>Authorize AnyAgent Client</title></head>
<body style="font-family:system-ui,sans-serif;max-width:460px;margin:48px auto;padding:16px">
  <h2>Authorize ${escapeHtml(client.client_name || clientId)}</h2>
  <p>Requested scopes: <code>${escapeHtml(scope)}</code></p>
  <form method="POST" action="${OAUTH_AUTHORIZE_PATH}">
    <input type="hidden" name="csrf_token" value="${escapeHtml(csrfToken)}">
    <input type="hidden" name="client_id" value="${escapeHtml(clientId)}">
    <input type="hidden" name="redirect_uri" value="${escapeHtml(redirectUri)}">
    <input type="hidden" name="response_type" value="code">
    <input type="hidden" name="code_challenge" value="${escapeHtml(codeChallenge)}">
    <input type="hidden" name="code_challenge_method" value="S256">
    <input type="hidden" name="scope" value="${escapeHtml(scope)}">
    <input type="hidden" name="state" value="${escapeHtml(state)}">
    <label>Hub Admin Token (MCP_TOKEN):<br><input type="password" name="admin_token" required style="width:100%;padding:8px;margin:6px 0"></label><br>
    <label>Allowed agents (* or comma-separated):<br><input type="text" name="agents" value="*" style="width:100%;padding:8px;margin:6px 0"></label><br>
    <button type="submit" style="padding:8px 16px;margin-top:8px">Approve Access</button>
  </form>
</body></html>`);
      return true;
    }

    if (method === 'POST') {
      const rl = oauthAuthFailLimiter.isBlocked(clientIp);
      if (rl.blocked) {
        oauthError(res, 429, 'slow_down', 'Too many failed OAuth authorization attempts', { 'Retry-After': String(rl.retryAfterSec) });
        return true;
      }
      const body = await parseFormOrJsonBody(req);
      if (!body) {
        oauthError(res, 400, 'invalid_request', 'Invalid request body');
        return true;
      }
      const clientId = String(body.client_id ?? '');
      const redirectUri = String(body.redirect_uri ?? '');
      const responseType = String(body.response_type ?? '');
      const codeChallenge = String(body.code_challenge ?? '');
      const codeChallengeMethod = String(body.code_challenge_method ?? '');
      const state = typeof body.state === 'string' ? body.state : '';

      // Browser HTML form submissions (non-JSON / no Authorization: Bearer header) MUST pass same-origin + single-use CSRF token
      const bearerHeader = req.headers.authorization;
      const isBearerApiCall = Boolean(bearerHeader?.startsWith('Bearer '));
      const contentType = (req.headers['content-type'] ?? '').toLowerCase();
      const isJsonApiCall = contentType.includes('application/json');
      if (!isBearerApiCall && !isJsonApiCall) {
        if (!isSameOriginFormRequest(req)) {
          oauthError(res, 403, 'csrf_failed', 'Cross-origin OAuth form submission rejected');
          return true;
        }
        const presentedCsrf = typeof body.csrf_token === 'string' ? body.csrf_token : '';
        if (!consumeOAuthCsrfToken(presentedCsrf, clientId, redirectUri, codeChallenge)) {
          oauthError(res, 403, 'csrf_failed', 'Missing or expired OAuth consent form CSRF token');
          return true;
        }
      }

      // Require operator proof via adminToken (Authorization Bearer OR form field admin_token)
      const presentedAdmin = isBearerApiCall
        ? bearerHeader!.slice('Bearer '.length).trim()
        : typeof body.admin_token === 'string'
          ? body.admin_token.trim()
          : '';
      if (!adminToken || !presentedAdmin || !safeEqual(presentedAdmin, adminToken)) {
        oauthAuthFailLimiter.record(clientIp);
        oauthError(res, 401, 'access_denied', 'Valid Hub admin token required to approve OAuth authorization');
        return true;
      }

      const err = validateAuthorizeParams(clientId, redirectUri, responseType, codeChallenge, codeChallengeMethod);
      if (err) {
        oauthError(res, 400, err.code, err.desc);
        return true;
      }

      const scopeInfo = parseScopeFlags(typeof body.scope === 'string' ? body.scope : 'mcp:read mcp:run');
      let agentsField = '*';
      if (Array.isArray(body.agents)) {
        const list = body.agents.map(String).map(s => s.trim()).filter(Boolean);
        agentsField = list.length > 0 && !list.includes('*') ? JSON.stringify(list) : '*';
      } else if (typeof body.agents === 'string' && body.agents.trim() && body.agents.trim() !== '*') {
        const list = body.agents.split(',').map(s => s.trim()).filter(Boolean);
        agentsField = list.length > 0 && !list.includes('*') ? JSON.stringify(list) : '*';
      }

      const code = `aacode_${randomBytes(24).toString('base64url')}`;
      const expiresAt = new Date(Date.now() + AUTH_CODE_TTL_S * 1000).toISOString();
      insertOAuthCode({
        code_sha256: sha256Hex(code),
        client_id: clientId,
        redirect_uri: redirectUri,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        scope: scopeInfo.normalized,
        agents: agentsField,
        readonly: scopeInfo.readonly ? 1 : 0,
        allow_context: scopeInfo.allowContext ? 1 : 0,
        expires_at: expiresAt,
      });

      const accept = (req.headers.accept ?? '').toLowerCase();
      if (accept.includes('application/json')) {
        res.writeHead(200, { ...API_SECURITY_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ code, ...(state ? { state } : {}), redirect_uri: redirectUri }));
        return true;
      }
      const target = new URL(redirectUri);
      target.searchParams.set('code', code);
      if (state) target.searchParams.set('state', state);
      res.writeHead(302, { ...API_SECURITY_HEADERS, Location: target.toString(), 'Cache-Control': 'no-store' });
      res.end();
      return true;
    }

    res.writeHead(405, { ...API_SECURITY_HEADERS, Allow: 'GET, POST', 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Method not allowed' }));
    return true;
  }

  // Token Endpoint (authorization_code with PKCE S256 + refresh_token rotation)
  if (path === OAUTH_TOKEN_PATH) {
    if (method !== 'POST') {
      res.writeHead(405, { ...API_SECURITY_HEADERS, Allow: 'POST', 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Method not allowed' }));
      return true;
    }
    const rl = oauthAuthFailLimiter.isBlocked(clientIp);
    if (rl.blocked) {
      oauthError(res, 429, 'slow_down', 'Too many failed token exchange attempts', { 'Retry-After': String(rl.retryAfterSec) });
      return true;
    }
    const body = await parseFormOrJsonBody(req);
    if (!body) {
      oauthError(res, 400, 'invalid_request', 'Invalid token request body');
      return true;
    }
    const grantType = String(body.grant_type ?? '');

    if (grantType === 'authorization_code') {
      const code = String(body.code ?? '');
      const clientId = String(body.client_id ?? '');
      const redirectUri = String(body.redirect_uri ?? '');
      const codeVerifier = String(body.code_verifier ?? '');

      if (!code || !clientId || !redirectUri || !codeVerifier) {
        oauthError(res, 400, 'invalid_request', 'code, client_id, redirect_uri, and code_verifier are required');
        return true;
      }
      if (!PKCE_RE.test(codeVerifier)) {
        oauthAuthFailLimiter.record(clientIp);
        oauthError(res, 400, 'invalid_grant', 'Invalid PKCE code_verifier format');
        return true;
      }

      const row = consumeOAuthCode(sha256Hex(code));
      if (!row) {
        oauthAuthFailLimiter.record(clientIp);
        oauthError(res, 400, 'invalid_grant', 'Authorization code invalid or already used');
        return true;
      }
      if (row.client_id !== clientId || row.redirect_uri !== redirectUri) {
        oauthAuthFailLimiter.record(clientIp);
        oauthError(res, 400, 'invalid_grant', 'client_id or redirect_uri mismatch');
        return true;
      }
      if (Date.parse(row.expires_at) <= Date.now()) {
        oauthError(res, 400, 'invalid_grant', 'Authorization code expired');
        return true;
      }

      // Mandatory PKCE S256 verification
      const computedChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
      if (!safeEqual(computedChallenge, row.code_challenge)) {
        oauthAuthFailLimiter.record(clientIp);
        oauthError(res, 400, 'invalid_grant', 'PKCE code_verifier verification failed');
        return true;
      }

      const issued = issueTokenPair({
        clientId: row.client_id,
        scope: row.scope,
        agents: row.agents,
        readonly: row.readonly,
        allowContext: row.allow_context,
      });
      res.writeHead(200, { ...API_SECURITY_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Pragma: 'no-cache' });
      res.end(JSON.stringify(issued));
      return true;
    }

    if (grantType === 'refresh_token') {
      const refreshToken = String(body.refresh_token ?? '');
      const clientId = String(body.client_id ?? '');
      if (!refreshToken || !clientId) {
        oauthError(res, 400, 'invalid_request', 'refresh_token and client_id are required');
        return true;
      }
      const hash = sha256Hex(refreshToken);
      const row = getOAuthTokenByHash(hash, 'refresh');
      if (!row || row.client_id !== clientId || Date.parse(row.expires_at) <= Date.now()) {
        oauthAuthFailLimiter.record(clientIp);
        oauthError(res, 400, 'invalid_grant', 'Refresh token invalid, revoked, or expired');
        return true;
      }
      // Rotate refresh token (single-use)
      revokeOAuthToken(hash);
      const issued = issueTokenPair({
        clientId: row.client_id,
        scope: row.scope,
        agents: row.agents,
        readonly: row.readonly,
        allowContext: row.allow_context,
      });
      res.writeHead(200, { ...API_SECURITY_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Pragma: 'no-cache' });
      res.end(JSON.stringify(issued));
      return true;
    }

    oauthError(res, 400, 'unsupported_grant_type', `Unsupported grant_type "${grantType}"`);
    return true;
  }

  return false;
}

function validateAuthorizeParams(
  clientId: string,
  redirectUri: string,
  responseType: string,
  codeChallenge: string,
  codeChallengeMethod: string,
): { code: string; desc: string } | null {
  if (responseType !== 'code') {
    return { code: 'unsupported_response_type', desc: 'Only response_type=code is supported' };
  }
  const client = getOAuthClient(clientId);
  if (!client) {
    return { code: 'invalid_client', desc: 'Unknown client_id (register via POST /oauth/register first)' };
  }
  let allowedUris: string[] = [];
  try { allowedUris = JSON.parse(client.redirect_uris) as string[]; } catch { allowedUris = []; }
  if (!allowedUris.includes(redirectUri)) {
    return { code: 'invalid_request', desc: 'redirect_uri does not match registered client redirect_uris' };
  }
  if (codeChallengeMethod !== 'S256' || !PKCE_RE.test(codeChallenge)) {
    return { code: 'invalid_request', desc: 'OAuth 2.1 requires PKCE with code_challenge_method=S256 and a valid code_challenge' };
  }
  return null;
}

function issueTokenPair(params: {
  clientId: string;
  scope: string;
  agents: string;
  readonly: number;
  allowContext: number;
}): {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
} {
  const label = `oauth:${params.clientId.slice(0, 12)}`;
  const accessToken = `aat_oa_${randomBytes(32).toString('base64url')}`;
  const refreshToken = `aar_oa_${randomBytes(32).toString('base64url')}`;
  const accessExp = new Date(Date.now() + ACCESS_TOKEN_TTL_S * 1000).toISOString();
  const refreshExp = new Date(Date.now() + REFRESH_TOKEN_TTL_S * 1000).toISOString();

  insertOAuthToken({
    token_sha256: sha256Hex(accessToken),
    token_type: 'access',
    client_id: params.clientId,
    label,
    scope: params.scope,
    agents: params.agents,
    readonly: params.readonly,
    allow_context: params.allowContext,
    expires_at: accessExp,
  });
  insertOAuthToken({
    token_sha256: sha256Hex(refreshToken),
    token_type: 'refresh',
    client_id: params.clientId,
    label,
    scope: params.scope,
    agents: params.agents,
    readonly: params.readonly,
    allow_context: params.allowContext,
    expires_at: refreshExp,
  });

  return {
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: ACCESS_TOKEN_TTL_S,
    refresh_token: refreshToken,
    scope: params.scope,
  };
}
