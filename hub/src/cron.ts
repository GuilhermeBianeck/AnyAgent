/**
 * Local Scheduled Agent Automations (Zero-Dependency 5-Field Cron Engine).
 *
 * Lets AnyAgent run recurring local tasks, multi-model councils, pipelines, or
 * failover jobs on your machines on a schedule (e.g. daily repo digest, nightly
 * test audit, server disk/health check) — something cloud chatbots cannot do.
 */

import { randomBytes } from 'crypto';
import {
  insertScheduledJob, listScheduledJobs, getScheduledJob,
  setScheduledJobEnabled, recordScheduledJobRun, deleteScheduledJob,
  insertTask, getAgentByNameAndAlias,
  type ScheduledJobRow,
} from './db.js';
import { createTaskId, findAgentByCapability, resolveShortFormAgent, startAgentForTask, waitForTerminal } from './manager.js';
import { runCouncil, runFallbackChain, runPipeline, type PipelineStepSpec } from './orchestrator.js';

function matchCronField(field: string, value: number, min: number, max: number): boolean {
  for (const part of field.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (trimmed === '*') return true;
    const stepParts = trimmed.split('/');
    const base = stepParts[0];
    const step = stepParts[1] ? parseInt(stepParts[1], 10) : 1;
    if (!Number.isFinite(step) || step <= 0) return false;

    if (base === '*') {
      if ((value - min) % step === 0) return true;
      continue;
    }
    if (base.includes('-')) {
      const [loStr, hiStr] = base.split('-');
      const lo = parseInt(loStr, 10);
      const hi = parseInt(hiStr, 10);
      if (value >= Math.max(min, lo) && value <= Math.min(max, hi) && (value - lo) % step === 0) {
        return true;
      }
      continue;
    }
    const exact = parseInt(base, 10);
    if (exact === value) return true;
  }
  return false;
}

export function validateCronExpr(expr: string): boolean {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return false;
  return parts.every(p => /^[\d*,/-]+$/.test(p));
}

export function cronMatchesDate(expr: string, date: Date): boolean {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return false;
  const [minF, hourF, domF, monF, dowF] = parts;
  return (
    matchCronField(minF, date.getMinutes(), 0, 59) &&
    matchCronField(hourF, date.getHours(), 0, 23) &&
    matchCronField(domF, date.getDate(), 1, 31) &&
    matchCronField(monF, date.getMonth() + 1, 1, 12) &&
    matchCronField(dowF, date.getDay(), 0, 6)
  );
}

export interface CreateScheduledJobInput {
  name: string;
  cronExpr: string;
  kind: 'task' | 'council' | 'pipeline' | 'fallback';
  payload: Record<string, unknown>;
  enabled?: boolean;
}

export function createScheduledJob(input: CreateScheduledJobInput): ScheduledJobRow {
  const name = input.name.trim().slice(0, 80);
  if (!name) throw new Error('Job name is required');
  if (!validateCronExpr(input.cronExpr)) {
    throw new Error('Invalid 5-field cron expression (expected: "min hour dom month dow", e.g. "0 9 * * *")');
  }
  const id = `job_${randomBytes(5).toString('hex')}`;
  return insertScheduledJob({
    id,
    name,
    cron_expr: input.cronExpr.trim(),
    kind: input.kind,
    payload_json: JSON.stringify(input.payload),
    enabled: input.enabled,
  });
}

export async function triggerScheduledJobNow(id: string): Promise<{ ok: boolean; status: string; output: string }> {
  const job = getScheduledJob(id);
  if (!job) throw new Error(`Scheduled job "${id}" not found`);
  let payload: Record<string, unknown> = {};
  try { payload = JSON.parse(job.payload_json) as Record<string, unknown>; } catch { payload = {}; }

  const meta = {
    source: 'ctl' as const,
    principalId: `cron:${job.id}`,
    project: typeof payload.project === 'string' ? payload.project : undefined,
  };

  try {
    if (job.kind === 'council') {
      const res = await runCouncil({
        prompt: String(payload.prompt ?? ''),
        agents: Array.isArray(payload.agents) ? payload.agents.map(String) : undefined,
        judge: typeof payload.judge === 'string' ? payload.judge : undefined,
        meta,
      });
      const out = res.synthesis?.output || res.responses.map(r => `[${r.agent}] ${r.output}`).join('\n');
      recordScheduledJobRun(job.id, res.status, out);
      return { ok: res.status !== 'failed', status: res.status, output: out };
    }

    if (job.kind === 'pipeline') {
      const res = await runPipeline({
        input: String(payload.input ?? payload.prompt ?? ''),
        steps: Array.isArray(payload.steps) ? (payload.steps as PipelineStepSpec[]) : [],
        meta,
      });
      recordScheduledJobRun(job.id, res.status, res.finalOutput || JSON.stringify(res.steps));
      return { ok: res.status === 'complete', status: res.status, output: res.finalOutput };
    }

    if (job.kind === 'fallback') {
      const res = await runFallbackChain({
        prompt: String(payload.prompt ?? ''),
        agents: Array.isArray(payload.agents) ? payload.agents.map(String) : undefined,
        meta,
      });
      recordScheduledJobRun(job.id, res.status, res.output);
      return { ok: res.status === 'complete', status: res.status, output: res.output };
    }

    // Default: single task
    const intent = String(payload.intent ?? payload.prompt ?? '').trim();
    const agentSpec = String(payload.agent ?? 'route').trim();
    let agent;
    if (!agentSpec || agentSpec === 'route') {
      agent = findAgentByCapability(intent).agent;
    } else if (agentSpec.includes('@')) {
      const at = agentSpec.lastIndexOf('@');
      agent = getAgentByNameAndAlias(agentSpec.slice(0, at), agentSpec.slice(at + 1));
    } else {
      agent = resolveShortFormAgent(agentSpec);
    }
    if (!agent) {
      recordScheduledJobRun(job.id, 'failed', `No online agent found for "${agentSpec}"`);
      return { ok: false, status: 'failed', output: `No online agent found for "${agentSpec}"` };
    }
    const taskId = createTaskId();
    insertTask(taskId, 'ctl', intent, -1, 0, undefined, { principalId: `cron:${job.id}`, surface: 'ctl' });
    const started = startAgentForTask(agent, taskId, intent, -1, 'explicit', {
      source: 'ctl',
      principalId: `cron:${job.id}`,
      allowContext: false,
    });
    if (started.outcome !== 'started' && started.outcome !== 'queued') {
      recordScheduledJobRun(job.id, started.outcome, started.error ?? started.outcome);
      return { ok: false, status: started.outcome, output: started.error ?? started.outcome };
    }
    const terminal = await waitForTerminal(taskId, 90_000);
    const out = terminal?.result_summary || terminal?.error || terminal?.status || 'done';
    recordScheduledJobRun(job.id, terminal?.status ?? 'timeout', out);
    return { ok: terminal?.status === 'complete', status: terminal?.status ?? 'timeout', output: out };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    recordScheduledJobRun(job.id, 'failed', msg);
    return { ok: false, status: 'failed', output: msg };
  }
}

let cronTimer: ReturnType<typeof setInterval> | null = null;
let lastCheckedMinute = -1;

export function startCronScheduler(): void {
  if (cronTimer) return;
  cronTimer = setInterval(() => {
    const now = new Date();
    const minuteBucket = Math.floor(now.getTime() / 60_000);
    if (minuteBucket === lastCheckedMinute) return;
    lastCheckedMinute = minuteBucket;

    for (const job of listScheduledJobs()) {
      if (job.enabled !== 1) continue;
      if (cronMatchesDate(job.cron_expr, now)) {
        void triggerScheduledJobNow(job.id);
      }
    }
  }, 15_000);
  cronTimer.unref();
}

export function stopCronScheduler(): void {
  if (cronTimer) {
    clearInterval(cronTimer);
    cronTimer = null;
  }
}

export { listScheduledJobs, setScheduledJobEnabled, deleteScheduledJob, getScheduledJob };
