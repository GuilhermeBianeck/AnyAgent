/**
 * Outbound-connection auditing + airgap guard.
 *
 * - AUDIT_NETWORK=1 logs the host/port/reason of every outbound TCP/WS/HTTP
 *   connection the hub opens, to hub/logs/network.log and an in-memory buffer
 *   the CLI `net` command can print.
 * - AIRGAP=1 refuses any outbound connection to non-loopback addresses and
 *   hard-fails if BOT_TOKEN is set. Useful for regulated or truly-local setups.
 *
 * Payloads are never logged — only metadata. Keep this module dependency-free.
 */

import { join } from 'path';
import net from 'net';
import http from 'http';
import https from 'https';
import { logsDir } from './paths.js';
import { createJsonlWriter } from './jsonl.js';

const NET_LOG_PATH = join(logsDir(), 'network.log');
const netWriter = createJsonlWriter(NET_LOG_PATH, 5 * 1024 * 1024 /* 5MB */, 3);

// Read dynamically so values loaded by `dotenv/config` take effect (V18 / SEC-15).
export function auditEnabled(): boolean { return process.env.AUDIT_NETWORK === '1'; }
export function airgapEnabled(): boolean { return process.env.AIRGAP === '1'; }

interface NetRecord { t: string; host: string; port: number; reason: string }
const recent: NetRecord[] = [];
const MAX_RECENT = 200;

export function recentConnections(limit: number = 50): NetRecord[] {
  return recent.slice(-limit);
}

function record(host: string, port: number, reason: string): void {
  const rec: NetRecord = { t: new Date().toISOString(), host, port, reason };
  recent.push(rec);
  if (recent.length > MAX_RECENT) recent.shift();
  netWriter.append(rec);
}

const IPV4_LOOPBACK_RE = /^127\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

/**
 * Strict loopback check (V18 / SEC-15): rejects lookalike domains such as
 * `127.evil.com` and non-loopback `0.0.0.0`.
 */
export function isLoopbackHost(host: string): boolean {
  if (!host) return false;
  const h = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return (
    h === 'localhost' ||
    h === '::1' ||
    h === '::ffff:127.0.0.1' ||
    IPV4_LOOPBACK_RE.test(h)
  );
}

let initialized = false;

/**
 * Install hooks. Safe to call multiple times; only the first takes effect.
 * Must be called AFTER `dotenv/config` so .env flags are visible.
 */
export function initNetlog(): void {
  if (initialized) return;
  const audit = auditEnabled();
  const airgap = airgapEnabled();
  if (!audit && !airgap) return;
  initialized = true;

  // AIRGAP: hard-fail if Telegram is enabled
  if (airgap && process.env.BOT_TOKEN) {
    console.error('[netlog] AIRGAP=1 but BOT_TOKEN is set — refusing to start. Unset one of them.');
    process.exit(1);
  }

  // Patch net.Socket.connect — catches TCP, WS, HTTP(S), and undici fetch.
  const origConnect = net.Socket.prototype.connect;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  net.Socket.prototype.connect = function patchedConnect(this: net.Socket, ...args: any[]): net.Socket {
    // Node's net.connect / http.Agent / undici pass normalized `[options, cb]`
    // arrays as args[0]. Unwrap before reading host/port/path (RT-09).
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    let host = '';
    let port = 0;
    let ipcPath = '';
    if (typeof first === 'object' && first !== null) {
      const opts = first as { host?: string; port?: number | string; path?: string };
      if (typeof opts.path === 'string' && opts.path.length > 0) {
        ipcPath = opts.path;
      } else {
        host = opts.host ?? 'localhost';
        port = Number(opts.port ?? 0) || 0;
      }
    } else if (typeof first === 'number' || (typeof first === 'string' && /^\d+$/.test(first))) {
      port = Number(first);
      const second = Array.isArray(args[0]) ? args[0][1] : args[1];
      host = typeof second === 'string' ? second : 'localhost';
    } else if (typeof first === 'string') {
      ipcPath = first;
    }

    if (!ipcPath) {
      const reason = inferReason(host, port);
      if (airgapEnabled() && !isLoopbackHost(host)) {
        const err = new Error(`AIRGAP=1: outbound connection to ${host}:${port} blocked (${reason})`);
        console.error('[netlog]', err.message);
        setImmediate(() => this.emit('error', err));
        return this;
      }
      if (auditEnabled()) record(host, port, reason);
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return origConnect.apply(this, args as any);
  };

  // Also patch http/https.request so we observe hostnames before DNS resolution.
  for (const entry of [[http, 'http'], [https, 'https']] as const) {
    const mod = entry[0];
    const name = entry[1];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const origReq = mod.request as (...args: any[]) => any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (mod as any).request = function patchedRequest(...reqArgs: any[]): any {
      try {
        const opts = typeof reqArgs[0] === 'string' ? new URL(reqArgs[0]) : reqArgs[0];
        const rawHost = (opts as { hostname?: string; host?: string }).hostname ?? (opts as { host?: string }).host ?? '';
        // Strip `:port` if caller used `host: '127.0.0.1:3000'` without `hostname`
        const host = rawHost.startsWith('[') ? rawHost.replace(/\]:\d+$/, ']') : rawHost.replace(/:\d+$/, '');
        const port = parseInt(String((opts as { port?: number | string }).port ?? (name === 'https' ? 443 : 80)), 10);
        if (airgapEnabled() && !isLoopbackHost(host)) {
          throw new Error(`AIRGAP=1: ${name} request to ${host}:${port} blocked`);
        }
        if (auditEnabled()) record(host || '(none)', port, `${name}:${(opts as { method?: string }).method ?? 'GET'}`);
      } catch (err) {
        if (airgapEnabled()) throw err;
      }
      return origReq.apply(mod, reqArgs);
    };
  }

  console.log(`[netlog] ${airgap ? 'AIRGAP=on ' : ''}${audit ? 'AUDIT_NETWORK=on' : ''}`);
}

function inferReason(host: string, port: number): string {
  if (host.includes('telegram')) return 'telegram';
  if (port === 443 || port === 80) return 'http';
  if (port === 8080) return 'ws-inbound'; // shouldn't happen outbound but be clear
  return 'tcp';
}
