/**
 * Privacy & Secret Shield (Local-First Secret Redaction & Sovereign Routing).
 *
 * Something cloud AI apps (Claude, ChatGPT, Cursor) CANNOT guarantee:
 * AnyAgent inspects prompts BEFORE dispatch to external cloud models, detecting
 * API keys, private keys, tokens, and credential assignments — letting you:
 *   - `redact`     (default when enabled): replaces secrets with `[REDACTED:<KIND>]`
 *                  before touching cloud agents while passing intact to local models.
 *   - `local_only`: forces sensitive prompts to local/private agents only (Ollama,
 *                  vLLM, llama.cpp, agents tagged `local`/`private`), refusing cloud.
 *   - `block`:      fails closed with finding categories so secrets never leak.
 *   - `warn` / `off`: inspect/log only or disabled.
 */

import type { AgentRow } from './types.js';

export type PrivacyShieldMode = 'off' | 'warn' | 'redact' | 'pseudonymize' | 'local_only' | 'block';

export interface SecretFinding {
  kind: string;
  preview: string;
  placeholder?: string;
}

interface SecretRule {
  kind: string;
  re: RegExp;
}

const SECRET_RULES: SecretRule[] = [
  { kind: 'PEM_PRIVATE_KEY', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]{16,4096}?-----END [A-Z0-9 ]*PRIVATE KEY-----/g },
  { kind: 'ANTHROPIC_KEY', re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  { kind: 'OPENAI_KEY', re: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{24,}\b/g },
  { kind: 'GITHUB_TOKEN', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{30,}\b/g },
  { kind: 'AWS_ACCESS_KEY', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { kind: 'SLACK_TOKEN', re: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g },
  { kind: 'GOOGLE_API_KEY', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { kind: 'JWT_TOKEN', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  { kind: 'ENV_SECRET', re: /\b(?:[A-Z0-9_]*(?:API_KEY|SECRET|PASSWORD|PASSWD|ACCESS_TOKEN|PRIVATE_KEY))\s*=\s*["']?[^\s"']{8,}["']?/g },
];

const LOCAL_HINTS = ['ollama', 'vllm', 'llama', 'mlx', 'local', 'private', 'comfyui', 'whisper', 'lmstudio', 'qwen', 'deepseek-local'];
const CLOUD_HINTS = ['claude', 'codex', 'openai', 'chatgpt', 'gpt', 'gemini', 'anthropic', 'cursor'];

let runtimeModeOverride: PrivacyShieldMode | null = null;

export function getPrivacyShieldMode(): PrivacyShieldMode {
  if (runtimeModeOverride) return runtimeModeOverride;
  const raw = (process.env.PRIVACY_SHIELD ?? 'redact').trim().toLowerCase();
  if (raw === 'off' || raw === 'warn' || raw === 'redact' || raw === 'pseudonymize' || raw === 'local_only' || raw === 'block') {
    return raw;
  }
  return 'redact';
}

export function setPrivacyShieldMode(mode: PrivacyShieldMode): void {
  runtimeModeOverride = mode;
}

/**
 * Determine whether an agent executes strictly locally/privately (e.g., Ollama,
 * vLLM, local shell/MCP) versus a cloud-backed AI CLI/API (Claude, Codex, Gemini).
 */
export function isLocalPrivateAgent(agent: Pick<AgentRow, 'name' | 'binary' | 'description' | 'capabilities' | 'driver'>): boolean {
  const caps = (() => {
    try { return (JSON.parse(agent.capabilities || '[]') as string[]).join(' '); } catch { return ''; }
  })();
  const hay = `${agent.name} ${agent.binary} ${agent.description} ${caps}`.toLowerCase();
  if (LOCAL_HINTS.some(h => hay.includes(h))) return true;
  if (CLOUD_HINTS.some(h => hay.includes(h))) return false;
  // Default unknown binaries (e.g. local python/bash/mcp-proxy tools) are local unless cloud-named
  return true;
}

// Ephemeral RAM-only vault mapping per taskId (placeholder -> real secret).
// Never persisted to SQLite or sent to any cloud model; auto-evicted after 15 min.
const VAULT_TTL_MS = 15 * 60_000;
const ephemeralVaults = new Map<string, { expiresAt: number; entries: Map<string, string> }>();

function pruneVaults(): void {
  const now = Date.now();
  for (const [k, v] of ephemeralVaults) {
    if (v.expiresAt <= now) ephemeralVaults.delete(k);
  }
}

export function scanSecrets(
  text: string,
  opts?: { pseudonymizeTaskId?: string },
): { findings: SecretFinding[]; redacted: string } {
  const findings: SecretFinding[] = [];
  let redacted = text;
  const vaultMap = opts?.pseudonymizeTaskId ? new Map<string, string>() : null;
  const reverseMap = new Map<string, string>();
  let seq = 1;

  for (const rule of SECRET_RULES) {
    rule.re.lastIndex = 0;
    redacted = redacted.replace(rule.re, (match) => {
      const preview = match.length > 10 ? `${match.slice(0, 4)}…${match.slice(-3)}` : '***';
      if (vaultMap) {
        let placeholder = reverseMap.get(match);
        if (!placeholder) {
          placeholder = `__AA_VAULT_${rule.kind}_${seq++}__`;
          reverseMap.set(match, placeholder);
          vaultMap.set(placeholder, match);
        }
        findings.push({ kind: rule.kind, preview, placeholder });
        return placeholder;
      }
      findings.push({ kind: rule.kind, preview });
      return `[REDACTED:${rule.kind}]`;
    });
  }

  if (vaultMap && vaultMap.size > 0 && opts?.pseudonymizeTaskId) {
    pruneVaults();
    ephemeralVaults.set(opts.pseudonymizeTaskId, {
      expiresAt: Date.now() + VAULT_TTL_MS,
      entries: vaultMap,
    });
  }
  return { findings, redacted };
}

/**
 * Rehydrate reversible vault placeholders (`__AA_VAULT_*__`) in a cloud model's
 * returned code/text back to the operator's real local values in RAM.
 */
export function rehydrateVaultOutput(taskId: string, output: string, consume = false): string {
  const vault = ephemeralVaults.get(taskId);
  if (!vault || vault.expiresAt <= Date.now()) {
    if (vault) ephemeralVaults.delete(taskId);
    return output;
  }
  let restored = output;
  for (const [placeholder, realValue] of vault.entries) {
    if (restored.includes(placeholder)) {
      restored = restored.split(placeholder).join(realValue);
    }
  }
  if (consume) ephemeralVaults.delete(taskId);
  return restored;
}

export interface PrivacyGuardResult {
  allowed: boolean;
  mode: PrivacyShieldMode;
  sanitizedIntent: string;
  findings: SecretFinding[];
  wasRedacted: boolean;
  wasPseudonymized: boolean;
  requiresLocalOnly: boolean;
  error?: string;
}

/**
 * Evaluate Privacy Shield before sending a prompt to an agent.
 * Local/private agents receive the prompt intact in `redact`, `pseudonymize`,
 * and `local_only` modes; cloud agents are shielded (redacted, pseudonymized
 * with local rehydration, redirected, or blocked).
 */
export function applyPrivacyShield(
  intent: string,
  agent?: Pick<AgentRow, 'name' | 'binary' | 'description' | 'capabilities' | 'driver'>,
  modeOverride?: PrivacyShieldMode,
  taskId?: string,
): PrivacyGuardResult {
  const mode = modeOverride ?? getPrivacyShieldMode();
  const isLocal = agent ? isLocalPrivateAgent(agent) : false;
  const usePseudo = mode === 'pseudonymize' && !isLocal && Boolean(taskId);
  const { findings, redacted } = scanSecrets(intent, usePseudo ? { pseudonymizeTaskId: taskId } : undefined);

  if (mode === 'off' || findings.length === 0) {
    return {
      allowed: true,
      mode,
      sanitizedIntent: intent,
      findings,
      wasRedacted: false,
      wasPseudonymized: false,
      requiresLocalOnly: false,
    };
  }

  const kinds = [...new Set(findings.map(f => f.kind))].join(', ');

  if (mode === 'block' && !isLocal) {
    return {
      allowed: false,
      mode,
      sanitizedIntent: redacted,
      findings,
      wasRedacted: true,
      wasPseudonymized: false,
      requiresLocalOnly: true,
      error: `Privacy Shield blocked cloud dispatch: detected sensitive secret(s) [${kinds}]. Route to a local model (e.g. Ollama) or remove secrets.`,
    };
  }

  if (mode === 'local_only' && !isLocal) {
    return {
      allowed: false,
      mode,
      sanitizedIntent: redacted,
      findings,
      wasRedacted: true,
      wasPseudonymized: false,
      requiresLocalOnly: true,
      error: `Privacy Shield (local_only) refused cloud agent "${agent?.name ?? 'unknown'}": detected [${kinds}]. Only local/private agents are permitted.`,
    };
  }

  if ((mode === 'redact' || mode === 'pseudonymize') && !isLocal) {
    return {
      allowed: true,
      mode,
      sanitizedIntent: redacted,
      findings,
      wasRedacted: true,
      wasPseudonymized: usePseudo,
      requiresLocalOnly: false,
    };
  }

  // `warn` mode or local/private agent — pass intact while surfacing findings
  return {
    allowed: true,
    mode,
    sanitizedIntent: intent,
    findings,
    wasRedacted: false,
    wasPseudonymized: false,
    requiresLocalOnly: false,
  };
}
