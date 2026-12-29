/**
 * Embedded AnyAgent Operator Console SPA & Installable PWA Assets (v1.1.0 — 4-View Cockpit).
 *
 * Zero build step, zero CDN calls, <50 KB gzipped, WCAG AA dark/light themes,
 * keyboard roving-tabindex navigation, real SGR ANSI + \r terminal renderer,
 * visual pipeline builder, LCS quarantine diffing, and Cedar policy editor.
 */

export const CONSOLE_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
  <rect width="128" height="128" rx="28" fill="#0f172a"/>
  <circle cx="64" cy="40" r="14" fill="#38bdf8"/>
  <circle cx="34" cy="88" r="12" fill="#22c55e"/>
  <circle cx="94" cy="88" r="12" fill="#a78bfa"/>
  <path d="M56 51L40 77M72 51L88 77M46 88H82" stroke="#94a3b8" stroke-width="6" stroke-linecap="round"/>
</svg>`;

export const CONSOLE_MANIFEST = JSON.stringify({
  name: 'AnyAgent Operator Console',
  short_name: 'AnyAgent',
  description: 'Self-hosted multi-machine agent cockpit (Fleet & Clients, Runs & Terminal, Council & Pipelines, Security & Audit)',
  start_url: '/',
  display: 'standalone',
  background_color: '#0b1120',
  theme_color: '#0f172a',
  icons: [
    { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' },
  ],
}, null, 2);

export const CONSOLE_SW_JS = `/* AnyAgent Operator Console PWA Service Worker */
const CACHE = 'anyagent-console-v2';
const SHELL = ['/', '/styles.css', '/app.js', '/manifest.webmanifest', '/icon.svg'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/')) return;
  event.respondWith(
    fetch(event.request).catch(() => caches.match(event.request)),
  );
});

self.addEventListener('push', (event) => {
  const data = event.data ? (() => { try { return event.data.json(); } catch { return { title: 'AnyAgent', body: event.data.text() }; } })() : { title: 'AnyAgent Alert', body: 'Action required in Operator Console' };
  event.waitUntil(
    self.registration.showNotification(data.title || 'AnyAgent', {
      body: data.body || 'Check your Operator Console',
      icon: '/icon.svg',
      badge: '/icon.svg',
      data: { url: data.url || '/' },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const rawUrl = event.notification.data?.url;
  const safePath = typeof rawUrl === 'string' && /^\\/(?!\\/)/.test(rawUrl) ? rawUrl : '/';
  event.waitUntil(self.clients.openWindow(safePath));
});
`;

export const CONSOLE_CSS = `:root, :root[data-theme="dark"] {
  color-scheme: dark;
  --bg: #0b1120;
  --panel: #111827;
  --panel-2: #1e293b;
  --panel-3: #0f172a;
  --border: #334155;
  --text: #f1f5f9;
  --muted: #a3b3c9;
  --accent: #38bdf8;
  --accent-strong: #0369a1;
  --green: #22c55e;
  --amber: #f59e0b;
  --red: #ef4444;
  --purple: #a78bfa;
  --term-bg: #020617;
  --term-text: #e2e8f0;
  --term-border: #1e293b;
  --diff-add-bg: rgba(34, 197, 94, 0.18);
  --diff-add-fg: #86efac;
  --diff-del-bg: rgba(239, 68, 68, 0.18);
  --diff-del-fg: #fca5a5;
  --diff-hunk-fg: #7dd3fc;
  --warn-box-bg: rgba(245, 158, 11, 0.12);
  --warn-box-border: #d97706;
  --warn-box-fg: #fde68a;
  --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  --sans: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
}
@media (prefers-color-scheme: light) {
  :root:not([data-theme="dark"]) {
    color-scheme: light;
    --bg: #f8fafc;
    --panel: #ffffff;
    --panel-2: #f1f5f9;
    --panel-3: #e2e8f0;
    --border: #cbd5e1;
    --text: #0f172a;
    --muted: #475569;
    --accent: #0369a1;
    --accent-strong: #0369a1;
    --green: #15803d;
    --amber: #b45309;
    --red: #b91c1c;
    --purple: #6d28d9;
    --term-bg: #f8fafc;
    --term-text: #0f172a;
    --term-border: #cbd5e1;
    --diff-add-bg: #dcfce7;
    --diff-add-fg: #14532d;
    --diff-del-bg: #fee2e2;
    --diff-del-fg: #7f1d1d;
    --diff-hunk-fg: #0369a1;
    --warn-box-bg: #fffbeb;
    --warn-box-border: #d97706;
    --warn-box-fg: #78350f;
  }
}
:root[data-theme="light"] {
  color-scheme: light;
  --bg: #f8fafc;
  --panel: #ffffff;
  --panel-2: #f1f5f9;
  --panel-3: #e2e8f0;
  --border: #cbd5e1;
  --text: #0f172a;
  --muted: #475569;
  --accent: #0369a1;
  --accent-strong: #0369a1;
  --green: #15803d;
  --amber: #b45309;
  --red: #b91c1c;
  --purple: #6d28d9;
  --term-bg: #f8fafc;
  --term-text: #0f172a;
  --term-border: #cbd5e1;
  --diff-add-bg: #dcfce7;
  --diff-add-fg: #14532d;
  --diff-del-bg: #fee2e2;
  --diff-del-fg: #7f1d1d;
  --diff-hunk-fg: #0369a1;
  --warn-box-bg: #fffbeb;
  --warn-box-border: #d97706;
  --warn-box-fg: #78350f;
}

* { box-sizing: border-box; }
body { margin: 0; font-family: var(--sans); background: var(--bg); color: var(--text); font-size: 14px; line-height: 1.5; overflow-x: hidden; }
a { color: var(--accent); }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.hidden { display: none !important; }
.mono { font-family: var(--mono); font-size: 12px; }
.muted { color: var(--muted); }
.help-text { font-size: 11px; font-weight: 400; color: var(--muted); }

/* Login screen */
.auth-wrap { min-height: 100vh; display: grid; place-items: center; padding: 20px; }
.auth-card { width: 100%; max-width: 460px; background: var(--panel); border: 1px solid var(--border); border-radius: 14px; padding: 26px; box-shadow: 0 12px 32px rgba(0,0,0,0.22); }
.auth-card h1 { margin: 0; font-size: 20px; display: flex; align-items: center; gap: 10px; }
.auth-card pre { background: var(--panel-2); border: 1px solid var(--border); padding: 10px 12px; border-radius: 8px; overflow-x: auto; font-family: var(--mono); font-size: 12px; margin: 0; }

/* App shell & Topbar */
header.topbar { position: sticky; top: 0; z-index: 20; background: var(--panel); border-bottom: 1px solid var(--border); padding: 9px 16px; display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.brand { display: flex; align-items: center; gap: 8px; font-weight: 700; font-size: 15px; white-space: nowrap; }
.brand img { width: 22px; height: 22px; }
.top-metrics { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.pill { display: inline-flex; align-items: center; gap: 6px; padding: 3px 9px; border-radius: 999px; font-size: 12px; font-weight: 600; background: var(--panel-2); border: 1px solid var(--border); white-space: nowrap; }
.dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; flex-shrink: 0; }
.dot.on { background: var(--green); }
.dot.off { background: var(--red); }
.dot.warn { background: var(--amber); }

/* 4-View Navigation Tabs */
nav.tabs { background: var(--panel); border-bottom: 1px solid var(--border); padding: 0 16px; display: flex; gap: 4px; }
nav.tabs button[role="tab"] { background: transparent; border: none; border-bottom: 2px solid transparent; color: var(--muted); padding: 11px 14px; font-size: 13px; font-weight: 600; cursor: pointer; white-space: nowrap; display: inline-flex; align-items: center; justify-content: center; gap: 6px; }
nav.tabs button[role="tab"]:hover { color: var(--text); }
nav.tabs button[role="tab"][aria-selected="true"] { color: var(--accent); border-bottom-color: var(--accent); }
.badge-count { background: #d97706; color: #ffffff; border-radius: 999px; padding: 1px 7px; font-size: 11px; font-weight: 700; line-height: 1.4; }

/* Responsive Layout & Cards */
main.container { max-width: 1320px; margin: 0 auto; padding: 16px; display: grid; gap: 16px; }
.grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr)); gap: 16px; }
.grid-3 { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr)); gap: 14px; }
.card { background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 16px; min-width: 0; }
.card.subcard { background: var(--panel-2); }
.card h2 { margin: 0 0 12px; font-size: 15px; display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.card h3 { margin: 0 0 8px; font-size: 14px; }
details.card > summary { cursor: pointer; font-weight: 700; font-size: 15px; list-style: revert; }
details.subdetails > summary { cursor: pointer; font-weight: 600; font-size: 12px; color: var(--muted); padding: 4px 0; }

/* Banners & Onboarding */
.notice-warn { background: var(--warn-box-bg); border: 1px solid var(--warn-box-border); color: var(--warn-box-fg); border-radius: 9px; padding: 10px 12px; font-size: 12.5px; }
.step-num { display: inline-grid; place-items: center; width: 22px; height: 22px; border-radius: 50%; background: var(--accent-strong); color: #ffffff; font-size: 12px; font-weight: 700; flex-shrink: 0; }

/* Controls & Buttons (never full-bleed inside grid!) */
input, select, textarea { width: 100%; max-width: 100%; background: var(--panel-2); color: var(--text); border: 1px solid var(--border); border-radius: 8px; padding: 7px 10px; font-family: inherit; font-size: 13px; }
.card.subcard input, .card.subcard select, .card.subcard textarea { background: var(--panel); }
textarea { min-height: 76px; resize: vertical; font-family: var(--mono); }
label.field { display: grid; gap: 4px; font-size: 12px; font-weight: 600; color: var(--muted); min-width: 0; }
.row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.row.between { justify-content: space-between; }
.stack { display: grid; gap: 10px; min-width: 0; }

button.btn, a.btn { background: var(--panel-2); color: var(--text); border: 1px solid var(--border); border-radius: 8px; padding: 7px 13px; font-size: 13px; font-weight: 600; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 6px; width: auto; justify-self: start; text-decoration: none; line-height: 1.3; }
button.btn:hover, a.btn:hover { border-color: var(--accent); }
button.btn:disabled { opacity: 0.48; cursor: not-allowed; pointer-events: none; }
button.btn.primary, a.btn.primary { background: var(--accent-strong); border-color: var(--accent-strong); color: #ffffff; }
button.btn.primary:hover, a.btn.primary:hover { filter: brightness(1.08); }
button.btn.danger { background: #b91c1c; border-color: #991b1b; color: #ffffff; }
button.btn.warn { background: #b45309; border-color: #92400e; color: #ffffff; }
button.btn.sm, a.btn.sm { padding: 4px 9px; font-size: 12px; border-radius: 7px; }
button.chip { background: var(--panel); color: var(--accent); border: 1px dashed var(--border); border-radius: 999px; padding: 2px 8px; font-family: var(--mono); font-size: 11px; cursor: pointer; }
button.chip:hover { border-color: var(--accent); }

/* Accessible WCAG AA Tags & Statuses (Dark + Light) */
.tag { display: inline-flex; align-items: center; gap: 4px; padding: 2px 7px; border-radius: 6px; font-size: 11px; font-weight: 600; background: var(--panel-2); border: 1px solid var(--border); color: var(--text); white-space: nowrap; }
.tag.exec { color: #7dd3fc; background: rgba(14, 165, 233, 0.16); border-color: #0284c7; }
.tag.pty { color: #ddd6fe; background: rgba(139, 92, 246, 0.18); border-color: #7c3aed; }
.tag.http { color: #86efac; background: rgba(34, 197, 94, 0.16); border-color: #16a34a; }
.tag.mcp-proxy { color: #fde68a; background: rgba(245, 158, 11, 0.16); border-color: #d97706; }
.tag.local { color: #86efac; background: rgba(34, 197, 94, 0.14); border-color: #15803d; }
.tag.cloud { color: #cbd5e1; background: rgba(148, 163, 184, 0.14); border-color: #475569; }
.st-complete, .st-ok { color: #4ade80; }
.st-running, .st-queued, .st-routed, .st-submitted { color: #38bdf8; }
.st-pending_approval, .st-partial { color: #fbbf24; }
.st-failed, .st-timeout, .st-cancelled, .st-denied, .st-error, .st-exception { color: #f87171; }

@media (prefers-color-scheme: light) {
  :root:not([data-theme="dark"]) .tag.exec { color: #0369a1; background: #e0f2fe; border-color: #7dd3fc; }
  :root:not([data-theme="dark"]) .tag.pty { color: #6d28d9; background: #ede9fe; border-color: #c4b5fd; }
  :root:not([data-theme="dark"]) .tag.http { color: #15803d; background: #dcfce7; border-color: #86efac; }
  :root:not([data-theme="dark"]) .tag.mcp-proxy { color: #92400e; background: #fef3c7; border-color: #fcd34d; }
  :root:not([data-theme="dark"]) .tag.local { color: #15803d; background: #dcfce7; border-color: #86efac; }
  :root:not([data-theme="dark"]) .tag.cloud { color: #334155; background: #f1f5f9; border-color: #cbd5e1; }
  :root:not([data-theme="dark"]) .st-complete, :root:not([data-theme="dark"]) .st-ok { color: #15803d; }
  :root:not([data-theme="dark"]) .st-running, :root:not([data-theme="dark"]) .st-queued, :root:not([data-theme="dark"]) .st-routed, :root:not([data-theme="dark"]) .st-submitted { color: #0369a1; }
  :root:not([data-theme="dark"]) .st-pending_approval, :root:not([data-theme="dark"]) .st-partial { color: #b45309; }
  :root:not([data-theme="dark"]) .st-failed, :root:not([data-theme="dark"]) .st-timeout, :root:not([data-theme="dark"]) .st-cancelled, :root:not([data-theme="dark"]) .st-denied, :root:not([data-theme="dark"]) .st-error, :root:not([data-theme="dark"]) .st-exception { color: #b91c1c; }
}
:root[data-theme="light"] .tag.exec { color: #0369a1; background: #e0f2fe; border-color: #7dd3fc; }
:root[data-theme="light"] .tag.pty { color: #6d28d9; background: #ede9fe; border-color: #c4b5fd; }
:root[data-theme="light"] .tag.http { color: #15803d; background: #dcfce7; border-color: #86efac; }
:root[data-theme="light"] .tag.mcp-proxy { color: #92400e; background: #fef3c7; border-color: #fcd34d; }
:root[data-theme="light"] .tag.local { color: #15803d; background: #dcfce7; border-color: #86efac; }
:root[data-theme="light"] .tag.cloud { color: #334155; background: #f1f5f9; border-color: #cbd5e1; }
:root[data-theme="light"] .st-complete, :root[data-theme="light"] .st-ok { color: #15803d; }
:root[data-theme="light"] .st-running, :root[data-theme="light"] .st-queued, :root[data-theme="light"] .st-routed, :root[data-theme="light"] .st-submitted { color: #0369a1; }
:root[data-theme="light"] .st-pending_approval, :root[data-theme="light"] .st-partial { color: #b45309; }
:root[data-theme="light"] .st-failed, :root[data-theme="light"] .st-timeout, :root[data-theme="light"] .st-cancelled, :root[data-theme="light"] .st-denied, :root[data-theme="light"] .st-error, :root[data-theme="light"] .st-exception { color: #b91c1c; }

.slot-bar { height: 6px; border-radius: 999px; background: var(--panel-3); overflow: hidden; margin: 6px 0 10px; }
.slot-fill { height: 100%; background: var(--accent); transition: width 0.2s ease; }

/* Tables */
.table-wrap { width: 100%; overflow-x: auto; -webkit-overflow-scrolling: touch; }
table { width: 100%; border-collapse: collapse; font-size: 13px; }
th, td { text-align: left; padding: 8px 9px; border-bottom: 1px solid var(--border); vertical-align: middle; }
th { font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); white-space: nowrap; }
tr.clickable { cursor: pointer; }
tr.clickable:hover, tr.selected { background: rgba(3, 105, 161, 0.12); }
.cell-truncate { max-width: 175px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
th.col-actions, td.col-actions { width: 1%; white-space: nowrap; text-align: right; }

/* Theme-Aware Terminal, SGR ANSI Palette & Diff Viewer */
.terminal { background: var(--term-bg); color: var(--term-text); font-family: var(--mono); font-size: 12px; line-height: 1.5; border-radius: 8px; padding: 12px; max-height: 380px; overflow: auto; white-space: pre-wrap; word-break: break-word; border: 1px solid var(--term-border); margin: 0; }
.diff-add { display: block; background: var(--diff-add-bg); color: var(--diff-add-fg); padding: 0 4px; border-radius: 2px; }
.diff-del { display: block; background: var(--diff-del-bg); color: var(--diff-del-fg); padding: 0 4px; border-radius: 2px; }
.diff-hunk { display: block; color: var(--diff-hunk-fg); font-weight: 700; }

.ansi-bold { font-weight: 700; }
.ansi-dim { opacity: 0.75; }
.ansi-italic { font-style: italic; }
.ansi-underline { text-decoration: underline; }
.ansi-fg-0 { color: #94a3b8; }
.ansi-fg-1, .ansi-fg-9 { color: #f87171; }
.ansi-fg-2, .ansi-fg-10 { color: #4ade80; }
.ansi-fg-3, .ansi-fg-11 { color: #fbbf24; }
.ansi-fg-4, .ansi-fg-12 { color: #60a5fa; }
.ansi-fg-5, .ansi-fg-13 { color: #c084fc; }
.ansi-fg-6, .ansi-fg-14 { color: #38bdf8; }
.ansi-fg-7, .ansi-fg-15 { color: #f8fafc; }
@media (prefers-color-scheme: light) {
  :root:not([data-theme="dark"]) .ansi-fg-0 { color: #475569; }
  :root:not([data-theme="dark"]) .ansi-fg-1, :root:not([data-theme="dark"]) .ansi-fg-9 { color: #b91c1c; }
  :root:not([data-theme="dark"]) .ansi-fg-2, :root:not([data-theme="dark"]) .ansi-fg-10 { color: #15803d; }
  :root:not([data-theme="dark"]) .ansi-fg-3, :root:not([data-theme="dark"]) .ansi-fg-11 { color: #b45309; }
  :root:not([data-theme="dark"]) .ansi-fg-4, :root:not([data-theme="dark"]) .ansi-fg-12 { color: #1d4ed8; }
  :root:not([data-theme="dark"]) .ansi-fg-5, :root:not([data-theme="dark"]) .ansi-fg-13 { color: #6d28d9; }
  :root:not([data-theme="dark"]) .ansi-fg-6, :root:not([data-theme="dark"]) .ansi-fg-14 { color: #0369a1; }
  :root:not([data-theme="dark"]) .ansi-fg-7, :root:not([data-theme="dark"]) .ansi-fg-15 { color: #0f172a; }
}
:root[data-theme="light"] .ansi-fg-0 { color: #475569; }
:root[data-theme="light"] .ansi-fg-1, :root[data-theme="light"] .ansi-fg-9 { color: #b91c1c; }
:root[data-theme="light"] .ansi-fg-2, :root[data-theme="light"] .ansi-fg-10 { color: #15803d; }
:root[data-theme="light"] .ansi-fg-3, :root[data-theme="light"] .ansi-fg-11 { color: #b45309; }
:root[data-theme="light"] .ansi-fg-4, :root[data-theme="light"] .ansi-fg-12 { color: #1d4ed8; }
:root[data-theme="light"] .ansi-fg-5, :root[data-theme="light"] .ansi-fg-13 { color: #6d28d9; }
:root[data-theme="light"] .ansi-fg-6, :root[data-theme="light"] .ansi-fg-14 { color: #0369a1; }
:root[data-theme="light"] .ansi-fg-7, :root[data-theme="light"] .ansi-fg-15 { color: #0f172a; }

.qr-box { width: 176px; height: 176px; padding: 8px; background: #ffffff; border: 1px solid var(--border); border-radius: 10px; display: inline-block; flex-shrink: 0; }
.qr-box svg { width: 100%; height: 100%; display: block; }

.toast { position: fixed; right: 16px; bottom: 16px; z-index: 50; background: var(--panel); border: 1px solid var(--accent); color: var(--text); padding: 10px 14px; border-radius: 10px; box-shadow: 0 8px 24px rgba(0,0,0,0.3); max-width: min(380px, calc(100vw - 32px)); }
.modal-backdrop { position: fixed; inset: 0; background: rgba(2, 6, 23, 0.72); display: grid; place-items: center; z-index: 40; padding: 16px; }
.modal { background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 20px; width: 100%; max-width: 480px; }

/* Mobile 390x844 Polish */
@media (max-width: 640px) {
  header.topbar { padding: 8px 12px; gap: 6px; }
  .brand span.brand-title { font-size: 14px; }
  .top-metrics { gap: 5px; }
  .top-metrics .pill { padding: 2px 7px; font-size: 11px; }
  .top-metrics button.btn.sm { padding: 3px 7px; font-size: 11px; }
  nav.tabs { padding: 0 8px; display: grid; grid-template-columns: 1fr 1fr; gap: 2px; }
  nav.tabs button[role="tab"] { padding: 9px 6px; font-size: 12px; }
  main.container { padding: 12px; gap: 12px; }
  .card { padding: 13px; }
  .cell-truncate { max-width: 115px; }
}
`;

export const CONSOLE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="theme-color" content="#0f172a">
  <title>AnyAgent Operator Console</title>
  <link rel="icon" type="image/svg+xml" href="/icon.svg">
  <link rel="manifest" href="/manifest.webmanifest">
  <link rel="stylesheet" href="/styles.css">
</head>
<body>
  <section id="loginView" class="auth-wrap hidden" aria-label="Sign in">
    <div class="auth-card stack">
      <div class="row between">
        <h1><img src="/icon.svg" width="28" height="28" alt=""> AnyAgent Console</h1>
        <button type="button" id="loginThemeBtn" class="btn sm" aria-label="Switch color theme">Theme: System</button>
      </div>
      <p class="muted" style="margin:0">Self-hosted multi-machine agent cockpit. Sign in via CLI magic link, passkey, SSO, or Hub admin token.</p>

      <div id="ssoLoginBox" class="row hidden">
        <a id="oidcLoginBtn" href="/auth/oidc/login" class="btn primary">Sign in with SSO (OIDC)</a>
      </div>

      <form id="loginForm" class="stack">
        <label class="field">Hub Admin Token (MCP_TOKEN)
          <input id="adminTokenInput" type="password" autocomplete="current-password" placeholder="Paste MCP_TOKEN..." required>
        </label>
        <div class="row">
          <button type="submit" class="btn primary">Sign In</button>
          <button type="button" id="passkeyLoginBtn" class="btn hidden">Sign in with Passkey</button>
        </div>
      </form>

      <div id="noAdminTokenBox" class="notice-warn stack hidden">
        <strong>Password login disabled (no MCP_TOKEN configured)</strong>
        <span>Sign in immediately from your Hub terminal with a single-use magic link:</span>
        <pre>anyagent ctl console-link</pre>
        <span class="help-text">Or restart <code>anyagent hub</code> with <code>MCP_TOKEN</code> set to enable admin token login.</span>
        <div class="row">
          <button type="button" id="passkeyLoginFallbackBtn" class="btn sm hidden">Sign in with Passkey</button>
        </div>
      </div>

      <div id="loginError" class="st-error" role="alert"></div>

      <div id="cliLinkHintBox" class="stack" style="margin-top:4px">
        <span class="muted" style="font-size:12px">One-time CLI magic link (works on localhost, LAN, Tailscale &amp; Firefox):</span>
        <pre>anyagent ctl console-link</pre>
      </div>
    </div>
  </section>

  <div id="appView" class="hidden">
    <header class="topbar">
      <div class="brand">
        <img src="/icon.svg" alt="">
        <span class="brand-title">AnyAgent</span>
        <span id="hubVersion" class="tag mono">v1.1.0</span>
      </div>
      <div class="top-metrics">
        <span class="pill" title="Real-time EventBus SSE stream"><span id="sseDot" class="dot warn"></span><span id="sseLabel">Connecting</span></span>
        <span class="pill" id="fleetSummaryPill">0/0 workers</span>
        <button type="button" id="themeToggleBtn" class="btn sm" aria-label="Switch color theme">Theme: System</button>
        <button type="button" id="pauseBtn" class="btn sm warn">Pause</button>
        <button type="button" id="panicBtn" class="btn sm danger">Panic Stop</button>
        <button type="button" id="logoutBtn" class="btn sm">Sign Out</button>
      </div>
    </header>

    <nav class="tabs" role="tablist" aria-label="Operator Console Views">
      <button id="tabbtn-fleet" role="tab" type="button" data-tab="fleet" aria-selected="true" aria-controls="tab-fleet" tabindex="0">1 · Fleet &amp; Clients <span id="fleetBadge" class="badge-count hidden">0</span></button>
      <button id="tabbtn-runs" role="tab" type="button" data-tab="runs" aria-selected="false" aria-controls="tab-runs" tabindex="-1">2 · Runs &amp; Terminal</button>
      <button id="tabbtn-arena" role="tab" type="button" data-tab="arena" aria-selected="false" aria-controls="tab-arena" tabindex="-1">3 · Council &amp; Pipelines</button>
      <button id="tabbtn-security" role="tab" type="button" data-tab="security" aria-selected="false" aria-controls="tab-security" tabindex="-1">4 · Security &amp; Audit <span id="govBadge" class="badge-count hidden">0</span></button>
    </nav>

    <main class="container">
      <!-- VIEW 1: FLEET & CLIENTS -->
      <section id="tab-fleet" class="stack" role="tabpanel" aria-labelledby="tabbtn-fleet">
        <div id="pendingPairingsBanner" class="card notice-warn stack hidden"></div>

        <div id="onboardingCard" class="card stack hidden">
          <h2>
            <span>Welcome to AnyAgent · 3-Step Day-1 Setup</span>
            <span class="tag">0 workers paired</span>
          </h2>
          <div class="grid-3">
            <div class="card subcard stack">
              <div class="row"><span class="step-num">1</span><strong>Pair a Machine</strong></div>
              <p class="muted" style="margin:0;font-size:12.5px">Connect this laptop, a Linux server, or a GPU rig over Ed25519-pinned WebSocket.</p>
              <button type="button" id="onboardPairBtn" class="btn sm primary">+ Pair First Worker</button>
            </div>
            <div class="card subcard stack">
              <div class="row"><span class="step-num">2</span><strong>Mint a Scoped Token</strong></div>
              <p class="muted" style="margin:0;font-size:12.5px">Issue a node-bound bearer token limited to specific agents or read-only inspection.</p>
              <button type="button" id="onboardTokenBtn" class="btn sm">Mint Client Token ↓</button>
            </div>
            <div class="card subcard stack">
              <div class="row"><span class="step-num">3</span><strong>Connect Your AI Client</strong></div>
              <p class="muted" style="margin:0;font-size:12.5px">Paste the 1-click MCP config into Claude Code, Cursor, Codex, or ChatGPT.</p>
              <button type="button" id="onboardWizardBtn" class="btn sm">Open Config Wizard ↓</button>
            </div>
          </div>
        </div>

        <div class="card stack">
          <h2>
            <span>Fleet Topology</span>
            <button type="button" id="genJoinBtn" class="btn primary sm">+ Pair New Worker (QR &amp; URI)</button>
          </h2>
          <div id="joinOfferPanel" class="card subcard stack hidden">
            <div id="joinLoopbackWarn" class="notice-warn hidden"></div>
            <div class="row" style="align-items:flex-start;gap:16px">
              <div id="joinQrBox" class="qr-box" aria-label="Worker Join QR Code"></div>
              <div class="stack" style="flex:1;min-width:240px">
                <h3>Single-Use Ed25519-Pinned Join Offer</h3>
                <div class="grid-2">
                  <label class="field">Hub WebSocket URL (set LAN/Tailscale IP for remote hosts)
                    <div class="row">
                      <input id="joinHubUrlInput" class="mono" placeholder="ws://100.x.y.z:8080" style="flex:1">
                      <button type="button" id="regenJoinBtn" class="btn sm">Update URL</button>
                    </div>
                  </label>
                  <label class="field">Optional Agent Recipe Preset
                    <select id="joinRecipeSelect">
                      <option value="">Base command only (no --recipe flag)</option>
                      <option value="claude">--recipe claude</option>
                      <option value="codex">--recipe codex</option>
                      <option value="ollama">--recipe ollama</option>
                      <option value="claude,codex,ollama">--recipe claude,codex,ollama</option>
                    </select>
                  </label>
                </div>
                <label class="field">Worker Join Command <span class="help-text">(run on the machine you want to pair; add <code>--recipe &lt;name&gt;</code> to auto-declare local CLIs)</span>
                  <input id="joinCmdInput" readonly class="mono">
                </label>
                <label class="field">Raw Join URI
                  <input id="joinUriInput" readonly class="mono">
                </label>
                <div class="row">
                  <button type="button" id="copyJoinCmdBtn" class="btn sm primary">Copy Command</button>
                  <button type="button" id="copyJoinUriBtn" class="btn sm">Copy URI</button>
                  <span id="joinMeta" class="muted mono"></span>
                </div>
              </div>
            </div>
          </div>
          <div id="workersGrid" class="grid-3"></div>
        </div>

        <div class="grid-2">
          <div class="card stack" id="scopedTokensCard">
            <h2>Scoped Client Tokens</h2>
            <form id="tokenForm" class="stack">
              <div class="grid-2">
                <label class="field">Token Label
                  <input id="tokLabel" placeholder="e.g. cursor-laptop" required>
                </label>
                <label class="field">Allowed Agents (comma-separated, or *)
                  <input id="tokAgents" value="*" placeholder="* or claude@mac,ollama@gpu">
                </label>
              </div>
              <div class="row">
                <label class="row" style="font-size:13px"><input id="tokReadonly" type="checkbox" style="width:auto"> Read-only</label>
                <label class="row" style="font-size:13px"><input id="tokAllowCtx" type="checkbox" style="width:auto"> Allow operator context.md &amp; Memory Vault</label>
              </div>
              <button type="submit" class="btn primary sm">Create Scoped Token</button>
            </form>
            <div id="mintedTokenBox" class="card subcard stack hidden">
              <div class="muted" style="font-size:12px">Plaintext token shown <strong>once</strong> — copy now (automatically loaded into Wizard):</div>
              <div class="row">
                <input id="mintedTokenVal" readonly class="mono" style="flex:1">
                <button type="button" id="copyMintedBtn" class="btn sm primary">Copy Token</button>
              </div>
            </div>
            <div class="table-wrap">
              <table>
                <thead><tr><th>Label</th><th>Scope</th><th>Node Bindings</th><th>Flags</th><th>Created</th><th>Last Used</th><th class="col-actions">Actions</th></tr></thead>
                <tbody id="tokensBody"></tbody>
              </table>
            </div>
          </div>

          <div class="card stack" id="clientWizardCard">
            <h2>1-Click Client Config Wizard</h2>
            <div class="grid-2">
              <label class="field">AI Client
                <select id="wizardClient">
                  <option value="claude">Claude Code (~/.claude.json)</option>
                  <option value="cursor">Cursor (~/.cursor/mcp.json)</option>
                  <option value="codex">OpenAI Codex CLI</option>
                  <option value="claude_desktop">Claude Desktop (MCP Connector)</option>
                  <option value="chatgpt">ChatGPT (Remote MCP + /openapi.json)</option>
                  <option value="goose">Goose MCP</option>
                  <option value="a2a">A2A v1.0+ / OAuth 2.1 Discovery</option>
                </select>
              </label>
              <label class="field">MCP Tool Exposure Mode
                <select id="wizardMode">
                  <option value="smart">smart (default, &lt;1,500 tokens)</option>
                  <option value="compact">compact (O(1) static tools)</option>
                  <option value="explicit">explicit (per-agent tools)</option>
                </select>
              </label>
            </div>
            <label class="field">Bearer Token for Snippet <span class="help-text">(auto-filled when you mint a scoped token, or paste here)</span>
              <input id="wizardTokenInput" class="mono" placeholder="Mint a scoped token on the left or paste token...">
            </label>
            <pre id="wizardSnippet" class="terminal"></pre>
            <div class="row">
              <button type="button" id="copyWizardBtn" class="btn sm primary">Copy Config Snippet</button>
              <span id="wizardHint" class="help-text"></span>
            </div>
          </div>
        </div>
      </section>

      <!-- VIEW 2: RUNS & TERMINAL -->
      <section id="tab-runs" class="stack hidden" role="tabpanel" aria-labelledby="tabbtn-runs">
        <div class="card stack">
          <h2>
            <span>Task Launcher</span>
            <span class="help-text">Shortcut: press <code>/</code> to focus prompt</span>
          </h2>
          <form id="launchForm" class="stack">
            <div class="grid-3">
              <label class="field">Target Agent
                <select id="launchAgent"><option value="route">Auto-Route (3-stage hybrid load-aware)</option></select>
              </label>
              <label class="field">Session ID (optional multi-turn)
                <input id="launchSession" placeholder="e.g. sprint-42">
              </label>
              <label class="field">Scoped Working Directory (optional)
                <input id="launchCwd" placeholder="validated against worker allowedCwds">
              </label>
            </div>
            <label class="field">Task Prompt
              <textarea id="launchIntent" placeholder="Describe what you want the agent to run..." required></textarea>
            </label>
            <div class="row">
              <button type="submit" id="launchSubmitBtn" class="btn primary">Launch Task</button>
              <span id="launchEmptyHint" class="muted hidden">Pair a worker in <button type="button" class="chip" data-switch-tab="fleet">1 · Fleet &amp; Clients</button> to launch tasks.</span>
              <span id="launchFeedback" class="muted"></span>
            </div>
          </form>
        </div>

        <div class="grid-2">
          <div class="card stack">
            <h2>Live &amp; Recent Runs</h2>
            <div class="table-wrap">
              <table class="runs-table">
                <thead><tr><th>Task</th><th>Agent</th><th>Status</th><th class="col-actions">Actions</th></tr></thead>
                <tbody id="tasksTableBody"></tbody>
              </table>
            </div>
          </div>

          <div class="card stack">
            <h2 id="inspectorTitle">Live Task Inspector</h2>
            <div id="inspectorMeta" class="muted mono">Select any task to stream ANSI color output, send PTY stdin, or apply unified Git patches.</div>
            <div id="diffActionBar" class="card subcard row between hidden" style="padding:8px 10px">
              <button type="button" id="copyPatchBtn" class="btn sm primary">Copy Unified Patch (.patch)</button>
              <button type="button" id="copyApplyCmdBtn" class="chip" title="Copy CLI apply command"><span id="applyCmdText">anyagent ctl apply</span></button>
            </div>
            <div id="inspectorLog" class="terminal"></div>
            <form id="ptyInputForm" class="row hidden">
              <input id="ptyInputField" aria-label="PTY standard input" placeholder="Send stdin line to interactive PTY session..." style="flex:1">
              <button type="submit" class="btn sm primary">Send</button>
              <button type="button" id="ptyCtrlCBtn" class="btn sm danger">Ctrl+C</button>
            </form>
          </div>
        </div>
      </section>

      <!-- VIEW 3: COUNCIL & PIPELINES (+ MEMORY & AUTOMATIONS) -->
      <section id="tab-arena" class="stack hidden" role="tabpanel" aria-labelledby="tabbtn-arena">
        <div id="arenaEmptyHint" class="notice-warn hidden">
          No online agents available yet. Pair an online worker in <button type="button" class="chip" data-switch-tab="fleet">1 · Fleet &amp; Clients</button> to run Councils, Failover Chains, or Pipelines.
        </div>

        <div class="card stack">
          <h2>
            <span>Multi-Model Council &amp; Failover Chain</span>
            <span class="help-text">Fan out across Claude, Codex, Gemini &amp; local Ollama in parallel</span>
          </h2>
          <form id="councilForm" class="stack">
            <div id="councilAgentChecks" class="row"></div>
            <div class="grid-3">
              <label class="field">Consensus Judge (optional synthesizer)
                <select id="councilJudge"><option value="">None (side-by-side compare only)</option></select>
              </label>
              <label class="field">Inject Shared Memory Project (optional)
                <input id="councilProject" placeholder="e.g. default or my-app">
              </label>
              <label class="field">Privacy Shield Override
                <select id="councilPrivacy">
                  <option value="">Use Hub Default</option>
                  <option value="pseudonymize">pseudonymize + local rehydrate</option>
                  <option value="redact">redact secrets for cloud</option>
                  <option value="local_only">local_only (Ollama/vLLM only)</option>
                  <option value="block">block secrets fail-closed</option>
                  <option value="off">off</option>
                </select>
              </label>
            </div>
            <div class="grid-2" style="align-items:end">
              <label class="row" style="font-size:13px;padding-bottom:6px">
                <input id="councilWorktree" type="checkbox" style="width:auto">
                <span>Isolated Git Worktrees + Unified Diff</span>
              </label>
              <label class="field" id="councilCwdLabel">Repository Path (cwd) <span id="councilCwdReqHint" class="help-text">(required when Git Worktrees enabled)</span>
                <input id="councilCwd" class="mono" placeholder="/abs/path/to/git-repository">
              </label>
            </div>
            <label class="field">Council Prompt
              <textarea id="councilPrompt" placeholder="Ask an architecture, debugging, or code-change question across selected models..." required></textarea>
            </label>
            <div class="row">
              <button type="submit" id="councilRunBtn" class="btn primary">Run Multi-Model Council</button>
              <button type="button" id="fallbackRunBtn" class="btn">Run as Failover Chain</button>
              <span id="councilStatus" class="muted"></span>
            </div>
          </form>
          <div id="councilOutput" class="stack"></div>
        </div>

        <div class="card stack">
          <h2>
            <span>Cross-Model Pipeline Builder</span>
            <div class="row">
              <button type="button" id="addPipeStepBtn" class="btn sm">+ Add Step</button>
              <button type="button" id="pipePresetBtn" class="btn sm">Load 2-Step Review Preset</button>
            </div>
          </h2>
          <div id="pipePresetNotice" class="notice-warn hidden"></div>
          <form id="pipelineForm" class="stack">
            <label class="field"><span>Initial Input (referenced as <code>{{input}}</code>)</span>
              <textarea id="pipeInput" placeholder="Paste code, stacktrace, diff, or task specification..." required></textarea>
            </label>
            <div id="pipeStepsVisual" class="stack"></div>
            <details id="pipeAdvancedDetails" class="subdetails">
              <summary>Advanced: Edit Raw JSON</summary>
              <div class="stack" style="margin-top:6px">
                <textarea id="pipeSteps" class="mono" aria-label="Pipeline steps raw JSON">[{"name":"Step 1 · Draft","agent":"route","prompt":"Analyze and propose a solution for:\\n{{input}}"},{"name":"Step 2 · Peer Critique","agent":"route","prompt":"Critique and refine this solution:\\n{{prev}}"}]</textarea>
                <div id="pipeJsonError" class="st-error mono hidden"></div>
              </div>
            </details>
            <div class="row">
              <button type="submit" id="pipeRunBtn" class="btn primary">Run Pipeline</button>
              <span id="pipeStatus" class="muted"></span>
            </div>
          </form>
          <div id="pipeOutput" class="stack"></div>
        </div>

        <div class="card stack">
          <h2>
            <span>Recent Councils &amp; Pipelines</span>
            <span class="help-text">Persisted in SQLite across reloads</span>
          </h2>
          <div id="orchestrationsList" class="stack"></div>
        </div>

        <details class="card stack" id="vaultAndCronDetails" open>
          <summary>Shared Memory Vault &amp; Scheduled Automations</summary>
          <div class="grid-2" style="margin-top:12px">
            <div class="card subcard stack">
              <h3>Vendor-Neutral Shared Memory Vault</h3>
              <p class="muted" style="margin:0;font-size:12px">Local SQLite memory shared across Claude, Cursor, Codex, ChatGPT &amp; Ollama via <code>anyagent_memory</code>.</p>
              <form id="memoryForm" class="stack">
                <input id="memEditId" type="hidden" value="">
                <div id="memEditBanner" class="notice-warn row between hidden">
                  <span id="memEditLabel">Editing memory</span>
                  <button type="button" id="cancelMemEditBtn" class="btn sm">Cancel Edit</button>
                </div>
                <div class="grid-2">
                  <label class="field">Project <input id="memProject" value="default" required></label>
                  <label class="field">Key <input id="memKey" placeholder="e.g. architecture-stack" required></label>
                </div>
                <label class="field">Tags (comma-separated) <input id="memTags" placeholder="backend, postgres, conventions"></label>
                <label class="field">Memory Value <textarea id="memValue" placeholder="Key decision or convention every model should share..." required></textarea></label>
                <button type="submit" id="memSubmitBtn" class="btn primary sm">Save to Shared Vault</button>
              </form>
              <form id="memSearchForm" class="row">
                <input id="memSearch" placeholder="Search memories (press Enter)..." style="flex:1">
                <button type="submit" id="memSearchBtn" class="btn sm">Search</button>
                <button type="button" id="memClearBtn" class="btn sm">Reset</button>
              </form>
              <div id="memoriesList" class="stack"></div>
            </div>

            <div class="card subcard stack">
              <h3>Scheduled Agent Automations (Local Cron)</h3>
              <p class="muted" style="margin:0;font-size:12px">Recurring local tasks, councils, pipelines, or failovers.</p>
              <form id="schedForm" class="stack">
                <div class="grid-2">
                  <label class="field">Job Name <input id="schedName" placeholder="Morning Repo Health" required></label>
                  <label class="field">Cron (5-field)
                    <input id="schedCron" value="0 9 * * 1-5" class="mono" required>
                    <span id="schedCronPreview" class="help-text">Weekdays at 09:00</span>
                  </label>
                </div>
                <div class="grid-2">
                  <label class="field">Execution Kind
                    <select id="schedKind">
                      <option value="task">Single Agent Task</option>
                      <option value="council">Multi-Model Council</option>
                      <option value="pipeline">Cross-Model Pipeline</option>
                      <option value="fallback">Failover Chain</option>
                    </select>
                  </label>
                  <label class="field">Agent Override / Fallback
                    <input id="schedAgent" value="route" placeholder="route or claude@mac,ollama@gpu">
                  </label>
                </div>
                <div class="stack" style="gap:4px">
                  <span class="help-text">Quick-select online agents:</span>
                  <div id="schedAgentChecks" class="row"></div>
                </div>
                <label class="field">Prompt / Pipeline Input
                  <textarea id="schedPrompt" placeholder="Summarize git status, failing tests, and open TODOs." required></textarea>
                </label>
                <button type="submit" class="btn primary sm">+ Add Scheduled Automation</button>
              </form>
              <div id="schedulesList" class="stack"></div>
            </div>
          </div>
        </details>
      </section>

      <!-- VIEW 4: SECURITY & AUDIT -->
      <section id="tab-security" class="stack hidden" role="tabpanel" aria-labelledby="tabbtn-security">
        <div class="card stack">
          <h2>Pending Task Approvals &amp; Global Shields</h2>
          <div class="grid-3">
            <label class="field">Injection Firewall
              <select id="injectionModeSelect" title="Auto-quarantine poisoned MCP tools &amp; block cross-agent prompt injection">
                <option value="quarantine">quarantine + block high</option>
                <option value="block">block all</option>
                <option value="warn">warn only</option>
                <option value="off">off</option>
              </select>
            </label>
            <label class="field">Privacy &amp; Secret Shield
              <select id="privacyModeSelect" title="Protect secrets before sending prompts to cloud models">
                <option value="pseudonymize">pseudonymize (reversible)</option>
                <option value="redact">redact (cloud)</option>
                <option value="local_only">local_only</option>
                <option value="block">block secrets</option>
                <option value="warn">warn only</option>
                <option value="off">off</option>
              </select>
            </label>
            <label class="field">Global Approval Mode
              <select id="approvalModeSelect">
                <option value="off">off (policy rules apply)</option>
                <option value="mcp">mcp (gate external MCP)</option>
                <option value="always">always (gate every run)</option>
              </select>
            </label>
          </div>
          <div id="approvalsList" class="stack"></div>
        </div>

        <div class="card stack" id="reviewsCard">
          <h2>Quarantined Agent Reviews (Line-Highlighted Definition Diffs)</h2>
          <div id="reviewsList" class="stack"></div>
        </div>

        <div class="card stack">
          <h2>
            <span>Declarative Approval Policies</span>
            <span class="help-text">Lower priority number evaluates first (0 = highest precedence)</span>
          </h2>
          <form id="policyForm" class="grid-3">
            <label class="field">Priority (0 = highest)
              <input id="polPriority" type="number" value="50">
            </label>
            <label class="field">Surface
              <input id="polSurface" value="mcp" placeholder="* | mcp | a2a | console">
            </label>
            <label class="field">Agent Pattern
              <input id="polAgent" value="*" placeholder="* or shell* or claude@gpu">
            </label>
            <label class="field">Principal Pattern
              <input id="polPrincipal" value="*" placeholder="* or token:cursor">
            </label>
            <label class="field">Action
              <select id="polAction">
                <option value="require_approval">require_approval</option>
                <option value="allow">allow</option>
                <option value="deny">deny</option>
              </select>
            </label>
            <label class="field">Description
              <input id="polDesc" placeholder="Require approval for prod shell">
            </label>
            <div class="row" style="grid-column:1/-1">
              <button type="submit" class="btn primary sm">+ Add Policy Rule</button>
            </div>
          </form>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Priority</th><th>Surface</th><th>Agent</th><th>Principal</th><th>Action</th><th>Description</th><th class="col-actions">Actions</th></tr></thead>
              <tbody id="policiesBody"></tbody>
            </table>
          </div>
        </div>

        <div class="card stack" id="cedarCard">
          <h2>
            <span>Opt-In AWS Cedar Policy-as-Code (<code>@cedar-policy/cedar-wasm</code>)</span>
            <span id="cedarStatusBadge" class="pill"><span class="dot off"></span>Inactive (0 rules)</span>
          </h2>
          <p class="muted" style="margin:0;font-size:12px">Author formal Cedar <code>permit</code> / <code>forbid</code> rules with forbid-overrides-permit semantics and <code>@require_approval("true")</code> annotations. Leave empty to disable Cedar evaluation.</p>
          <label class="field">Cedar Policy Set Source
            <textarea id="cedarEditor" class="mono" style="min-height:120px" placeholder="// Optional Cedar policy set, e.g.:&#10;@id(&quot;forbid-rm-rf&quot;)&#10;forbid (principal, action == Action::&quot;run&quot;, resource)&#10;when { context has intent &amp;&amp; context.intent like &quot;*rm -rf*&quot; };"></textarea>
          </label>
          <div class="row">
            <button type="button" id="saveCedarBtn" class="btn primary sm">Save &amp; Validate Cedar Policies</button>
            <button type="button" id="cedarExampleBtn" class="btn sm">Insert Example Rule</button>
            <button type="button" id="clearCedarBtn" class="btn sm">Clear Rules</button>
            <span id="cedarFeedback" class="mono muted"></span>
          </div>
        </div>

        <div class="card stack">
          <h2>
            <span>Ed25519 Verifiable Execution Receipt Chain</span>
            <button type="button" id="verifyReceiptsBtn" class="btn sm primary">Verify Chain Integrity</button>
          </h2>
          <div id="receiptChainStatus" class="mono muted">Checking cryptographic hash chain...</div>
        </div>

        <div class="card stack">
          <h2>Unified Searchable Audit Log</h2>
          <div class="row">
            <input id="auditSearch" aria-label="Search audit records" placeholder="Filter by principal, token, tool, agent, node, taskId..." style="flex:1;min-width:200px">
            <select id="auditOutcome" aria-label="Filter by outcome" style="width:auto">
              <option value="all">All outcomes</option>
              <option value="ok">ok</option>
              <option value="denied">denied</option>
              <option value="error">error</option>
            </select>
            <button type="button" id="auditRefreshBtn" class="btn sm">Refresh</button>
          </div>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Timestamp (UTC)</th><th>Principal / Token</th><th>Action / Tool</th><th>Target</th><th>Outcome</th><th>Latency</th></tr></thead>
              <tbody id="auditBody"></tbody>
            </table>
          </div>
        </div>

        <div class="grid-2">
          <div class="card stack">
            <h2>Operator Session &amp; WebAuthn Passkeys</h2>
            <div id="sessionInfo" class="mono muted"></div>
            <div class="row">
              <button type="button" id="registerPasskeyBtn" class="btn sm primary">+ Register WebAuthn Passkey</button>
            </div>
            <div id="passkeysList" class="muted mono"></div>
          </div>
          <div class="card stack">
            <h2>Configured Wakeup Channels</h2>
            <div id="wakeupChannels" class="stack"></div>
            <p class="help-text" style="margin:0">Configure via Hub env vars: <code>NTFY_URL</code>, <code>GOTIFY_URL</code>+<code>GOTIFY_TOKEN</code>, <code>DISCORD_WEBHOOK_URL</code>, <code>SLACK_WEBHOOK_URL</code>, or <code>BOT_TOKEN</code>.</p>
          </div>
        </div>
      </section>
    </main>
  </div>

  <div id="panicModal" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="panicTitle">
    <div class="modal stack">
      <h2 id="panicTitle" class="st-error">Emergency Panic Stop</h2>
      <p style="margin:0">This will immediately <strong>pause all task dispatching</strong> and send kill signals to <strong>every currently running task</strong> across all connected workers.</p>
      <div class="row between">
        <button type="button" id="cancelPanicBtn" class="btn">Cancel</button>
        <button type="button" id="confirmPanicBtn" class="btn danger">Confirm Panic Stop</button>
      </div>
    </div>
  </div>

  <div id="stepUpModal" class="modal-backdrop hidden" role="dialog" aria-modal="true" aria-labelledby="stepUpTitle">
    <div class="modal stack">
      <h2 id="stepUpTitle">Step-Up Confirmation Required</h2>
      <p class="muted" style="margin:0">This sensitive administrative mutation requires fresh WebAuthn passkey or admin token verification.</p>
      <div class="row">
        <button type="button" id="stepUpPasskeyBtn" class="btn primary">Verify with Passkey</button>
      </div>
      <form id="stepUpTokenForm" class="stack">
        <label class="field">Or confirm Hub Admin Token (MCP_TOKEN)
          <input id="stepUpTokenInput" type="password" autocomplete="current-password" placeholder="Paste MCP_TOKEN...">
        </label>
        <div class="row between">
          <button type="button" id="cancelStepUpBtn" class="btn">Cancel</button>
          <button type="submit" class="btn primary">Verify Token</button>
        </div>
      </form>
      <div id="stepUpError" class="st-error" role="alert"></div>
    </div>
  </div>

  <div id="toast" class="toast hidden" role="status" aria-live="polite"></div>
  <script src="/app.js" defer></script>
</body>
</html>`;

export const CONSOLE_JS = `(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const TAB_ORDER = ['fleet', 'runs', 'arena', 'security'];
  const WAKEUP_LABELS = {
    telegram: 'Telegram',
    discord: 'Discord',
    slack: 'Slack',
    ntfy: 'ntfy',
    gotify: 'Gotify',
  };

  let state = null;
  let authInfo = null;
  let activeTab = 'fleet';
  let selectedTaskId = null;
  let lastMintedToken = '';
  let currentJoinOffer = null;
  let currentPatchText = '';
  let cedarLoadedOnce = false;
  let sse = null;
  let overviewRefreshTimer = null;
  let auditDebounceTimer = null;
  let modalReturnFocus = null;
  let pendingStepUpResolver = null;
  const liveBuffers = new Map();

  let pipelineSteps = [
    { name: 'Step 1 · Draft & Analyze', agent: 'route', prompt: 'Analyze and propose a solution for:\\n{{input}}' },
    { name: 'Step 2 · Independent Peer Review', agent: 'route', prompt: 'Critique and refine this solution:\\n{{prev}}' },
  ];

  // --- Theme switcher (system -> dark -> light) ---
  const THEME_MODES = ['system', 'dark', 'light'];
  function getSavedTheme() {
    try {
      const v = localStorage.getItem('anyagent_theme');
      return THEME_MODES.includes(v) ? v : 'system';
    } catch {
      return 'system';
    }
  }
  function applyTheme(mode) {
    const clean = THEME_MODES.includes(mode) ? mode : 'system';
    if (clean === 'system') {
      delete document.documentElement.dataset.theme;
    } else {
      document.documentElement.dataset.theme = clean;
    }
    try { localStorage.setItem('anyagent_theme', clean); } catch {}
    const label = 'Theme: ' + clean.charAt(0).toUpperCase() + clean.slice(1);
    if ($('themeToggleBtn')) $('themeToggleBtn').textContent = label;
    if ($('loginThemeBtn')) $('loginThemeBtn').textContent = label;
  }
  function cycleTheme() {
    const cur = getSavedTheme();
    const next = THEME_MODES[(THEME_MODES.indexOf(cur) + 1) % THEME_MODES.length];
    applyTheme(next);
  }
  applyTheme(getSavedTheme());

  function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function formatTs(raw) {
    if (!raw) return '—';
    const str = String(raw).trim();
    if (!str) return '—';
    return str.replace('T', ' ').replace(/\\.\\d+Z?$/, '').replace(/Z$/, '').slice(0, 19);
  }

  // --- WebAuthn ArrayBuffer <-> base64url helpers ---
  function b64urlToBytes(b64url) {
    const pad = '='.repeat((4 - (b64url.length % 4)) % 4);
    const b64 = (b64url + pad).replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function bytesToB64url(buf) {
    const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
  }

  let toastTimer = null;
  function toast(msg) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 3800);
  }

  // --- Accessible Modal Management & Focus Trap ---
  function getOpenModal() {
    if (!$('panicModal').classList.contains('hidden')) return $('panicModal');
    if (!$('stepUpModal').classList.contains('hidden')) return $('stepUpModal');
    return null;
  }
  function openModal(modalEl, initialFocusEl) {
    modalReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    modalEl.classList.remove('hidden');
    const target = initialFocusEl || modalEl.querySelector('button, input, select, textarea');
    if (target) setTimeout(() => target.focus(), 0);
  }
  function closeModal(modalEl) {
    modalEl.classList.add('hidden');
    if (modalReturnFocus && typeof modalReturnFocus.focus === 'function') {
      modalReturnFocus.focus();
      modalReturnFocus = null;
    }
  }

  function promptStepUp() {
    return new Promise((resolve) => {
      pendingStepUpResolver = resolve;
      $('stepUpError').textContent = '';
      $('stepUpTokenInput').value = '';
      const canPasskey = Boolean(window.PublicKeyCredential && (authInfo?.hasPasskeys || state?.passkeys?.length));
      $('stepUpPasskeyBtn').classList.toggle('hidden', !canPasskey);
      $('stepUpTokenForm').classList.toggle('hidden', authInfo?.hasAdminToken === false && canPasskey);
      openModal($('stepUpModal'), canPasskey ? $('stepUpPasskeyBtn') : $('stepUpTokenInput'));
    });
  }

  async function api(path, opts = {}) {
    const method = opts.method || 'GET';
    const headers = { ...(opts.headers || {}) };
    if (method !== 'GET' && method !== 'HEAD') {
      headers['X-AnyAgent-CSRF'] = '1';
      if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && path !== '/api/auth/me' && !path.startsWith('/auth/')) {
      showLogin();
      throw new Error(data.error || 'Session expired');
    }
    if (res.status === 403 && data && data.stepUpRequired && !opts._retriedStepUp) {
      const ok = await promptStepUp();
      if (ok) return api(path, { ...opts, _retriedStepUp: true });
      throw new Error('Step-up verification cancelled');
    }
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    return data;
  }

  function showLogin() {
    if (sse) { sse.close(); sse = null; }
    $('appView').classList.add('hidden');
    $('loginView').classList.remove('hidden');

    const hasAdmin = authInfo ? authInfo.hasAdminToken !== false : true;
    const hasOidc = Boolean(authInfo?.oidcEnabled);
    const canPasskey = Boolean(authInfo?.hasPasskeys && window.PublicKeyCredential);

    $('ssoLoginBox').classList.toggle('hidden', !hasOidc);
    $('oidcLoginBtn').classList.toggle('hidden', !hasOidc);
    $('loginForm').classList.toggle('hidden', !hasAdmin);
    $('noAdminTokenBox').classList.toggle('hidden', hasAdmin);
    $('cliLinkHintBox').classList.toggle('hidden', !hasAdmin);
    $('passkeyLoginBtn').classList.toggle('hidden', !canPasskey);
    $('passkeyLoginFallbackBtn').classList.toggle('hidden', !canPasskey);
  }

  function showApp() {
    $('loginView').classList.add('hidden');
    $('appView').classList.remove('hidden');
  }

  function switchTab(name, focusTabBtn = false) {
    if (!TAB_ORDER.includes(name)) return;
    activeTab = name;
    document.querySelectorAll('nav.tabs button[role="tab"]').forEach((b) => {
      const sel = b.dataset.tab === name;
      b.setAttribute('aria-selected', sel ? 'true' : 'false');
      b.setAttribute('tabindex', sel ? '0' : '-1');
      if (sel && focusTabBtn) b.focus();
    });
    document.querySelectorAll('main > section[role="tabpanel"]').forEach((sec) => {
      sec.classList.toggle('hidden', sec.id !== 'tab-' + name);
    });
    if (name === 'security') {
      void loadAudit();
      if (!cedarLoadedOnce) void loadCedar();
    }
    if (name === 'fleet') renderWizard();
  }

  // --- XSS-Safe SGR ANSI Color + CR Overwrite + Unified Diff Renderer ---
  const NON_SGR_RE = /\\x1B\\][^\\x07\\x1B]*(?:\\x07|\\x1B\\\\)|\\x1B[PX^_][^\\x1B]*\\x1B\\\\|\\x1B\\[(?![0-9;]*m|[0-2]?K)[0-?]*[ -/]*[@-~]|\\x1B[@-Z\\\\-_]|\\x1B[()][AB012]/g;
  const CTRL_BIDI_RE = /[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001A\\u001C-\\u001F\\u007F-\\u009F\\u200B-\\u200F\\u202A-\\u202E\\u2066-\\u2069\\uFEFF]/g;

  function foldTerminalText(prev, chunk) {
    const safe = String(chunk || '').replace(NON_SGR_RE, '').replace(CTRL_BIDI_RE, '');
    if (!safe) return prev;
    const combined = (String(prev || '') + safe).replace(/\\r\\n/g, '\\n');
    const lines = combined.split('\\n');
    const lastIdx = lines.length - 1;
    const out = lines.map((line, idx) => {
      if (!line.includes('\\r') && !line.includes('\\x1B[')) return line;
      const segs = line.split('\\r');
      let cur = segs[0];
      const k2First = cur.lastIndexOf('\\x1B[2K');
      if (k2First >= 0) cur = cur.slice(k2First + 4);
      cur = cur.replace(/\\x1B\\[0?K/g, '');
      let trailingCr = false;
      for (let i = 1; i < segs.length; i++) {
        const seg = segs[i];
        if (seg === '') {
          if (idx === lastIdx && i === segs.length - 1) trailingCr = true;
          continue;
        }
        const k2 = seg.lastIndexOf('\\x1B[2K');
        if (k2 >= 0) {
          cur = seg.slice(k2 + 4).replace(/\\x1B\\[0?K/g, '');
          continue;
        }
        if (/^\\x1B\\[0?K/.test(seg)) {
          cur = seg.replace(/^\\x1B\\[0?K/, '').replace(/\\x1B\\[0?K/g, '');
          continue;
        }
        cur = seg.replace(/\\x1B\\[0?K/g, '');
      }
      return trailingCr ? cur + '\\r' : cur;
    });
    const joined = out.join('\\n');
    return joined.length > 65536 ? joined.slice(joined.length - 65536) : joined;
  }

  function stripAllAnsi(text) {
    return String(text || '')
      .replace(NON_SGR_RE, '')
      .replace(CTRL_BIDI_RE, '')
      .replace(/\\x1B\\[[0-9;]*[a-zA-Z]/g, '')
      .replace(/\\r/g, '');
  }

  function renderAnsiLineToHtml(line) {
    const sgrRe = /\\x1B\\[([0-9;]*)m/g;
    let bold = false;
    let dim = false;
    let italic = false;
    let underline = false;
    let fg = -1;
    let lastIndex = 0;
    let html = '';
    let match;

    const emitChunk = (txt) => {
      if (!txt) return;
      const classes = [];
      if (bold) classes.push('ansi-bold');
      if (dim) classes.push('ansi-dim');
      if (italic) classes.push('ansi-italic');
      if (underline) classes.push('ansi-underline');
      if (fg >= 0 && fg <= 15) classes.push('ansi-fg-' + fg);
      if (classes.length === 0) {
        html += esc(txt);
      } else {
        html += '<span class="' + classes.join(' ') + '">' + esc(txt) + '</span>';
      }
    };

    while ((match = sgrRe.exec(line)) !== null) {
      emitChunk(line.slice(lastIndex, match.index));
      lastIndex = sgrRe.lastIndex;
      const codes = match[1] === '' ? [0] : match[1].split(';').map((n) => parseInt(n, 10));
      for (let i = 0; i < codes.length; i++) {
        const c = Number.isNaN(codes[i]) ? 0 : codes[i];
        if (c === 0) { bold = false; dim = false; italic = false; underline = false; fg = -1; }
        else if (c === 1) bold = true;
        else if (c === 2) dim = true;
        else if (c === 3) italic = true;
        else if (c === 4) underline = true;
        else if (c === 22) { bold = false; dim = false; }
        else if (c === 23) italic = false;
        else if (c === 24) underline = false;
        else if (c === 39) fg = -1;
        else if (c >= 30 && c <= 37) fg = c - 30;
        else if (c >= 90 && c <= 97) fg = (c - 90) + 8;
        else if (c === 38 && codes[i + 1] === 5 && typeof codes[i + 2] === 'number') {
          const n = codes[i + 2];
          if (n >= 0 && n <= 15) fg = n;
          else if (n >= 16 && n <= 231) fg = ((n - 16) % 6) + 1;
          else fg = 0;
          i += 2;
        }
      }
    }
    emitChunk(line.slice(lastIndex));
    return html;
  }

  function extractUnifiedDiff(text) {
    const plain = stripAllAnsi(foldTerminalText('', text));
    if (!/^(diff --git |--- \\S+\\n\\+\\+\\+ \\S+|@@ -\\d+)/m.test(plain)) return '';
    const lines = plain.split('\\n');
    const startIdx = lines.findIndex((l) => l.startsWith('diff --git ') || l.startsWith('--- ') || l.startsWith('@@ '));
    return startIdx >= 0 ? lines.slice(startIdx).join('\\n').trim() + '\\n' : '';
  }

  function renderFormattedOutput(text) {
    const raw = foldTerminalText('', String(text || '')).replace(/\\r$/g, '');
    if (!raw) return '<span class="muted">(no output yet)</span>';
    let inDiff = false;
    return raw.split('\\n').map((line) => {
      const plain = stripAllAnsi(line);
      if (/^(diff --git |@@ -\\d+|--- \\S+|\\+\\+\\+ \\S+)/.test(plain)) {
        inDiff = true;
      }
      if (inDiff) {
        if (plain.startsWith('+') && !plain.startsWith('+++')) return '<span class="diff-add">' + esc(plain) + '</span>';
        if (plain.startsWith('-') && !plain.startsWith('---')) return '<span class="diff-del">' + esc(plain) + '</span>';
        if (plain.startsWith('@@') || plain.startsWith('diff --git') || plain.startsWith('+++ ') || plain.startsWith('--- ')) {
          return '<span class="diff-hunk">' + esc(plain) + '</span>';
        }
      }
      return renderAnsiLineToHtml(line);
    }).join('\\n');
  }

  // --- Real LCS Line-by-Line JSON Diff for Quarantined Agent Reviews ---
  function renderJsonLineDiff(beforeObj, afterObj) {
    if (!beforeObj) {
      const lines = JSON.stringify(afterObj || {}, null, 2).split('\\n');
      return '<div class="muted" style="font-size:11px;margin-bottom:4px">New unpinned agent declaration (no prior approved pin):</div>' +
        '<pre class="terminal">' + lines.map((l) => '<span class="diff-add">+ ' + esc(l) + '</span>').join('') + '</pre>';
    }
    const a = JSON.stringify(beforeObj, null, 2).split('\\n');
    const b = JSON.stringify(afterObj || {}, null, 2).split('\\n');
    const m = a.length;
    const n = b.length;
    const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    const out = [];
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (a[i] === b[j]) {
        out.push('  ' + esc(a[i]));
        i++; j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        out.push('<span class="diff-del">- ' + esc(a[i]) + '</span>');
        i++;
      } else {
        out.push('<span class="diff-add">+ ' + esc(b[j]) + '</span>');
        j++;
      }
    }
    while (i < m) out.push('<span class="diff-del">- ' + esc(a[i++]) + '</span>');
    while (j < n) out.push('<span class="diff-add">+ ' + esc(b[j++]) + '</span>');
    return '<pre class="terminal">' + out.join('\\n') + '</pre>';
  }

  // --- Human-Readable 5-Field Cron Preview ---
  function describeCron(expr) {
    const parts = String(expr || '').trim().split(/\\s+/);
    if (parts.length !== 5 || !parts.every((p) => /^[\\d*,/-]+$/.test(p))) {
      return 'Invalid 5-field cron (expected: min hour dom month dow)';
    }
    const [min, hour, dom, mon, dow] = parts;
    const pad2 = (n) => String(n).padStart(2, '0');
    const dowMap = { '0': 'Sun', '1': 'Mon', '2': 'Tue', '3': 'Wed', '4': 'Thu', '5': 'Fri', '6': 'Sat', '1-5': 'Mon–Fri', '0,6': 'Weekends', '6,0': 'Weekends' };
    if (min.startsWith('*/') && hour === '*' && dom === '*' && mon === '*' && dow === '*') {
      return 'Every ' + min.slice(2) + ' minutes';
    }
    if (/^\\d+$/.test(min) && hour === '*' && dom === '*' && mon === '*' && dow === '*') {
      return 'Every hour at :' + pad2(min);
    }
    if (/^\\d+$/.test(min) && hour.startsWith('*/') && dom === '*' && mon === '*' && dow === '*') {
      return 'Every ' + hour.slice(2) + ' hours at :' + pad2(min);
    }
    if (/^\\d+$/.test(min) && /^\\d+$/.test(hour) && dom === '*' && mon === '*') {
      const timeStr = pad2(hour) + ':' + pad2(min);
      if (dow === '*') return 'Daily at ' + timeStr;
      if (dowMap[dow]) return dowMap[dow] + ' at ' + timeStr;
      return 'At ' + timeStr + ' (dow: ' + dow + ')';
    }
    return 'Schedule: min=' + min + ' hour=' + hour + ' dom=' + dom + ' mon=' + mon + ' dow=' + dow;
  }

  // --- Visual Pipeline Step Builder Sync ---
  function syncPipeJsonFromVisual() {
    const raw = JSON.stringify(pipelineSteps, null, 2);
    if ($('pipeSteps')) $('pipeSteps').value = raw;
    if ($('pipeJsonError')) $('pipeJsonError').classList.add('hidden');
  }

  function renderPipelineBuilder() {
    const container = $('pipeStepsVisual');
    if (!container) return;
    const agents = state?.agents || [];
    const agentOpts = (selected) => {
      let html = '<option value="route"' + (selected === 'route' ? ' selected' : '') + '>Auto-Route (best online agent)</option>';
      let matched = selected === 'route';
      for (const a of agents) {
        const fq = a.name + '@' + a.nodeAlias;
        const isSel = selected === fq || selected === a.name;
        if (isSel) matched = true;
        html += '<option value="' + esc(fq) + '"' + (isSel ? ' selected' : '') + '>' +
          (a.online ? '● ' : '○ ') + esc(fq) + ' [' + esc(a.driver) + (a.localPrivate ? ' · Local/Private' : ' · Cloud') + ']</option>';
      }
      if (!matched && selected) {
        html += '<option value="' + esc(selected) + '" selected>' + esc(selected) + '</option>';
      }
      return html;
    };

    container.innerHTML = pipelineSteps.map((step, idx) => {
      const chips = ['{{input}}'];
      if (idx > 0) {
        chips.push('{{prev}}');
        for (let s = 1; s <= idx; s++) chips.push('{{step.' + s + '}}');
      }
      return '<div class="card subcard stack" data-pipe-idx="' + idx + '">' +
        '<div class="row between">' +
          '<strong>Step #' + (idx + 1) + '</strong>' +
          '<div class="row">' +
            '<button type="button" class="btn sm" data-pipe-move="up" data-idx="' + idx + '"' + (idx === 0 ? ' disabled' : '') + ' title="Move step up">↑</button>' +
            '<button type="button" class="btn sm" data-pipe-move="down" data-idx="' + idx + '"' + (idx === pipelineSteps.length - 1 ? ' disabled' : '') + ' title="Move step down">↓</button>' +
            '<button type="button" class="btn sm danger" data-pipe-remove="' + idx + '"' + (pipelineSteps.length <= 1 ? ' disabled' : '') + '>Remove</button>' +
          '</div>' +
        '</div>' +
        '<div class="grid-2">' +
          '<label class="field">Step Name <input data-pipe-name="' + idx + '" value="' + esc(step.name) + '" placeholder="e.g. Draft or Critique"></label>' +
          '<label class="field">Target Agent <select data-pipe-agent="' + idx + '">' + agentOpts(step.agent) + '</select></label>' +
        '</div>' +
        '<label class="field">Prompt Template' +
          '<textarea data-pipe-prompt="' + idx + '" style="min-height:64px">' + esc(step.prompt) + '</textarea>' +
        '</label>' +
        '<div class="row"><span class="help-text">Insert variable:</span>' +
          chips.map((c) => '<button type="button" class="chip" data-pipe-chip="' + esc(c) + '" data-idx="' + idx + '">+ ' + esc(c) + '</button>').join('') +
        '</div>' +
      '</div>';
    }).join('');
    syncPipeJsonFromVisual();
  }

  function updateJoinCommandDisplay() {
    if (!currentJoinOffer) return;
    const recipe = $('joinRecipeSelect').value;
    $('joinUriInput').value = currentJoinOffer.uri;
    $('joinCmdInput').value = 'anyagent worker join ' + currentJoinOffer.uri + (recipe ? ' --recipe ' + recipe : '');
    const warnEl = $('joinLoopbackWarn');
    if (currentJoinOffer.isLoopback || currentJoinOffer.loopbackWarning) {
      warnEl.textContent = '⚠ ' + (currentJoinOffer.loopbackWarning || 'This Join URI uses a loopback address (127.0.0.1/localhost) and only works on this same machine.');
      warnEl.classList.remove('hidden');
    } else {
      warnEl.classList.add('hidden');
    }
  }

  function renderOrchestrations(runs) {
    const el = $('orchestrationsList');
    if (!el) return;
    if (!runs || runs.length === 0) {
      el.innerHTML = '<div class="muted">No council or pipeline runs recorded yet.</div>';
      return;
    }
    el.innerHTML = runs.map((r) => {
      const res = r.result || {};
      let detailHtml = '';
      if (r.kind === 'council') {
        if (res.synthesis) {
          detailHtml += '<div class="stack" style="margin-bottom:8px"><strong>Judge Verdict (' + esc(res.synthesis.agent) + '):</strong><pre class="terminal">' + renderFormattedOutput(res.synthesis.output || res.synthesis.error || '') + '</pre></div>';
        }
        detailHtml += '<div class="grid-2">' + (res.responses || []).map((m) => (
          '<div class="card"><div class="row between"><strong>' + esc(m.agent) + '</strong><span class="mono st-' + esc(m.status) + '">' + esc(m.status) + ' · ' + esc(m.durationMs) + 'ms</span></div><pre class="terminal" style="margin-top:6px">' + renderFormattedOutput(m.output || m.error || '') + '</pre></div>'
        )).join('') + '</div>';
      } else if (r.kind === 'pipeline') {
        detailHtml += '<div class="stack">' + (res.steps || []).map((s) => (
          '<div class="card"><div class="row between"><strong>#' + esc(s.step) + ' ' + esc(s.name) + ' · ' + esc(s.agent) + '</strong><span class="mono st-' + esc(s.status) + '">' + esc(s.status) + ' · ' + esc(s.durationMs) + 'ms</span></div><pre class="terminal" style="margin-top:6px">' + renderFormattedOutput(s.output || s.error || '') + '</pre></div>'
        )).join('') + '</div>';
      } else {
        detailHtml += '<pre class="terminal">' + renderFormattedOutput(res.output || JSON.stringify(res, null, 2)) + '</pre>';
      }
      return '<details class="card subcard">' +
        '<summary class="row between" style="cursor:pointer">' +
          '<span><span class="tag">' + esc(r.kind) + '</span> <strong class="st-' + esc(r.status) + '">' + esc(r.status) + '</strong> · ' + esc((r.prompt || '').slice(0, 90)) + ((r.prompt || '').length > 90 ? '…' : '') + '</span>' +
          '<span class="mono muted">' + esc(formatTs(r.created_at)) + ' · ' + esc(r.duration_ms ?? res.durationMs ?? 0) + 'ms</span>' +
        '</summary>' +
        '<div class="stack" style="margin-top:10px">' + detailHtml + '</div>' +
      '</details>';
    }).join('');
  }

  function updateCedarBadge(count) {
    const badge = $('cedarStatusBadge');
    if (!badge) return;
    if (count > 0) {
      badge.innerHTML = '<span class="dot on"></span>Active (' + count + ' ' + (count === 1 ? 'rule' : 'rules') + ')';
    } else {
      badge.innerHTML = '<span class="dot off"></span>Inactive (0 rules)';
    }
  }

  async function loadCedar() {
    try {
      const data = await api('/api/cedar');
      cedarLoadedOnce = true;
      if ($('cedarEditor') && document.activeElement !== $('cedarEditor')) {
        $('cedarEditor').value = data.source || '';
      }
      updateCedarBadge((data.policies || []).length);
    } catch {}
  }

  function renderOverview() {
    if (!state) return;
    $('hubVersion').textContent = 'v' + (state.version || '1.1.0');
    const onlineWorkers = state.workers.filter((w) => w.online).length;
    const onlineAgents = state.agents.filter((a) => a.online);
    const totalSlots = state.workers.reduce((s, w) => s + (w.online ? w.maxConcurrency : 0), 0);
    const activeSlots = state.workers.reduce((s, w) => s + (w.activeSlots || 0), 0);
    $('fleetSummaryPill').textContent = onlineWorkers + '/' + state.workers.length + ' workers · ' + activeSlots + '/' + totalSlots + ' slots';

    const pauseBtn = $('pauseBtn');
    pauseBtn.textContent = state.paused ? 'Resume Hub' : 'Pause';
    pauseBtn.className = state.paused ? 'btn sm primary' : 'btn sm warn';

    const pendingPairs = state.pendingPairings || [];
    const fleetBadge = $('fleetBadge');
    fleetBadge.textContent = String(pendingPairs.length);
    fleetBadge.classList.toggle('hidden', pendingPairs.length === 0);

    const govTotal = (state.pendingApprovals?.length || 0) + (state.pendingReviews?.length || 0);
    const govBadge = $('govBadge');
    govBadge.textContent = String(govTotal);
    govBadge.classList.toggle('hidden', govTotal === 0);

    // View 1: Pending manual pairings banner
    const pairBanner = $('pendingPairingsBanner');
    if (pendingPairs.length > 0) {
      pairBanner.classList.remove('hidden');
      pairBanner.innerHTML = '<strong>Manual Worker Pairing Requests (' + pendingPairs.length + ')</strong>' +
        pendingPairs.map((p) => (
          '<div class="row between" style="padding-top:6px;border-top:1px solid var(--warn-box-border)">' +
            '<span><strong>' + esc(p.name) + '</strong> <span class="mono">(' + esc(p.connId) + (p.publicKeyFingerprint ? ' · fp:' + esc(p.publicKeyFingerprint) : '') + (p.remoteAddress ? ' · ip:' + esc(p.remoteAddress) : '') + ')</span>' + (p.description ? ' — ' + esc(p.description) : '') + '</span>' +
            '<div class="row">' +
              '<button type="button" class="btn sm primary" data-approve-pairing="' + esc(p.connId) + '">Approve</button>' +
              '<button type="button" class="btn sm danger" data-deny-pairing="' + esc(p.connId) + '">Deny</button>' +
            '</div>' +
          '</div>'
        )).join('');
    } else {
      pairBanner.classList.add('hidden');
      pairBanner.innerHTML = '';
    }

    // View 1: Guided Day-1 Onboarding when 0 workers paired
    $('onboardingCard').classList.toggle('hidden', state.workers.length > 0);

    // View 1: Fleet Topology Worker Cards
    const wg = $('workersGrid');
    if (state.workers.length === 0) {
      wg.innerHTML = '<div class="muted">No workers paired yet. Use the Day-1 setup steps above or click <strong>+ Pair New Worker</strong>.</div>';
    } else {
      wg.innerHTML = state.workers.map((w) => {
        const wAgents = state.agents.filter((a) => a.nodeId === w.nodeId);
        const wReviews = (state.pendingReviews || []).filter((r) => r.nodeId === w.nodeId || r.nodeAlias === w.alias);
        const pct = Math.min(100, Math.round(((w.activeSlots || 0) / Math.max(1, w.maxConcurrency || 1)) * 100));
        const quarantineBanner = wReviews.length > 0
          ? '<div class="notice-warn row between" style="margin-bottom:8px;padding:7px 10px">' +
              '<span>⚠ ' + wReviews.length + ' ' + (wReviews.length === 1 ? 'agent' : 'agents') + ' quarantined</span>' +
              '<button type="button" class="btn sm warn" data-goto-reviews="1">Review in Security →</button>' +
            '</div>'
          : '';
        const agentRows = wAgents.map((a) => (
          '<div class="stack" style="gap:4px;padding:7px 0;border-top:1px solid var(--border)">' +
            '<div class="row between">' +
              '<span><strong>' + esc(a.name) + '</strong> <span class="tag ' + esc(a.driver) + '">' + esc(a.driver) + '</span></span>' +
              '<span class="tag ' + (a.localPrivate ? 'local' : 'cloud') + '">' + (a.localPrivate ? 'Local/Private' : 'Cloud') + '</span>' +
            '</div>' +
            '<div class="row" style="gap:6px">' +
              '<span class="tag">Sandbox: ' + esc(a.sandbox) + '</span>' +
              '<span class="tag">Concurrency: ' + esc(a.concurrency) + '</span>' +
              (a.resourceLock ? '<span class="tag mono">Lock: ' + esc(a.resourceLock) + '</span>' : '') +
            '</div>' +
          '</div>'
        )).join('');
        return '<div class="card subcard">' +
          '<div class="row between"><strong><span class="dot ' + (w.online ? 'on' : 'off') + '"></span> ' + esc(w.alias) + '</strong>' +
          '<button type="button" class="btn sm danger" data-revoke-node="' + esc(w.nodeId) + '" data-revoke-alias="' + esc(w.alias) + '">Revoke</button></div>' +
          '<div class="muted mono" style="margin-top:2px">' + esc(w.nodeId) + ' · ' + (w.online ? 'Online' : 'Offline') + ' · Active slots: ' + (w.activeSlots || 0) + '/' + (w.maxConcurrency || 1) + '</div>' +
          '<div class="slot-bar"><div class="slot-fill" style="width:' + pct + '%"></div></div>' +
          quarantineBanner +
          (agentRows || '<div class="muted" style="font-size:12px">No approved agents declared yet.</div>') +
        '</div>';
      }).join('');
    }

    // View 1: Scoped Tokens Table (with Node Bindings, Created, Last Used)
    $('tokensBody').innerHTML = state.tokens.length === 0
      ? '<tr><td colspan="7" class="muted">No scoped client tokens minted yet.</td></tr>'
      : state.tokens.map((t) => {
        const bindings = t.nodeBindings && Object.keys(t.nodeBindings).length > 0
          ? Object.entries(t.nodeBindings).map(([al, nid]) => al + ' → ' + nid).join(', ')
          : 'any node';
        const flags = [
          t.readonly ? '<span class="tag">readonly</span>' : '<span class="tag">read-write</span>',
          t.allowContext ? '<span class="tag">context+mem</span>' : '',
        ].filter(Boolean).join(' ');
        return '<tr>' +
          '<td><strong>' + esc(t.token) + '</strong></td>' +
          '<td class="mono">' + esc(Array.isArray(t.agents) ? t.agents.join(', ') : '*') + '</td>' +
          '<td class="mono muted">' + esc(bindings) + '</td>' +
          '<td>' + flags + '</td>' +
          '<td class="mono muted">' + esc(formatTs(t.createdAt)) + '</td>' +
          '<td class="mono muted">' + esc(t.lastUsedAt ? formatTs(t.lastUsedAt) : 'never') + '</td>' +
          '<td class="col-actions"><button type="button" class="btn sm danger" data-del-token="' + esc(t.token) + '">Revoke</button></td>' +
        '</tr>';
      }).join('');
    renderWizard();

    // View 2 & View 3: Disable Run buttons cleanly when 0 online agents exist
    const noOnline = onlineAgents.length === 0;
    $('launchSubmitBtn').disabled = noOnline;
    $('launchEmptyHint').classList.toggle('hidden', !noOnline);
    $('arenaEmptyHint').classList.toggle('hidden', !noOnline);
    $('councilRunBtn').disabled = noOnline;
    $('fallbackRunBtn').disabled = noOnline;
    $('pipeRunBtn').disabled = noOnline;

    const sel = $('launchAgent');
    const prevVal = sel.value;
    sel.innerHTML = '<option value="route">Auto-Route (3-stage hybrid load-aware)</option>' +
      state.agents.map((a) => '<option value="' + esc(a.name + '@' + a.nodeAlias) + '">' + (a.online ? '● ' : '○ ') + esc(a.name + '@' + a.nodeAlias) + ' [' + esc(a.driver) + (a.localPrivate ? ' · Local/Private' : ' · Cloud') + ']</option>').join('');
    if (prevVal && [...sel.options].some((o) => o.value === prevVal)) sel.value = prevVal;

    // View 2: Tasks table (clean ellipsis truncation, unclipped action buttons)
    const tb = $('tasksTableBody');
    if (state.tasks.length === 0) {
      tb.innerHTML = '<tr><td colspan="4" class="muted">No tasks yet. Launch one above.</td></tr>';
    } else {
      tb.innerHTML = state.tasks.map((t) => {
        if (t.liveLog && !liveBuffers.has(t.task_id)) liveBuffers.set(t.task_id, t.liveLog);
        const active = !['complete', 'failed', 'timeout', 'cancelled'].includes(t.status);
        const isSel = selectedTaskId === t.task_id;
        const fqAgent = (t.agent_name || 'unrouted') + (t.nodeAlias ? '@' + t.nodeAlias : '');
        return '<tr class="clickable ' + (isSel ? 'selected' : '') + '" data-select-task="' + esc(t.task_id) + '">' +
          '<td><div class="mono">' + esc(t.task_id) + '</div><div class="muted cell-truncate" title="' + esc(t.intent) + '">' + esc(t.intent) + '</div></td>' +
          '<td><div class="mono cell-truncate" title="' + esc(fqAgent) + '">' + esc(fqAgent) + '</div></td>' +
          '<td><strong class="st-' + esc(t.status) + '">' + esc(t.status) + '</strong></td>' +
          '<td class="col-actions">' +
            (active
              ? '<button type="button" class="btn sm danger" data-cancel-task="' + esc(t.task_id) + '">Cancel</button>'
              : '<button type="button" class="btn sm" data-retry-task="' + esc(t.task_id) + '">Retry</button>') +
          '</td>' +
        '</tr>';
      }).join('');
    }
    renderInspector();

    // View 3: Council checkboxes, Judge selector, Visual Pipeline Builder & Persistent History
    const cChecks = $('councilAgentChecks');
    const prevChecked = new Set([...cChecks.querySelectorAll('input[type=checkbox]:checked')].map((x) => x.value));
    cChecks.innerHTML = onlineAgents.length === 0
      ? '<span class="muted">No online agents paired yet.</span>'
      : onlineAgents.map((a) => {
        const fq = a.name + '@' + a.nodeAlias;
        const chk = prevChecked.size === 0 || prevChecked.has(fq) ? 'checked' : '';
        return '<label class="pill" style="cursor:pointer"><input type="checkbox" name="councilAgent" value="' + esc(fq) + '" ' + chk + ' style="width:auto"> ' + esc(fq) + ' <span class="muted">(' + (a.localPrivate ? 'Local' : 'Cloud') + ')</span></label>';
      }).join('');

    const jSel = $('councilJudge');
    const prevJudge = jSel.value;
    jSel.innerHTML = '<option value="">None (side-by-side compare only)</option>' +
      onlineAgents.map((a) => '<option value="' + esc(a.name + '@' + a.nodeAlias) + '">' + esc(a.name + '@' + a.nodeAlias) + '</option>').join('');
    if (prevJudge && [...jSel.options].some((o) => o.value === prevJudge)) jSel.value = prevJudge;

    if (!document.activeElement || !document.activeElement.closest('#pipeStepsVisual')) {
      renderPipelineBuilder();
    }
    renderOrchestrations(state.orchestrations || []);

    // View 3 Secondary: Shared Memory & Scheduled Automations
    if (!$('memSearch').value.trim()) {
      renderMemories(state.memories || []);
    }

    const sChecks = $('schedAgentChecks');
    const prevSchedChecked = new Set([...sChecks.querySelectorAll('input[type=checkbox]:checked')].map((x) => x.value));
    sChecks.innerHTML = onlineAgents.length === 0
      ? '<span class="help-text">No online agents (will use <code>route</code>)</span>'
      : onlineAgents.map((a) => {
        const fq = a.name + '@' + a.nodeAlias;
        const chk = prevSchedChecked.has(fq) ? 'checked' : '';
        return '<label class="pill" style="cursor:pointer;font-size:11px"><input type="checkbox" name="schedAgentPick" value="' + esc(fq) + '" ' + chk + ' style="width:auto"> ' + esc(fq) + '</label>';
      }).join('');

    const sl = $('schedulesList');
    const scheds = state.schedules || [];
    sl.innerHTML = scheds.length === 0
      ? '<div class="muted">No scheduled automations yet.</div>'
      : scheds.map((j) => (
        '<div class="card">' +
          '<div class="row between"><strong>' + esc(j.name) + '</strong><span class="mono tag">' + esc(j.cron_expr) + ' · ' + esc(j.kind) + '</span></div>' +
          '<div class="help-text" style="margin:3px 0">' + esc(describeCron(j.cron_expr)) + ' · Last: ' + esc(j.last_status || 'never') + (j.last_run_at ? ' @ ' + esc(formatTs(j.last_run_at)) : '') + '</div>' +
          (j.last_output ? '<pre class="terminal" style="max-height:90px">' + renderFormattedOutput(j.last_output.slice(0, 400)) + '</pre>' : '') +
          '<div class="row" style="margin-top:6px">' +
            '<button type="button" class="btn sm primary" data-run-sched="' + esc(j.id) + '">Run Now</button>' +
            '<button type="button" class="btn sm" data-toggle-sched="' + esc(j.id) + '" data-enabled="' + (j.enabled ? '0' : '1') + '">' + (j.enabled ? 'Pause' : 'Enable') + '</button>' +
            '<button type="button" class="btn sm danger" data-del-sched="' + esc(j.id) + '">Delete</button>' +
          '</div>' +
        '</div>'
      )).join('');

    // View 4: Security Shields, Approvals, LCS Reviews, Policies, Cedar, Receipts, Passkeys & Wakeups
    $('privacyModeSelect').value = state.privacyShieldMode || 'redact';
    $('injectionModeSelect').value = state.injectionGuardMode || 'quarantine';
    $('approvalModeSelect').value = state.approvalMode || 'off';

    updateCedarBadge(state.cedarCount || 0);
    if (typeof state.cedarSource === 'string' && document.activeElement !== $('cedarEditor') && !cedarLoadedOnce) {
      $('cedarEditor').value = state.cedarSource;
      cedarLoadedOnce = true;
    }

    if (state.receiptChain) {
      const rc = state.receiptChain;
      const checked = rc.checkedCount ?? rc.checked ?? 0;
      $('receiptChainStatus').className = 'mono ' + (rc.valid ? 'st-ok' : 'st-error');
      $('receiptChainStatus').textContent = rc.valid
        ? 'VALID · ' + checked + ' Ed25519-signed hash-chained execution receipt(s) verified'
        : 'TAMPER DETECTED · ' + (rc.reason || 'signature or chain hash mismatch');
    }

    const al = $('approvalsList');
    if (!state.pendingApprovals.length) {
      al.innerHTML = '<div class="muted">No tasks awaiting approval.</div>';
    } else {
      al.innerHTML = state.pendingApprovals.map((t) => (
        '<div class="card subcard stack">' +
          '<div class="row between"><strong>' + esc(t.agent_name || 'agent') + ' · <span class="mono">' + esc(t.task_id) + '</span></strong>' +
          '<span class="tag">' + esc(t.surface || t.source) + '</span></div>' +
          '<div class="mono">' + esc(t.intent) + '</div>' +
          '<div class="row">' +
            '<button type="button" class="btn sm primary" data-approve="' + esc(t.task_id) + '" data-decision="approve">Approve Once</button>' +
            '<button type="button" class="btn sm" data-approve="' + esc(t.task_id) + '" data-decision="trust">Approve &amp; Trust</button>' +
            '<button type="button" class="btn sm danger" data-approve="' + esc(t.task_id) + '" data-decision="deny">Deny</button>' +
          '</div>' +
        '</div>'
      )).join('');
    }

    const rl = $('reviewsList');
    if (!state.pendingReviews.length) {
      rl.innerHTML = '<div class="muted">No quarantined agent definitions. All SHA-256 definition pins match.</div>';
    } else {
      rl.innerHTML = state.pendingReviews.map((r) => (
        '<div class="card subcard stack">' +
          '<div class="row between">' +
            '<strong>' + esc(r.name) + '@' + esc(r.nodeAlias) + '</strong>' +
            '<span class="mono muted">' + (Array.isArray(r.changed) && r.changed.length ? 'changed: ' + esc(r.changed.join(', ')) + ' · ' : '') + 'sha256:' + esc((r.definitionHash || '').slice(0, 12)) + '…</span>' +
          '</div>' +
          renderJsonLineDiff(r.before, r.after) +
          '<div class="row">' +
            '<button type="button" class="btn sm primary" data-review-id="' + esc(r.id) + '" data-review-hash="' + esc(r.definitionHash) + '" data-review-action="approve">Approve Pin</button>' +
            '<button type="button" class="btn sm danger" data-review-id="' + esc(r.id) + '" data-review-hash="' + esc(r.definitionHash) + '" data-review-action="reject">Reject &amp; Keep Quarantined</button>' +
          '</div>' +
        '</div>'
      )).join('');
    }

    $('policiesBody').innerHTML = state.policies.length === 0
      ? '<tr><td colspan="7" class="muted">No custom declarative rules (using global mode).</td></tr>'
      : state.policies.map((p) => (
        '<tr>' +
          '<td class="mono">' + esc(p.priority) + '</td>' +
          '<td class="mono">' + esc(p.surface) + '</td>' +
          '<td class="mono">' + esc(p.agent_pattern) + '</td>' +
          '<td class="mono">' + esc(p.principal_pattern) + '</td>' +
          '<td><span class="tag">' + esc(p.action) + '</span></td>' +
          '<td class="muted">' + esc(p.description || '—') + '</td>' +
          '<td class="col-actions"><button type="button" class="btn sm danger" data-del-policy="' + esc(p.id) + '">Delete</button></td>' +
        '</tr>'
      )).join('');

    const wc = state.wakeupPlugins || {};
    $('wakeupChannels').innerHTML = Object.entries(wc).map(([name, on]) => (
      '<div class="row between"><span><strong>' + esc(WAKEUP_LABELS[name] || name) + '</strong></span><span class="pill"><span class="dot ' + (on ? 'on' : 'off') + '"></span>' + (on ? 'Configured' : 'Off') + '</span></div>'
    )).join('');

    $('passkeysList').textContent = state.passkeys?.length
      ? 'Registered passkeys: ' + state.passkeys.map((p) => p.label + ' (' + formatTs(p.createdAt) + ')').join(', ')
      : 'No WebAuthn passkeys registered yet (works on localhost or HTTPS).';
  }

  function resolveTaskDriver(t) {
    if (t.agentDriver) return t.agentDriver;
    const found = (state?.agents || []).find((a) => a.name === t.agent_name && (a.nodeId === t.node_id || a.nodeAlias === t.nodeAlias));
    return found?.driver || 'exec';
  }

  function renderInspector() {
    if (!state || !selectedTaskId) {
      $('ptyInputForm').classList.add('hidden');
      $('diffActionBar').classList.add('hidden');
      return;
    }
    const t = state.tasks.find((x) => x.task_id === selectedTaskId);
    if (!t) return;
    const driver = resolveTaskDriver(t);
    $('inspectorTitle').textContent = 'Inspector · ' + t.task_id;
    $('inspectorMeta').textContent = (t.agent_name || 'unrouted') + (t.nodeAlias ? '@' + t.nodeAlias : '') +
      ' [' + driver + '] · ' + t.status + (t.conversation_session_id ? ' · session:' + t.conversation_session_id : '');

    const buf = liveBuffers.get(t.task_id) || t.liveLog || '';
    const summaryClean = t.result_summary ? String(t.result_summary) : '';
    const bufPlain = stripAllAnsi(foldTerminalText('', buf)).trim();
    const summaryPlain = stripAllAnsi(foldTerminalText('', summaryClean)).trim();
    const primaryLog = (buf && summaryPlain && summaryPlain.includes(bufPlain))
      ? (buf + (summaryPlain.length > bufPlain.length ? '\\n' + summaryClean.replace(buf, '').trim() : ''))
      : [buf, summaryClean && !bufPlain.includes(summaryPlain) ? summaryClean : ''].filter(Boolean).join('\\n');
    const diffStr = t.worktree_diff ? String(t.worktree_diff) : '';
    const combined = [
      primaryLog,
      diffStr && !primaryLog.includes(diffStr.slice(0, 80)) ? diffStr : '',
      t.error ? 'ERROR: ' + t.error : '',
    ].filter(Boolean).join('\\n');

    $('inspectorLog').innerHTML = renderFormattedOutput(combined);
    $('inspectorLog').scrollTop = $('inspectorLog').scrollHeight;

    // Show unified patch action bar when task contains a Git diff
    currentPatchText = extractUnifiedDiff(t.worktree_diff || combined);
    $('diffActionBar').classList.toggle('hidden', !currentPatchText);
    if (currentPatchText) {
      $('applyCmdText').textContent = 'anyagent ctl apply ' + t.task_id;
    }

    // Show PTY stdin form ONLY when task is running AND uses interactive PTY driver
    const showPtyStdin = t.status === 'running' && driver === 'pty';
    $('ptyInputForm').classList.toggle('hidden', !showPtyStdin);
  }

  function renderMemories(items) {
    const ml = $('memoriesList');
    if (!ml) return;
    ml.innerHTML = !items || items.length === 0
      ? '<div class="muted">No shared memories found.</div>'
      : items.map((m) => (
        '<div class="card">' +
          '<div class="row between">' +
            '<strong><span class="tag">' + esc(m.project) + '</span> ' + esc(m.key) + '</strong>' +
            '<div class="row">' +
              '<button type="button" class="btn sm" data-edit-mem="' + esc(m.id) + '">Edit</button>' +
              '<button type="button" class="btn sm danger" data-del-mem="' + esc(m.id) + '">Delete</button>' +
            '</div>' +
          '</div>' +
          '<div style="margin:6px 0;white-space:pre-wrap">' + esc(m.value) + '</div>' +
          '<div class="muted mono" style="font-size:11px">' + (m.tags?.length ? '#' + esc(m.tags.join(' #')) + ' · ' : '') + 'via ' + esc(m.source) + ' · ' + esc(formatTs(m.updatedAt || m.createdAt)) + '</div>' +
        '</div>'
      )).join('');
  }

  function getWizardToken() {
    const typed = $('wizardTokenInput')?.value.trim();
    if (typed) return typed;
    if (lastMintedToken) return lastMintedToken;
    return '';
  }

  function renderWizard() {
    if (!state) return;
    const client = $('wizardClient').value;
    const mode = $('wizardMode').value;
    const endpoint = state.mcpEndpoint + (mode !== 'smart' ? '?mode=' + mode : '');
    const base = state.mcpEndpoint.replace(/\\/mcp$/, '');
    const realTok = getWizardToken();
    const tok = realTok || '<YOUR_MCP_OR_SCOPED_TOKEN>';
    if ($('wizardHint')) {
      $('wizardHint').textContent = realTok
        ? 'Token embedded — ready to paste.'
        : 'Mint a scoped token or paste one above before copying.';
    }
    let out = '';
    if (client === 'claude') {
      out = JSON.stringify({ mcpServers: { anyagent: { type: 'http', url: endpoint, headers: { Authorization: 'Bearer ' + tok } } } }, null, 2);
    } else if (client === 'claude_desktop') {
      out = '# Claude Desktop -> Settings -> Connectors -> Add Custom MCP Connector\\nURL: ' + endpoint + '\\nAuth: OAuth 2.1 (auto-discovered via /.well-known/oauth-protected-resource) or Bearer ' + tok;
    } else if (client === 'chatgpt') {
      out = '# Option A — ChatGPT Remote MCP Connector\\nMCP Server URL: ' + endpoint + '\\nAuth: OAuth 2.1 (auto-discovered) or Bearer ' + tok + '\\n\\n# Option B — Custom GPT Actions (OpenAPI 3.1 Schema)\\nImport OpenAPI URL: ' + base + '/openapi.json\\nAuthentication: API Key -> Bearer -> ' + tok;
    } else if (client === 'cursor') {
      out = JSON.stringify({ mcpServers: { anyagent: { url: endpoint, headers: { Authorization: 'Bearer ' + tok } } } }, null, 2);
    } else if (client === 'codex') {
      out = (realTok ? 'export ANYAGENT_MCP_TOKEN="' + realTok + '"\\n' : '') + 'codex mcp add anyagent --url ' + endpoint + ' --bearer-token-env ANYAGENT_MCP_TOKEN';
    } else if (client === 'goose') {
      out = 'extensions:\\n  anyagent:\\n    type: streamable_http\\n    uri: ' + endpoint + '\\n    headers:\\n      Authorization: "Bearer ' + tok + '"';
    } else {
      out = '# MCP Server Card (SEP-2127)\\ncurl ' + base + '/.well-known/mcp/server-card.json\\n\\n# OpenAPI 3.1 Schema\\ncurl ' + base + '/openapi.json\\n\\n# OAuth 2.1 Protected Resource Metadata (RFC 9728)\\ncurl ' + base + '/.well-known/oauth-protected-resource\\n\\n# Ed25519 JWS-Signed A2A Agent Card + JWKS\\ncurl ' + base + '/.well-known/agent-card.json\\ncurl ' + base + '/.well-known/jwks.json';
    }
    $('wizardSnippet').textContent = out;
  }

  async function refreshOverview() {
    state = await api('/api/overview');
    if (!selectedTaskId && state.tasks.length > 0) selectedTaskId = state.tasks[0].task_id;
    renderOverview();
  }

  function scheduleOverviewRefresh() {
    if (overviewRefreshTimer) return;
    overviewRefreshTimer = setTimeout(() => {
      overviewRefreshTimer = null;
      void refreshOverview().catch(() => {});
    }, 150);
  }

  async function loadAudit() {
    const q = encodeURIComponent($('auditSearch').value || '');
    const outcome = encodeURIComponent($('auditOutcome').value || 'all');
    const data = await api('/api/audit?limit=150&q=' + q + '&outcome=' + outcome);
    const body = $('auditBody');
    if (!data.records?.length) {
      body.innerHTML = '<tr><td colspan="6" class="muted">No matching audit records.</td></tr>';
      return;
    }
    body.innerHTML = data.records.map((r) => (
      '<tr>' +
        '<td class="mono muted" style="white-space:nowrap">' + esc(formatTs(r.t || r.ts)) + '</td>' +
        '<td class="mono">' + esc(r.token) + '</td>' +
        '<td class="mono">' + esc(r.tool) + '</td>' +
        '<td class="mono">' + esc((r.agent || r.task_id || r.detail || '-') + (r.node ? '@' + r.node : '')) + '</td>' +
        '<td class="st-' + esc(r.outcome) + '"><strong>' + esc(r.outcome) + '</strong></td>' +
        '<td class="mono">' + esc(r.duration_ms ?? r.durationMs ?? 0) + 'ms</td>' +
      '</tr>'
    )).join('');
  }

  function connectSse() {
    if (sse) sse.close();
    sse = new EventSource('/api/events');
    sse.addEventListener('connected', () => {
      $('sseDot').className = 'dot on';
      $('sseLabel').textContent = 'Live';
    });
    sse.onerror = () => {
      $('sseDot').className = 'dot warn';
      $('sseLabel').textContent = 'Reconnecting';
    };
    sse.addEventListener('task.chunk', (ev) => {
      try {
        const env = JSON.parse(ev.data);
        const { taskId, text } = env.data || {};
        if (!taskId || !text) return;
        liveBuffers.set(taskId, foldTerminalText(liveBuffers.get(taskId) || '', text));
        if (selectedTaskId === taskId) renderInspector();
      } catch {}
    });
    for (const evtName of ['task.state_changed', 'approval.changed', 'worker.presence', 'agent.quarantined', 'fleet.changed', 'hub.paused_changed']) {
      sse.addEventListener(evtName, () => scheduleOverviewRefresh());
    }
  }

  // --- Real WebAuthn Passkey Flows (Login, Register, Step-Up) ---
  async function performPasskeyLogin() {
    $('loginError').textContent = '';
    try {
      const opts = await api('/api/auth/passkey/login/options', { method: 'POST' });
      const cred = await navigator.credentials.get({
        publicKey: {
          challenge: b64urlToBytes(opts.challenge),
          allowCredentials: (opts.allowCredentials || []).map((c) => ({
            id: b64urlToBytes(c.id),
            type: 'public-key',
          })),
          userVerification: 'preferred',
        },
      });
      if (!cred) throw new Error('Passkey authentication cancelled');
      const resp = cred.response;
      await api('/api/auth/passkey/login/verify', {
        method: 'POST',
        body: {
          challengeId: opts.challengeId,
          credentialId: cred.id,
          authenticatorData: bytesToB64url(resp.authenticatorData),
          clientDataJSON: bytesToB64url(resp.clientDataJSON),
          signature: bytesToB64url(resp.signature),
        },
      });
      await boot();
    } catch (err) {
      $('loginError').textContent = err.message || 'Passkey sign-in failed';
    }
  }

  async function performPasskeyRegistration() {
    if (!window.PublicKeyCredential || !navigator.credentials?.create) {
      toast('WebAuthn Passkeys require localhost or HTTPS');
      return;
    }
    const label = prompt('Label for this WebAuthn passkey (e.g. MacBook Touch ID, YubiKey):', 'Operator Passkey');
    if (label === null) return;
    try {
      const opts = await api('/api/auth/passkey/register/options', { method: 'POST' });
      const cred = await navigator.credentials.create({
        publicKey: {
          challenge: b64urlToBytes(opts.challenge),
          rp: opts.rp,
          user: {
            id: b64urlToBytes(opts.user.id),
            name: opts.user.name,
            displayName: opts.user.displayName,
          },
          pubKeyCredParams: opts.pubKeyCredParams,
          authenticatorSelection: { userVerification: 'preferred' },
        },
      });
      if (!cred) return;
      const resp = cred.response;
      const spki = typeof resp.getPublicKey === 'function' ? resp.getPublicKey() : null;
      if (!spki) throw new Error('Browser did not expose SPKI public key');
      await api('/api/auth/passkey/register/verify', {
        method: 'POST',
        body: {
          challengeId: opts.challengeId,
          credentialId: cred.id,
          publicKeySpki: bytesToB64url(spki),
          clientDataJSON: bytesToB64url(resp.clientDataJSON),
          label: label.trim() || 'Operator Passkey',
        },
      });
      toast('Passkey registered');
      authInfo = await api('/api/auth/me');
      await refreshOverview();
    } catch (err) {
      toast('Passkey registration failed: ' + err.message);
    }
  }

  async function performPasskeyStepUp() {
    $('stepUpError').textContent = '';
    try {
      const opts = await api('/api/auth/passkey/step-up/options', { method: 'POST' });
      const cred = await navigator.credentials.get({
        publicKey: {
          challenge: b64urlToBytes(opts.challenge),
          allowCredentials: (opts.allowCredentials || []).map((c) => ({
            id: b64urlToBytes(c.id),
            type: 'public-key',
          })),
          userVerification: 'preferred',
        },
      });
      if (!cred) throw new Error('Passkey verification cancelled');
      const resp = cred.response;
      await api('/api/auth/step-up', {
        method: 'POST',
        body: {
          challengeId: opts.challengeId,
          credentialId: cred.id,
          authenticatorData: bytesToB64url(resp.authenticatorData),
          clientDataJSON: bytesToB64url(resp.clientDataJSON),
          signature: bytesToB64url(resp.signature),
        },
      });
      closeModal($('stepUpModal'));
      if (pendingStepUpResolver) { const r = pendingStepUpResolver; pendingStepUpResolver = null; r(true); }
    } catch (err) {
      $('stepUpError').textContent = err.message || 'Passkey step-up failed';
    }
  }

  // --- Event Wiring & Keyboard Accessibility ---
  $('themeToggleBtn').addEventListener('click', cycleTheme);
  $('loginThemeBtn').addEventListener('click', cycleTheme);

  document.querySelectorAll('nav.tabs button[role="tab"]').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    btn.addEventListener('keydown', (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const curIdx = TAB_ORDER.indexOf(btn.dataset.tab);
      if (curIdx < 0) return;
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        switchTab(TAB_ORDER[(curIdx + 1) % TAB_ORDER.length], true);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        switchTab(TAB_ORDER[(curIdx - 1 + TAB_ORDER.length) % TAB_ORDER.length], true);
      } else if (e.key === 'Home') {
        e.preventDefault();
        switchTab(TAB_ORDER[0], true);
      } else if (e.key === 'End') {
        e.preventDefault();
        switchTab(TAB_ORDER[TAB_ORDER.length - 1], true);
      }
    });
  });

  document.addEventListener('keydown', (e) => {
    // CRITICAL: Never hijack Cmd+1..4 / Ctrl+1..4 / Alt+key browser shortcuts!
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    const openModalEl = getOpenModal();
    if (openModalEl) {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeModal(openModalEl);
        if (pendingStepUpResolver) { const r = pendingStepUpResolver; pendingStepUpResolver = null; r(false); }
        return;
      }
      if (e.key === 'Tab') {
        const focusables = [...openModalEl.querySelectorAll('button:not(.hidden):not(:disabled), input:not(.hidden):not(:disabled), select:not(.hidden):not(:disabled), textarea:not(.hidden):not(:disabled), a[href]:not(.hidden)')];
        if (focusables.length > 0) {
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }
      }
      return;
    }

    const activeEl = document.activeElement;
    if (activeEl && (['INPUT', 'TEXTAREA', 'SELECT'].includes(activeEl.tagName) || activeEl.isContentEditable)) return;
    if ($('appView').classList.contains('hidden')) return;

    if (e.key === '/') {
      e.preventDefault();
      switchTab('runs');
      $('launchIntent').focus();
      return;
    }
    const idx = parseInt(e.key, 10) - 1;
    if (idx >= 0 && idx < TAB_ORDER.length) {
      switchTab(TAB_ORDER[idx]);
    }
  });

  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('loginError').textContent = '';
    try {
      await api('/auth/login', { method: 'POST', body: { adminToken: $('adminTokenInput').value } });
      $('adminTokenInput').value = '';
      await boot();
    } catch (err) {
      $('loginError').textContent = err.message;
    }
  });

  $('passkeyLoginBtn').addEventListener('click', () => void performPasskeyLogin());
  $('passkeyLoginFallbackBtn').addEventListener('click', () => void performPasskeyLogin());
  $('registerPasskeyBtn').addEventListener('click', () => void performPasskeyRegistration());
  $('stepUpPasskeyBtn').addEventListener('click', () => void performPasskeyStepUp());

  $('cancelStepUpBtn').addEventListener('click', () => {
    closeModal($('stepUpModal'));
    if (pendingStepUpResolver) { const r = pendingStepUpResolver; pendingStepUpResolver = null; r(false); }
  });

  $('stepUpTokenForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('stepUpError').textContent = '';
    try {
      await api('/api/auth/step-up', { method: 'POST', body: { adminToken: $('stepUpTokenInput').value } });
      $('stepUpTokenInput').value = '';
      closeModal($('stepUpModal'));
      if (pendingStepUpResolver) { const r = pendingStepUpResolver; pendingStepUpResolver = null; r(true); }
    } catch (err) {
      $('stepUpError').textContent = err.message;
    }
  });

  $('logoutBtn').addEventListener('click', async () => {
    await api('/auth/logout', { method: 'POST' }).catch(() => {});
    authInfo = await api('/api/auth/me').catch(() => authInfo);
    showLogin();
  });

  $('pauseBtn').addEventListener('click', async () => {
    try {
      const ep = state?.paused ? '/api/resume' : '/api/pause';
      await api(ep, { method: 'POST' });
      toast(state?.paused ? 'Hub resumed' : 'Hub paused');
      await refreshOverview();
    } catch (err) { toast(err.message); }
  });

  $('panicBtn').addEventListener('click', () => openModal($('panicModal'), $('cancelPanicBtn')));
  $('cancelPanicBtn').addEventListener('click', () => closeModal($('panicModal')));
  $('confirmPanicBtn').addEventListener('click', async () => {
    closeModal($('panicModal'));
    try {
      const r = await api('/api/panic', { method: 'POST' });
      toast('Panic Stop: cancelled ' + r.cancelled + ' task(s), killed ' + r.killed + ' process(es)');
      await refreshOverview();
    } catch (err) { toast(err.message); }
  });

  async function requestJoinOffer(customHubUrl) {
    try {
      const offer = await api('/api/pair', {
        method: 'POST',
        body: customHubUrl ? { hubUrl: customHubUrl } : {},
      });
      currentJoinOffer = offer;
      $('joinOfferPanel').classList.remove('hidden');
      $('joinQrBox').innerHTML = offer.qrSvg;
      if (offer.hubUrl && !$('joinHubUrlInput').value) {
        $('joinHubUrlInput').value = offer.hubUrl;
      }
      $('joinMeta').textContent = 'FP: ' + offer.hubFingerprint.slice(0, 16) + '… · expires ' + formatTs(offer.expiresAt);
      updateJoinCommandDisplay();
    } catch (err) {
      toast('Failed to generate Join Offer: ' + err.message);
    }
  }

  $('genJoinBtn').addEventListener('click', () => void requestJoinOffer($('joinHubUrlInput').value.trim()));
  $('regenJoinBtn').addEventListener('click', () => void requestJoinOffer($('joinHubUrlInput').value.trim()));
  $('joinRecipeSelect').addEventListener('change', updateJoinCommandDisplay);
  $('onboardPairBtn').addEventListener('click', () => void requestJoinOffer(''));
  $('onboardTokenBtn').addEventListener('click', () => { $('scopedTokensCard').scrollIntoView({ behavior: 'smooth' }); $('tokLabel').focus(); });
  $('onboardWizardBtn').addEventListener('click', () => { $('clientWizardCard').scrollIntoView({ behavior: 'smooth' }); $('wizardClient').focus(); });

  $('copyJoinCmdBtn').addEventListener('click', () => { navigator.clipboard?.writeText($('joinCmdInput').value); toast('Worker join command copied'); });
  $('copyJoinUriBtn').addEventListener('click', () => { navigator.clipboard?.writeText($('joinUriInput').value); toast('Join URI copied'); });

  $('launchForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/tasks', {
        method: 'POST',
        body: {
          agent: $('launchAgent').value,
          intent: $('launchIntent').value,
          sessionId: $('launchSession').value || undefined,
          cwd: $('launchCwd').value || undefined,
        },
      });
      selectedTaskId = res.taskId;
      $('launchIntent').value = '';
      $('launchFeedback').textContent = 'Dispatched ' + res.taskId + ' (' + res.outcome + ')';
      await refreshOverview();
    } catch (err) {
      toast('Launch failed: ' + err.message);
    }
  });

  $('copyPatchBtn').addEventListener('click', () => {
    if (!currentPatchText) return;
    navigator.clipboard?.writeText(currentPatchText);
    toast('Copied unified Git patch (.patch)');
  });

  $('copyApplyCmdBtn').addEventListener('click', () => {
    const cmd = $('applyCmdText').textContent;
    if (!cmd) return;
    navigator.clipboard?.writeText(cmd);
    toast('Copied: ' + cmd);
  });

  $('ptyInputForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!selectedTaskId) return;
    try {
      await api('/api/tasks/' + encodeURIComponent(selectedTaskId) + '/input', {
        method: 'POST',
        body: { data: $('ptyInputField').value + '\\n' },
      });
      $('ptyInputField').value = '';
      toast('Sent stdin to PTY task');
    } catch (err) { toast(err.message); }
  });

  $('ptyCtrlCBtn').addEventListener('click', async () => {
    if (!selectedTaskId) return;
    try {
      await api('/api/tasks/' + encodeURIComponent(selectedTaskId) + '/input', {
        method: 'POST',
        body: { data: '\\x03' },
      });
      toast('Sent Ctrl+C to PTY task');
    } catch (err) { toast(err.message); }
  });

  // Worktree checkbox auto-focuses & requires Repository Path (cwd)
  $('councilWorktree').addEventListener('change', () => {
    const wt = $('councilWorktree').checked;
    $('councilCwd').required = wt;
    if (wt && !$('councilCwd').value.trim()) {
      $('councilCwd').focus();
    }
  });

  $('councilForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const wt = $('councilWorktree').checked;
    const cwdVal = $('councilCwd').value.trim();
    if (wt && !cwdVal) {
      toast('Enter a Git Repository Path (cwd) when Isolated Git Worktrees is enabled');
      $('councilCwd').focus();
      return;
    }
    const agents = [...document.querySelectorAll('input[name="councilAgent"]:checked')].map((x) => x.value);
    $('councilStatus').textContent = 'Running across ' + (agents.length || 'all') + ' agent(s)...';
    $('councilOutput').innerHTML = '';
    try {
      const res = await api('/api/council', {
        method: 'POST',
        body: {
          prompt: $('councilPrompt').value,
          agents,
          judge: $('councilJudge').value || undefined,
          project: $('councilProject').value.trim() || undefined,
          privacy: $('councilPrivacy').value || undefined,
          worktree: wt,
          cwd: cwdVal || undefined,
        },
      });
      $('councilStatus').textContent = 'Done (' + res.status + ' · ' + res.durationMs + 'ms)';
      let html = '';
      if (res.synthesis) {
        html += '<div class="card subcard" style="border-color:var(--accent)"><h3>Consensus Judge Verdict · ' + esc(res.synthesis.agent) + ' (' + res.synthesis.durationMs + 'ms)</h3><pre class="terminal">' + renderFormattedOutput(res.synthesis.output || res.synthesis.error || '') + '</pre></div>';
      }
      html += '<div class="grid-2">' + (res.responses || []).map((r) => (
        '<div class="card subcard"><div class="row between"><strong>' + esc(r.agent) + '</strong><span class="mono st-' + esc(r.status) + '">' + esc(r.status) + ' · ' + r.durationMs + 'ms</span></div><pre class="terminal" style="margin-top:8px">' + renderFormattedOutput(r.output || r.error || '(empty)') + '</pre></div>'
      )).join('') + '</div>';
      $('councilOutput').innerHTML = html;
      await refreshOverview();
    } catch (err) {
      $('councilStatus').textContent = 'Error: ' + err.message;
    }
  });

  $('fallbackRunBtn').addEventListener('click', async () => {
    const agents = [...document.querySelectorAll('input[name="councilAgent"]:checked')].map((x) => x.value);
    const promptText = $('councilPrompt').value.trim();
    if (!promptText) { toast('Enter a prompt first'); $('councilPrompt').focus(); return; }
    $('councilStatus').textContent = 'Running failover chain...';
    try {
      const res = await api('/api/fallback', {
        method: 'POST',
        body: {
          prompt: promptText,
          agents,
          project: $('councilProject').value.trim() || undefined,
          privacy: $('councilPrivacy').value || undefined,
        },
      });
      $('councilStatus').textContent = res.winner ? 'Winner: ' + res.winner + ' (' + res.durationMs + 'ms)' : 'All agents failed';
      $('councilOutput').innerHTML = '<div class="card subcard"><h3>Failover Winner: ' + esc(res.winner || 'none') + '</h3><pre class="terminal">' + renderFormattedOutput(res.output || JSON.stringify(res.attempts, null, 2)) + '</pre></div>';
      await refreshOverview();
    } catch (err) { $('councilStatus').textContent = 'Error: ' + err.message; }
  });

  // Visual Pipeline Builder input/change listeners
  $('pipeStepsVisual').addEventListener('input', (e) => {
    const t = e.target;
    if (!(t instanceof HTMLElement)) return;
    if (t.dataset.pipeName !== undefined) {
      const idx = parseInt(t.dataset.pipeName, 10);
      if (pipelineSteps[idx]) { pipelineSteps[idx].name = t.value; syncPipeJsonFromVisual(); }
    } else if (t.dataset.pipePrompt !== undefined) {
      const idx = parseInt(t.dataset.pipePrompt, 10);
      if (pipelineSteps[idx]) { pipelineSteps[idx].prompt = t.value; syncPipeJsonFromVisual(); }
    }
  });

  $('pipeStepsVisual').addEventListener('change', (e) => {
    const t = e.target;
    if (!(t instanceof HTMLElement)) return;
    if (t.dataset.pipeAgent !== undefined) {
      const idx = parseInt(t.dataset.pipeAgent, 10);
      if (pipelineSteps[idx]) { pipelineSteps[idx].agent = t.value; syncPipeJsonFromVisual(); }
    }
  });

  $('addPipeStepBtn').addEventListener('click', () => {
    const n = pipelineSteps.length + 1;
    pipelineSteps.push({
      name: 'Step ' + n + ' · Refine',
      agent: 'route',
      prompt: 'Review and build upon the previous step:\\n{{prev}}',
    });
    renderPipelineBuilder();
  });

  $('pipePresetBtn').addEventListener('click', () => {
    const online = (state?.agents || []).filter((a) => a.online);
    const a1 = online[0] ? online[0].name + '@' + online[0].nodeAlias : 'route';
    const a2 = online[1] ? online[1].name + '@' + online[1].nodeAlias : a1;
    pipelineSteps = [
      { name: 'Step 1 · Draft & Analyze', agent: a1, prompt: 'Solve and explain clearly:\\n{{input}}' },
      { name: 'Step 2 · Independent Critique & Polish', agent: a2, prompt: 'Critique and improve this draft:\\n{{prev}}' },
    ];
    renderPipelineBuilder();
    const notice = $('pipePresetNotice');
    if (online.length === 1) {
      notice.textContent = 'Note: Only 1 agent is currently online (' + a1 + '). Single-agent self-critique is selected until a 2nd agent joins.';
      notice.classList.remove('hidden');
    } else {
      notice.classList.add('hidden');
    }
  });

  $('pipeSteps').addEventListener('input', () => {
    try {
      const parsed = JSON.parse($('pipeSteps').value);
      if (!Array.isArray(parsed) || parsed.length === 0) throw new Error('Expected non-empty JSON array of steps');
      pipelineSteps = parsed.map((s, idx) => ({
        name: String(s.name || ('Step ' + (idx + 1))),
        agent: String(s.agent || 'route'),
        prompt: String(s.prompt || '{{input}}'),
      }));
      $('pipeJsonError').classList.add('hidden');
      renderPipelineBuilder();
    } catch (err) {
      $('pipeJsonError').textContent = 'JSON error: ' + err.message;
      $('pipeJsonError').classList.remove('hidden');
    }
  });

  $('pipelineForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('pipeStatus').textContent = 'Executing pipeline...';
    try {
      const steps = JSON.parse($('pipeSteps').value);
      const res = await api('/api/pipeline', { method: 'POST', body: { input: $('pipeInput').value, steps } });
      $('pipeStatus').textContent = 'Pipeline ' + res.status + ' (' + res.durationMs + 'ms)';
      $('pipeOutput').innerHTML = (res.steps || []).map((s) => (
        '<div class="card subcard"><div class="row between"><strong>#' + s.step + ' ' + esc(s.name) + ' · ' + esc(s.agent) + '</strong><span class="mono st-' + esc(s.status) + '">' + esc(s.status) + ' · ' + s.durationMs + 'ms</span></div><pre class="terminal" style="margin-top:6px">' + renderFormattedOutput(s.output || s.error || '') + '</pre></div>'
      )).join('');
      await refreshOverview();
    } catch (err) { $('pipeStatus').textContent = 'Error: ' + err.message; }
  });

  // Shared Memory Vault (with Enter search & in-place Edit/Update)
  function clearMemoryEditMode() {
    $('memEditId').value = '';
    $('memEditBanner').classList.add('hidden');
    $('memSubmitBtn').textContent = 'Save to Shared Vault';
  }

  $('cancelMemEditBtn').addEventListener('click', () => {
    clearMemoryEditMode();
    $('memKey').value = '';
    $('memTags').value = '';
    $('memValue').value = '';
  });

  $('memoryForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const editId = $('memEditId').value;
    const payload = {
      project: $('memProject').value,
      key: $('memKey').value,
      tags: $('memTags').value,
      value: $('memValue').value,
    };
    try {
      if (editId) {
        await api('/api/memory/' + encodeURIComponent(editId), { method: 'PUT', body: payload });
        toast('Updated memory in Shared Vault');
      } else {
        await api('/api/memory', { method: 'POST', body: payload });
        toast('Saved to Shared Memory Vault');
      }
      clearMemoryEditMode();
      $('memKey').value = '';
      $('memTags').value = '';
      $('memValue').value = '';
      await refreshOverview();
    } catch (err) { toast(err.message); }
  });

  async function runMemorySearch() {
    const q = encodeURIComponent($('memSearch').value.trim());
    const data = await api('/api/memory?q=' + q);
    renderMemories(data.items || []);
  }

  $('memSearchForm').addEventListener('submit', (e) => {
    e.preventDefault();
    void runMemorySearch();
  });

  $('memClearBtn').addEventListener('click', () => {
    $('memSearch').value = '';
    renderMemories(state?.memories || []);
  });

  // Scheduled Automations (live cron preview + agent checkboxes + pipeline kind)
  $('schedCron').addEventListener('input', () => {
    $('schedCronPreview').textContent = describeCron($('schedCron').value);
  });

  $('schedAgentChecks').addEventListener('change', () => {
    const picked = [...document.querySelectorAll('input[name="schedAgentPick"]:checked')].map((x) => x.value);
    $('schedAgent').value = picked.length > 0 ? picked.join(',') : 'route';
  });

  $('schedForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const agents = $('schedAgent').value.split(',').map((s) => s.trim()).filter(Boolean);
      const kind = $('schedKind').value;
      const promptText = $('schedPrompt').value;
      const payload = {
        agent: agents[0] || 'route',
        agents,
        intent: promptText,
        prompt: promptText,
        input: promptText,
      };
      if (kind === 'pipeline') {
        const a1 = agents[0] || 'route';
        const a2 = agents[1] || a1;
        payload.steps = pipelineSteps.length > 0
          ? pipelineSteps
          : [
              { name: 'Step 1 · Draft', agent: a1, prompt: '{{input}}' },
              { name: 'Step 2 · Review', agent: a2, prompt: 'Review and refine:\\n{{prev}}' },
            ];
      }
      await api('/api/schedules', {
        method: 'POST',
        body: {
          name: $('schedName').value,
          cronExpr: $('schedCron').value,
          kind,
          payload,
        },
      });
      $('schedName').value = '';
      $('schedPrompt').value = '';
      toast('Scheduled automation created');
      await refreshOverview();
    } catch (err) { toast(err.message); }
  });

  // Security & Governance shields, priority-0 safe policies, Cedar editor, receipts & debounced audit
  $('approvalModeSelect').addEventListener('change', async () => {
    try {
      await api('/api/approvals/mode', { method: 'POST', body: { mode: $('approvalModeSelect').value } });
      toast('Approval mode updated');
    } catch (err) { toast(err.message); await refreshOverview().catch(() => {}); }
  });

  $('privacyModeSelect').addEventListener('change', async () => {
    try {
      await api('/api/privacy/mode', { method: 'POST', body: { mode: $('privacyModeSelect').value } });
      toast('Privacy Shield updated: ' + $('privacyModeSelect').value);
    } catch (err) { toast(err.message); }
  });

  $('injectionModeSelect').addEventListener('change', async () => {
    try {
      await api('/api/injection/mode', { method: 'POST', body: { mode: $('injectionModeSelect').value } });
      toast('Injection Firewall updated: ' + $('injectionModeSelect').value);
    } catch (err) { toast(err.message); }
  });

  $('policyForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const parsed = parseInt($('polPriority').value, 10);
      const priority = Number.isNaN(parsed) ? 100 : parsed;
      await api('/api/policies', {
        method: 'POST',
        body: {
          priority,
          surface: $('polSurface').value,
          agentPattern: $('polAgent').value,
          principalPattern: $('polPrincipal').value,
          action: $('polAction').value,
          description: $('polDesc').value,
        },
      });
      $('polDesc').value = '';
      toast('Declarative policy rule added (priority ' + priority + ')');
      await refreshOverview();
    } catch (err) { toast(err.message); }
  });

  $('saveCedarBtn').addEventListener('click', async () => {
    $('cedarFeedback').textContent = 'Validating via @cedar-policy/cedar-wasm...';
    $('cedarFeedback').className = 'mono muted';
    try {
      const res = await api('/api/cedar', {
        method: 'PUT',
        body: { source: $('cedarEditor').value },
      });
      updateCedarBadge(res.count || 0);
      $('cedarFeedback').className = 'mono st-ok';
      $('cedarFeedback').textContent = res.count > 0
        ? 'Validated & saved ' + res.count + ' active Cedar policy rule(s).'
        : 'Cleared Cedar policies (Cedar layer inactive).';
      toast('Cedar policies updated (' + res.count + ' active)');
      await refreshOverview();
    } catch (err) {
      $('cedarFeedback').className = 'mono st-error';
      $('cedarFeedback').textContent = err.message;
    }
  });

  $('cedarExampleBtn').addEventListener('click', () => {
    const sample = '@id("forbid-destructive-rm")\\nforbid (\\n  principal,\\n  action == Action::"run",\\n  resource\\n) when {\\n  context has intent && context.intent like "*rm -rf*"\\n};';
    const cur = $('cedarEditor').value.trim();
    $('cedarEditor').value = cur ? (cur + '\\n\\n' + sample) : sample;
    $('cedarEditor').focus();
  });

  $('clearCedarBtn').addEventListener('click', () => {
    $('cedarEditor').value = '';
    $('cedarFeedback').textContent = 'Click "Save & Validate Cedar Policies" to apply empty policy set.';
    $('cedarFeedback').className = 'mono muted';
  });

  $('verifyReceiptsBtn').addEventListener('click', async () => {
    try {
      const rc = await api('/api/receipts/verify', { method: 'POST' });
      const checked = rc.checkedCount ?? rc.checked ?? 0;
      $('receiptChainStatus').className = 'mono ' + (rc.valid ? 'st-ok' : 'st-error');
      $('receiptChainStatus').textContent = rc.valid
        ? 'VALID · ' + checked + ' Ed25519-signed hash-chained execution receipt(s) verified'
        : 'TAMPER DETECTED · ' + (rc.reason || 'signature or chain hash mismatch');
      toast(rc.valid ? 'Receipt chain verified (' + checked + ')' : 'Receipt tamper detected!');
    } catch (err) { toast(err.message); }
  });

  // Scoped Tokens & 1-Click Client Config Wizard
  $('tokenForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const agentsRaw = $('tokAgents').value.trim();
      const agents = agentsRaw && agentsRaw !== '*' ? agentsRaw.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
      const created = await api('/api/tokens', {
        method: 'POST',
        body: {
          label: $('tokLabel').value.trim(),
          agents,
          readonly: $('tokReadonly').checked,
          allowContext: $('tokAllowCtx').checked,
        },
      });
      lastMintedToken = created.token;
      $('mintedTokenVal').value = created.token;
      $('wizardTokenInput').value = created.token;
      $('mintedTokenBox').classList.remove('hidden');
      $('tokLabel').value = '';
      toast('Minted scoped token & loaded into Config Wizard');
      await refreshOverview();
    } catch (err) { toast(err.message); }
  });

  $('copyMintedBtn').addEventListener('click', () => {
    navigator.clipboard?.writeText($('mintedTokenVal').value);
    toast('Scoped token copied');
  });
  $('wizardClient').addEventListener('change', renderWizard);
  $('wizardMode').addEventListener('change', renderWizard);
  $('wizardTokenInput').addEventListener('input', renderWizard);

  $('copyWizardBtn').addEventListener('click', () => {
    const client = $('wizardClient').value;
    if (client !== 'a2a' && !getWizardToken()) {
      const entered = prompt('No token is loaded in the Wizard yet. Paste your MCP_TOKEN or scoped token to embed now (or leave blank to copy with <YOUR_MCP_OR_SCOPED_TOKEN> placeholder):', '');
      if (entered === null) return;
      if (entered.trim()) {
        $('wizardTokenInput').value = entered.trim();
        renderWizard();
      } else {
        navigator.clipboard?.writeText($('wizardSnippet').textContent);
        toast('Copied with <YOUR_MCP_OR_SCOPED_TOKEN> placeholder — replace before using!');
        return;
      }
    }
    navigator.clipboard?.writeText($('wizardSnippet').textContent);
    toast('Client config snippet copied');
  });

  $('auditRefreshBtn').addEventListener('click', () => void loadAudit());
  $('auditSearch').addEventListener('input', () => {
    clearTimeout(auditDebounceTimer);
    auditDebounceTimer = setTimeout(() => void loadAudit(), 200);
  });
  $('auditOutcome').addEventListener('change', () => void loadAudit());

  // Delegated click handlers for dynamic rows & cards
  document.body.addEventListener('click', async (e) => {
    const rawTarget = e.target;
    if (!(rawTarget instanceof HTMLElement)) return;
    const btn = rawTarget.closest('button, tr[data-select-task]');
    if (!(btn instanceof HTMLElement)) return;

    if (btn.dataset.switchTab) {
      switchTab(btn.dataset.switchTab);
      return;
    }
    if (btn.dataset.gotoReviews) {
      switchTab('security');
      setTimeout(() => $('reviewsCard')?.scrollIntoView({ behavior: 'smooth' }), 30);
      return;
    }
    if (btn.dataset.approvePairing) {
      try {
        await api('/api/pairings/' + encodeURIComponent(btn.dataset.approvePairing) + '/approve', { method: 'POST' });
        toast('Worker pairing approved');
        await refreshOverview();
      } catch (err) { toast(err.message); }
      return;
    }
    if (btn.dataset.denyPairing) {
      try {
        await api('/api/pairings/' + encodeURIComponent(btn.dataset.denyPairing) + '/deny', { method: 'POST' });
        toast('Worker pairing denied');
        await refreshOverview();
      } catch (err) { toast(err.message); }
      return;
    }
    if (btn.dataset.revokeNode) {
      const label = btn.dataset.revokeAlias || btn.dataset.revokeNode;
      if (!confirm('Revoke worker "' + label + '" (' + btn.dataset.revokeNode + ')? Live sessions will be terminated immediately.')) return;
      try {
        await api('/api/workers/' + encodeURIComponent(btn.dataset.revokeNode) + '/revoke', { method: 'POST' });
        toast('Worker revoked');
        await refreshOverview();
      } catch (err) { toast(err.message); }
      return;
    }
    if (btn.dataset.cancelTask) {
      e.stopPropagation();
      try {
        await api('/api/tasks/' + encodeURIComponent(btn.dataset.cancelTask) + '/cancel', { method: 'POST' });
        toast('Task cancelled');
        await refreshOverview();
      } catch (err) { toast(err.message); }
      return;
    }
    if (btn.dataset.retryTask) {
      e.stopPropagation();
      try {
        const r = await api('/api/tasks/' + encodeURIComponent(btn.dataset.retryTask) + '/retry', { method: 'POST' });
        selectedTaskId = r.taskId;
        toast('Retried as ' + r.taskId);
        await refreshOverview();
      } catch (err) { toast(err.message); }
      return;
    }
    if (btn.dataset.pipeChip) {
      const idx = parseInt(btn.dataset.idx, 10);
      const ta = document.querySelector('textarea[data-pipe-prompt="' + idx + '"]');
      if (ta instanceof HTMLTextAreaElement && pipelineSteps[idx]) {
        const start = ta.selectionStart ?? ta.value.length;
        const end = ta.selectionEnd ?? ta.value.length;
        const chip = btn.dataset.pipeChip;
        ta.value = ta.value.slice(0, start) + chip + ta.value.slice(end);
        pipelineSteps[idx].prompt = ta.value;
        syncPipeJsonFromVisual();
        ta.focus();
        ta.selectionStart = ta.selectionEnd = start + chip.length;
      }
      return;
    }
    if (btn.dataset.pipeMove) {
      const idx = parseInt(btn.dataset.idx, 10);
      const swap = btn.dataset.pipeMove === 'up' ? idx - 1 : idx + 1;
      if (swap >= 0 && swap < pipelineSteps.length) {
        const tmp = pipelineSteps[idx];
        pipelineSteps[idx] = pipelineSteps[swap];
        pipelineSteps[swap] = tmp;
        renderPipelineBuilder();
      }
      return;
    }
    if (btn.dataset.pipeRemove !== undefined) {
      const idx = parseInt(btn.dataset.pipeRemove, 10);
      if (pipelineSteps.length > 1 && idx >= 0 && idx < pipelineSteps.length) {
        pipelineSteps.splice(idx, 1);
        renderPipelineBuilder();
      }
      return;
    }
    if (btn.dataset.approve) {
      try {
        await api('/api/approvals/' + encodeURIComponent(btn.dataset.approve) + '/' + btn.dataset.decision, { method: 'POST' });
        toast('Approval decision applied');
        await refreshOverview();
      } catch (err) { toast(err.message); }
      return;
    }
    if (btn.dataset.reviewId) {
      try {
        await api('/api/reviews/' + btn.dataset.reviewId + '/' + btn.dataset.reviewAction, {
          method: 'POST',
          body: { definitionHash: btn.dataset.reviewHash },
        });
        toast('Quarantined review ' + btn.dataset.reviewAction + 'd');
        await refreshOverview();
      } catch (err) { toast(err.message); }
      return;
    }
    if (btn.dataset.delPolicy) {
      try {
        await api('/api/policies/' + btn.dataset.delPolicy, { method: 'DELETE' });
        toast('Policy rule deleted');
        await refreshOverview();
      } catch (err) { toast(err.message); }
      return;
    }
    if (btn.dataset.delToken) {
      const tokName = btn.dataset.delToken;
      if (!confirm('Revoke scoped token "' + tokName + '"? Connected MCP clients using this token will lose access immediately.')) return;
      try {
        await api('/api/tokens/' + encodeURIComponent(tokName), { method: 'DELETE' });
        toast('Token "' + tokName + '" revoked');
        await refreshOverview();
      } catch (err) { toast(err.message); }
      return;
    }
    if (btn.dataset.editMem) {
      const memId = parseInt(btn.dataset.editMem, 10);
      const item = (state?.memories || []).find((m) => m.id === memId);
      if (item) {
        $('memEditId').value = String(item.id);
        $('memProject').value = item.project;
        $('memKey').value = item.key;
        $('memTags').value = (item.tags || []).join(', ');
        $('memValue').value = item.value;
        $('memEditLabel').textContent = 'Editing ' + item.project + '/' + item.key;
        $('memEditBanner').classList.remove('hidden');
        $('memSubmitBtn').textContent = 'Update Memory';
        $('memValue').focus();
      }
      return;
    }
    if (btn.dataset.delMem) {
      try {
        await api('/api/memory/' + btn.dataset.delMem, { method: 'DELETE' });
        toast('Memory deleted');
        await refreshOverview();
      } catch (err) { toast(err.message); }
      return;
    }
    if (btn.dataset.runSched) {
      try {
        toast('Running scheduled job...');
        const r = await api('/api/schedules/' + encodeURIComponent(btn.dataset.runSched) + '/run', { method: 'POST' });
        toast('Job ' + r.status);
        await refreshOverview();
      } catch (err) { toast(err.message); }
      return;
    }
    if (btn.dataset.toggleSched) {
      try {
        await api('/api/schedules/' + encodeURIComponent(btn.dataset.toggleSched) + '/toggle', {
          method: 'POST',
          body: { enabled: btn.dataset.enabled === '1' },
        });
        await refreshOverview();
      } catch (err) { toast(err.message); }
      return;
    }
    if (btn.dataset.delSched) {
      try {
        await api('/api/schedules/' + encodeURIComponent(btn.dataset.delSched), { method: 'DELETE' });
        toast('Schedule deleted');
        await refreshOverview();
      } catch (err) { toast(err.message); }
      return;
    }
    if (btn.dataset.selectTask) {
      selectedTaskId = btn.dataset.selectTask;
      renderOverview();
    }
  });

  async function boot() {
    renderPipelineBuilder();
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
    authInfo = await api('/api/auth/me');
    if (!authInfo.authenticated) {
      showLogin();
      return;
    }
    $('sessionInfo').textContent = 'Principal: ' + authInfo.principal.principal +
      ' · role=' + (authInfo.principal.role || 'admin') +
      ' · auth=' + authInfo.principal.authMethod +
      ' · expires ' + formatTs(authInfo.principal.expiresAt);
    showApp();
    await refreshOverview();
    connectSse();
  }

  void boot();
})();
`;
