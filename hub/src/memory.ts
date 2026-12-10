/**
 * Vendor-Neutral Local Shared Memory Vault.
 *
 * Solves AI vendor memory lock-in: instead of trapping project decisions in
 * ChatGPT Memory, Claude Projects, or Cursor Rules, AnyAgent keeps a local,
 * private SQLite memory vault searchable by EVERY model and client (Claude,
 * ChatGPT, Cursor, Codex, Gemini, Ollama) via MCP (`anyagent_memory`),
 * Console UI, and `anyagent ctl memory`.
 */

import {
  upsertMemoryEntry,
  listMemoryEntries,
  deleteMemoryEntry,
  deleteMemoryEntryById,
  type MemoryEntryRow,
} from './db.js';

export interface MemoryItem {
  id: number;
  project: string;
  key: string;
  value: string;
  tags: string[];
  source: string;
  createdAt: string;
  updatedAt: string;
  score?: number;
}

function normalizeProject(p?: string): string {
  const clean = (p ?? 'default').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-');
  return clean || 'default';
}

function toMemoryItem(row: MemoryEntryRow, score?: number): MemoryItem {
  let tags: string[] = [];
  try { tags = JSON.parse(row.tags_json || '[]') as string[]; } catch { tags = []; }
  return {
    id: row.id,
    project: row.project,
    key: row.key,
    value: row.value,
    tags,
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(score !== undefined ? { score } : {}),
  };
}

export function saveMemory(params: {
  project?: string;
  key: string;
  value: string;
  tags?: string[];
  source?: string;
}): MemoryItem {
  const key = params.key.trim().slice(0, 128);
  const value = params.value.trim().slice(0, 16_384);
  if (!key) throw new Error('Memory key is required');
  if (!value) throw new Error('Memory value is required');
  const tags = (params.tags ?? [])
    .map(t => t.trim().toLowerCase())
    .filter(Boolean)
    .slice(0, 16);
  const row = upsertMemoryEntry({
    project: normalizeProject(params.project),
    key,
    value,
    tags,
    source: (params.source ?? 'console').slice(0, 64),
  });
  return toMemoryItem(row);
}

export function listMemories(project?: string, limit = 100): MemoryItem[] {
  const p = project && project !== '*' ? normalizeProject(project) : undefined;
  return listMemoryEntries(p, limit).map(r => toMemoryItem(r));
}

export function removeMemory(project: string | undefined, key: string): boolean {
  return deleteMemoryEntry(normalizeProject(project), key.trim());
}

export function removeMemoryById(id: number): boolean {
  return deleteMemoryEntryById(id);
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9_.-]+/)
    .filter(t => t.length >= 2);
}

/**
 * Deterministic local BM25-style keyword + tag search across the Memory Vault.
 */
export function searchMemories(
  query: string,
  opts?: { project?: string; limit?: number },
): MemoryItem[] {
  const limit = Math.max(1, Math.min(50, opts?.limit ?? 10));
  const candidates = listMemories(opts?.project, 500);
  const qTokens = tokenize(query);
  if (qTokens.length === 0) return candidates.slice(0, limit);

  const scored: Array<{ item: MemoryItem; score: number }> = [];
  const qLower = query.trim().toLowerCase();

  for (const item of candidates) {
    const keyLower = item.key.toLowerCase();
    const valLower = item.value.toLowerCase();
    const tagStr = item.tags.join(' ').toLowerCase();
    let score = 0;

    if (keyLower === qLower) score += 10;
    else if (keyLower.includes(qLower)) score += 6;
    if (valLower.includes(qLower)) score += 4;

    for (const tok of qTokens) {
      if (keyLower.includes(tok)) score += 3;
      if (item.tags.some(t => t === tok || t.includes(tok))) score += 2.5;
      if (valLower.includes(tok)) score += 1.5;
      if (item.project.includes(tok)) score += 1;
    }
    if (score > 0) {
      scored.push({ item: { ...item, score: Number(score.toFixed(2)) }, score });
    }
  }

  scored.sort((a, b) => b.score - a.score || b.item.updatedAt.localeCompare(a.item.updatedAt));
  return scored.slice(0, limit).map(s => s.item);
}

/**
 * Build a concise project memory context preamble to inject into any agent call.
 */
export function buildProjectMemoryPreamble(project: string, intent?: string, maxEntries = 6): string {
  const items = intent?.trim()
    ? searchMemories(intent, { project, limit: maxEntries })
    : listMemories(project, maxEntries);
  const chosen = items.length > 0 ? items : listMemories(project, Math.min(3, maxEntries));
  if (chosen.length === 0) return '';
  const lines = chosen.map(m => `- [${m.key}]${m.tags.length ? ` (${m.tags.join(', ')})` : ''}: ${m.value.slice(0, 400)}`);
  return `[Shared AnyAgent Memory — project: ${normalizeProject(project)}]\n${lines.join('\n')}\n\n`;
}
