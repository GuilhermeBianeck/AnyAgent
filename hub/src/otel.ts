/**
 * Zero-dependency OpenTelemetry (OTel OTLP/HTTP JSON Traces), Prometheus
 * `/metrics` Exposition, and Cost/Latency Analytics (Phase 5 — P5.2).
 *
 * 100% opt-in OTLP export via `OTEL_EXPORTER_OTLP_ENDPOINT`; local ring-buffer
 * latency percentiles (p50/p95/p99) and cost tracking work out of the box with
 * negligible memory overhead (< 200 spans retained).
 */

import { randomBytes } from 'crypto';
import { eventBus } from './event-bus.js';

export interface CompletedSpan {
  traceId: string;
  spanId: string;
  name: string;
  taskId: string;
  agent: string;
  nodeId: string;
  status: string;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  durationMs: number;
  outputChars: number;
  estimatedTokens: number;
  estimatedCostUsd: number;
}

interface ActiveSpan {
  traceId: string;
  spanId: string;
  taskId: string;
  agent: string;
  nodeId: string;
  startMs: number;
  outputChars: number;
}

const MAX_STORED_SPANS = 250;
const activeSpans = new Map<string, ActiveSpan>();
const completedSpans: CompletedSpan[] = [];
const pendingExport: CompletedSpan[] = [];
let telemetryStarted = false;
let unsubs: Array<() => void> = [];
let flushTimer: ReturnType<typeof setInterval> | null = null;

// True monotonic cumulative counters — never capped or reset by MAX_STORED_SPANS!
let cumulativeTasksTotal = 0;
let cumulativeSuccessTotal = 0;
let cumulativeEstimatedTokensTotal = 0;
let cumulativeEstimatedCostUsdTotal = 0;
const cumulativeByAgent = new Map<string, {
  runs: number;
  errors: number;
  estimatedTokens: number;
  estimatedCostUsd: number;
}>();

function parseCostRates(): Map<string, number> {
  // Format: "claude=0.015,codex=0.01,default=0.0" (USD per 1k estimated tokens)
  const map = new Map<string, number>();
  const raw = process.env.AGENT_COST_USD_PER_1K ?? '';
  for (const part of raw.split(',').map(s => s.trim()).filter(Boolean)) {
    const [k, v] = part.split('=');
    const num = Number(v);
    if (k && Number.isFinite(num) && num >= 0) {
      map.set(k.trim().toLowerCase(), num);
    }
  }
  return map;
}

function estimateCostUsd(agentName: string, estimatedTokens: number): number {
  const rates = parseCostRates();
  const key = agentName.toLowerCase();
  const rate = rates.get(key) ?? rates.get('default') ?? 0;
  return Number(((estimatedTokens / 1000) * rate).toFixed(6));
}

function toUnixNano(ms: number): string {
  return (BigInt(Math.floor(ms)) * 1_000_000n).toString();
}

export function buildOtlpPayload(spans: CompletedSpan[], serviceName = process.env.OTEL_SERVICE_NAME || 'anyagent-hub'): Record<string, unknown> {
  return {
    resourceSpans: [
      {
        resource: {
          attributes: [
            { key: 'service.name', value: { stringValue: serviceName } },
          ],
        },
        scopeSpans: [
          {
            scope: { name: 'anyagent.hub', version: '1.0.0' },
            spans: spans.map(s => ({
              traceId: s.traceId,
              spanId: s.spanId,
              name: s.name,
              kind: 2, // SPAN_KIND_SERVER
              startTimeUnixNano: s.startTimeUnixNano,
              endTimeUnixNano: s.endTimeUnixNano,
              status: { code: s.status === 'complete' ? 1 : 2 },
              attributes: [
                { key: 'anyagent.task_id', value: { stringValue: s.taskId } },
                { key: 'anyagent.agent', value: { stringValue: s.agent } },
                { key: 'anyagent.node_id', value: { stringValue: s.nodeId } },
                { key: 'anyagent.status', value: { stringValue: s.status } },
                { key: 'anyagent.duration_ms', value: { doubleValue: s.durationMs } },
                { key: 'anyagent.estimated_tokens', value: { intValue: String(s.estimatedTokens) } },
                { key: 'anyagent.estimated_cost_usd', value: { doubleValue: s.estimatedCostUsd } },
              ],
            })),
          },
        ],
      },
    ],
  };
}

export async function flushOtelSpans(): Promise<number> {
  const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim();
  if (!endpoint || pendingExport.length === 0) return 0;
  const batch = pendingExport.splice(0, pendingExport.length);
  const url = endpoint.endsWith('/v1/traces') ? endpoint : `${endpoint.replace(/\/+$/, '')}/v1/traces`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const extraHdrs = process.env.OTEL_EXPORTER_OTLP_HEADERS ?? '';
  for (const pair of extraHdrs.split(',').map(s => s.trim()).filter(Boolean)) {
    const eq = pair.indexOf('=');
    if (eq > 0) headers[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
  }
  try {
    await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(buildOtlpPayload(batch)),
      signal: AbortSignal.timeout(5_000),
    });
    return batch.length;
  } catch {
    return 0;
  }
}

export function startTelemetry(): void {
  if (telemetryStarted) return;
  telemetryStarted = true;

  unsubs.push(
    eventBus.on('task.state_changed', (evt) => {
      const now = Date.now();
      if (evt.status === 'running' || evt.status === 'submitted') {
        if (!activeSpans.has(evt.taskId)) {
          activeSpans.set(evt.taskId, {
            traceId: randomBytes(16).toString('hex'),
            spanId: randomBytes(8).toString('hex'),
            taskId: evt.taskId,
            agent: evt.agentName ?? 'unknown',
            nodeId: evt.nodeId ?? 'unknown',
            startMs: now,
            outputChars: 0,
          });
        } else {
          const cur = activeSpans.get(evt.taskId)!;
          if (evt.agentName) cur.agent = evt.agentName;
          if (evt.nodeId) cur.nodeId = evt.nodeId;
        }
        return;
      }

      if (['complete', 'failed', 'timeout', 'cancelled'].includes(evt.status)) {
        if (evt.prevStatus && ['complete', 'failed', 'timeout', 'cancelled'].includes(evt.prevStatus)) {
          return;
        }
        const cur = activeSpans.get(evt.taskId) ?? {
          traceId: randomBytes(16).toString('hex'),
          spanId: randomBytes(8).toString('hex'),
          taskId: evt.taskId,
          agent: evt.agentName ?? 'unknown',
          nodeId: evt.nodeId ?? 'unknown',
          startMs: now,
          outputChars: 0,
        };
        activeSpans.delete(evt.taskId);
        const durationMs = Math.max(0, now - cur.startMs);
        const estimatedTokens = Math.max(1, Math.ceil(cur.outputChars / 4));
        const agentName = evt.agentName ?? cur.agent;
        const estimatedCostUsd = estimateCostUsd(agentName, estimatedTokens);
        const span: CompletedSpan = {
          traceId: cur.traceId,
          spanId: cur.spanId,
          name: `anyagent.task.${cur.agent}`,
          taskId: cur.taskId,
          agent: agentName,
          nodeId: evt.nodeId ?? cur.nodeId,
          status: evt.status,
          startTimeUnixNano: toUnixNano(cur.startMs),
          endTimeUnixNano: toUnixNano(now),
          durationMs,
          outputChars: cur.outputChars,
          estimatedTokens,
          estimatedCostUsd,
        };

        // Increment monotonic cumulative totals
        cumulativeTasksTotal += 1;
        if (evt.status === 'complete') cumulativeSuccessTotal += 1;
        cumulativeEstimatedTokensTotal += estimatedTokens;
        cumulativeEstimatedCostUsdTotal = Number((cumulativeEstimatedCostUsdTotal + estimatedCostUsd).toFixed(6));
        const prevAgent = cumulativeByAgent.get(agentName) ?? {
          runs: 0,
          errors: 0,
          estimatedTokens: 0,
          estimatedCostUsd: 0,
        };
        prevAgent.runs += 1;
        if (evt.status !== 'complete') prevAgent.errors += 1;
        prevAgent.estimatedTokens += estimatedTokens;
        prevAgent.estimatedCostUsd = Number((prevAgent.estimatedCostUsd + estimatedCostUsd).toFixed(6));
        cumulativeByAgent.set(agentName, prevAgent);

        completedSpans.push(span);
        if (completedSpans.length > MAX_STORED_SPANS) completedSpans.shift();
        if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim()) {
          pendingExport.push(span);
          if (pendingExport.length >= 10) void flushOtelSpans();
        }
      }
    }),
    eventBus.on('task.chunk', (evt) => {
      const cur = activeSpans.get(evt.taskId);
      if (cur) cur.outputChars += evt.text.length;
    }),
  );

  flushTimer = setInterval(() => {
    void flushOtelSpans();
  }, 10_000);
  flushTimer.unref();
}

export function stopTelemetry(): void {
  while (unsubs.length > 0) unsubs.pop()?.();
  if (flushTimer) { clearInterval(flushTimer); flushTimer = null; }
  telemetryStarted = false;
}

export function resetTelemetryForTest(): void {
  activeSpans.clear();
  completedSpans.length = 0;
  pendingExport.length = 0;
  cumulativeTasksTotal = 0;
  cumulativeSuccessTotal = 0;
  cumulativeEstimatedTokensTotal = 0;
  cumulativeEstimatedCostUsdTotal = 0;
  cumulativeByAgent.clear();
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export interface TelemetrySnapshot {
  otlpEnabled: boolean;
  totalTasks: number;
  activeTasks: number;
  successRate: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  totalEstimatedTokens: number;
  totalEstimatedCostUsd: number;
  byAgent: Array<{
    agent: string;
    runs: number;
    errors: number;
    p50Ms: number;
    p95Ms: number;
    estimatedCostUsd: number;
  }>;
  recentSpans: CompletedSpan[];
}

export function getTelemetrySnapshot(): TelemetrySnapshot {
  const durations = completedSpans.map(s => s.durationMs).sort((a, b) => a - b);

  const groupedRecent = new Map<string, CompletedSpan[]>();
  for (const s of completedSpans) {
    const list = groupedRecent.get(s.agent) ?? [];
    list.push(s);
    groupedRecent.set(s.agent, list);
  }
  const agentNames = new Set<string>([...cumulativeByAgent.keys(), ...groupedRecent.keys()]);
  const byAgent = [...agentNames].map((agent) => {
    const recentList = groupedRecent.get(agent) ?? [];
    const durs = recentList.map(x => x.durationMs).sort((a, b) => a - b);
    const cum = cumulativeByAgent.get(agent);
    return {
      agent,
      runs: cum ? cum.runs : recentList.length,
      errors: cum ? cum.errors : recentList.filter(x => x.status !== 'complete').length,
      p50Ms: percentile(durs, 50),
      p95Ms: percentile(durs, 95),
      estimatedCostUsd: cum
        ? Number(cum.estimatedCostUsd.toFixed(6))
        : Number(recentList.reduce((s, x) => s + x.estimatedCostUsd, 0).toFixed(6)),
    };
  });

  return {
    otlpEnabled: Boolean(process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim()),
    totalTasks: cumulativeTasksTotal,
    activeTasks: activeSpans.size,
    successRate: cumulativeTasksTotal === 0 ? 1 : Number((cumulativeSuccessTotal / cumulativeTasksTotal).toFixed(4)),
    p50Ms: percentile(durations, 50),
    p95Ms: percentile(durations, 95),
    p99Ms: percentile(durations, 99),
    totalEstimatedTokens: cumulativeEstimatedTokensTotal,
    totalEstimatedCostUsd: Number(cumulativeEstimatedCostUsdTotal.toFixed(6)),
    byAgent,
    recentSpans: completedSpans.slice(-30).reverse(),
  };
}

export function renderPrometheusMetrics(): string {
  const snap = getTelemetrySnapshot();
  const lines: string[] = [
    '# HELP anyagent_tasks_total Total completed tasks observed by Hub telemetry',
    '# TYPE anyagent_tasks_total counter',
    `anyagent_tasks_total ${snap.totalTasks}`,
    '# HELP anyagent_tasks_active Currently running tasks',
    '# TYPE anyagent_tasks_active gauge',
    `anyagent_tasks_active ${snap.activeTasks}`,
    '# HELP anyagent_task_duration_ms_p50 Task latency p50 in milliseconds',
    '# TYPE anyagent_task_duration_ms_p50 gauge',
    `anyagent_task_duration_ms_p50 ${snap.p50Ms}`,
    '# HELP anyagent_task_duration_ms_p95 Task latency p95 in milliseconds',
    '# TYPE anyagent_task_duration_ms_p95 gauge',
    `anyagent_task_duration_ms_p95 ${snap.p95Ms}`,
    '# HELP anyagent_estimated_tokens_total Estimated cumulative output tokens across all tasks',
    '# TYPE anyagent_estimated_tokens_total counter',
    `anyagent_estimated_tokens_total ${snap.totalEstimatedTokens}`,
    '# HELP anyagent_estimated_cost_usd_total Estimated cumulative cost in USD',
    '# TYPE anyagent_estimated_cost_usd_total counter',
    `anyagent_estimated_cost_usd_total ${snap.totalEstimatedCostUsd}`,
  ];
  for (const a of snap.byAgent) {
    const safeAgent = a.agent.replace(/"/g, '\\"');
    lines.push(`anyagent_agent_runs_total{agent="${safeAgent}"} ${a.runs}`);
    lines.push(`anyagent_agent_errors_total{agent="${safeAgent}"} ${a.errors}`);
    lines.push(`anyagent_agent_latency_p95_ms{agent="${safeAgent}"} ${a.p95Ms}`);
  }
  return lines.join('\n') + '\n';
}
