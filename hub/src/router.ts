/**
 * 3-Stage Deterministic Hybrid Load-Aware Router (Phase 2 — P2.1).
 *
 * Replaces simple substring capability matching with a deterministic, zero-cloud
 * 3-stage pipeline:
 *   Stage 1 (Hard Eligibility): token scope, online worker, non-quarantined,
 *     non-full queue (graceful fallback if all queues are full).
 *   Stage 2 (Hybrid Match): exact agent or `name@alias` mention (+100/+60),
 *     stemmed capability tag matches (+15/+8), fleet-wide BM25 TF-IDF over
 *     name + description + capabilities + driver, plus lightweight offline
 *     local semantic similarity (concept clusters + char 3-gram cosine, <1ms).
 *   Stage 3 (Load-Aware Tie-Breaker): available scheduler slots, lowest queue
 *     depth, EWMA success rate & latency tracked live from EventBus, and
 *     deterministic pairing-order fallback.
 */

import {
  getAllAgents, getAgentSession, getLatestAgentSession, getHubKv, getNodeById, getQueuedTasksByNodeId, nodeDisplayAlias,
} from './db.js';
import { isNodeOnline } from './gateway.js';
import { scheduler } from './scheduler.js';
import { eventBus } from './event-bus.js';
import type { AgentRow, NodeRow, RoutingMethod } from './types.js';

const MAX_QUEUE_DEPTH = () => parseInt(process.env.MAX_QUEUE_DEPTH ?? '3', 10) || 3;

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'your', 'our', 'can',
  'you', 'please', 'help', 'use', 'want', 'need', 'just', 'make', 'all', 'are', 'was',
  'were', 'will', 'would', 'could', 'should', 'have', 'has', 'had', 'not', 'but', 'out',
  'about', 'there', 'their', 'what', 'when', 'where', 'which', 'how', 'why', 'then',
  'than', 'some', 'more', 'very', 'also', 'been', 'being', 'does', 'did', 'doing',
]);

/** Curated offline concept groups for zero-network semantic expansion. */
const CONCEPT_GROUPS: readonly string[][] = [
  ['code', 'coding', 'program', 'refactor', 'debug', 'bug', 'fix', 'test', 'lint', 'compile', 'typescript', 'javascript', 'python', 'rust', 'git', 'repo', 'pr', 'review', 'patch'],
  ['shell', 'bash', 'zsh', 'terminal', 'command', 'cli', 'script', 'sysadmin', 'ops', 'docker', 'systemd', 'process'],
  ['image', 'picture', 'photo', 'draw', 'render', 'art', 'diffusion', 'comfyui', 'flux', 'sdxl', 'upscale', 'gpu'],
  ['llm', 'chat', 'summarize', 'explain', 'write', 'draft', 'translate', 'ollama', 'vllm', 'inference', 'local', 'model'],
  ['database', 'sql', 'sqlite', 'postgres', 'postgresql', 'mysql', 'query', 'schema', 'table', 'migration'],
  ['xcode', 'swift', 'ios', 'macos', 'iphone', 'simulator', 'appkit', 'swiftui', 'apple'],
  ['web', 'http', 'api', 'fetch', 'scrape', 'browser', 'search', 'research', 'docs', 'documentation'],
];

const TOKEN_TO_CONCEPTS = new Map<string, number[]>();
CONCEPT_GROUPS.forEach((group, idx) => {
  for (const word of group) {
    const stem = simpleStem(word);
    for (const key of new Set([word, stem])) {
      const list = TOKEN_TO_CONCEPTS.get(key) ?? [];
      if (!list.includes(idx)) list.push(idx);
      TOKEN_TO_CONCEPTS.set(key, list);
    }
  }
});

/** Lightweight deterministic suffix stemmer (no external deps). */
export function simpleStem(word: string): string {
  const w = word.toLowerCase();
  if (w.length <= 3) return w;
  if (w.endsWith('ies') && w.length > 4) return w.slice(0, -3) + 'y';
  if (w.endsWith('ing') && w.length > 5) return w.slice(0, -3);
  if (w.endsWith('tion') && w.length > 6) return w.slice(0, -4);
  if (w.endsWith('ment') && w.length > 6) return w.slice(0, -4);
  if (w.endsWith('ers') && w.length > 5) return w.slice(0, -3);
  if (w.endsWith('ed') && w.length > 4) return w.slice(0, -2);
  if (w.endsWith('er') && w.length > 4) return w.slice(0, -2);
  if (w.endsWith('es') && w.length > 4) return w.slice(0, -2);
  if (w.endsWith('ly') && w.length > 4) return w.slice(0, -2);
  if (w.endsWith('s') && !w.endsWith('ss') && w.length > 3) return w.slice(0, -1);
  return w;
}

export function tokenizeForRouting(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9_@.-]+/)
    .map(w => w.replace(/^[._-]+|[._-]+$/g, ''))
    .filter(w => w.length >= 2 && !STOPWORDS.has(w));
}

function charTrigrams(text: string): Map<string, number> {
  const clean = text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const map = new Map<string, number>();
  if (clean.length < 3) return map;
  for (let i = 0; i <= clean.length - 3; i++) {
    const tri = clean.slice(i, i + 3);
    if (tri.trim().length < 2) continue;
    map.set(tri, (map.get(tri) ?? 0) + 1);
  }
  return map;
}

function cosineSimilarity(a: Map<string, number>, b: Map<string, number>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const [k, v] of a) {
    normA += v * v;
    const bv = b.get(k);
    if (bv !== undefined) dot += v * bv;
  }
  for (const v of b.values()) normB += v * v;
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

// ---------------------------------------------------------------------------
// Live EWMA Reliability & Latency Tracker (fed by EventBus)
// ---------------------------------------------------------------------------

interface AgentHealthStats {
  ewmaSuccessRate: number;
  ewmaLatencyMs: number;
  samples: number;
}

const DEFAULT_SUCCESS_RATE = 0.9;
const DEFAULT_LATENCY_MS = 5_000;
const EWMA_ALPHA = 0.25;

const healthByAgent = new Map<string, AgentHealthStats>();
const taskStartTime = new Map<string, number>();

function agentStatsKey(nodeId: string, agentName: string): string {
  return `${nodeId}::${agentName}`;
}

export function getAgentHealthStats(nodeId: string, agentName: string): AgentHealthStats {
  return healthByAgent.get(agentStatsKey(nodeId, agentName)) ?? {
    ewmaSuccessRate: DEFAULT_SUCCESS_RATE,
    ewmaLatencyMs: DEFAULT_LATENCY_MS,
    samples: 0,
  };
}

export function recordRoutingOutcome(
  nodeId: string,
  agentName: string,
  ok: boolean,
  durationMs: number,
): void {
  const key = agentStatsKey(nodeId, agentName);
  const prev = healthByAgent.get(key) ?? {
    ewmaSuccessRate: DEFAULT_SUCCESS_RATE,
    ewmaLatencyMs: DEFAULT_LATENCY_MS,
    samples: 0,
  };
  const clampedDuration = Math.max(10, Math.min(600_000, Number.isFinite(durationMs) ? durationMs : DEFAULT_LATENCY_MS));
  const successVal = ok ? 1 : 0;
  const next: AgentHealthStats = {
    ewmaSuccessRate: prev.samples === 0
      ? (DEFAULT_SUCCESS_RATE * 0.5 + successVal * 0.5)
      : (1 - EWMA_ALPHA) * prev.ewmaSuccessRate + EWMA_ALPHA * successVal,
    ewmaLatencyMs: prev.samples === 0
      ? clampedDuration
      : (1 - EWMA_ALPHA) * prev.ewmaLatencyMs + EWMA_ALPHA * clampedDuration,
    samples: prev.samples + 1,
  };
  healthByAgent.set(key, next);
}

export function resetRouterMetrics(): void {
  healthByAgent.clear();
  taskStartTime.clear();
}

// Automatically track outcomes from the Hub EventBus.
eventBus.on('task.state_changed', (evt) => {
  if (evt.status === 'running') {
    taskStartTime.set(evt.taskId, Date.now());
    return;
  }
  if ((evt.status === 'complete' || evt.status === 'failed' || evt.status === 'timeout') && evt.nodeId && evt.agentName) {
    const started = taskStartTime.get(evt.taskId);
    taskStartTime.delete(evt.taskId);
    // Do not penalize worker health for operator denials or offline/queue-full rejections before run.
    if (evt.status === 'failed' && evt.error && /^(Denied by|Queue full|Worker offline)/i.test(evt.error)) {
      return;
    }
    const elapsed = started ? Date.now() - started : DEFAULT_LATENCY_MS;
    recordRoutingOutcome(evt.nodeId, evt.agentName, evt.status === 'complete', elapsed);
  } else if (evt.status === 'cancelled') {
    taskStartTime.delete(evt.taskId);
  }
});

// ---------------------------------------------------------------------------
// Logical Project Path Mapping & `cwd`-Aware Node Compatibility
// ---------------------------------------------------------------------------

type ProjectMapConfig = Record<string, string | Record<string, string>>;

function loadProjectMap(): ProjectMapConfig {
  const raw = process.env.ANYAGENT_PROJECT_MAP?.trim() || getHubKv('project_map')?.trim() || '';
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as ProjectMapConfig;
    }
  } catch { /* ignore malformed JSON */ }
  return {};
}

function parseNodeAllowedCwds(node: NodeRow | undefined): string[] {
  if (!node?.allowed_cwds) return [];
  try {
    const arr = JSON.parse(node.allowed_cwds);
    return Array.isArray(arr) ? arr.filter((s): s is string => typeof s === 'string' && s.length > 0) : [];
  } catch {
    return [];
  }
}

function parseNodeProjects(node: NodeRow | undefined): Record<string, string> {
  if (!node?.projects_json) return {};
  try {
    const obj = JSON.parse(node.projects_json);
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? (obj as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function inferNodePlatform(node: NodeRow | undefined, alias: string): 'darwin' | 'linux' | 'win32' | undefined {
  const explicit = (node?.platform ?? '').trim().toLowerCase();
  if (explicit === 'darwin' || explicit === 'macos' || explicit === 'osx') return 'darwin';
  if (explicit === 'linux') return 'linux';
  if (explicit === 'win32' || explicit === 'windows') return 'win32';
  const hay = `${alias} ${node?.name ?? ''} ${node?.description ?? ''}`.toLowerCase();
  if (/\b(?:mac|macbook|macos|darwin|osx|imac|mac_pro|mac-pro|mac_studio|mac-studio|mac_mini|mac-mini|mac_laptop|mac-laptop)\b/.test(hay)) {
    return 'darwin';
  }
  if (/\b(?:linux|ubuntu|debian|fedora|rhel|centos|nixos|arch|alpine)\b/.test(hay)) {
    return 'linux';
  }
  if (/\b(?:win32|windows|wsl2?)\b/.test(hay) && !/\blinux\b/.test(hay)) {
    return 'win32';
  }
  return undefined;
}

function lookupLogicalProjectForNode(
  projectKey: string,
  node: NodeRow | undefined,
  alias: string,
  projectMap: ProjectMapConfig,
): { mappedPath?: string; explicitlyExcluded?: boolean } {
  const key = projectKey.trim();
  if (!key) return {};

  const nodeProjects = parseNodeProjects(node);
  if (nodeProjects[key]) {
    return { mappedPath: nodeProjects[key] };
  }

  const entry = projectMap[key];
  if (typeof entry === 'string' && entry.trim()) {
    return { mappedPath: entry.trim() };
  }
  if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
    const normAlias = alias.toLowerCase().replace(/[-_]+/g, '_');
    for (const [k, v] of Object.entries(entry)) {
      if (k === '*') continue;
      if (k === node?.node_id || k.toLowerCase() === alias.toLowerCase() || k.toLowerCase().replace(/[-_]+/g, '_') === normAlias) {
        if (typeof v === 'string' && v.trim()) return { mappedPath: v.trim() };
      }
    }
    if (typeof entry['*'] === 'string' && entry['*'].trim()) {
      return { mappedPath: entry['*'].trim() };
    }
    return { explicitlyExcluded: true };
  }

  // Fallback: match logical project name against basename of worker's declared `allowedCwds`
  const allowedCwds = parseNodeAllowedCwds(node);
  const hit = allowedCwds.find((dir) => {
    const clean = dir.replace(/[\\/]+$/, '');
    const base = clean.split(/[\\/]/).pop() ?? '';
    return base.toLowerCase() === key.toLowerCase();
  });
  if (hit) return { mappedPath: hit };

  return {};
}

function extractLogicalProjectKey(rawCwd?: string, project?: string): string | undefined {
  const c = rawCwd?.trim() ?? '';
  if (c.startsWith('project:')) return c.slice('project:'.length).trim() || undefined;
  if (c.startsWith('@') && !c.includes('/') && !c.includes('\\')) return c.slice(1).trim() || undefined;
  if (c && !c.startsWith('/') && !c.startsWith('~') && !c.startsWith('.') && !/^[A-Za-z]:[\\/]/.test(c) && !c.includes('/') && !c.includes('\\')) {
    return c;
  }
  if (!c && project?.trim()) return project.trim();
  return undefined;
}

/**
 * Resolve a caller's `cwd` (or logical `project` name via `ANYAGENT_PROJECT_MAP` /
 * worker `allowedCwds`) to the concrete filesystem path on `nodeId`.
 */
export function resolveNodeCwd(rawCwd: string | undefined, nodeId: string, project?: string): string | undefined {
  const node = getNodeById(nodeId);
  const alias = node ? nodeDisplayAlias(node) : nodeId.replace(/^node_/, '').slice(0, 8);
  const projectMap = loadProjectMap();
  const logicalKey = extractLogicalProjectKey(rawCwd, project);
  if (logicalKey) {
    const found = lookupLogicalProjectForNode(logicalKey, node, alias, projectMap);
    if (found.mappedPath) return found.mappedPath;
  }
  return rawCwd?.trim() || undefined;
}

export function evaluateCwdCompatibility(
  nodeId: string,
  cwd?: string,
  project?: string,
): { compatible: boolean; scoreDelta: number; reason?: string } {
  const trimmedCwd = cwd?.trim() ?? '';
  const trimmedProj = project?.trim() ?? '';
  if (!trimmedCwd && !trimmedProj) {
    return { compatible: true, scoreDelta: 0 };
  }

  const node = getNodeById(nodeId);
  const alias = node ? nodeDisplayAlias(node) : nodeId.replace(/^node_/, '').slice(0, 8);
  const projectMap = loadProjectMap();

  const logicalKey = extractLogicalProjectKey(trimmedCwd || undefined, trimmedProj || undefined);
  if (logicalKey) {
    const projLookup = lookupLogicalProjectForNode(logicalKey, node, alias, projectMap);
    if (projLookup.mappedPath) {
      return { compatible: true, scoreDelta: 25, reason: `project "${logicalKey}" mapped on ${alias}` };
    }
    if (projLookup.explicitlyExcluded) {
      return { compatible: false, scoreDelta: -60, reason: `project "${logicalKey}" not mapped on ${alias}` };
    }
  }

  if (!trimmedCwd) {
    return { compatible: true, scoreDelta: 0 };
  }

  const effectivePath = logicalKey
    ? (lookupLogicalProjectForNode(logicalKey, node, alias, projectMap).mappedPath ?? trimmedCwd)
    : trimmedCwd;

  // 1. Check declared worker `allowedCwds` prefixes when present
  const allowedCwds = parseNodeAllowedCwds(node);
  if (allowedCwds.length > 0 && (effectivePath.startsWith('/') || effectivePath.startsWith('~') || /^[A-Za-z]:[\\/]/.test(effectivePath))) {
    const normTarget = effectivePath.replace(/\/+$/, '');
    const withinAllowed = allowedCwds.some((root) => {
      const normRoot = root.replace(/\/+$/, '');
      return normTarget === normRoot || normTarget.startsWith(`${normRoot}/`) || normTarget.startsWith(`${normRoot}\\`);
    });
    if (withinAllowed) {
      return { compatible: true, scoreDelta: 25, reason: `cwd allowed on ${alias}` };
    }
    return { compatible: false, scoreDelta: -80, reason: `cwd outside allowedCwds on ${alias}` };
  }

  // 2. Check OS path-convention compatibility (`/Users/...` macOS vs `/home/...` Linux vs `C:\...` Windows)
  const platform = inferNodePlatform(node, alias);
  if (platform) {
    const isMacPath = /^\/(?:Users|Volumes|Applications|Library)\//.test(effectivePath);
    const isLinuxHomePath = /^\/home\//.test(effectivePath);
    const isWinPath = /^[A-Za-z]:[\\/]/.test(effectivePath);

    if (isMacPath) {
      return platform === 'darwin'
        ? { compatible: true, scoreDelta: 20, reason: `macOS path matches ${alias}` }
        : { compatible: false, scoreDelta: -60, reason: `macOS path incompatible with ${platform} node ${alias}` };
    }
    if (isLinuxHomePath) {
      return platform === 'linux'
        ? { compatible: true, scoreDelta: 20, reason: `Linux path matches ${alias}` }
        : { compatible: false, scoreDelta: -60, reason: `Linux path incompatible with ${platform} node ${alias}` };
    }
    if (isWinPath) {
      return platform === 'win32'
        ? { compatible: true, scoreDelta: 20, reason: `Windows path matches ${alias}` }
        : { compatible: false, scoreDelta: -60, reason: `Windows path incompatible with ${platform} node ${alias}` };
    }
  }

  return { compatible: true, scoreDelta: 0 };
}

// ---------------------------------------------------------------------------
// 3-Stage Hybrid Router
// ---------------------------------------------------------------------------

export interface RoutingCandidateScore {
  agent: string;
  node: string;
  nodeId: string;
  totalScore: number;
  matchScore: number;
  loadScore: number;
  freeSlots: number;
  queueDepth: number;
  ewmaSuccessRate: number;
  ewmaLatencyMs: number;
  reasons: string[];
}

export interface RoutingDecision {
  chosen?: { agent: string; node: string; nodeId: string };
  stage: 'single' | 'exact_mention' | 'hybrid_bm25' | 'load_tiebreak' | 'fallback' | 'none';
  reason: string;
  candidates: RoutingCandidateScore[];
}

export interface HybridRoutingResult {
  type: 'matched' | 'single' | 'ambiguous' | 'none';
  agent?: AgentRow;
  agents?: AgentRow[];
  method: RoutingMethod;
  decision: RoutingDecision;
}

interface PreparedCandidate {
  agent: AgentRow;
  alias: string;
  capabilities: string[];
  capStems: string[];
  docTokens: string[];
  termFreqs: Map<string, number>;
  conceptIds: Set<number>;
  trigrams: Map<string, number>;
  freeSlots: number;
  queueDepth: number;
  health: AgentHealthStats;
}

function aliasForNode(nodeId: string): string {
  const node = getNodeById(nodeId);
  return node ? nodeDisplayAlias(node) : nodeId.replace(/^node_/, '').slice(0, 8);
}

function prepareCandidate(agent: AgentRow): PreparedCandidate {
  const alias = aliasForNode(agent.node_id);
  let capabilities: string[] = [];
  try {
    const parsed = JSON.parse(agent.capabilities || '[]');
    if (Array.isArray(parsed)) capabilities = parsed.map(String);
  } catch {
    capabilities = [];
  }

  const capTokens = capabilities.flatMap(c => tokenizeForRouting(c));
  const capStems = capTokens.map(simpleStem);
  const nameTokens = tokenizeForRouting(agent.name);
  const descTokens = tokenizeForRouting(agent.description || '');
  const driverTokens = agent.driver ? [agent.driver.toLowerCase()] : [];
  const docTokens = [...nameTokens, ...capTokens, ...descTokens, ...driverTokens].map(simpleStem);

  const termFreqs = new Map<string, number>();
  for (const t of docTokens) {
    termFreqs.set(t, (termFreqs.get(t) ?? 0) + 1);
  }

  const conceptIds = new Set<number>();
  for (const t of [...nameTokens, ...capTokens, ...descTokens]) {
    for (const key of [t, simpleStem(t)]) {
      const ids = TOKEN_TO_CONCEPTS.get(key);
      if (ids) for (const id of ids) conceptIds.add(id);
    }
  }

  const fullText = `${agent.name} ${capabilities.join(' ')} ${agent.description || ''}`;
  const trigrams = charTrigrams(fullText);

  const maxSlots = Math.max(
    1,
    Math.min(
      scheduler.getNodeMaxConcurrency(agent.node_id),
      agent.concurrency ?? 1,
    ),
  );
  const activeOnNode = scheduler.getActiveSlotCount(agent.node_id);
  const nodeMax = scheduler.getNodeMaxConcurrency(agent.node_id);
  const nodeFree = Math.max(0, nodeMax - activeOnNode);
  const freeSlots = Math.min(maxSlots, nodeFree);
  const queueDepth = getQueuedTasksByNodeId(agent.node_id).length;
  const health = getAgentHealthStats(agent.node_id, agent.name);

  return {
    agent,
    alias,
    capabilities,
    capStems,
    docTokens,
    termFreqs,
    conceptIds,
    trigrams,
    freeSlots,
    queueDepth,
    health,
  };
}

/**
 * Route an intent across eligible online agents using the 3-stage hybrid pipeline.
 */
export function routeIntent(
  intent: string,
  allow?: (agent: AgentRow) => boolean,
  opts?: { cwd?: string; project?: string; sessionId?: string },
): HybridRoutingResult {
  // Stage 1 — Hard Eligibility
  const allAllowed = getAllAgents().filter(a => !allow || allow(a));
  const onlineAgents = allAllowed.filter(a => isNodeOnline(a.node_id));

  if (onlineAgents.length === 0) {
    return {
      type: 'none',
      method: 'matched',
      decision: { stage: 'none', reason: 'No online eligible agents', candidates: [] },
    };
  }

  const preparedAll = onlineAgents.map(prepareCandidate);
  // Filter out cwd-incompatible nodes when at least one cwd-compatible online node exists!
  const cwdChecks = new Map<string, ReturnType<typeof evaluateCwdCompatibility>>();
  for (const c of preparedAll) {
    if (!cwdChecks.has(c.agent.node_id)) {
      cwdChecks.set(c.agent.node_id, evaluateCwdCompatibility(c.agent.node_id, opts?.cwd, opts?.project));
    }
  }
  const cwdCompatible = preparedAll.filter(c => cwdChecks.get(c.agent.node_id)?.compatible !== false);
  const cwdFilteredPool = cwdCompatible.length > 0 ? cwdCompatible : preparedAll;

  const maxQueue = MAX_QUEUE_DEPTH();
  const nonFull = cwdFilteredPool.filter(c => c.freeSlots > 0 || c.queueDepth < maxQueue);
  const pool = nonFull.length > 0 ? nonFull : cwdFilteredPool;

  if (pool.length === 1) {
    const only = pool[0];
    const scoreRow: RoutingCandidateScore = {
      agent: only.agent.name,
      node: only.alias,
      nodeId: only.agent.node_id,
      totalScore: 100,
      matchScore: 100,
      loadScore: only.freeSlots > 0 ? 10 : 0,
      freeSlots: only.freeSlots,
      queueDepth: only.queueDepth,
      ewmaSuccessRate: Number(only.health.ewmaSuccessRate.toFixed(3)),
      ewmaLatencyMs: Math.round(only.health.ewmaLatencyMs),
      reasons: ['only eligible online agent'],
    };
    return {
      type: 'single',
      agent: only.agent,
      method: 'single',
      decision: {
        chosen: { agent: only.agent.name, node: only.alias, nodeId: only.agent.node_id },
        stage: 'single',
        reason: `Only eligible online agent: ${only.agent.name}@${only.alias}`,
        candidates: [scoreRow],
      },
    };
  }

  // Stage 2 — Hybrid Deterministic Scoring (Exact Mention + Capability Tags + BM25 + Local Semantic)
  const rawTokens = tokenizeForRouting(intent);
  const intentStems = rawTokens.map(simpleStem);
  const intentLower = intent.toLowerCase();
  const intentTrigrams = charTrigrams(intent);
  const intentConcepts = new Set<number>();
  for (const tok of rawTokens) {
    for (const key of [tok, simpleStem(tok)]) {
      const ids = TOKEN_TO_CONCEPTS.get(key);
      if (ids) for (const id of ids) intentConcepts.add(id);
    }
  }

  // Compute BM25 IDF across pool
  const N = pool.length;
  const avgDocLen = pool.reduce((sum, c) => sum + Math.max(1, c.docTokens.length), 0) / N;
  const docFreq = new Map<string, number>();
  for (const c of pool) {
    for (const term of c.termFreqs.keys()) {
      docFreq.set(term, (docFreq.get(term) ?? 0) + 1);
    }
  }
  const k1 = 1.5;
  const b = 0.75;
  const semanticEnabled = process.env.ROUTER_LOCAL_SEMANTIC !== '0';
  const latestAffinity = opts?.sessionId?.trim() ? getLatestAgentSession(opts.sessionId.trim()) : undefined;
  const namedAffinityCache = new Map<string, ReturnType<typeof getAgentSession>>();
  const getAffinityForAgent = (agentName: string) => {
    const sid = opts?.sessionId?.trim();
    if (!sid) return undefined;
    if (!namedAffinityCache.has(agentName)) {
      namedAffinityCache.set(agentName, getAgentSession(sid, agentName));
    }
    return namedAffinityCache.get(agentName);
  };

  const scored: Array<{
    cand: PreparedCandidate;
    exactMention: boolean;
    matchScore: number;
    loadScore: number;
    totalScore: number;
    reasons: string[];
  }> = [];

  for (const c of pool) {
    let matchScore = 0;
    let exactMention = false;
    const reasons: string[] = [];
    const nameLower = c.agent.name.toLowerCase();
    const aliasLower = c.alias.toLowerCase();
    const qualified = `${nameLower}@${aliasLower}`;
    const qualifiedHyphen = `${nameLower}@${aliasLower.replace(/_/g, '-')}`;

    // 2a. Exact agent@alias (including hyphen/underscore variant) or agent name mention
    if (
      rawTokens.includes(qualified) ||
      rawTokens.includes(qualifiedHyphen) ||
      new RegExp(`\\b${escapeRegex(qualified)}\\b`, 'i').test(intentLower) ||
      (qualifiedHyphen !== qualified && new RegExp(`\\b${escapeRegex(qualifiedHyphen)}\\b`, 'i').test(intentLower))
    ) {
      matchScore += 100;
      exactMention = true;
      reasons.push(`exact mention ${qualified} (+100)`);
    } else if (rawTokens.includes(nameLower)) {
      matchScore += 60;
      exactMention = true;
      reasons.push(`exact name ${nameLower} (+60)`);
    }

    const cwdEval = cwdChecks.get(c.agent.node_id);
    if (cwdEval && cwdEval.scoreDelta !== 0) {
      matchScore += cwdEval.scoreDelta;
      if (cwdEval.reason) reasons.push(cwdEval.reason);
    }

    // 2a+. Stateful session affinity bonus (keep multi-turn session on the same online machine + CLI session)
    if (opts?.sessionId?.trim()) {
      const exactAff = getAffinityForAgent(c.agent.name);
      if (latestAffinity && latestAffinity.agent_name === c.agent.name && latestAffinity.node_id === c.agent.node_id) {
        matchScore += 15;
        reasons.push('session-affinity');
      } else if (exactAff && exactAff.node_id === c.agent.node_id) {
        matchScore += 12;
        reasons.push('session-affinity');
      }
    }

    // 2b. Capability tag matches (exact stemmed & meaningful prefix >= 4 chars)
    let capHits = 0;
    const matchedCaps = new Set<string>();
    for (let i = 0; i < rawTokens.length; i++) {
      const word = rawTokens[i];
      const stem = intentStems[i];
      for (const cap of c.capabilities) {
        const capLower = cap.toLowerCase();
        const capStem = simpleStem(capLower);
        if (word === capLower || stem === capStem) {
          if (!matchedCaps.has(capLower)) {
            matchScore += 15;
            capHits++;
            matchedCaps.add(capLower);
          }
        } else if (
          word.length >= 4 && capLower.length >= 4 &&
          (capLower.startsWith(word) || word.startsWith(capLower) || capStem.startsWith(stem) || stem.startsWith(capStem))
        ) {
          if (!matchedCaps.has(capLower)) {
            matchScore += 8;
            capHits++;
            matchedCaps.add(capLower);
          }
        }
      }
    }
    if (capHits > 0) {
      reasons.push(`capabilities [${[...matchedCaps].join(',')}]`);
    }

    // 2c. BM25 TF-IDF over name + capabilities + description + driver
    let bm25 = 0;
    const docLen = Math.max(1, c.docTokens.length);
    const uniqueIntentStems = new Set(intentStems);
    for (const term of uniqueIntentStems) {
      const tf = c.termFreqs.get(term) ?? 0;
      if (tf === 0) continue;
      const df = docFreq.get(term) ?? 0;
      // Smoothed IDF so even common fleet terms contribute positively
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      bm25 += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (docLen / avgDocLen))));
    }
    if (bm25 > 0) {
      const scaledBm25 = bm25 * 6;
      matchScore += scaledBm25;
      reasons.push(`bm25=${scaledBm25.toFixed(1)}`);
    }

    // 2d. Optional local zero-network semantic similarity (concept overlap + char 3-gram cosine)
    if (semanticEnabled) {
      let sharedConcepts = 0;
      for (const cid of intentConcepts) {
        if (c.conceptIds.has(cid)) sharedConcepts++;
      }
      const conceptBoost = Math.min(6, sharedConcepts * 3);
      const triSim = cosineSimilarity(intentTrigrams, c.trigrams);
      const triBoost = triSim > 0.12 ? triSim * 6 : 0;
      const semScore = conceptBoost + triBoost;
      if (semScore > 0.5) {
        matchScore += semScore;
        reasons.push(`semantic=${semScore.toFixed(1)}`);
      }
    }

    // Stage 3 — Load-Aware Score (bounded so it never overrides a clear capability winner,
    // while decisively breaking ties between equally qualified workers!)
    let loadScore = 0;
    if (c.freeSlots > 0) {
      loadScore += 4 + Math.min(2, c.freeSlots - 1) * 0.5;
      reasons.push(`freeSlots=${c.freeSlots}`);
    } else {
      loadScore -= Math.min(4, c.queueDepth * 1.5);
      reasons.push(`busy(q=${c.queueDepth})`);
    }
    // EWMA success rate (0..2 pts) + latency preference (0..1 pt)
    loadScore += c.health.ewmaSuccessRate * 2.0;
    loadScore += Math.max(0, 1 - Math.min(1, c.health.ewmaLatencyMs / 60_000));

    scored.push({
      cand: c,
      exactMention,
      matchScore,
      loadScore,
      totalScore: matchScore + loadScore,
      reasons,
    });
  }

  // Sort by match tiers first (if matchScore diff > 2.0, higher matchScore wins;
  // within a 2.0 match tie band, Stage 3 loadScore breaks the tie!), then deterministic pairing order.
  scored.sort((a, b) => {
    const matchDiff = b.matchScore - a.matchScore;
    if (Math.abs(matchDiff) > 2.0) return matchDiff;
    const totalDiff = b.totalScore - a.totalScore;
    if (Math.abs(totalDiff) > 0.05) return totalDiff;
    if (a.cand.freeSlots !== b.cand.freeSlots) return b.cand.freeSlots - a.cand.freeSlots;
    if (a.cand.queueDepth !== b.cand.queueDepth) return a.cand.queueDepth - b.cand.queueDepth;
    const createdCmp = a.cand.agent.created_at.localeCompare(b.cand.agent.created_at);
    if (createdCmp !== 0) return createdCmp;
    return a.cand.agent.node_id.localeCompare(b.cand.agent.node_id);
  });

  const candidateSummaries: RoutingCandidateScore[] = scored.map(s => ({
    agent: s.cand.agent.name,
    node: s.cand.alias,
    nodeId: s.cand.agent.node_id,
    totalScore: Number(s.totalScore.toFixed(2)),
    matchScore: Number(s.matchScore.toFixed(2)),
    loadScore: Number(s.loadScore.toFixed(2)),
    freeSlots: s.cand.freeSlots,
    queueDepth: s.cand.queueDepth,
    ewmaSuccessRate: Number(s.cand.health.ewmaSuccessRate.toFixed(3)),
    ewmaLatencyMs: Math.round(s.cand.health.ewmaLatencyMs),
    reasons: s.reasons,
  }));

  const top = scored[0];
  const second = scored[1];

  // Clear match winner (or load-broken tie among matching agents)
  if (top.matchScore > 0) {
    const closeMatchTie = second && Math.abs(top.matchScore - second.matchScore) <= 2.0;
    const loadBrokeTie = closeMatchTie && (top.loadScore - second.loadScore > 0.1);
    const sameAgentName = second && top.cand.agent.name === second.cand.agent.name;

    if (!closeMatchTie || loadBrokeTie || sameAgentName) {
      const stage: RoutingDecision['stage'] = loadBrokeTie
        ? 'load_tiebreak'
        : top.exactMention
          ? 'exact_mention'
          : 'hybrid_bm25';
      const reason = loadBrokeTie
        ? `Matched ${top.cand.agent.name}@${top.cand.alias} via load tie-break (freeSlots=${top.cand.freeSlots}, success=${(top.cand.health.ewmaSuccessRate * 100).toFixed(0)}%)`
        : `Matched ${top.cand.agent.name}@${top.cand.alias} (${top.reasons.slice(0, 3).join(', ')})`;

      return {
        type: 'matched',
        agent: top.cand.agent,
        method: 'matched',
        decision: {
          chosen: { agent: top.cand.agent.name, node: top.cand.alias, nodeId: top.cand.agent.node_id },
          stage,
          reason,
          candidates: candidateSummaries,
        },
      };
    }
  }

  // Ambiguous across distinct agents with indistinguishable match & load scores
  return {
    type: 'ambiguous',
    agents: scored.map(s => s.cand.agent),
    method: 'user_selected',
    decision: {
      chosen: { agent: top.cand.agent.name, node: top.cand.alias, nodeId: top.cand.agent.node_id },
      stage: 'fallback',
      reason: `Ambiguous intent across ${scored.length} agents; top ranked is ${top.cand.agent.name}@${top.cand.alias}`,
      candidates: candidateSummaries,
    },
  };
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
