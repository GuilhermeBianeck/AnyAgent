/**
 * Sanitization of worker-declared metadata (AR-2).
 *
 * Agent descriptions and capabilities flow from a worker, through the hub, into
 * the MCP tool list that every connected client (Claude Code, Cursor, ...)
 * hands to its model. That makes them a prompt-injection surface ("tool
 * poisoning"): a compromised worker could plant instructions that target
 * clients on OTHER machines. OWASP's MCP guidance is to treat the whole tool
 * schema as untrusted input.
 *
 * This module is pure (no DB, no I/O) so it is trivially testable. It is a
 * first line of defence: it removes invisible/structural tricks and bounds the
 * payload size. Definition pinning (AR-3) is the control that catches a worker
 * changing its story later.
 */

import type { AgentDriver, SandboxLevel } from './types.js';

export const LIMITS = {
  agentName: 64,
  description: 300,
  nodeName: 64,
  nodeDescription: 300,
  capability: 32,
  capabilities: 16,
  binary: 512,
  arg: 1024,
  args: 64,
  resourceLock: 64,
  inputSchemaBytes: 16_384,
} as const;

const VALID_DRIVERS = new Set<AgentDriver>(['exec', 'pty', 'http', 'mcp-proxy']);
const VALID_SANDBOXES = new Set<SandboxLevel>(['none', 'standard', 'strict', 'container']);
const RESOURCE_LOCK_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

const AGENT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

// Characters that render invisibly or reorder text, and are the standard way
// to hide instructions from a human reviewer while the model still reads them.
// Uses Unicode general categories (\p{Cf}, \p{Co}) plus fillers/non-emoji VS
// while explicitly preserving U+FE0F (emoji variation selector-16) and \t \n \r.
const INVISIBLE_RE = new RegExp(
  [
    '[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F-\\u009F]', // C0/C1 controls (keeps \t \n \r for whitespace pass)
    '[\\u00AD\\u034F\\u061C\\u070F\\u08E2\\u115F\\u1160\\u17B4\\u17B5\\u180B-\\u180E]', // soft hyphen, CGJ, ALM, Arabic/Mongolian format controls, fillers
    '[\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u2064\\u2066-\\u206F]', // zero-width, bidi embeddings/isolates
    '[\\u2800\\u3164\\uFE00-\\uFE0E\\uFEFF\\uFFA0\\uFFF9-\\uFFFB]',   // Braille blank, Hangul fillers, non-emoji VS1-15, BOM, interlinear
    '\\uDB40[\\uDC00-\\uDC7F]',                                        // U+E0000–E007F tag chars ("ASCII smuggling")
    '\\uDB40[\\uDD00-\\uDDEF]',                                        // U+E0100–E01EF variation selectors supplement
    '\\p{Cf}',                                                         // All remaining Unicode Format characters
    '\\p{Co}',                                                         // Private Use characters
  ].join('|'),
  'gu',
);

// Control/bidi characters forbidden inside executable binary paths and CLI args (SEC-09).
const UNSAFE_EXEC_CHAR_RE = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]|\uDB40[\uDC00-\uDC7F]/;

// Tool descriptions are plain text. HTML/XML-like tags (`<IMPORTANT>`,
// `<system>`, `<!-- ... -->`) are the classic tool-poisoning marker and have
// no legitimate use. Unlimited attribute length + optional leading whitespace
// after `<` closes SEC-13 bypasses while leaving plain comparisons (`a < b`) alone.
const COMMENT_RE = /<!--[\s\S]*?-->/g;
const TAG_RE = /<\/?[A-Za-z][A-Za-z0-9_:-]{0,64}(?:\s[^<>]*)?\/?>/g;

export interface TextResult {
  value: string;
  changed: boolean;
}

/** Strip invisible characters and tags (to fixed point), collapse whitespace, cap length. */
export function sanitizeText(input: unknown, maxLen: number): TextResult {
  const original = typeof input === 'string' ? input : input == null ? '' : String(input);
  let s = original.normalize('NFC');
  s = s.replace(INVISIBLE_RE, '');
  // Loop tag/comment stripping to a fixed point so nested markers like
  // `<<IMPORTANT>IMPORTANT>` cannot reconstruct `<IMPORTANT>` (SEC-13).
  let prev: string;
  let guard = 0;
  do {
    prev = s;
    s = s.replace(COMMENT_RE, ' ');
    s = s.replace(TAG_RE, ' ');
  } while (s !== prev && ++guard < 10);
  s = s.replace(/\s+/g, ' ').trim();
  if (s.length > maxLen) s = s.slice(0, maxLen - 1).trimEnd() + '…';
  return { value: s, changed: s !== original };
}

export function isValidAgentName(name: unknown): name is string {
  return typeof name === 'string' && AGENT_NAME_RE.test(name);
}

/** Lower-case, restrict to [a-z0-9_-], dedupe, cap count and length. */
export function sanitizeCapabilities(input: unknown): { value: string[]; changed: boolean } {
  const raw = Array.isArray(input) ? input : [];
  const out: string[] = [];
  for (const c of raw) {
    if (typeof c !== 'string') continue;
    const v = c.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, LIMITS.capability);
    if (v && !out.includes(v)) out.push(v);
    if (out.length >= LIMITS.capabilities) break;
  }
  const changed = !Array.isArray(input) ? input !== undefined : out.length !== input.length || out.some((v, i) => v !== input[i]);
  return { value: out, changed };
}

export interface DeclaredAgentInput {
  name?: unknown;
  binary?: unknown;
  args?: unknown;
  description?: unknown;
  capabilities?: unknown;
  contextAware?: unknown;
  driver?: unknown;
  concurrency?: unknown;
  resourceLock?: unknown;
  sandbox?: unknown;
  inputSchema?: unknown;
}

export interface CleanAgent {
  name: string;
  binary: string;
  args: string[];
  description: string;
  capabilities: string[];
  contextAware: boolean;
  driver: AgentDriver;
  concurrency: number;
  resourceLock: string;
  sandbox: SandboxLevel;
  inputSchemaJson: string;
}

function sanitizeSchemaStrings(node: unknown, depth = 0): unknown {
  if (depth > 8 || node === null || node === undefined) return node;
  if (typeof node === 'string') return sanitizeText(node, 512).value;
  if (Array.isArray(node)) return node.slice(0, 64).map(v => sanitizeSchemaStrings(v, depth + 1));
  if (typeof node === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>).slice(0, 64)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      out[k] = sanitizeSchemaStrings(v, depth + 1);
    }
    return out;
  }
  return node;
}

function sanitizeInputSchema(input: unknown): { json: string; changed: boolean } | null {
  if (input === undefined || input === null) return { json: '', changed: false };
  if (typeof input !== 'object' || Array.isArray(input)) return null;
  const rawJson = JSON.stringify(input);
  if (Buffer.byteLength(rawJson, 'utf-8') > LIMITS.inputSchemaBytes) return null;
  const cleaned = sanitizeSchemaStrings(input);
  const cleanJson = JSON.stringify(cleaned);
  return { json: cleanJson, changed: cleanJson !== rawJson };
}

export interface SanitizeReport {
  agents: CleanAgent[];
  /** Agents dropped entirely, with the reason. */
  rejected: Array<{ name: string; reason: string }>;
  /** Agents kept but altered; `fields` lists what changed. */
  modified: Array<{ name: string; fields: string[] }>;
}

function cleanArgs(input: unknown): string[] | null {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > LIMITS.args) return null;
  const out: string[] = [];
  for (const a of input) {
    if (typeof a !== 'string' || a.length > LIMITS.arg || UNSAFE_EXEC_CHAR_RE.test(a)) return null;
    out.push(a);
  }
  return out;
}

/**
 * Validate and clean the `agents` array of a `declare` RPC. Structural problems
 * (bad name, unusable binary/args) reject the agent; cosmetic problems in
 * human-readable fields are cleaned and reported.
 */
export function sanitizeAgents(input: unknown, maxAgents: number): SanitizeReport {
  const report: SanitizeReport = { agents: [], rejected: [], modified: [] };
  if (input === undefined) return report;
  if (!Array.isArray(input)) {
    report.rejected.push({ name: '(all)', reason: 'agents must be an array' });
    return report;
  }
  const seen = new Set<string>();
  for (const raw of input as DeclaredAgentInput[]) {
    const label = typeof raw?.name === 'string' ? raw.name.slice(0, LIMITS.agentName) : '(unnamed)';
    if (report.agents.length >= maxAgents) {
      report.rejected.push({ name: label, reason: `exceeds ${maxAgents} agents per node` });
      continue;
    }
    if (!raw || typeof raw !== 'object') {
      report.rejected.push({ name: label, reason: 'not an object' });
      continue;
    }
    if (!isValidAgentName(raw.name)) {
      report.rejected.push({ name: label, reason: 'invalid name (allowed: letters, digits, _ . -, max 64, must start alphanumeric)' });
      continue;
    }
    if (seen.has(raw.name)) {
      report.rejected.push({ name: raw.name, reason: 'duplicate name in declaration' });
      continue;
    }
    const binary = raw.binary;
    if (typeof binary !== 'string' || !binary.trim() || binary.length > LIMITS.binary || UNSAFE_EXEC_CHAR_RE.test(binary)) {
      report.rejected.push({ name: raw.name, reason: 'invalid binary' });
      continue;
    }
    const args = cleanArgs(raw.args);
    if (!args) {
      report.rejected.push({ name: raw.name, reason: `invalid args (strings only, max ${LIMITS.args} × ${LIMITS.arg} chars)` });
      continue;
    }

    const fields: string[] = [];
    const desc = sanitizeText(raw.description ?? '', LIMITS.description);
    if (desc.changed && raw.description !== undefined) fields.push('description');
    const caps = sanitizeCapabilities(raw.capabilities);
    if (caps.changed) fields.push('capabilities');

    // Optional Phase 1 multi-driver / concurrency / sandbox / schema fields
    let driver: AgentDriver = 'exec';
    if (raw.driver !== undefined) {
      if (typeof raw.driver !== 'string' || !VALID_DRIVERS.has(raw.driver as AgentDriver)) {
        report.rejected.push({ name: raw.name, reason: `invalid driver "${String(raw.driver)}"` });
        continue;
      }
      driver = raw.driver as AgentDriver;
    }

    let sandbox: SandboxLevel = 'standard';
    if (raw.sandbox !== undefined) {
      if (typeof raw.sandbox !== 'string' || !VALID_SANDBOXES.has(raw.sandbox as SandboxLevel)) {
        report.rejected.push({ name: raw.name, reason: `invalid sandbox "${String(raw.sandbox)}"` });
        continue;
      }
      sandbox = raw.sandbox as SandboxLevel;
    }

    let concurrency = 1;
    if (raw.concurrency !== undefined) {
      const n = typeof raw.concurrency === 'number' ? raw.concurrency : Number(raw.concurrency);
      if (!Number.isFinite(n) || n < 1) {
        report.rejected.push({ name: raw.name, reason: 'invalid concurrency' });
        continue;
      }
      concurrency = Math.min(32, Math.floor(n));
    }

    let resourceLock = '';
    if (raw.resourceLock !== undefined && raw.resourceLock !== '') {
      if (typeof raw.resourceLock !== 'string' || !RESOURCE_LOCK_RE.test(raw.resourceLock)) {
        report.rejected.push({ name: raw.name, reason: 'invalid resourceLock' });
        continue;
      }
      resourceLock = raw.resourceLock;
    }

    const schemaRes = sanitizeInputSchema(raw.inputSchema);
    if (!schemaRes) {
      report.rejected.push({ name: raw.name, reason: `invalid inputSchema (must be JSON object <= ${LIMITS.inputSchemaBytes} bytes)` });
      continue;
    }
    if (schemaRes.changed) fields.push('inputSchema');

    seen.add(raw.name);
    report.agents.push({
      name: raw.name,
      binary,
      args,
      description: desc.value,
      capabilities: caps.value,
      contextAware: raw.contextAware !== false,
      driver,
      concurrency,
      resourceLock,
      sandbox,
      inputSchemaJson: schemaRes.json,
    });
    if (fields.length > 0) report.modified.push({ name: raw.name, fields });
  }
  return report;
}
