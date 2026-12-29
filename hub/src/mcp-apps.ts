/**
 * MCP Apps Interactive Inline UI Cards (Phase 2 — P2.2).
 *
 * Exposes self-contained HTML UI resources (`text/html;profile=mcp-app`)
 * referenced from tool `_meta.ui.resourceUri` so MCP Apps-capable clients
 * (Claude, Goose, VS Code) can render inline task status / result / cancel
 * cards and fleet topology summaries without external CDN dependencies.
 */

export const MCP_APP_TASK_CARD_URI = 'ui://anyagent/task-card';
export const MCP_APP_FLEET_URI = 'ui://anyagent/fleet-overview';
export const MCP_APP_MIME_TYPE = 'text/html;profile=mcp-app';

const BASE_CSS = `
  :root { color-scheme: light dark; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; }
  body { margin: 0; padding: 12px; background: transparent; color: #e5e7eb; font-size: 13px; }
  @media (prefers-color-scheme: light) { body { color: #111827; } .card { background: #ffffff; border-color: #e5e7eb; } pre { background: #f3f4f6; } }
  .card { background: #161b22; border: 1px solid #30363d; border-radius: 10px; padding: 12px 14px; }
  .row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
  .badge { display: inline-flex; align-items: center; gap: 6px; padding: 2px 8px; border-radius: 999px; font-weight: 600; font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; }
  .completed { background: #14532d; color: #bbf7d0; }
  .working { background: #1e3a8a; color: #bfdbfe; }
  .input_required { background: #78350f; color: #fde68a; }
  .failed, .cancelled { background: #7f1d1d; color: #fecaca; }
  .meta { color: #9ca3af; font-size: 12px; }
  pre { margin: 10px 0 0; padding: 10px; border-radius: 8px; background: #0d1117; overflow-x: auto; max-height: 280px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; white-space: pre-wrap; word-break: break-word; }
  button { margin-top: 8px; padding: 5px 10px; border-radius: 6px; border: 1px solid #4b5563; background: transparent; color: inherit; cursor: pointer; font-size: 12px; }
  button:hover { background: rgba(148, 163, 184, 0.15); }
`;

export function renderTaskCardHtml(defaultMode: 'smart' | 'compact' | 'explicit' = 'smart'): string {
  const statusHint = defaultMode === 'compact'
    ? 'anyagent_task (action: "status")'
    : 'anyagent_task_status';
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>AnyAgent Task</title><style>${BASE_CSS}</style></head>
<body>
  <div class="card" id="root" data-tool-mode="${defaultMode}">
    <div class="row">
      <strong id="title">AnyAgent Task</strong>
      <span class="badge working" id="status">waiting</span>
    </div>
    <div class="meta" id="meta">Awaiting tool result payload (poll via ${statusHint})...</div>
    <pre id="out" hidden></pre>
    <div class="row" id="actions" hidden>
      <button id="refreshBtn" type="button">Refresh Status</button>
      <button id="cancelBtn" type="button">Cancel Task</button>
    </div>
  </div>
  <script>
    const DEFAULT_MODE = ${JSON.stringify(defaultMode)};
    let activeMode = DEFAULT_MODE;
    const rootStatus = document.getElementById('status');
    const titleEl = document.getElementById('title');
    const metaEl = document.getElementById('meta');
    const outEl = document.getElementById('out');
    const actionsEl = document.getElementById('actions');
    let currentTaskId = '';
    const ALLOWED_STATUS = new Set(['completed', 'working', 'input_required', 'failed', 'cancelled']);
    function resolveParentOrigin() {
      try {
        if (document.referrer) return new URL(document.referrer).origin;
      } catch {}
      return '*';
    }
    function render(data) {
      if (!data || typeof data !== 'object') return;
      if (data.toolMode === 'compact' || data.toolMode === 'smart' || data.toolMode === 'explicit') {
        activeMode = data.toolMode;
      }
      currentTaskId = typeof data.taskId === 'string' ? data.taskId : currentTaskId;
      const rawSt = String(data.taskStatus || data.status || 'working');
      const st = ALLOWED_STATUS.has(rawSt) ? rawSt : 'working';
      rootStatus.textContent = String(data.status || st);
      rootStatus.className = 'badge ' + st;
      titleEl.textContent = (data.agent ? data.agent + (data.node ? '@' + data.node : '') : 'Task') + (currentTaskId ? ' · ' + currentTaskId : '');
      const bits = [];
      if (data.sessionId) bits.push('session: ' + data.sessionId);
      if (data.routingDecision && data.routingDecision.reason) bits.push(data.routingDecision.reason);
      if (data.queuePosition) bits.push('queue #' + data.queuePosition);
      if (st === 'working') {
        bits.push('poll: ' + (activeMode === 'compact' ? 'anyagent_task (action: "status")' : 'anyagent_task_status'));
      }
      metaEl.textContent = bits.join(' · ') || (data.intent || '');
      const body = data.result || data.error || data.liveOutput || '';
      outEl.hidden = !body;
      outEl.textContent = body;
      const terminal = ['completed', 'failed', 'cancelled'].includes(st);
      actionsEl.hidden = !currentTaskId || terminal;
    }
    function callHostTool(name, args) {
      window.parent.postMessage({ jsonrpc: '2.0', id: Date.now(), method: 'tools/call', params: { name, arguments: args } }, resolveParentOrigin());
    }
    document.getElementById('refreshBtn').addEventListener('click', () => {
      if (!currentTaskId) return;
      if (activeMode === 'compact') {
        callHostTool('anyagent_task', { action: 'status', task_id: currentTaskId });
      } else {
        callHostTool('anyagent_task_status', { task_id: currentTaskId });
      }
    });
    document.getElementById('cancelBtn').addEventListener('click', () => {
      if (!currentTaskId) return;
      if (activeMode === 'compact') {
        callHostTool('anyagent_task', { action: 'cancel', task_id: currentTaskId });
      } else {
        callHostTool('anyagent_task_cancel', { task_id: currentTaskId });
      }
    });
    window.addEventListener('message', (ev) => {
      const msg = ev.data;
      if (!msg || typeof msg !== 'object') return;
      const sc = msg.params?.structuredContent || msg.result?.structuredContent || msg.structuredContent;
      if (sc) render(sc);
    });
  </script>
</body>
</html>`;
}

export function renderFleetOverviewHtml(): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>AnyAgent Fleet</title><style>${BASE_CSS}
  ul { list-style: none; padding: 0; margin: 10px 0 0; display: grid; gap: 6px; }
  li { display: flex; justify-content: space-between; align-items: center; padding: 6px 8px; border-radius: 6px; background: rgba(148,163,184,0.08); }
  .dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; margin-right: 6px; }
  .on { background: #22c55e; } .off { background: #ef4444; }
</style></head>
<body>
  <div class="card">
    <div class="row"><strong>AnyAgent Fleet</strong><span class="meta" id="summary">Waiting for fleet data...</span></div>
    <ul id="list"></ul>
  </div>
  <script>
    const listEl = document.getElementById('list');
    const summaryEl = document.getElementById('summary');
    function render(data) {
      const agents = Array.isArray(data?.agents) ? data.agents : [];
      const online = agents.filter(a => a.online).length;
      summaryEl.textContent = online + '/' + agents.length + ' agents online';
      listEl.textContent = '';
      for (const a of agents) {
        const li = document.createElement('li');
        const left = document.createElement('span');
        const dot = document.createElement('span');
        dot.className = 'dot ' + (a.online ? 'on' : 'off');
        left.appendChild(dot);
        left.appendChild(document.createTextNode(a.name + '@' + a.node));
        const right = document.createElement('span');
        right.className = 'meta';
        right.textContent = a.tool || a.explicitTool || '';
        li.appendChild(left);
        li.appendChild(right);
        listEl.appendChild(li);
      }
    }
    window.addEventListener('message', (ev) => {
      const msg = ev.data;
      if (!msg || typeof msg !== 'object') return;
      const sc = msg.params?.structuredContent || msg.result?.structuredContent || msg.structuredContent;
      if (sc) render(sc);
    });
  </script>
</body>
</html>`;
}
