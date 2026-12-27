/**
 * AnyAgent Zero-Knowledge Blind E2E Wakeup Relay (Phase 5 — P5.3).
 *
 * Self-hostable, RAM-only, zero-dependency HTTP + SSE relay that routes
 * opaque X25519 + HKDF-SHA256 + AES-256-GCM envelopes by opaque `channelId`.
 *
 * Security invariants:
 *   - ZERO plaintext metadata accepted (strict 6-field envelope whitelist).
 *   - ZERO disk persistence (bounded RAM ring buffer + TTL eviction).
 *   - Per-channel sliding rate limit & 16 KiB max envelope size.
 *   - Optional shared publish token (`RELAY_PUBLISH_TOKEN`).
 */

import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const CHANNEL_RE = /^[A-Za-z0-9_-]{16,64}$/;
const B64URL_RE = /^[A-Za-z0-9_-]+$/;
const MAX_ENVELOPE_BYTES = 16_384;
const MAX_PER_CHANNEL = 50;
const MAX_CHANNELS = 4096;
const MAX_RATE_BUCKETS = 8192;
const MAX_SUBSCRIBERS_TOTAL = 1024;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 120;

const RELAY_SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

function safeTokenEqual(a, b) {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

/**
 * Validate strict zero-knowledge envelope shape so hubs can NEVER accidentally
 * leak plaintext fields (`intent`, `agent`, `nodeId`, etc.) into the relay.
 */
export function validateOpaqueEnvelope(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const keys = Object.keys(obj);
  const allowed = new Set(['v', 'alg', 'epk', 'nonce', 'ciphertext', 'tag']);
  if (keys.length !== 6 || !keys.every(k => allowed.has(k))) return null;
  if (obj.v !== 1 || obj.alg !== 'X25519-HKDF-SHA256-AES256GCM') return null;
  for (const f of ['epk', 'nonce', 'ciphertext', 'tag']) {
    if (typeof obj[f] !== 'string' || !obj[f] || !B64URL_RE.test(obj[f])) return null;
  }
  return {
    v: 1,
    alg: 'X25519-HKDF-SHA256-AES256GCM',
    epk: obj.epk,
    nonce: obj.nonce,
    ciphertext: obj.ciphertext,
    tag: obj.tag,
  };
}

export async function startBlindRelayServer(opts = {}) {
  const port = opts.port ?? (parseInt(process.env.RELAY_PORT ?? '8788', 10) || 8788);
  const host = opts.host ?? process.env.RELAY_HOST?.trim() ?? '127.0.0.1';
  const ttlMs = opts.ttlMs ?? ((parseInt(process.env.RELAY_TTL_SECONDS ?? '900', 10) || 900) * 1000);
  const publishToken = opts.publishToken ?? process.env.RELAY_PUBLISH_TOKEN?.trim() ?? '';

  const maxChannels = opts.maxChannels ?? MAX_CHANNELS;
  const maxSubscribers = opts.maxSubscribers ?? MAX_SUBSCRIBERS_TOTAL;

  /** @type {Map<string, Array<{ seq: number; receivedAt: number; envelope: object }>>} */
  const channels = new Map();
  /** @type {Map<string, Set<import('node:http').ServerResponse>>} */
  const subscribers = new Map();
  /** @type {Map<string, number[]>} */
  const rateBuckets = new Map();
  let totalSubscribers = 0;
  let nextSeq = 1;

  const pruneChannel = (channelId) => {
    const now = Date.now();
    const list = channels.get(channelId);
    if (!list) return [];
    const fresh = list.filter(item => now - item.receivedAt < ttlMs);
    if (fresh.length === 0) channels.delete(channelId);
    else channels.set(channelId, fresh);
    return fresh;
  };

  const checkRate = (key) => {
    const now = Date.now();
    const bucket = (rateBuckets.get(key) ?? []).filter(t => now - t < RATE_LIMIT_WINDOW_MS);
    if (bucket.length >= RATE_LIMIT_MAX) return false;
    bucket.push(now);
    rateBuckets.delete(key);
    rateBuckets.set(key, bucket);
    while (rateBuckets.size > MAX_RATE_BUCKETS) {
      const oldest = rateBuckets.keys().next().value;
      if (oldest === undefined) break;
      rateBuckets.delete(oldest);
    }
    return true;
  };

  const sendJson = (res, status, body) => {
    if (res.headersSent || res.destroyed) return;
    res.writeHead(status, {
      ...RELAY_SECURITY_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify(body));
  };

  const server = createServer(async (req, res) => {
    const method = req.method ?? 'GET';
    const urlObj = new URL(req.url ?? '/', 'http://localhost');
    const pathname = urlObj.pathname;

    if (method === 'GET' && pathname === '/healthz') {
      sendJson(res, 200, { ok: true, mode: 'zero-knowledge-ram-only', channels: channels.size });
      return;
    }

    const postMatch = pathname.match(/^\/v1\/channels\/([^/]+)\/envelopes$/);
    if (postMatch) {
      const channelId = decodeURIComponent(postMatch[1]);
      if (!CHANNEL_RE.test(channelId)) {
        sendJson(res, 400, { error: 'Invalid opaque channelId' });
        return;
      }

      if (method === 'POST') {
        const clientIp = (req.socket?.remoteAddress ?? 'unknown').replace(/^::ffff:/, '');
        if (publishToken) {
          const auth = String(req.headers.authorization ?? '');
          const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
          if (!token || !safeTokenEqual(token, publishToken)) {
            sendJson(res, 401, { error: 'Unauthorized relay publish token' });
            return;
          }
        }
        if (!checkRate(`ch:${channelId}`) || !checkRate(`ip:${clientIp}`)) {
          sendJson(res, 429, { error: 'Rate limit exceeded' });
          return;
        }
        if (!channels.has(channelId) && channels.size >= maxChannels) {
          // Prune expired channels first; if still at capacity, evict oldest channel (FIFO) so RAM stays strictly bounded
          for (const existingId of [...channels.keys()]) {
            pruneChannel(existingId);
            if (channels.size < maxChannels) break;
          }
          if (!channels.has(channelId) && channels.size >= maxChannels) {
            const oldestCh = channels.keys().next().value;
            if (oldestCh !== undefined) channels.delete(oldestCh);
          }
        }
        try {
          const chunks = [];
          let total = 0;
          for await (const c of req) {
            total += c.length;
            if (total > MAX_ENVELOPE_BYTES) {
              sendJson(res, 413, { error: 'Envelope exceeds 16 KiB limit' });
              return;
            }
            chunks.push(c);
          }
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
          const env = validateOpaqueEnvelope(parsed);
          if (!env) {
            sendJson(res, 400, { error: 'Rejected non-opaque payload (must strictly match anyagent-e2e-v1 6-field envelope)' });
            return;
          }
          const entry = { seq: nextSeq++, receivedAt: Date.now(), envelope: env };
          const list = pruneChannel(channelId);
          list.push(entry);
          while (list.length > MAX_PER_CHANNEL) list.shift();
          channels.set(channelId, list);

          const subs = subscribers.get(channelId);
          if (subs) {
            const frame = `event: envelope\nid: ${entry.seq}\ndata: ${JSON.stringify(entry)}\n\n`;
            for (const sub of subs) {
              if (!sub.destroyed) sub.write(frame);
            }
          }
          sendJson(res, 202, { ok: true, seq: entry.seq });
        } catch {
          sendJson(res, 400, { error: 'Malformed JSON envelope' });
        }
        return;
      }

      if (method === 'GET') {
        const since = parseInt(urlObj.searchParams.get('since') ?? '0', 10) || 0;
        const list = pruneChannel(channelId).filter(e => e.seq > since);
        sendJson(res, 200, { envelopes: list });
        return;
      }
    }

    const streamMatch = pathname.match(/^\/v1\/channels\/([^/]+)\/stream$/);
    if (method === 'GET' && streamMatch) {
      const channelId = decodeURIComponent(streamMatch[1]);
      if (!CHANNEL_RE.test(channelId)) {
        sendJson(res, 400, { error: 'Invalid opaque channelId' });
        return;
      }
      if (totalSubscribers >= maxSubscribers) {
        sendJson(res, 503, { error: 'Relay subscriber capacity reached' });
        return;
      }
      res.writeHead(200, {
        ...RELAY_SECURITY_HEADERS,
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write(`event: connected\ndata: ${JSON.stringify({ channelId })}\n\n`);
      const since = parseInt(urlObj.searchParams.get('since') ?? '0', 10) || 0;
      for (const entry of pruneChannel(channelId).filter(e => e.seq > since)) {
        res.write(`event: envelope\nid: ${entry.seq}\ndata: ${JSON.stringify(entry)}\n\n`);
      }
      if (!subscribers.has(channelId)) subscribers.set(channelId, new Set());
      subscribers.get(channelId).add(res);
      totalSubscribers++;
      const keepalive = setInterval(() => {
        if (!res.destroyed) res.write(': keepalive\n\n');
      }, 20_000);
      keepalive.unref();
      let cleaned = false;
      req.on('close', () => {
        if (cleaned) return;
        cleaned = true;
        clearInterval(keepalive);
        if (subscribers.get(channelId)?.delete(res)) {
          totalSubscribers = Math.max(0, totalSubscribers - 1);
        }
        if (subscribers.get(channelId)?.size === 0) subscribers.delete(channelId);
      });
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  return {
    server,
    port: actualPort,
    url: `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${actualPort}`,
    inspectRawStorage() {
      return [...channels.entries()].map(([channelId, entries]) => ({ channelId, entries }));
    },
    async close() {
      for (const set of subscribers.values()) {
        for (const s of set) {
          try { s.end(); } catch { /* ignore */ }
        }
      }
      subscribers.clear();
      await new Promise(r => server.close(() => r()));
    },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  startBlindRelayServer().then((h) => {
    console.log(`[blind-relay] Zero-knowledge E2E relay listening on ${h.url}`);
  });
}
