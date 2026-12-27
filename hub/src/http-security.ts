/**
 * Shared HTTP Web Security Headers & Bounded Sliding-Window Auth Rate Limiters
 * for AnyAgent's Web Console (:3030), MCP / OAuth / OpenAPI / A2A Gateway (:3000),
 * and SSO endpoints.
 */

import type { IncomingMessage } from 'http';

export const CONSOLE_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws: wss:; object-src 'none'; frame-src 'none'; frame-ancestors 'none'; form-action 'self'; base-uri 'self'",
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

export const API_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

export const OAUTH_FORM_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy':
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

export function withTlsHeaders(
  base: Readonly<Record<string, string>>,
  useTls: boolean,
): Record<string, string> {
  if (!useTls) return { ...base };
  return {
    ...base,
    'Strict-Transport-Security': 'max-age=63072000; includeSubDomains',
  };
}

/**
 * Extract TCP remote IP safely (never trusting client-spoofable X-Forwarded-For
 * unless TRUST_PROXY=1 is explicitly enabled, in which case the rightmost hop is taken).
 */
export function extractClientIp(req: IncomingMessage): string {
  if (process.env.TRUST_PROXY === '1') {
    const xff = req.headers['x-forwarded-for'];
    const raw = Array.isArray(xff) ? xff[xff.length - 1] : xff;
    if (typeof raw === 'string' && raw.trim()) {
      const parts = raw.split(',').map(s => s.trim()).filter(Boolean);
      const rightmost = parts[parts.length - 1];
      if (rightmost) return normalizeIp(rightmost);
    }
  }
  return normalizeIp(req.socket?.remoteAddress ?? 'unknown');
}

function normalizeIp(ip: string): string {
  const trimmed = ip.trim().toLowerCase();
  if (trimmed.startsWith('::ffff:')) {
    return trimmed.slice('::ffff:'.length);
  }
  return trimmed || 'unknown';
}

/**
 * Bounded-memory sliding-window rate limiter (protects against memory exhaustion
 * under spoofed/distributed IP floods via `maxKeys` eviction).
 */
export class SlidingRateLimiter {
  private readonly buckets = new Map<string, number[]>();

  constructor(
    private readonly maxEvents: number,
    private readonly windowMs: number,
    private readonly maxKeys = 4096,
  ) {}

  isBlocked(key: string, now = Date.now()): { blocked: boolean; retryAfterSec: number } {
    const k = key || 'unknown';
    const existing = this.buckets.get(k);
    if (!existing) return { blocked: false, retryAfterSec: 0 };
    const fresh = existing.filter(ts => now - ts < this.windowMs);
    if (fresh.length === 0) {
      this.buckets.delete(k);
      return { blocked: false, retryAfterSec: 0 };
    }
    this.buckets.set(k, fresh);
    if (fresh.length >= this.maxEvents) {
      const oldest = fresh[0];
      const retryAfterSec = Math.max(1, Math.ceil((this.windowMs - (now - oldest)) / 1000));
      return { blocked: true, retryAfterSec };
    }
    return { blocked: false, retryAfterSec: 0 };
  }

  record(key: string, now = Date.now()): { blocked: boolean; retryAfterSec: number } {
    const k = key || 'unknown';
    const fresh = (this.buckets.get(k) ?? []).filter(ts => now - ts < this.windowMs);
    fresh.push(now);
    this.buckets.delete(k);
    this.buckets.set(k, fresh);
    while (this.buckets.size > this.maxKeys) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey === undefined) break;
      this.buckets.delete(oldestKey);
    }
    if (fresh.length >= this.maxEvents) {
      const oldest = fresh[0];
      const retryAfterSec = Math.max(1, Math.ceil((this.windowMs - (now - oldest)) / 1000));
      return { blocked: true, retryAfterSec };
    }
    return { blocked: false, retryAfterSec: 0 };
  }

  clear(): void {
    this.buckets.clear();
  }
}

export const consoleAuthFailLimiter = new SlidingRateLimiter(12, 60_000);
export const oauthAuthFailLimiter = new SlidingRateLimiter(12, 60_000);
export const oauthRegisterLimiter = new SlidingRateLimiter(20, 60_000);
export const mcpAuthFailLimiter = new SlidingRateLimiter(25, 60_000);

export function resetHttpRateLimitersForTest(): void {
  consoleAuthFailLimiter.clear();
  oauthAuthFailLimiter.clear();
  oauthRegisterLimiter.clear();
  mcpAuthFailLimiter.clear();
}
