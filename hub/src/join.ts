/**
 * Single-use Join URI generator, parser & smart non-loopback Hub URL detector.
 *
 * Encodes Hub URL, single-use pairing code, pinned Hub Ed25519 fingerprint,
 * and optional WS secret into an opaque `anyagent://join/<base64url>` URI so
 * workers can join in one command:
 *
 *   anyagent worker join anyagent://join/<token>
 */

import { randomBytes } from 'crypto';
import os from 'os';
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

export interface DetectedHubUrl {
  url: string;
  host: string;
  source: 'env' | 'tailscale' | 'lan' | 'loopback';
  isLoopback: boolean;
}

export interface JoinOffer {
  code: string;
  uri: string;
  url: string;
  expiresAt: Date;
  hubFingerprint: string;
  loopbackWarning: string | undefined;
}

const JOIN_PREFIX = 'anyagent://join/';
const LOOPBACK_WARNING_MSG =
  'Join URI uses loopback (127.0.0.1/localhost) and is reachable only from this machine. Set WS_PUBLIC_URL or pass --url ws://<LAN-or-Tailscale-IP>:8080 for remote workers.';

export function isLoopbackJoinUrl(hubUrl: string): boolean {
  try {
    const h = new URL(hubUrl).hostname.toLowerCase();
    return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
  } catch {
    return false;
  }
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map(p => Number(p));
  if (nums.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return nums as [number, number, number, number];
}

function isTailscaleCgnat(octets: [number, number, number, number]): boolean {
  // 100.64.0.0/10 -> 100.64.0.0 .. 100.127.255.255
  return octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127;
}

function isPrivateLanIpv4(octets: [number, number, number, number]): boolean {
  const [a, b] = octets;
  if (a === 192 && b === 168) return true;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

function isVirtualBridgeInterface(ifName: string): boolean {
  return /^(?:docker|br-|veth|cni|flannel|virbr|vboxnet|vmnet)/i.test(ifName);
}

/**
 * Detect the best reachable Hub WebSocket URL when no explicit `--url` override
 * was passed:
 *   1. `WS_PUBLIC_URL` environment variable if configured.
 *   2. Tailscale CGNAT (`100.64.0.0/10` on `tailscale*` / `utun*`, then any iface).
 *   3. Private LAN IPv4 (`192.168.*`, `10.*`, `172.16-31.*`, preferring physical NICs over container bridges).
 *   4. Fallback `127.0.0.1` (with `isLoopback: true`).
 */
export function detectDefaultHubWsUrl(opts?: {
  wsPort?: number;
  useTls?: boolean;
  interfaces?: NodeJS.Dict<os.NetworkInterfaceInfo[]>;
}): DetectedHubUrl {
  const wsPort = opts?.wsPort ?? (parseInt(process.env.WS_PORT ?? '8080', 10) || 8080);
  const useTls = opts?.useTls ?? Boolean(process.env.TLS_CERT_FILE && process.env.TLS_KEY_FILE);
  const scheme = useTls ? 'wss' : 'ws';

  const envUrl = process.env.WS_PUBLIC_URL?.trim();
  if (envUrl) {
    try {
      const parsed = new URL(envUrl);
      const isLoop = isLoopbackJoinUrl(envUrl);
      return { url: envUrl, host: parsed.hostname, source: 'env', isLoopback: isLoop };
    } catch {
      // Ignore invalid WS_PUBLIC_URL and inspect interfaces
    }
  }

  const ifaces = opts?.interfaces ?? os.networkInterfaces();
  const tailscalePreferred: string[] = [];
  const tailscaleFallback: string[] = [];
  const lanPhysical: string[] = [];
  const lanBridge: string[] = [];

  for (const [ifName, entries] of Object.entries(ifaces ?? {})) {
    if (!Array.isArray(entries)) continue;
    for (const info of entries) {
      const isV4 = info.family === 'IPv4' || (info.family as unknown as number) === 4;
      if (!isV4 || info.internal) continue;
      const octets = parseIpv4Octets(info.address);
      if (!octets) continue;

      if (isTailscaleCgnat(octets)) {
        if (/^(?:tailscale|utun|ts)/i.test(ifName)) {
          tailscalePreferred.push(info.address);
        } else {
          tailscaleFallback.push(info.address);
        }
      } else if (isPrivateLanIpv4(octets)) {
        if (isVirtualBridgeInterface(ifName)) {
          lanBridge.push(info.address);
        } else {
          lanPhysical.push(info.address);
        }
      }
    }
  }

  const tsIp = tailscalePreferred[0] ?? tailscaleFallback[0];
  if (tsIp) {
    return {
      url: `${scheme}://${tsIp}:${wsPort}`,
      host: tsIp,
      source: 'tailscale',
      isLoopback: false,
    };
  }

  const lanIp = lanPhysical[0] ?? lanBridge[0];
  if (lanIp) {
    return {
      url: `${scheme}://${lanIp}:${wsPort}`,
      host: lanIp,
      source: 'lan',
      isLoopback: false,
    };
  }

  return {
    url: `${scheme}://127.0.0.1:${wsPort}`,
    host: '127.0.0.1',
    source: 'loopback',
    isLoopback: true,
  };
}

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
  hubUrl?: string,
  opts?: {
    wsSecret?: string;
    expiresMinutes?: number;
    wsPort?: number;
    useTls?: boolean;
    autoApprove?: boolean;
    interfaces?: NodeJS.Dict<os.NetworkInterfaceInfo[]>;
  },
): JoinOffer {
  const effectiveUrl = hubUrl && hubUrl.trim()
    ? hubUrl.trim()
    : detectDefaultHubWsUrl({
        wsPort: opts?.wsPort,
        useTls: opts?.useTls,
        interfaces: opts?.interfaces,
      }).url;
  const code = randomBytes(16).toString('hex').toUpperCase();
  const expiresAt = new Date(Date.now() + (opts?.expiresMinutes ?? 10) * 60 * 1000);
  insertPairCode(code, expiresAt, '', { autoApprove: opts?.autoApprove !== false });
  const { fingerprint } = getHubIdentity();
  const uri = encodeJoinUri({
    v: 1,
    url: effectiveUrl,
    code,
    fp: fingerprint,
    ...(opts?.wsSecret ? { s: opts.wsSecret } : {}),
  });
  const loopbackWarning = isLoopbackJoinUrl(effectiveUrl) ? LOOPBACK_WARNING_MSG : undefined;
  return {
    code,
    uri,
    url: effectiveUrl,
    expiresAt,
    hubFingerprint: fingerprint,
    loopbackWarning,
  };
}
