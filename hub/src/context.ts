import { readFileSync, writeFileSync, appendFileSync, existsSync, unlinkSync, chmodSync } from 'fs';
import { join } from 'path';
import { getRecentCompletedTasksByScope } from './db.js';
import { dataDir } from './paths.js';

const CONTEXT_PATH = join(dataDir(), 'context.md');

export function getContext(): string {
  if (!existsSync(CONTEXT_PATH)) return '';
  return readFileSync(CONTEXT_PATH, 'utf-8').trim();
}

export function setContext(text: string): void {
  writeFileSync(CONTEXT_PATH, text.trim() + '\n', { mode: 0o600 });
  try { chmodSync(CONTEXT_PATH, 0o600); } catch { /* best effort */ }
}

export function appendContext(line: string): void {
  const clean = line.trim();
  if (!clean) return;
  if (existsSync(CONTEXT_PATH)) {
    appendFileSync(CONTEXT_PATH, clean + '\n', { mode: 0o600 });
  } else {
    writeFileSync(CONTEXT_PATH, clean + '\n', { mode: 0o600 });
  }
  try { chmodSync(CONTEXT_PATH, 0o600); } catch { /* best effort */ }
}

export function clearContext(): void {
  if (existsSync(CONTEXT_PATH)) {
    unlinkSync(CONTEXT_PATH);
  }
}

/**
 * Build the spawn context for a task.
 * Strictly isolates recent-task history by (chatId, tokenLabel) so scoped
 * MCP/A2A tokens never see admin or other tokens' tasks (SEC-08 / RT-04).
 */
export function buildSpawnContext(
  chatId: number | null,
  intent: string,
  opts?: { tokenLabel?: string | null; allowContext?: boolean; conversationSessionId?: string | null },
): string {
  const parts: string[] = [];

  // Operator context (omitted for scoped tokens unless explicitly allowed)
  if (opts?.allowContext !== false) {
    const ctx = getContext();
    if (ctx) {
      parts.push('[Operator context]');
      parts.push(ctx);
      parts.push('');
    }
  }

  // Recent completed tasks scoped strictly to the caller's principal (and conversation session if provided)
  const recent = getRecentCompletedTasksByScope(chatId, opts?.tokenLabel, 5, opts?.conversationSessionId);
  if (recent.length > 0) {
    parts.push('[Recent tasks]');
    for (const t of recent) {
      const summary = t.result_summary ? t.result_summary.slice(0, 100) : 'no output';
      parts.push(`- ${t.intent.slice(0, 80)} → ${t.status}: ${summary}`);
    }
    parts.push('');
  }

  // Current intent
  parts.push('[Current task]');
  parts.push(intent);

  return parts.join('\n');
}
