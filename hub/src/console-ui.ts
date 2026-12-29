/**
 * Embedded AnyAgent Operator Console SPA & Installable PWA Assets (Phase 4 — P4.2).
 *
 * Zero build step, zero CDN calls, ~30 KB uncompressed (<10 KB gzipped),
 * WCAG AA keyboard navigation, works offline/air-gapped & embeds directly
 * into the Node 22 SEA binary.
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
  description: 'Self-hosted multi-machine agent cockpit (Fleet, Live Runs, WYSIWYS Governance, Tokens & Audit)',
  start_url: '/',
  display: 'standalone',
  background_color: '#0b1120',
  theme_color: '#0f172a',
  icons: [
    { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' },
  ],
}, null, 2);

export const CONSOLE_SW_JS = `/* AnyAgent Operator Console PWA Service Worker */
const CACHE = 'anyagent-console-v1';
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

export const CONSOLE_CSS = `:root {
  color-scheme: dark light;
  --bg: #0b1120;
  --panel: #111827;
  --panel-2: #1e293b;
  --border: #273549;
  --text: #f1f5f9;
  --muted: #94a3b8;
  --accent: #38bdf8;
  --accent-strong: #0284c7;
  --green: #22c55e;
  --amber: #f59e0b;
  --red: #ef4444;
  --purple: #a78bfa;
  --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  --sans: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
}
@media (prefers-color-scheme: light) {
  :root {
    --bg: #f8fafc;
    --panel: #ffffff;
    --panel-2: #f1f5f9;
    --border: #cbd5e1;
    --text: #0f172a;
    --muted: #475569;
    --accent: #0284c7;
    --accent-strong: #0369a1;
  }
}
* { box-sizing: border-box; }
body { margin: 0; font-family: var(--sans); background: var(--bg); color: var(--text); font-size: 14px; line-height: 1.5; }
a { color: var(--accent); }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.hidden { display: none !important; }
.mono { font-family: var(--mono); font-size: 12px; }
.muted { color: var(--muted); }

/* Login screen */
.auth-wrap { min-height: 100vh; display: grid; place-items: center; padding: 24px; }
.auth-card { width: 100%; max-width: 440px; background: var(--panel); border: 1px solid var(--border); border-radius: 14px; padding: 28px; box-shadow: 0 12px 32px rgba(0,0,0,0.28); }
.auth-card h1 { margin: 0 0 6px; font-size: 20px; display: flex; align-items: center; gap: 10px; }
.auth-card pre { background: var(--panel-2); padding: 10px 12px; border-radius: 8px; overflow-x: auto; font-family: var(--mono); font-size: 12px; }

/* App shell */
header.topbar { position: sticky; top: 0; z-index: 20; background: var(--panel); border-bottom: 1px solid var(--border); padding: 10px 18px; display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.brand { display: flex; align-items: center; gap: 10px; font-weight: 700; font-size: 15px; }
.brand img { width: 24px; height: 24px; }
.top-metrics { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.pill { display: inline-flex; align-items: center; gap: 6px; padding: 3px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; background: var(--panel-2); border: 1px solid var(--border); }
.dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; }
.dot.on { background: var(--green); }
.dot.off { background: var(--red); }
.dot.warn { background: var(--amber); }

nav.tabs { background: var(--panel); border-bottom: 1px solid var(--border); padding: 0 18px; display: flex; gap: 4px; overflow-x: auto; }
nav.tabs button { background: transparent; border: none; border-bottom: 2px solid transparent; color: var(--muted); padding: 11px 14px; font-size: 13px; font-weight: 600; cursor: pointer; white-space: nowrap; display: inline-flex; align-items: center; gap: 6px; }
nav.tabs button:hover { color: var(--text); }
nav.tabs button[aria-selected="true"] { color: var(--accent); border-bottom-color: var(--accent); }
.badge-count { background: var(--amber); color: #111827; border-radius: 999px; padding: 1px 6px; font-size: 11px; font-weight: 700; }

main.container { max-width: 1280px; margin: 0 auto; padding: 18px; display: grid; gap: 16px; }
.grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); gap: 16px; }
.grid-3 { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 14px; }
.card { background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 16px; }
.card h2 { margin: 0 0 12px; font-size: 15px; display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.card h3 { margin: 0 0 8px; font-size: 14px; }

/* Controls */
input, select, textarea { width: 100%; background: var(--panel-2); color: var(--text); border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px; font-family: inherit; font-size: 13px; }
textarea { min-height: 76px; resize: vertical; font-family: var(--mono); }
label.field { display: grid; gap: 4px; font-size: 12px; font-weight: 600; color: var(--muted); }
.row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.row.between { justify-content: space-between; }
.stack { display: grid; gap: 10px; }

button.btn { background: var(--panel-2); color: var(--text); border: 1px solid var(--border); border-radius: 8px; padding: 7px 12px; font-size: 13px; font-weight: 600; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }
button.btn:hover { border-color: var(--accent); }
button.btn.primary { background: var(--accent-strong); border-color: var(--accent-strong); color: #ffffff; }
button.btn.primary:hover { filter: brightness(1.1); }
button.btn.danger { background: #991b1b; border-color: #b91c1c; color: #ffffff; }
button.btn.warn { background: #92400e; border-color: #b45309; color: #fef3c7; }
button.btn.sm { padding: 4px 8px; font-size: 12px; }

/* Tags & Status */
.tag { display: inline-block; padding: 2px 7px; border-radius: 6px; font-size: 11px; font-weight: 600; background: var(--panel-2); border: 1px solid var(--border); }
.tag.exec { border-color: #38bdf8; color: #38bdf8; }
.tag.pty { border-color: #a78bfa; color: #a78bfa; }
.tag.http { border-color: #22c55e; color: #22c55e; }
.tag.mcp-proxy { border-color: #f59e0b; color: #f59e0b; }
.st-complete, .st-ok { color: #22c55e; }
.st-running, .st-queued { color: #38bdf8; }
.st-pending_approval { color: #f59e0b; }
.st-failed, .st-timeout, .st-cancelled, .st-denied, .st-error { color: #ef4444; }

.slot-bar { height: 7px; border-radius: 999px; background: var(--panel-2); overflow: hidden; margin: 6px 0 10px; }
.slot-fill { height: 100%; background: var(--accent); transition: width 0.2s ease; }

/* Tables */
table { width: 100%; border-collapse: collapse; font-size: 13px; }
th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--border); vertical-align: top; }
th { font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
tr.clickable { cursor: pointer; }
tr.clickable:hover, tr.selected { background: rgba(56, 189, 248, 0.08); }

/* Terminal & Diff viewer */
.terminal { background: #020617; color: #e2e8f0; font-family: var(--mono); font-size: 12px; border-radius: 8px; padding: 12px; max-height: 360px; overflow: auto; white-space: pre-wrap; word-break: break-word; border: 1px solid var(--border); }
.diff-add { display: block; background: rgba(34, 197, 94, 0.16); color: #86efac; }
.diff-del { display: block; background: rgba(239, 68, 68, 0.16); color: #fca5a5; }
.diff-hunk { display: block; color: #7dd3fc; font-weight: 600; }
.diff-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
@media (max-width: 720px) { .diff-grid { grid-template-columns: 1fr; } }

.qr-box { width: 196px; height: 196px; padding: 8px; background: #fff; border-radius: 10px; display: inline-block; }
.qr-box svg { width: 100%; height: 100%; display: block; }

.toast { position: fixed; right: 18px; bottom: 18px; z-index: 50; background: var(--panel-2); border: 1px solid var(--accent); color: var(--text); padding: 10px 14px; border-radius: 10px; box-shadow: 0 8px 24px rgba(0,0,0,0.35); max-width: 380px; }
.modal-backdrop { position: fixed; inset: 0; background: rgba(2, 6, 23, 0.7); display: grid; place-items: center; z-index: 40; padding: 16px; }
.modal { background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 20px; width: 100%; max-width: 500px; }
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
      <h1><img src="/icon.svg" width="28" height="28" alt=""> AnyAgent Console</h1>
      <p class="muted" style="margin:0">Self-hosted multi-machine agent cockpit. Sign in with a one-time CLI magic link or your Hub admin token.</p>
      <form id="loginForm" class="stack">
        <label class="field">Hub Admin Token (MCP_TOKEN)
          <input id="adminTokenInput" type="password" autocomplete="current-password" placeholder="Paste MCP_TOKEN..." required>
        </label>
        <div class="row">
          <button type="submit" class="btn primary">Sign In</button>
          <button type="button" id="passkeyLoginBtn" class="btn hidden">Sign In with Passkey</button>
        </div>
        <div id="loginError" class="st-error" role="alert"></div>
      </form>
      <div class="stack" style="margin-top:6px">
        <span class="muted" style="font-size:12px">Or open a one-time link (works on localhost, LAN 192.168.x.x, Tailscale &amp; Linux Firefox):</span>
        <pre>anyagent ctl console-link</pre>
      </div>
    </div>
  </section>

  <div id="appView" class="hidden">
    <header class="topbar">
      <div class="brand">
        <img src="/icon.svg" alt="">
        <span>AnyAgent Console</span>
        <span id="hubVersion" class="tag mono">v1.0.0</span>
      </div>
      <div class="top-metrics">
        <span class="pill" title="Real-time EventBus SSE stream"><span id="sseDot" class="dot warn"></span><span id="sseLabel">Connecting</span></span>
        <span class="pill" id="fleetSummaryPill">0/0 workers</span>
        <button type="button" id="pauseBtn" class="btn sm warn">Pause Hub</button>
        <button type="button" id="panicBtn" class="btn sm danger">PANIC STOP</button>
        <button type="button" id="logoutBtn" class="btn sm">Sign Out</button>
      </div>
    </header>

    <nav class="tabs" role="tablist" aria-label="Console views">
      <button role="tab" data-tab="fleet" aria-selected="true">1 · Fleet &amp; Join</button>
      <button role="tab" data-tab="arena" aria-selected="false">2 · Council &amp; Pipelines</button>
      <button role="tab" data-tab="runs" aria-selected="false">3 · Live Runs &amp; PTY</button>
      <button role="tab" data-tab="vault" aria-selected="false">4 · Memory &amp; Cron</button>
      <button role="tab" data-tab="governance" aria-selected="false">5 · Governance &amp; Privacy <span id="govBadge" class="badge-count hidden">0</span></button>
      <button role="tab" data-tab="tokens" aria-selected="false">6 · Clients &amp; Tokens</button>
      <button role="tab" data-tab="audit" aria-selected="false">7 · Audit</button>
      <button role="tab" data-tab="settings" aria-selected="false">8 · Wakeup &amp; Auth</button>
    </nav>

    <main class="container">
      <!-- TAB 1: FLEET & JOIN QR -->
      <section id="tab-fleet" class="stack" role="tabpanel">
        <div class="card">
          <h2>
            <span>Fleet Topology</span>
            <button type="button" id="genJoinBtn" class="btn primary sm">+ Pair New Worker (QR &amp; URI)</button>
          </h2>
          <div id="joinOfferPanel" class="card hidden" style="margin-bottom:14px;background:var(--panel-2)">
            <div class="row" style="align-items:flex-start;gap:18px">
              <div id="joinQrBox" class="qr-box"></div>
              <div class="stack" style="flex:1;min-width:240px">
                <h3>Single-Use Ed25519-Pinned Join Offer</h3>
                <label class="field">Join Command (with curated recipes)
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
      </section>

      <!-- TAB 2: MULTI-MODEL COUNCIL, PIPELINES & FAILOVER -->
      <section id="tab-arena" class="stack hidden" role="tabpanel">
        <div class="card stack">
          <h2>
            <span>Multi-Model Council &amp; Consensus Judge</span>
            <span class="muted" style="font-size:12px;font-weight:400">Ask Claude, Codex, Gemini &amp; local Ollama in parallel — compare side-by-side</span>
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
            <label class="field">Council Prompt
              <textarea id="councilPrompt" placeholder="Ask a hard architecture, debugging, or review question across all selected models..." required></textarea>
            </label>
            <div class="row">
              <button type="submit" id="councilRunBtn" class="btn primary">Run Multi-Model Council</button>
              <button type="button" id="fallbackRunBtn" class="btn">Run as Failover Chain (1st Healthy Wins)</button>
              <label class="row" style="font-size:12px"><input id="councilWorktree" type="checkbox" style="width:auto"> Isolated Git Worktrees + Diff</label>
              <span id="councilStatus" class="muted"></span>
            </div>
          </form>
          <div id="councilOutput" class="stack"></div>
        </div>

        <div class="card stack">
          <h2>
            <span>Cross-Model Pipeline (Chain Models Across Machines)</span>
            <button type="button" id="pipePresetBtn" class="btn sm">Load 2-Step Review Preset</button>
          </h2>
          <form id="pipelineForm" class="stack">
            <label class="field">Initial Input (referenced as {{input}})
              <textarea id="pipeInput" placeholder="Paste code, logs, or task spec..." required></textarea>
            </label>
            <label class="field">Pipeline Steps JSON (templates: {{input}}, {{prev}}, {{step.1}})
              <textarea id="pipeSteps" class="mono">[{"name":"Draft / Analyze","agent":"route","prompt":"Analyze and propose a solution for:\n{{input}}"},{"name":"Independent Peer Review","agent":"route","prompt":"Critique and refine this solution:\n{{prev}}"}]</textarea>
            </label>
            <div class="row">
              <button type="submit" class="btn primary sm">Run Pipeline</button>
              <span id="pipeStatus" class="muted"></span>
            </div>
          </form>
          <div id="pipeOutput" class="stack"></div>
        </div>
      </section>

      <!-- TAB 3: TASK LAUNCHER & LIVE RUNS -->
      <section id="tab-runs" class="stack hidden" role="tabpanel">
        <div class="card">
          <h2>Task Launcher <span class="muted" style="font-size:12px;font-weight:400">Shortcut: press / to focus</span></h2>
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
              <button type="submit" class="btn primary">Launch Task</button>
              <span id="launchFeedback" class="muted"></span>
            </div>
          </form>
        </div>

        <div class="grid-2">
          <div class="card">
            <h2>Live &amp; Recent Runs</h2>
            <div style="overflow-x:auto">
              <table>
                <thead><tr><th>Task</th><th>Agent</th><th>Status</th><th>Actions</th></tr></thead>
                <tbody id="tasksTableBody"></tbody>
              </table>
            </div>
          </div>
          <div class="card stack">
            <h2 id="inspectorTitle">Live Task Inspector</h2>
            <div id="inspectorMeta" class="muted mono">Select any task to stream live stdout/stderr, send PTY input, or view diffs.</div>
            <div id="inspectorLog" class="terminal" aria-live="polite"></div>
            <form id="ptyInputForm" class="row hidden">
              <input id="ptyInputField" placeholder="Send stdin/nudge to running session..." style="flex:1">
              <button type="submit" class="btn sm primary">Send</button>
              <button type="button" id="ptyCtrlCBtn" class="btn sm danger">Ctrl+C</button>
            </form>
          </div>
        </div>
      </section>

      <!-- TAB 4: SHARED MEMORY VAULT & SCHEDULED CRON AUTOMATIONS -->
      <section id="tab-vault" class="stack hidden" role="tabpanel">
        <div class="grid-2">
          <div class="card stack">
            <h2>Vendor-Neutral Shared Memory Vault</h2>
            <p class="muted" style="margin:0;font-size:12px">Saved locally in SQLite and accessible via MCP (<code>anyagent_memory</code>) from Claude, ChatGPT, Cursor, Codex &amp; Ollama — zero cloud lock-in.</p>
            <form id="memoryForm" class="stack">
              <div class="grid-2">
                <label class="field">Project <input id="memProject" value="default" required></label>
                <label class="field">Key <input id="memKey" placeholder="e.g. architecture-stack" required></label>
              </div>
              <label class="field">Tags (comma-separated) <input id="memTags" placeholder="backend, postgres, conventions"></label>
              <label class="field">Memory Value <textarea id="memValue" placeholder="Key decision, convention, or context every AI model should know..." required></textarea></label>
              <button type="submit" class="btn primary sm">Save to Shared Vault</button>
            </form>
            <div class="row">
              <input id="memSearch" placeholder="Search memories..." style="flex:1">
              <button type="button" id="memSearchBtn" class="btn sm">Search</button>
            </div>
            <div id="memoriesList" class="stack"></div>
          </div>

          <div class="card stack">
            <h2>Scheduled Agent Automations (Local Cron)</h2>
            <p class="muted" style="margin:0;font-size:12px">Run recurring tasks, councils, or failovers directly on your local machines and wake up only when needed.</p>
            <form id="schedForm" class="stack">
              <div class="grid-2">
                <label class="field">Job Name <input id="schedName" placeholder="Morning Repo Health" required></label>
                <label class="field">Cron (5-field) <input id="schedCron" value="0 9 * * 1-5" class="mono" required></label>
              </div>
              <div class="grid-2">
                <label class="field">Kind
                  <select id="schedKind">
                    <option value="task">Single Agent Task</option>
                    <option value="council">Multi-Model Council</option>
                    <option value="fallback">Failover Chain</option>
                  </select>
                </label>
                <label class="field">Agent(s) <input id="schedAgent" value="route" placeholder="route or claude,ollama"></label>
              </div>
              <label class="field">Prompt <textarea id="schedPrompt" placeholder="Summarize git status, failing tests, and open TODOs." required></textarea></label>
              <button type="submit" class="btn primary sm">+ Add Scheduled Automation</button>
            </form>
            <div id="schedulesList" class="stack"></div>
          </div>
        </div>
      </section>

      <!-- TAB 5: WYSIWYS GOVERNANCE INBOX & PRIVACY SHIELD -->
      <section id="tab-governance" class="stack hidden" role="tabpanel">
        <div class="card">
          <h2>
            <span>Pending Task Approvals</span>
            <div class="row">
              <span class="muted" style="font-size:12px">Injection Firewall:</span>
              <select id="injectionModeSelect" style="width:auto" title="Auto-quarantine poisoned MCP tools &amp; block cross-agent prompt injection">
                <option value="quarantine">quarantine + block high</option>
                <option value="block">block all</option>
                <option value="warn">warn only</option>
                <option value="off">off</option>
              </select>
              <span class="muted" style="font-size:12px">Privacy Shield:</span>
              <select id="privacyModeSelect" style="width:auto" title="Protect secrets before sending prompts to cloud models">
                <option value="pseudonymize">pseudonymize (reversible)</option>
                <option value="redact">redact (cloud)</option>
                <option value="local_only">local_only</option>
                <option value="block">block secrets</option>
                <option value="warn">warn only</option>
                <option value="off">off</option>
              </select>
              <span class="muted" style="font-size:12px">Approval Mode:</span>
              <select id="approvalModeSelect" style="width:auto">
                <option value="off">off</option>
                <option value="mcp">mcp</option>
                <option value="always">always</option>
              </select>
            </div>
          </h2>
          <div id="approvalsList" class="stack"></div>
        </div>

        <div class="card">
          <h2>Quarantined Agent Reviews (WYSIWYS Definition Diffs)</h2>
          <div id="reviewsList" class="stack"></div>
        </div>

        <div class="card stack">
          <h2>
            <span>Ed25519 Verifiable Execution Receipt Chain</span>
            <button type="button" id="verifyReceiptsBtn" class="btn sm primary">Verify Chain Integrity</button>
          </h2>
          <div id="receiptChainStatus" class="mono muted">Checking cryptographic hash chain...</div>
        </div>

        <div class="card stack">
          <h2>Declarative Approval Policies</h2>
          <form id="policyForm" class="grid-3">
            <label class="field">Priority <input id="polPriority" type="number" value="50"></label>
            <label class="field">Surface <input id="polSurface" value="mcp" placeholder="* | mcp | a2a | console"></label>
            <label class="field">Agent Pattern <input id="polAgent" value="*" placeholder="* or shell* or claude@gpu"></label>
            <label class="field">Principal Pattern <input id="polPrincipal" value="*" placeholder="* or token:cursor"></label>
            <label class="field">Action
              <select id="polAction">
                <option value="require_approval">require_approval</option>
                <option value="allow">allow</option>
                <option value="deny">deny</option>
              </select>
            </label>
            <label class="field">Description <input id="polDesc" placeholder="Require approval for prod shell"></label>
            <div class="row" style="grid-column:1/-1"><button type="submit" class="btn primary sm">+ Add Policy Rule</button></div>
          </form>
          <div style="overflow-x:auto">
            <table>
              <thead><tr><th>Priority</th><th>Surface</th><th>Agent</th><th>Principal</th><th>Action</th><th></th></tr></thead>
              <tbody id="policiesBody"></tbody>
            </table>
          </div>
        </div>
      </section>

      <!-- TAB 4: TOKENS & CLIENT CONFIG WIZARD -->
      <section id="tab-tokens" class="stack hidden" role="tabpanel">
        <div class="grid-2">
          <div class="card stack">
            <h2>Mint Scoped Token (node_id-bound)</h2>
            <form id="tokenForm" class="stack">
              <label class="field">Token Label <input id="tokLabel" placeholder="e.g. cursor-laptop" required></label>
              <label class="field">Allowed Agents (comma-separated, or * for all) <input id="tokAgents" value="*"></label>
              <div class="row">
                <label class="row" style="font-size:13px"><input id="tokReadonly" type="checkbox" style="width:auto"> Read-only</label>
                <label class="row" style="font-size:13px"><input id="tokAllowCtx" type="checkbox" style="width:auto"> Allow operator context.md</label>
              </div>
              <button type="submit" class="btn primary sm">Create Scoped Token</button>
            </form>
            <div id="mintedTokenBox" class="card hidden" style="background:var(--panel-2)">
              <div class="muted" style="font-size:12px">Shown ONCE — copy now:</div>
              <div class="row" style="margin-top:6px">
                <input id="mintedTokenVal" readonly class="mono" style="flex:1">
                <button type="button" id="copyMintedBtn" class="btn sm primary">Copy</button>
              </div>
            </div>
            <table>
              <thead><tr><th>Label</th><th>Scope</th><th>Flags</th><th></th></tr></thead>
              <tbody id="tokensBody"></tbody>
            </table>
          </div>

          <div class="card stack">
            <h2>1-Click Client Config Wizard</h2>
            <div class="grid-2">
              <label class="field">Client
                <select id="wizardClient">
                  <option value="claude">Claude Code (~/.claude.json)</option>
                  <option value="claude_desktop">Claude Desktop (MCP Connector)</option>
                  <option value="chatgpt">ChatGPT (Remote MCP + OpenAPI /openapi.json)</option>
                  <option value="cursor">Cursor (~/.cursor/mcp.json)</option>
                  <option value="codex">OpenAI Codex CLI</option>
                  <option value="goose">Goose MCP</option>
                  <option value="a2a">A2A v1.0+ / OAuth 2.1 Discovery</option>
                </select>
              </label>
              <label class="field">MCP Tool Exposure Mode
                <select id="wizardMode">
                  <option value="smart">smart (default, &lt;1,500 tokens)</option>
                  <option value="compact">compact (O(1) 4-5 static tools)</option>
                  <option value="explicit">explicit (legacy full surface)</option>
                </select>
              </label>
            </div>
            <pre id="wizardSnippet" class="terminal"></pre>
            <div class="row"><button type="button" id="copyWizardBtn" class="btn sm primary">Copy Config Snippet</button></div>
          </div>
        </div>
      </section>

      <!-- TAB 5: AUDIT EXPLORER -->
      <section id="tab-audit" class="stack hidden" role="tabpanel">
        <div class="card stack">
          <h2>Searchable Audit Explorer</h2>
          <div class="row">
            <input id="auditSearch" placeholder="Filter by token, tool, agent, node, taskId..." style="flex:1;min-width:220px">
            <select id="auditOutcome" style="width:auto">
              <option value="all">All outcomes</option>
              <option value="ok">ok</option>
              <option value="denied">denied</option>
              <option value="error">error</option>
            </select>
            <button type="button" id="auditRefreshBtn" class="btn sm">Refresh</button>
          </div>
          <div style="overflow-x:auto">
            <table>
              <thead><tr><th>Time</th><th>Token</th><th>Tool</th><th>Target</th><th>Outcome</th><th>Latency</th></tr></thead>
              <tbody id="auditBody"></tbody>
            </table>
          </div>
        </div>
      </section>

      <!-- TAB 6: WAKEUP & AUTH SETTINGS -->
      <section id="tab-settings" class="stack hidden" role="tabpanel">
        <div class="grid-2">
          <div class="card stack">
            <h2>Operator Session &amp; Passkeys</h2>
            <div id="sessionInfo" class="mono muted"></div>
            <div class="row">
              <button type="button" id="registerPasskeyBtn" class="btn sm">Register WebAuthn Passkey</button>
              <button type="button" id="enablePushBtn" class="btn sm">Enable Browser Web Push</button>
            </div>
            <div id="passkeysList" class="muted mono"></div>
          </div>
          <div class="card stack">
            <h2>Configured Wakeup Channels</h2>
            <div id="wakeupChannels" class="stack"></div>
            <p class="muted" style="font-size:12px;margin:0">Configure via Hub env vars: <code>NTFY_URL</code>, <code>GOTIFY_URL</code>+<code>GOTIFY_TOKEN</code>, <code>DISCORD_WEBHOOK_URL</code>, <code>SLACK_WEBHOOK_URL</code>, or <code>BOT_TOKEN</code>.</p>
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
        <button type="button" id="confirmPanicBtn" class="btn danger">Confirm PANIC STOP</button>
      </div>
    </div>
  </div>

  <div id="toast" class="toast hidden" role="status" aria-live="polite"></div>
  <script src="/app.js" defer></script>
</body>
</html>`;

export const CONSOLE_JS = `(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  let state = null;
  let authInfo = null;
  let selectedTaskId = null;
  let lastMintedToken = '';
  let sse = null;
  const liveBuffers = new Map();

  function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  let toastTimer = null;
  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 3500);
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
    if (res.status === 401 && path !== '/api/auth/me') {
      showLogin();
      throw new Error(data.error || 'Session expired');
    }
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    return data;
  }

  function showLogin() {
    if (sse) { sse.close(); sse = null; }
    $('appView').classList.add('hidden');
    $('loginView').classList.remove('hidden');
    if (authInfo?.hasPasskeys && window.PublicKeyCredential) {
      $('passkeyLoginBtn').classList.remove('hidden');
    }
  }

  function showApp() {
    $('loginView').classList.add('hidden');
    $('appView').classList.remove('hidden');
  }

  function switchTab(name) {
    document.querySelectorAll('nav.tabs button').forEach((b) => {
      b.setAttribute('aria-selected', b.dataset.tab === name ? 'true' : 'false');
    });
    document.querySelectorAll('main > section[role="tabpanel"]').forEach((sec) => {
      sec.classList.toggle('hidden', sec.id !== 'tab-' + name);
    });
    if (name === 'audit') void loadAudit();
    if (name === 'tokens') renderWizard();
  }

  function renderFormattedOutput(text) {
    const raw = String(text || '');
    if (!raw) return '<span class="muted">(no output yet)</span>';
    const isDiff = /^(diff --git |@@ |\\+\\+\\+ |--- )/m.test(raw);
    if (!isDiff) return esc(raw);
    return raw.split('\\n').map((line) => {
      if (line.startsWith('+') && !line.startsWith('+++')) return '<span class="diff-add">' + esc(line) + '</span>';
      if (line.startsWith('-') && !line.startsWith('---')) return '<span class="diff-del">' + esc(line) + '</span>';
      if (line.startsWith('@@') || line.startsWith('diff --git')) return '<span class="diff-hunk">' + esc(line) + '</span>';
      return esc(line);
    }).join('\\n');
  }

  function renderOverview() {
    if (!state) return;
    $('hubVersion').textContent = 'v' + (state.version || '1.0.0');
    const onlineWorkers = state.workers.filter((w) => w.online).length;
    const totalSlots = state.workers.reduce((s, w) => s + (w.online ? w.maxConcurrency : 0), 0);
    const activeSlots = state.workers.reduce((s, w) => s + (w.activeSlots || 0), 0);
    $('fleetSummaryPill').textContent = onlineWorkers + '/' + state.workers.length + ' workers · ' + activeSlots + '/' + totalSlots + ' slots';

    const pauseBtn = $('pauseBtn');
    pauseBtn.textContent = state.paused ? 'Resume Hub' : 'Pause Hub';
    pauseBtn.className = state.paused ? 'btn sm primary' : 'btn sm warn';

    const govTotal = (state.pendingApprovals?.length || 0) + (state.pendingReviews?.length || 0);
    const govBadge = $('govBadge');
    govBadge.textContent = String(govTotal);
    govBadge.classList.toggle('hidden', govTotal === 0);

    // 1. Workers topology cards
    const wg = $('workersGrid');
    if (state.workers.length === 0) {
      wg.innerHTML = '<div class="muted">No paired workers yet. Click <strong>+ Pair New Worker</strong> above to generate a Join QR &amp; URI.</div>';
    } else {
      wg.innerHTML = state.workers.map((w) => {
        const wAgents = state.agents.filter((a) => a.nodeId === w.nodeId);
        const pct = Math.min(100, Math.round(((w.activeSlots || 0) / Math.max(1, w.maxConcurrency || 1)) * 100));
        const agentRows = wAgents.map((a) => (
          '<div class="row between" style="padding:4px 0;border-top:1px solid var(--border)">' +
            '<span><strong>' + esc(a.name) + '</strong> <span class="tag ' + esc(a.driver) + '">' + esc(a.driver) + '</span> <span class="tag">' + esc(a.sandbox) + '</span></span>' +
            '<span class="muted mono">c=' + esc(a.concurrency) + (a.resourceLock ? ' lock:' + esc(a.resourceLock) : '') + '</span>' +
          '</div>'
        )).join('');
        return '<div class="card" style="background:var(--panel-2)">' +
          '<div class="row between"><strong><span class="dot ' + (w.online ? 'on' : 'off') + '"></span> ' + esc(w.alias) + '</strong>' +
          '<button class="btn sm danger" data-revoke-node="' + esc(w.nodeId) + '">Revoke</button></div>' +
          '<div class="muted mono">' + esc(w.nodeId) + ' · slots ' + (w.activeSlots || 0) + '/' + (w.maxConcurrency || 1) + '</div>' +
          '<div class="slot-bar"><div class="slot-fill" style="width:' + pct + '%"></div></div>' +
          (agentRows || '<div class="muted" style="font-size:12px">No approved agents declared</div>') +
        '</div>';
      }).join('');
    }

    // 2. Launcher + Council agent selectors
    const sel = $('launchAgent');
    const prevVal = sel.value;
    sel.innerHTML = '<option value="route">Auto-Route (3-stage hybrid load-aware)</option>' +
      state.agents.map((a) => '<option value="' + esc(a.name + '@' + a.nodeAlias) + '">' + (a.online ? '● ' : '○ ') + esc(a.name + '@' + a.nodeAlias) + ' [' + esc(a.driver) + (a.localPrivate ? ' · local' : ' · cloud') + ']</option>').join('');
    if (prevVal) sel.value = prevVal;

    const cChecks = $('councilAgentChecks');
    const prevChecked = new Set([...cChecks.querySelectorAll('input[type=checkbox]:checked')].map((x) => x.value));
    const onlineAgents = state.agents.filter((a) => a.online);
    cChecks.innerHTML = onlineAgents.length === 0
      ? '<span class="muted">No online agents yet — pair a worker or run <code>anyagent quickstart</code>.</span>'
      : onlineAgents.map((a) => {
        const fq = a.name + '@' + a.nodeAlias;
        const chk = prevChecked.size === 0 || prevChecked.has(fq) ? 'checked' : '';
        return '<label class="pill" style="cursor:pointer"><input type="checkbox" name="councilAgent" value="' + esc(fq) + '" ' + chk + ' style="width:auto"> ' + esc(fq) + ' <span class="muted">(' + (a.localPrivate ? 'local' : 'cloud') + ')</span></label>';
      }).join('');

    const jSel = $('councilJudge');
    const prevJudge = jSel.value;
    jSel.innerHTML = '<option value="">None (side-by-side compare only)</option>' +
      onlineAgents.map((a) => '<option value="' + esc(a.name + '@' + a.nodeAlias) + '">' + esc(a.name + '@' + a.nodeAlias) + '</option>').join('');
    if (prevJudge) jSel.value = prevJudge;

    // Memory Vault & Schedules lists
    renderMemories(state.memories || []);
    const sl = $('schedulesList');
    const scheds = state.schedules || [];
    sl.innerHTML = scheds.length === 0
      ? '<div class="muted">No scheduled automations yet.</div>'
      : scheds.map((j) => (
        '<div class="card" style="background:var(--panel-2)">' +
          '<div class="row between"><strong>' + esc(j.name) + '</strong><span class="mono tag">' + esc(j.cron_expr) + ' · ' + esc(j.kind) + '</span></div>' +
          '<div class="muted" style="font-size:12px;margin:4px 0">Last: ' + esc(j.last_status || 'never') + (j.last_run_at ? ' @ ' + esc(j.last_run_at) : '') + '</div>' +
          (j.last_output ? '<pre class="terminal" style="max-height:90px">' + esc(j.last_output.slice(0, 300)) + '</pre>' : '') +
          '<div class="row" style="margin-top:6px">' +
            '<button class="btn sm primary" data-run-sched="' + esc(j.id) + '">Run Now</button>' +
            '<button class="btn sm" data-toggle-sched="' + esc(j.id) + '" data-enabled="' + (j.enabled ? '0' : '1') + '">' + (j.enabled ? 'Pause' : 'Enable') + '</button>' +
            '<button class="btn sm danger" data-del-sched="' + esc(j.id) + '">Delete</button>' +
          '</div>' +
        '</div>'
      )).join('');

    $('privacyModeSelect').value = state.privacyShieldMode || 'redact';
    if ($('injectionModeSelect')) $('injectionModeSelect').value = state.injectionGuardMode || 'quarantine';
    if ($('receiptChainStatus') && state.receiptChain) {
      const rc = state.receiptChain;
      const checked = rc.checkedCount ?? rc.checked ?? 0;
      $('receiptChainStatus').className = 'mono ' + (rc.valid ? 'st-ok' : 'st-error');
      $('receiptChainStatus').textContent = rc.valid
        ? 'VALID · ' + checked + ' Ed25519-signed hash-chained execution receipt(s) verified'
        : 'TAMPER DETECTED · ' + (rc.reason || 'signature or chain hash mismatch');
    }

    // 3. Tasks table
    const tb = $('tasksTableBody');
    if (state.tasks.length === 0) {
      tb.innerHTML = '<tr><td colspan="4" class="muted">No tasks yet. Launch one above!</td></tr>';
    } else {
      tb.innerHTML = state.tasks.map((t) => {
        if (t.liveLog && !liveBuffers.has(t.task_id)) liveBuffers.set(t.task_id, t.liveLog);
        const active = !['complete', 'failed', 'timeout', 'cancelled'].includes(t.status);
        const isSel = selectedTaskId === t.task_id;
        return '<tr class="clickable ' + (isSel ? 'selected' : '') + '" data-select-task="' + esc(t.task_id) + '">' +
          '<td><div class="mono">' + esc(t.task_id) + '</div><div class="muted" style="max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(t.intent) + '</div></td>' +
          '<td class="mono">' + esc((t.agent_name || 'unrouted') + (t.nodeAlias ? '@' + t.nodeAlias : '')) + '</td>' +
          '<td><strong class="st-' + esc(t.status) + '">' + esc(t.status) + '</strong></td>' +
          '<td class="row">' +
            (active ? '<button class="btn sm danger" data-cancel-task="' + esc(t.task_id) + '">Cancel</button>' : '<button class="btn sm" data-retry-task="' + esc(t.task_id) + '">Retry</button>') +
          '</td>' +
        '</tr>';
      }).join('');
    }
    renderInspector();

    // 4. Governance Inbox
    $('approvalModeSelect').value = state.approvalMode || 'off';
    const al = $('approvalsList');
    if (!state.pendingApprovals.length) {
      al.innerHTML = '<div class="muted">No tasks awaiting approval.</div>';
    } else {
      al.innerHTML = state.pendingApprovals.map((t) => (
        '<div class="card" style="background:var(--panel-2)">' +
          '<div class="row between"><strong>' + esc(t.agent_name || 'agent') + ' · <span class="mono">' + esc(t.task_id) + '</span></strong>' +
          '<span class="tag">' + esc(t.surface || t.source) + '</span></div>' +
          '<div class="mono" style="margin:6px 0">' + esc(t.intent) + '</div>' +
          '<div class="row">' +
            '<button class="btn sm primary" data-approve="' + esc(t.task_id) + '" data-decision="approve">Approve Once</button>' +
            '<button class="btn sm" data-approve="' + esc(t.task_id) + '" data-decision="trust">Approve &amp; Trust</button>' +
            '<button class="btn sm danger" data-approve="' + esc(t.task_id) + '" data-decision="deny">Deny</button>' +
          '</div>' +
        '</div>'
      )).join('');
    }

    const rl = $('reviewsList');
    if (!state.pendingReviews.length) {
      rl.innerHTML = '<div class="muted">No quarantined agent definitions. All pins match.</div>';
    } else {
      rl.innerHTML = state.pendingReviews.map((r) => (
        '<div class="card" style="background:var(--panel-2)">' +
          '<div class="row between"><strong>' + esc(r.name) + '@' + esc(r.nodeAlias) + '</strong>' +
          '<span class="mono muted">' + (Array.isArray(r.changed) && r.changed.length ? 'changed: ' + esc(r.changed.join(', ')) + ' · ' : '') + 'hash ' + esc((r.definitionHash || '').slice(0, 12)) + '…</span></div>' +
          '<div class="diff-grid" style="margin:8px 0">' +
            '<div><div class="muted" style="font-size:11px">Previously Approved</div><pre class="terminal">' + esc(JSON.stringify(r.before || '(new agent)', null, 2)) + '</pre></div>' +
            '<div><div class="muted" style="font-size:11px">Proposed Definition</div><pre class="terminal">' + esc(JSON.stringify(r.after, null, 2)) + '</pre></div>' +
          '</div>' +
          '<div class="row">' +
            '<button class="btn sm primary" data-review-id="' + esc(r.id) + '" data-review-hash="' + esc(r.definitionHash) + '" data-review-action="approve">Approve Pin</button>' +
            '<button class="btn sm danger" data-review-id="' + esc(r.id) + '" data-review-hash="' + esc(r.definitionHash) + '" data-review-action="reject">Reject &amp; Keep Quarantined</button>' +
          '</div>' +
        '</div>'
      )).join('');
    }

    $('policiesBody').innerHTML = state.policies.length === 0
      ? '<tr><td colspan="6" class="muted">No custom declarative rules (using global mode).</td></tr>'
      : state.policies.map((p) => (
        '<tr><td class="mono">' + esc(p.priority) + '</td><td class="mono">' + esc(p.surface) + '</td><td class="mono">' + esc(p.agent_pattern) + '</td><td class="mono">' + esc(p.principal_pattern) + '</td><td><span class="tag">' + esc(p.action) + '</span></td>' +
        '<td><button class="btn sm danger" data-del-policy="' + esc(p.id) + '">Delete</button></td></tr>'
      )).join('');

    // 5. Tokens table
    $('tokensBody').innerHTML = state.tokens.length === 0
      ? '<tr><td colspan="4" class="muted">No scoped tokens minted yet.</td></tr>'
      : state.tokens.map((t) => (
        '<tr><td><strong>' + esc(t.token) + '</strong></td><td class="mono">' + esc(Array.isArray(t.agents) ? t.agents.join(', ') : '*') + '</td>' +
        '<td>' + (t.readonly ? '<span class="tag">readonly</span> ' : '') + (t.allowContext ? '<span class="tag">context</span>' : '') + '</td>' +
        '<td><button class="btn sm danger" data-del-token="' + esc(t.token) + '">Revoke</button></td></tr>'
      )).join('');

    // 6. Wakeup channels & passkeys
    const wc = state.wakeupPlugins || {};
    $('wakeupChannels').innerHTML = Object.entries(wc).map(([name, on]) => (
      '<div class="row between"><span>' + esc(name) + '</span><span class="pill"><span class="dot ' + (on ? 'on' : 'off') + '"></span>' + (on ? 'enabled' : 'off') + '</span></div>'
    )).join('');
    $('passkeysList').textContent = state.passkeys?.length
      ? 'Registered passkeys: ' + state.passkeys.map((p) => p.label).join(', ')
      : 'No WebAuthn passkeys registered yet (optional; requires HTTPS or localhost).';
    renderWizard();
  }

  function renderInspector() {
    if (!state || !selectedTaskId) return;
    const t = state.tasks.find((x) => x.task_id === selectedTaskId);
    if (!t) return;
    $('inspectorTitle').textContent = 'Inspector · ' + t.task_id;
    $('inspectorMeta').textContent = (t.agent_name || 'unrouted') + (t.nodeAlias ? '@' + t.nodeAlias : '') + ' · ' + t.status + (t.conversation_session_id ? ' · session:' + t.conversation_session_id : '');
    const buf = liveBuffers.get(t.task_id) || '';
    const combined = [buf, t.result_summary && !buf.includes(t.result_summary) ? t.result_summary : '', t.error ? 'ERROR: ' + t.error : ''].filter(Boolean).join('\\n');
    $('inspectorLog').innerHTML = renderFormattedOutput(combined);
    $('inspectorLog').scrollTop = $('inspectorLog').scrollHeight;
    $('ptyInputForm').classList.toggle('hidden', t.status !== 'running');
  }

  function renderMemories(items) {
    const ml = $('memoriesList');
    ml.innerHTML = !items || items.length === 0
      ? '<div class="muted">No shared memories yet. Save decisions here or call <code>anyagent_memory</code> from Claude/ChatGPT!</div>'
      : items.map((m) => (
        '<div class="card" style="background:var(--panel-2)">' +
          '<div class="row between"><strong><span class="tag">' + esc(m.project) + '</span> ' + esc(m.key) + '</strong>' +
          '<button class="btn sm danger" data-del-mem="' + esc(m.id) + '">Delete</button></div>' +
          '<div style="margin:6px 0;white-space:pre-wrap">' + esc(m.value) + '</div>' +
          '<div class="muted mono" style="font-size:11px">' + (m.tags?.length ? '#' + esc(m.tags.join(' #')) + ' · ' : '') + 'via ' + esc(m.source) + '</div>' +
        '</div>'
      )).join('');
  }

  function renderWizard() {
    if (!state) return;
    const client = $('wizardClient').value;
    const mode = $('wizardMode').value;
    const endpoint = state.mcpEndpoint + (mode !== 'smart' ? '?mode=' + mode : '');
    const base = state.mcpEndpoint.replace(/\\/mcp$/, '');
    const tok = lastMintedToken || '<YOUR_MCP_OR_SCOPED_TOKEN>';
    let out = '';
    if (client === 'claude') {
      out = JSON.stringify({ mcpServers: { anyagent: { type: 'http', url: endpoint, headers: { Authorization: 'Bearer ' + tok } } } }, null, 2);
    } else if (client === 'claude_desktop') {
      out = '# Claude Desktop -> Settings -> Connectors -> Add Custom MCP Connector\\nURL: ' + endpoint + '\\nAuth: OAuth 2.1 (auto-discovered via /.well-known/oauth-protected-resource) or Bearer ' + tok;
    } else if (client === 'chatgpt') {
      out = '# Option A — ChatGPT Remote MCP Connector (Developer Mode / Plus / Pro)\\nMCP Server URL: ' + endpoint + '\\nAuth: OAuth 2.1 (auto-discovered) or Bearer ' + tok + '\\n\\n# Option B — Custom GPT Actions (OpenAPI 3.1 Schema)\\nImport OpenAPI URL: ' + base + '/openapi.json\\nAuthentication: API Key -> Bearer -> ' + tok;
    } else if (client === 'cursor') {
      out = JSON.stringify({ mcpServers: { anyagent: { url: endpoint, headers: { Authorization: 'Bearer ' + tok } } } }, null, 2);
    } else if (client === 'codex') {
      out = 'codex mcp add anyagent --url ' + endpoint + ' --bearer-token-env ANYAGENT_MCP_TOKEN';
    } else if (client === 'goose') {
      out = 'extensions:\\n  anyagent:\\n    type: streamable_http\\n    uri: ' + endpoint + '\\n    headers:\\n      Authorization: "Bearer ' + tok + '"';
    } else {
      out = '# MCP Server Card (SEP-2127)\\ncurl ' + base + '/.well-known/mcp/server-card.json\\n\\n# OpenAPI 3.1 Schema (ChatGPT / REST)\\ncurl ' + base + '/openapi.json\\n\\n# OAuth 2.1 Protected Resource Metadata (RFC 9728)\\ncurl ' + base + '/.well-known/oauth-protected-resource\\n\\n# Ed25519 JWS-Signed A2A Agent Card + JWKS\\ncurl ' + base + '/.well-known/agent-card.json\\ncurl ' + base + '/.well-known/jwks.json';
    }
    $('wizardSnippet').textContent = out;
  }

  async function refreshOverview() {
    state = await api('/api/overview');
    if (!selectedTaskId && state.tasks.length > 0) selectedTaskId = state.tasks[0].task_id;
    renderOverview();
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
      '<tr><td class="mono muted">' + esc((r.t || r.ts || '').slice(11, 19)) + '</td><td class="mono">' + esc(r.token) + '</td><td class="mono">' + esc(r.tool) + '</td>' +
      '<td class="mono">' + esc((r.agent || '-') + (r.node ? '@' + r.node : '')) + '</td>' +
      '<td class="st-' + esc(r.outcome) + '">' + esc(r.outcome) + '</td><td class="mono">' + esc(r.duration_ms ?? r.durationMs ?? 0) + 'ms</td></tr>'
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
        liveBuffers.set(taskId, (liveBuffers.get(taskId) || '') + text);
        if (selectedTaskId === taskId) renderInspector();
      } catch {}
    });
    for (const evtName of ['task.state_changed', 'approval.changed', 'worker.presence', 'agent.quarantined', 'fleet.changed', 'hub.paused_changed']) {
      sse.addEventListener(evtName, () => { void refreshOverview(); });
    }
  }

  // Event wiring
  document.querySelectorAll('nav.tabs button').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') $('panicModal').classList.add('hidden');
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
    if (e.key === '/') { e.preventDefault(); switchTab('runs'); $('launchIntent').focus(); }
    const tabOrder = ['fleet', 'arena', 'runs', 'vault', 'governance', 'tokens', 'audit', 'settings'];
    const idx = parseInt(e.key, 10) - 1;
    if (idx >= 0 && idx < tabOrder.length) switchTab(tabOrder[idx]);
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

  $('logoutBtn').addEventListener('click', async () => {
    await api('/auth/logout', { method: 'POST' }).catch(() => {});
    showLogin();
  });

  $('pauseBtn').addEventListener('click', async () => {
    const ep = state?.paused ? '/api/resume' : '/api/pause';
    await api(ep, { method: 'POST' });
    toast(state?.paused ? 'Hub resumed' : 'Hub paused');
    await refreshOverview();
  });

  $('panicBtn').addEventListener('click', () => $('panicModal').classList.remove('hidden'));
  $('cancelPanicBtn').addEventListener('click', () => $('panicModal').classList.add('hidden'));
  $('confirmPanicBtn').addEventListener('click', async () => {
    $('panicModal').classList.add('hidden');
    const r = await api('/api/panic', { method: 'POST' });
    toast('PANIC STOP: cancelled ' + r.cancelled + ' task(s), killed ' + r.killed + ' process(es)');
    await refreshOverview();
  });

  $('genJoinBtn').addEventListener('click', async () => {
    const offer = await api('/api/pair', { method: 'POST', body: {} });
    $('joinOfferPanel').classList.remove('hidden');
    $('joinQrBox').innerHTML = offer.qrSvg;
    $('joinUriInput').value = offer.uri;
    $('joinCmdInput').value = 'anyagent worker join ' + offer.uri + ' --recipe ollama,codex';
    $('joinMeta').textContent = 'FP: ' + offer.hubFingerprint.slice(0, 16) + '… · expires ' + offer.expiresAt;
  });

  $('copyJoinCmdBtn').addEventListener('click', () => { navigator.clipboard?.writeText($('joinCmdInput').value); toast('Join command copied'); });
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

  $('ptyInputForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!selectedTaskId) return;
    await api('/api/tasks/' + encodeURIComponent(selectedTaskId) + '/input', { method: 'POST', body: { data: $('ptyInputField').value + '\\n' } });
    $('ptyInputField').value = '';
    toast('Sent input to running session');
  });

  $('ptyCtrlCBtn').addEventListener('click', async () => {
    if (!selectedTaskId) return;
    await api('/api/tasks/' + encodeURIComponent(selectedTaskId) + '/input', { method: 'POST', body: { data: '\\x03' } });
    toast('Sent Ctrl+C');
  });

  $('approvalModeSelect').addEventListener('change', async () => {
    try {
      await api('/api/approvals/mode', { method: 'POST', body: { mode: $('approvalModeSelect').value } });
      toast('Approval mode updated');
    } catch (err) { toast(err.message); }
  });

  $('privacyModeSelect').addEventListener('change', async () => {
    try {
      await api('/api/privacy/mode', { method: 'POST', body: { mode: $('privacyModeSelect').value } });
      toast('Privacy Shield updated: ' + $('privacyModeSelect').value);
    } catch (err) { toast(err.message); }
  });

  $('injectionModeSelect')?.addEventListener('change', async () => {
    try {
      await api('/api/injection/mode', { method: 'POST', body: { mode: $('injectionModeSelect').value } });
      toast('Injection Firewall updated: ' + $('injectionModeSelect').value);
    } catch (err) { toast(err.message); }
  });

  $('verifyReceiptsBtn')?.addEventListener('click', async () => {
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

  $('councilForm').addEventListener('submit', async (e) => {
    e.preventDefault();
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
          worktree: $('councilWorktree').checked,
        },
      });
      $('councilStatus').textContent = 'Done (' + res.status + ' · ' + res.durationMs + 'ms)';
      let html = '';
      if (res.synthesis) {
        html += '<div class="card" style="border-color:var(--accent);background:var(--panel-2)"><h3>Consensus Judge Verdict · ' + esc(res.synthesis.agent) + ' (' + res.synthesis.durationMs + 'ms)</h3><pre class="terminal">' + esc(res.synthesis.output || res.synthesis.error || '') + '</pre></div>';
      }
      html += '<div class="grid-2">' + (res.responses || []).map((r) => (
        '<div class="card" style="background:var(--panel-2)"><div class="row between"><strong>' + esc(r.agent) + '</strong><span class="mono st-' + esc(r.status) + '">' + esc(r.status) + ' · ' + r.durationMs + 'ms</span></div><pre class="terminal" style="margin-top:8px">' + esc(r.output || r.error || '(empty)') + '</pre></div>'
      )).join('') + '</div>';
      $('councilOutput').innerHTML = html;
      await refreshOverview();
    } catch (err) {
      $('councilStatus').textContent = 'Error: ' + err.message;
    }
  });

  $('fallbackRunBtn').addEventListener('click', async () => {
    const agents = [...document.querySelectorAll('input[name="councilAgent"]:checked')].map((x) => x.value);
    const prompt = $('councilPrompt').value.trim();
    if (!prompt) { toast('Enter a prompt first'); return; }
    $('councilStatus').textContent = 'Running failover chain...';
    try {
      const res = await api('/api/fallback', {
        method: 'POST',
        body: { prompt, agents, project: $('councilProject').value.trim() || undefined, privacy: $('councilPrivacy').value || undefined },
      });
      $('councilStatus').textContent = res.winner ? 'Winner: ' + res.winner + ' (' + res.durationMs + 'ms)' : 'All agents failed';
      $('councilOutput').innerHTML = '<div class="card" style="background:var(--panel-2)"><h3>Failover Winner: ' + esc(res.winner || 'none') + '</h3><pre class="terminal">' + esc(res.output || JSON.stringify(res.attempts, null, 2)) + '</pre></div>';
      await refreshOverview();
    } catch (err) { $('councilStatus').textContent = 'Error: ' + err.message; }
  });

  $('pipePresetBtn').addEventListener('click', () => {
    const online = (state?.agents || []).filter((a) => a.online);
    const a1 = online[0] ? online[0].name + '@' + online[0].nodeAlias : 'route';
    const a2 = online[1] ? online[1].name + '@' + online[1].nodeAlias : a1;
    $('pipeSteps').value = JSON.stringify([
      { name: 'Step 1 · Draft & Analyze', agent: a1, prompt: 'Solve and explain clearly:\\n{{input}}' },
      { name: 'Step 2 · Independent Critique & Polish', agent: a2, prompt: 'Critique and improve this draft:\\n{{prev}}' },
    ], null, 2);
  });

  $('pipelineForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('pipeStatus').textContent = 'Executing pipeline...';
    try {
      const steps = JSON.parse($('pipeSteps').value);
      const res = await api('/api/pipeline', { method: 'POST', body: { input: $('pipeInput').value, steps } });
      $('pipeStatus').textContent = 'Pipeline ' + res.status + ' (' + res.durationMs + 'ms)';
      $('pipeOutput').innerHTML = (res.steps || []).map((s) => (
        '<div class="card" style="background:var(--panel-2)"><div class="row between"><strong>#' + s.step + ' ' + esc(s.name) + ' · ' + esc(s.agent) + '</strong><span class="mono st-' + esc(s.status) + '">' + esc(s.status) + ' · ' + s.durationMs + 'ms</span></div><pre class="terminal" style="margin-top:6px">' + esc(s.output || s.error || '') + '</pre></div>'
      )).join('');
      await refreshOverview();
    } catch (err) { $('pipeStatus').textContent = 'Error: ' + err.message; }
  });

  $('memoryForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/memory', {
        method: 'POST',
        body: { project: $('memProject').value, key: $('memKey').value, tags: $('memTags').value, value: $('memValue').value },
      });
      $('memKey').value = '';
      $('memValue').value = '';
      toast('Saved to Shared Memory Vault');
      await refreshOverview();
    } catch (err) { toast(err.message); }
  });

  $('memSearchBtn').addEventListener('click', async () => {
    const q = encodeURIComponent($('memSearch').value || '');
    const data = await api('/api/memory?q=' + q);
    renderMemories(data.items || []);
  });

  $('schedForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const agents = $('schedAgent').value.split(',').map((s) => s.trim()).filter(Boolean);
      await api('/api/schedules', {
        method: 'POST',
        body: {
          name: $('schedName').value,
          cronExpr: $('schedCron').value,
          kind: $('schedKind').value,
          payload: { agent: agents[0] || 'route', agents, intent: $('schedPrompt').value, prompt: $('schedPrompt').value },
        },
      });
      $('schedName').value = '';
      $('schedPrompt').value = '';
      toast('Scheduled automation created');
      await refreshOverview();
    } catch (err) { toast(err.message); }
  });

  $('policyForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/policies', {
        method: 'POST',
        body: {
          priority: parseInt($('polPriority').value, 10) || 100,
          surface: $('polSurface').value,
          agentPattern: $('polAgent').value,
          principalPattern: $('polPrincipal').value,
          action: $('polAction').value,
          description: $('polDesc').value,
        },
      });
      toast('Policy rule added');
      await refreshOverview();
    } catch (err) { toast(err.message); }
  });

  $('tokenForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const agentsRaw = $('tokAgents').value.trim();
      const agents = agentsRaw && agentsRaw !== '*' ? agentsRaw.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
      const created = await api('/api/tokens', {
        method: 'POST',
        body: { label: $('tokLabel').value.trim(), agents, readonly: $('tokReadonly').checked, allowContext: $('tokAllowCtx').checked },
      });
      lastMintedToken = created.token;
      $('mintedTokenVal').value = created.token;
      $('mintedTokenBox').classList.remove('hidden');
      $('tokLabel').value = '';
      toast('Minted scoped token');
      await refreshOverview();
    } catch (err) { toast(err.message); }
  });

  $('copyMintedBtn').addEventListener('click', () => { navigator.clipboard?.writeText($('mintedTokenVal').value); toast('Token copied'); });
  $('wizardClient').addEventListener('change', renderWizard);
  $('wizardMode').addEventListener('change', renderWizard);
  $('copyWizardBtn').addEventListener('click', () => { navigator.clipboard?.writeText($('wizardSnippet').textContent); toast('Config snippet copied'); });
  $('auditRefreshBtn').addEventListener('click', () => void loadAudit());
  $('auditSearch').addEventListener('input', () => void loadAudit());
  $('auditOutcome').addEventListener('change', () => void loadAudit());

  $('enablePushBtn').addEventListener('click', async () => {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
      toast('Web Push not supported in this browser context');
      return;
    }
    try {
      const reg = await navigator.serviceWorker.ready;
      const { publicKey } = await api('/api/push/vapid-key');
      const pad = '='.repeat((4 - (publicKey.length % 4)) % 4);
      const raw = atob((publicKey + pad).replace(/-/g, '+').replace(/_/g, '/'));
      const keyBytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes });
      await api('/api/push/subscribe', { method: 'POST', body: sub.toJSON() });
      toast('Web Push notifications enabled');
    } catch (err) {
      toast('Web Push error: ' + err.message);
    }
  });

  // Delegated click handlers for dynamic rows
  document.body.addEventListener('click', async (e) => {
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;
    const revokeNode = target.dataset.revokeNode;
    if (revokeNode) {
      if (!confirm('Revoke worker ' + revokeNode + '?')) return;
      try { await api('/api/workers/' + encodeURIComponent(revokeNode) + '/revoke', { method: 'POST' }); toast('Worker revoked'); await refreshOverview(); } catch (err) { toast(err.message); }
      return;
    }
    const cancelId = target.dataset.cancelTask;
    if (cancelId) {
      e.stopPropagation();
      try { await api('/api/tasks/' + encodeURIComponent(cancelId) + '/cancel', { method: 'POST' }); toast('Task cancelled'); await refreshOverview(); } catch (err) { toast(err.message); }
      return;
    }
    const retryId = target.dataset.retryTask;
    if (retryId) {
      e.stopPropagation();
      try { const r = await api('/api/tasks/' + encodeURIComponent(retryId) + '/retry', { method: 'POST' }); selectedTaskId = r.taskId; toast('Retried as ' + r.taskId); await refreshOverview(); } catch (err) { toast(err.message); }
      return;
    }
    const approveId = target.dataset.approve;
    if (approveId) {
      try { await api('/api/approvals/' + encodeURIComponent(approveId) + '/' + target.dataset.decision, { method: 'POST' }); toast('Approval decision applied'); await refreshOverview(); } catch (err) { toast(err.message); }
      return;
    }
    const reviewId = target.dataset.reviewId;
    if (reviewId) {
      try { await api('/api/reviews/' + reviewId + '/' + target.dataset.reviewAction, { method: 'POST', body: { definitionHash: target.dataset.reviewHash } }); toast('Review ' + target.dataset.reviewAction + 'd'); await refreshOverview(); } catch (err) { toast(err.message); }
      return;
    }
    const delPol = target.dataset.delPolicy;
    if (delPol) {
      try { await api('/api/policies/' + delPol, { method: 'DELETE' }); toast('Policy deleted'); await refreshOverview(); } catch (err) { toast(err.message); }
      return;
    }
    const delTok = target.dataset.delToken;
    if (delTok) {
      try { await api('/api/tokens/' + encodeURIComponent(delTok), { method: 'DELETE' }); toast('Token revoked'); await refreshOverview(); } catch (err) { toast(err.message); }
      return;
    }
    const delMem = target.dataset.delMem;
    if (delMem) {
      try { await api('/api/memory/' + delMem, { method: 'DELETE' }); toast('Memory deleted'); await refreshOverview(); } catch (err) { toast(err.message); }
      return;
    }
    const runSched = target.dataset.runSched;
    if (runSched) {
      try { toast('Running scheduled job...'); const r = await api('/api/schedules/' + encodeURIComponent(runSched) + '/run', { method: 'POST' }); toast('Job ' + r.status); await refreshOverview(); } catch (err) { toast(err.message); }
      return;
    }
    const toggleSched = target.dataset.toggleSched;
    if (toggleSched) {
      try { await api('/api/schedules/' + encodeURIComponent(toggleSched) + '/toggle', { method: 'POST', body: { enabled: target.dataset.enabled === '1' } }); await refreshOverview(); } catch (err) { toast(err.message); }
      return;
    }
    const delSched = target.dataset.delSched;
    if (delSched) {
      try { await api('/api/schedules/' + encodeURIComponent(delSched), { method: 'DELETE' }); toast('Schedule deleted'); await refreshOverview(); } catch (err) { toast(err.message); }
      return;
    }
    const tr = target.closest('tr[data-select-task]');
    if (tr) {
      selectedTaskId = tr.dataset.selectTask;
      renderOverview();
    }
  });

  async function boot() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
    authInfo = await api('/api/auth/me');
    if (!authInfo.authenticated) {
      showLogin();
      return;
    }
    $('sessionInfo').textContent = 'Principal: ' + authInfo.principal.principal + ' · auth=' + authInfo.principal.authMethod + ' · expires ' + authInfo.principal.expiresAt;
    showApp();
    await refreshOverview();
    connectSse();
  }

  void boot();
})();
`;
