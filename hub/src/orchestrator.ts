/**
 * Multi-Model Orchestration Engine: Council (Arena + Judge), Cross-Model
 * Pipelines, and Automatic Failover Chains.
 *
 * Delivers concrete daily capabilities NO single AI vendor (Claude, ChatGPT,
 * Cursor, Gemini) offers natively:
 *   1. Council:   Ask 2+ heterogeneous models across your machines in parallel,
 *                 compare answers side-by-side, and optionally synthesize via a Judge.
 *   2. Pipeline:  Chain models across machines (`ollama@gpu -> claude@mac -> codex@linux`)
 *                 with `{{input}}`, `{{prev}}`, `{{step.N}}` template handoff.
 *   3. Fallback:  Automatic failover across priority-ordered agents on offline,
 *                 rate-limit (429), timeout, failure, or Privacy Shield refusal.
 */

import { randomBytes } from 'crypto';
import {
  getAllAgents, getAgentByNameAndAlias, getNodeById, nodeDisplayAlias,
  insertTask, saveOrchestrationRun,
} from './db.js';
import {
  createTaskId, findAgentByCapability, resolveShortFormAgent,
  startAgentForTask, waitForTerminal,
} from './manager.js';
import { isNodeOnline } from './gateway.js';
import { buildProjectMemoryPreamble } from './memory.js';
import { isLocalPrivateAgent, scanSecrets, scrubTextForStorage, type PrivacyShieldMode } from './privacy-shield.js';
import { getInjectionGuardMode, wrapUntrustedAgentData } from './injection-guard.js';
import type { AgentRow, TaskSource } from './types.js';

const RATE_LIMIT_RE = /\b(429|rate[ _-]?limit|too many requests|quota exceeded|overloaded|usage limit)\b/i;

export interface OrchestratorMeta {
  source: TaskSource;
  principalId?: string;
  tokenLabel?: string;
  project?: string;
  privacyMode?: PrivacyShieldMode;
  allowAgent?: (agent: AgentRow) => boolean;
  onProgress?: (message: string) => void;
}

export interface OrchestratorExecOptions {
  worktree?: boolean;
  verifyCmd?: string | string[];
  basePatch?: string;
}

function resolveAgentSpec(
  spec: string,
  allowAgent?: (a: AgentRow) => boolean,
  routingOpts?: { cwd?: string; project?: string },
): AgentRow | undefined {
  const s = spec.trim();
  if (!s || s === 'route') return undefined;
  let found: AgentRow | undefined;
  if (s.includes('@')) {
    const at = s.lastIndexOf('@');
    found = getAgentByNameAndAlias(s.slice(0, at), s.slice(at + 1));
  } else {
    found = resolveShortFormAgent(s, routingOpts);
  }
  if (!found) return undefined;
  if (allowAgent && !allowAgent(found)) return undefined;
  return found;
}

function agentLabel(agent: AgentRow): { name: string; nodeAlias: string; fq: string } {
  const node = getNodeById(agent.node_id);
  const nodeAlias = node ? nodeDisplayAlias(node) : agent.node_id.slice(0, 8);
  return { name: agent.name, nodeAlias, fq: `${agent.name}@${nodeAlias}` };
}

async function dispatchOne(
  agent: AgentRow,
  prompt: string,
  meta: OrchestratorMeta,
  timeoutMs: number,
  cwd?: string,
  execExtra?: OrchestratorExecOptions,
): Promise<{
  agent: string;
  nodeAlias: string;
  taskId: string;
  status: string;
  durationMs: number;
  output: string;
  worktreeDiff?: string;
  error?: string;
}> {
  const lbl = agentLabel(agent);
  const taskId = createTaskId();
  const t0 = Date.now();
  insertTask(taskId, meta.source, prompt, -1, 0, meta.tokenLabel, {
    principalId: meta.principalId,
    surface: meta.source,
  });

  const started = startAgentForTask(agent, taskId, prompt, -1, 'explicit', {
    source: meta.source,
    principalId: meta.principalId,
    tokenLabel: meta.tokenLabel,
    allowContext: false,
    cwd,
    project: meta.project,
    privacyMode: meta.privacyMode,
    worktree: execExtra?.worktree,
    verifyCmd: execExtra?.verifyCmd,
    basePatch: execExtra?.basePatch,
  });

  if (started.outcome === 'failed' || started.outcome === 'offline' || started.outcome === 'queue_full') {
    return {
      agent: lbl.fq,
      nodeAlias: lbl.nodeAlias,
      taskId,
      status: started.outcome,
      durationMs: Date.now() - t0,
      output: '',
      error: started.error ?? `Agent ${lbl.fq} ${started.outcome}`,
    };
  }
  if (started.outcome === 'pending_approval') {
    return {
      agent: lbl.fq,
      nodeAlias: lbl.nodeAlias,
      taskId,
      status: 'pending_approval',
      durationMs: Date.now() - t0,
      output: '',
      error: `Task ${taskId} requires operator approval`,
    };
  }

  const clampedWait = Math.max(1000, Math.min(600_000, timeoutMs));
  const finalTask = await waitForTerminal(taskId, clampedWait);
  const durationMs = Date.now() - t0;
  if (!finalTask || !['complete', 'failed', 'timeout', 'cancelled'].includes(finalTask.status)) {
    return {
      agent: lbl.fq,
      nodeAlias: lbl.nodeAlias,
      taskId,
      status: 'timeout',
      durationMs,
      output: finalTask?.result_summary ?? '',
      error: `Timed out after ${clampedWait}ms`,
    };
  }
  return {
    agent: lbl.fq,
    nodeAlias: lbl.nodeAlias,
    taskId,
    status: finalTask.status,
    durationMs,
    output: finalTask.result_summary ?? '',
    ...(finalTask.worktree_diff ? { worktreeDiff: finalTask.worktree_diff } : {}),
    ...(finalTask.error ? { error: finalTask.error } : {}),
  };
}

// ---------------------------------------------------------------------------
// 1. Multi-Model Council (Parallel Fan-Out + Optional Consensus Judge)
// ---------------------------------------------------------------------------

export interface CouncilMemberResult {
  agent: string;
  nodeAlias: string;
  taskId: string;
  status: string;
  durationMs: number;
  output: string;
  worktreeDiff?: string;
  error?: string;
}

export interface CouncilResult {
  id: string;
  kind: 'council';
  prompt: string;
  project?: string;
  status: 'complete' | 'partial' | 'failed';
  durationMs: number;
  responses: CouncilMemberResult[];
  synthesis?: CouncilMemberResult;
}

export async function runCouncil(params: {
  prompt: string;
  agents?: string[];
  judge?: string;
  timeoutMs?: number;
  cwd?: string;
  worktree?: boolean;
  verifyCmd?: string | string[];
  basePatch?: string;
  meta: OrchestratorMeta;
}): Promise<CouncilResult> {
  const id = `orch_${randomBytes(6).toString('hex')}`;
  const t0 = Date.now();
  const timeoutMs = params.timeoutMs ?? 60_000;
  const memPrefix = params.meta.project ? buildProjectMemoryPreamble(params.meta.project, params.prompt) : '';
  const fullPrompt = memPrefix + params.prompt;
  const scrubbedPrompt = scrubTextForStorage(params.prompt);
  const routingOpts = { cwd: params.cwd, project: params.meta.project };

  // Select target agents: explicit list OR all online scoped agents (max 6)
  let targets: AgentRow[] = [];
  const specs = (params.agents ?? []).map(s => s.trim()).filter(Boolean);
  if (specs.length === 0 || (specs.length === 1 && specs[0] === 'all')) {
    targets = getAllAgents()
      .filter(a => isNodeOnline(a.node_id) && (!params.meta.allowAgent || params.meta.allowAgent(a)))
      .slice(0, 6);
  } else {
    const seen = new Set<string>();
    for (const s of specs) {
      const a = resolveAgentSpec(s, params.meta.allowAgent, routingOpts);
      if (a && !seen.has(`${a.name}@${a.node_id}`)) {
        seen.add(`${a.name}@${a.node_id}`);
        targets.push(a);
      }
    }
  }

  if (params.meta.privacyMode === 'local_only' && scanSecrets(fullPrompt).findings.length > 0) {
    targets = targets.filter(a => isLocalPrivateAgent(a));
  }

  if (targets.length === 0) {
    const empty: CouncilResult = {
      id,
      kind: 'council',
      prompt: scrubbedPrompt,
      project: params.meta.project,
      status: 'failed',
      durationMs: Date.now() - t0,
      responses: [],
    };
    saveOrchestrationRun({
      id,
      kind: 'council',
      title: 'Council (0 agents)',
      input: scrubbedPrompt,
      status: 'failed',
      result_json: JSON.stringify(empty),
      duration_ms: empty.durationMs,
    });
    return empty;
  }

  // Fan out to all selected models in parallel (optionally in isolated Git worktrees + verifyCmd + basePatch)
  params.meta.onProgress?.(`Council started across ${targets.length} agent(s): ${targets.map(a => agentLabel(a).fq).join(', ')}`);
  const responses = await Promise.all(
    targets.map(async (agent) => {
      const r = await dispatchOne(agent, fullPrompt, params.meta, timeoutMs, params.cwd, {
        worktree: params.worktree,
        verifyCmd: params.verifyCmd,
        basePatch: params.basePatch,
      });
      params.meta.onProgress?.(`Council member ${r.agent} ${r.status} (${r.durationMs}ms)`);
      return r;
    }),
  );

  let synthesis: CouncilMemberResult | undefined;
  const successful = responses.filter(r => r.status === 'complete' && r.output.trim());
  if (params.judge?.trim() && successful.length > 0) {
    const judgeAgent = params.judge.trim() === 'route'
      ? findAgentByCapability(params.prompt, params.meta.allowAgent, routingOpts).agent
      : resolveAgentSpec(params.judge.trim(), params.meta.allowAgent, routingOpts);
    if (judgeAgent) {
      params.meta.onProgress?.(`Council judge started: ${agentLabel(judgeAgent).fq}`);
      const formatted = successful
        .map((r, i) => `### Candidate ${i + 1}: ${r.agent} (${r.durationMs}ms)\n${r.output}`)
        .join('\n\n---\n\n');
      const judgePrompt =
        `You are the Consensus Judge for a multi-model council.\n` +
        `Original user prompt:\n${params.prompt}\n\n` +
        `Below are ${successful.length} independent answers from different models/machines:\n\n${formatted}\n\n` +
        `Synthesize the single strongest answer: highlight key agreements, resolve contradictions, and deliver the best final response.`;
      synthesis = await dispatchOne(judgeAgent, judgePrompt, params.meta, timeoutMs, params.cwd);
    }
  }

  const okCount = successful.length;
  const status: CouncilResult['status'] =
    okCount === responses.length ? 'complete' : okCount > 0 ? 'partial' : 'failed';
  const durationMs = Date.now() - t0;
  const result: CouncilResult = {
    id,
    kind: 'council',
    prompt: scrubbedPrompt,
    project: params.meta.project,
    status,
    durationMs,
    responses,
    ...(synthesis ? { synthesis } : {}),
  };

  saveOrchestrationRun({
    id,
    kind: 'council',
    title: `Council (${responses.map(r => r.agent.split('@')[0]).join(', ')})`,
    input: scrubbedPrompt,
    status,
    result_json: JSON.stringify(result),
    duration_ms: durationMs,
  });

  return result;
}

// ---------------------------------------------------------------------------
// 2. Cross-Model / Cross-Machine Pipeline
// ---------------------------------------------------------------------------

export interface PipelineStepSpec {
  name?: string;
  agent: string;
  prompt?: string;
  timeoutMs?: number;
  cwd?: string;
  worktree?: boolean;
  verifyCmd?: string | string[];
  basePatch?: string;
}

export interface PipelineStepResult {
  step: number;
  name: string;
  agent: string;
  taskId: string;
  status: string;
  durationMs: number;
  output: string;
  worktreeDiff?: string;
  error?: string;
}

export interface PipelineResult {
  id: string;
  kind: 'pipeline';
  input: string;
  project?: string;
  status: 'complete' | 'failed' | 'pending_approval';
  durationMs: number;
  steps: PipelineStepResult[];
  finalOutput: string;
}

function renderTemplate(tpl: string, vars: { input: string; prev: string; stepOutputs: string[] }): string {
  return tpl
    .replace(/\{\{\s*input\s*\}\}/gi, vars.input)
    .replace(/\{\{\s*prev\s*\}\}/gi, vars.prev)
    .replace(/\{\{\s*step\.(\d+)\s*\}\}/gi, (_, idxStr: string) => {
      const i = parseInt(idxStr, 10) - 1;
      return vars.stepOutputs[i] ?? '';
    });
}

export async function runPipeline(params: {
  input: string;
  steps: PipelineStepSpec[];
  timeoutMs?: number;
  cwd?: string;
  worktree?: boolean;
  verifyCmd?: string | string[];
  basePatch?: string;
  meta: OrchestratorMeta;
}): Promise<PipelineResult> {
  const id = `pipe_${randomBytes(6).toString('hex')}`;
  const t0 = Date.now();
  const defaultTimeout = params.timeoutMs ?? 60_000;
  const memPrefix = params.meta.project ? buildProjectMemoryPreamble(params.meta.project, params.input) : '';
  const scrubbedInput = scrubTextForStorage(params.input);

  const stepResults: PipelineStepResult[] = [];
  const stepOutputs: string[] = [];
  let prev = params.input;
  let prevAgentName = 'user';
  let finalStatus: PipelineResult['status'] = params.steps.length === 0 ? 'failed' : 'complete';
  const guardMode = getInjectionGuardMode();

  for (let i = 0; i < params.steps.length; i++) {
    const spec = params.steps[i];
    const stepName = spec.name?.trim() || `Step ${i + 1} (${spec.agent})`;
    const stepCwd = spec.cwd ?? params.cwd;
    const routingOpts = { cwd: stepCwd, project: params.meta.project };
    let effectivePrev = prev;

    if (i > 0 && guardMode !== 'off') {
      const wrappedPrev = wrapUntrustedAgentData(prev, prevAgentName);
      if (wrappedPrev.scan.risk === 'high' && (guardMode === 'block' || guardMode === 'quarantine')) {
        const codes = wrappedPrev.scan.findings.map(f => f.code).join(', ');
        stepResults.push({
          step: i + 1,
          name: stepName,
          agent: spec.agent,
          taskId: '',
          status: 'blocked_injection',
          durationMs: 0,
          output: '',
          error: `Indirect Prompt Injection Firewall halted handoff from ${prevAgentName} -> ${spec.agent} [${codes}]`,
        });
        finalStatus = 'failed';
        break;
      }
      effectivePrev = wrappedPrev.wrapped;
    }

    const rendered = spec.prompt?.trim()
      ? renderTemplate(spec.prompt, { input: params.input, prev: effectivePrev, stepOutputs })
      : effectivePrev;
    const promptToSend = i === 0 ? memPrefix + rendered : rendered;

    const agent = spec.agent === 'route'
      ? findAgentByCapability(promptToSend, params.meta.allowAgent, routingOpts).agent
      : resolveAgentSpec(spec.agent, params.meta.allowAgent, routingOpts);

    if (!agent) {
      stepResults.push({
        step: i + 1,
        name: stepName,
        agent: spec.agent,
        taskId: '',
        status: 'failed',
        durationMs: 0,
        output: '',
        error: `Agent "${spec.agent}" not found or out of scope`,
      });
      finalStatus = 'failed';
      break;
    }

    params.meta.onProgress?.(`Pipeline step ${i + 1}/${params.steps.length} started: ${stepName} (${agentLabel(agent).fq})`);
    const res = await dispatchOne(agent, promptToSend, params.meta, spec.timeoutMs ?? defaultTimeout, stepCwd, {
      worktree: spec.worktree ?? params.worktree,
      verifyCmd: spec.verifyCmd ?? params.verifyCmd,
      basePatch: spec.basePatch ?? params.basePatch,
    });
    params.meta.onProgress?.(`Pipeline step ${i + 1}/${params.steps.length} ${res.status}: ${res.agent} (${res.durationMs}ms)`);
    stepResults.push({
      step: i + 1,
      name: stepName,
      agent: res.agent,
      taskId: res.taskId,
      status: res.status,
      durationMs: res.durationMs,
      output: res.output,
      ...(res.worktreeDiff ? { worktreeDiff: res.worktreeDiff } : {}),
      ...(res.error ? { error: res.error } : {}),
    });

    if (res.status === 'pending_approval') {
      finalStatus = 'pending_approval';
      break;
    }
    if (res.status !== 'complete') {
      finalStatus = 'failed';
      break;
    }

    stepOutputs.push(res.output);
    prev = res.output;
    prevAgentName = res.agent;
  }

  const durationMs = Date.now() - t0;
  const result: PipelineResult = {
    id,
    kind: 'pipeline',
    input: scrubbedInput,
    project: params.meta.project,
    status: finalStatus,
    durationMs,
    steps: stepResults,
    finalOutput: finalStatus === 'complete' ? prev : '',
  };

  saveOrchestrationRun({
    id,
    kind: 'pipeline',
    title: `Pipeline (${params.steps.map(s => s.agent).join(' → ')})`,
    input: scrubbedInput,
    status: finalStatus,
    result_json: JSON.stringify(result),
    duration_ms: durationMs,
  });

  return result;
}

// ---------------------------------------------------------------------------
// 3. Automatic Failover Chain (Offline / Rate-Limit / Privacy Fallback)
// ---------------------------------------------------------------------------

export interface FallbackResult {
  id: string;
  kind: 'fallback';
  prompt: string;
  project?: string;
  status: 'complete' | 'failed';
  winner?: string;
  output: string;
  worktreeDiff?: string;
  durationMs: number;
  attempts: CouncilMemberResult[];
}

export async function runFallbackChain(params: {
  prompt: string;
  agents?: string[];
  timeoutMs?: number;
  cwd?: string;
  worktree?: boolean;
  verifyCmd?: string | string[];
  basePatch?: string;
  meta: OrchestratorMeta;
}): Promise<FallbackResult> {
  const id = `fb_${randomBytes(6).toString('hex')}`;
  const t0 = Date.now();
  const timeoutMs = params.timeoutMs ?? 60_000;
  const memPrefix = params.meta.project ? buildProjectMemoryPreamble(params.meta.project, params.prompt) : '';
  const fullPrompt = memPrefix + params.prompt;
  const scrubbedPrompt = scrubTextForStorage(params.prompt);
  const routingOpts = { cwd: params.cwd, project: params.meta.project };

  let candidates: AgentRow[] = [];
  const specs = (params.agents ?? []).map(s => s.trim()).filter(Boolean);
  if (specs.length > 0) {
    for (const s of specs) {
      const a = resolveAgentSpec(s, params.meta.allowAgent, routingOpts);
      if (a) candidates.push(a);
    }
  } else {
    candidates = getAllAgents().filter(a => !params.meta.allowAgent || params.meta.allowAgent(a));
    // If prompt contains secrets and mode is local_only, prioritize local agents automatically
    if (params.meta.privacyMode === 'local_only' && scanSecrets(fullPrompt).findings.length > 0) {
      candidates.sort((a, b) => Number(isLocalPrivateAgent(b)) - Number(isLocalPrivateAgent(a)));
    }
  }

  const attempts: CouncilMemberResult[] = [];
  let winner: string | undefined;
  let output = '';
  let winnerDiff: string | undefined;

  for (const agent of candidates) {
    const lbl = agentLabel(agent);
    params.meta.onProgress?.(`Failover attempting ${lbl.fq}`);
    const res = await dispatchOne(agent, fullPrompt, params.meta, timeoutMs, params.cwd, {
      worktree: params.worktree,
      verifyCmd: params.verifyCmd,
      basePatch: params.basePatch,
    });
    const hitRateLimit = res.status === 'complete' && RATE_LIMIT_RE.test(res.output) && res.output.length < 400;
    if (hitRateLimit) {
      params.meta.onProgress?.(`Failover ${lbl.fq} rate-limited — trying next candidate`);
      attempts.push({ ...res, status: 'rate_limited', error: 'Detected rate limit / quota error in response' });
      continue;
    }
    attempts.push(res);
    if (res.status === 'complete') {
      params.meta.onProgress?.(`Failover won by ${res.agent} (${res.durationMs}ms)`);
      winner = res.agent;
      output = res.output;
      winnerDiff = res.worktreeDiff;
      break;
    }
    params.meta.onProgress?.(`Failover ${res.agent} ${res.status} — trying next candidate`);
  }

  const status: FallbackResult['status'] = winner ? 'complete' : 'failed';
  const durationMs = Date.now() - t0;
  const result: FallbackResult = {
    id,
    kind: 'fallback',
    prompt: scrubbedPrompt,
    project: params.meta.project,
    status,
    winner,
    output,
    ...(winnerDiff ? { worktreeDiff: winnerDiff } : {}),
    durationMs,
    attempts,
  };

  saveOrchestrationRun({
    id,
    kind: 'fallback',
    title: `Fallback (${candidates.map(c => c.name).join(' → ')})`,
    input: scrubbedPrompt,
    status,
    result_json: JSON.stringify(result),
    duration_ms: durationMs,
  });

  return result;
}
