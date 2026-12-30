/**
 * Privacy & Secret Shield (Local-First Secret Redaction, Zero-Disk-Write & Sovereign Routing).
 *
 * Something cloud AI apps (Claude, ChatGPT, Cursor) CANNOT guarantee:
 * AnyAgent inspects prompts BEFORE SQLite persistence or dispatch to external
 * cloud models, detecting API keys, Stripe keys, credentialed DB URIs, private
 * keys, tokens, and secret assignments — letting you:
 *   - `redact`       (default when enabled): replaces secrets with `[REDACTED:<KIND>]`
 *                    before touching SQLite or cloud agents while passing intact in RAM to local models.
 *   - `pseudonymize`: replaces secrets with reversible session-scoped vault tokens
 *                    (`__AA_VAULT_*__`) kept strictly in RAM and rehydrates responses locally.
 *   - `local_only`:  forces sensitive prompts to local/private agents only (Ollama,
 *                    vLLM, llama.cpp, MLX, LM Studio, LocalAI), refusing cloud.
 *   - `block`:       fails closed with finding categories so secrets never leak.
 *   - `warn` / `off`: inspect/log only or disabled.
 */

import { getHubKv, setHubKv } from './db.js';
import type { AgentRow } from './types.js';

export type PrivacyShieldMode = 'off' | 'warn' | 'redact' | 'pseudonymize' | 'local_only' | 'block';

const VALID_PRIVACY_MODES = new Set<PrivacyShieldMode>([
  'off', 'warn', 'redact', 'pseudonymize', 'local_only', 'block',
]);

export interface SecretFinding {
  kind: string;
  preview: string;
  placeholder?: string;
}

interface SecretRule {
  kind: string;
  re: RegExp;
  /**
   * Optional predicate to reject code-reference false positives (e.g.
   * `const JWT_SECRET = getRequiredEnv("JWT_SECRET");` or `process.env.STRIPE_API_KEY`).
   * If `extractSecret` is provided, only the secret value portion (or full match)
   * is validated; when `validate` returns false, the match is left untouched.
   */
  validate?: (match: string, ...groups: string[]) => boolean;
}

function isLikelyLiteralSecretValue(rawVal: string): boolean {
  const val = rawVal.trim();
  if (val.length < 12) return false;
  // Reject values containing whitespace (English prose / error messages)
  if (/\s/.test(val)) return false;
  // Reject already-redacted or vault placeholders
  if (val.startsWith('[REDACTED:') || val.startsWith('__AA_VAULT_')) return false;
  // Reject all-caps env var names like "JWT_SECRET" or "STRIPE_API_KEY"
  if (/^[A-Z][A-Z0-9_]*$/.test(val)) return false;
  // Reject shell / template variable interpolations like "${JWT_SECRET}" or "$API_KEY"
  if (/^\$\{?[A-Za-z0-9_.]+\}?$/.test(val)) return false;
  // Reject obvious dummy/example placeholders
  if (/^(?:your[_-]|replace[_-]|example[_-]|changeme|placeholder|dummy[_-]|test[_-]?key|<[^>]+>|\*{4,}|x{6,})/i.test(val)) {
    return false;
  }
  // Reject plain file paths or URLs without embedded user:pass@ credentials
  if (/^(?:\.{0,2}\/|~\/|[a-z]+:\/\/(?![^/\s]+:[^@\s]+@))/i.test(val)) return false;
  // Require non-identifier / high-entropy secret mix (digits + letters, or secret symbols)
  const hasLetter = /[A-Za-z]/.test(val);
  const hasDigit = /[0-9]/.test(val);
  const hasSecretSymbol = /[+/=!@#$%^&*~.-]/.test(val);
  if (hasLetter && hasDigit) return true;
  if ((hasLetter || hasDigit) && hasSecretSymbol && !/^[a-z]+(?:-[a-z]+)+$/.test(val)) return true;
  return val.length >= 24 && /[a-z]/.test(val) && /[A-Z]/.test(val);
}

function isLikelyDotEnvUnquotedSecret(rawRhs: string): boolean {
  const rhs = rawRhs.trim().replace(/[;,]+$/, '');
  if (rhs.length < 12) return false;
  if (rhs.startsWith('[REDACTED:') || rhs.startsWith('__AA_VAULT_')) return false;
  // Never match code expressions: process.env.*, os.environ*, config.*, function calls foo(...), indexing [...]
  if (/^(?:process\.env|import\.meta\.env|os\.environ|os\.getenv|Deno\.env|Bun\.env|System\.getenv|ENV\b|config\.|settings\.|options\.|opts\.|params\.|args\.|ctx\.|req\.|this\.)/.test(rhs)) {
    return false;
  }
  if (/[()[\]{}]/.test(rhs)) return false;
  // Never match dotted member references (`foo.bar.baz`) or plain all-caps env identifiers
  if (/^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)+$/.test(rhs)) return false;
  if (/^[A-Z][A-Z0-9_]*$/.test(rhs)) return false;
  if (/^\$\{?[A-Za-z0-9_.]+\}?$/.test(rhs)) return false;
  return isLikelyLiteralSecretValue(rhs);
}

const SECRET_RULES: SecretRule[] = [
  { kind: 'PEM_PRIVATE_KEY', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]{16,4096}?-----END [A-Z0-9 ]*PRIVATE KEY-----/g },
  { kind: 'ANTHROPIC_KEY', re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  { kind: 'STRIPE_KEY', re: /\b(?:(?:sk|rk)_(?:live|test)_|whsec_)[A-Za-z0-9]{16,}\b/g },
  { kind: 'OPENAI_KEY', re: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{24,}\b/g },
  { kind: 'GITHUB_TOKEN', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{30,}\b/g },
  { kind: 'AWS_ACCESS_KEY', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { kind: 'SLACK_TOKEN', re: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g },
  { kind: 'GOOGLE_API_KEY', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { kind: 'JWT_TOKEN', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  {
    kind: 'DB_URI',
    re: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|rediss|amqp|amqps):\/\/[^:\s/"']*:[^@\s"']+@[^\s"'<>]+/gi,
    validate: (match) => !match.includes('[REDACTED:') && !match.includes('__AA_VAULT_'),
  },
  // Quoted string-literal secret assignment in code or config (`JWT_SECRET = "9f8e7d6c5b4a..."`, `API_KEY = "..."`)
  {
    kind: 'ENV_SECRET',
    re: /\b((?:[A-Z][A-Z0-9_]*_)?(?:API_KEY|SECRET_KEY|ACCESS_KEY|PRIVATE_KEY|SECRET|TOKEN|PASSWORD|PASSWD)|(?:apiKey|api_key|clientSecret|client_secret|accessToken|access_token|jwtSecret|jwt_secret|authToken|password))\s*=\s*(["'])([^"'\r\n]{12,})\2/g,
    validate: (_match, _lhs, _quote, val) => isLikelyLiteralSecretValue(val),
  },
  // Start-of-line `.env` / `export KEY=value` unquoted secret assignment
  {
    kind: 'ENV_SECRET',
    re: /^[ \t]*(?:export[ \t]+)?((?:[A-Z][A-Z0-9_]*_)?(?:API_KEY|SECRET_KEY|ACCESS_KEY|PRIVATE_KEY|SECRET|TOKEN|PASSWORD|PASSWD))[ \t]*=[ \t]*([^\s"'#;()][^\s"'#;]*)$/gm,
    validate: (_match, _lhs, rhs) => isLikelyDotEnvUnquotedSecret(rhs),
  },
];

// Check CLOUD_HINTS BEFORE LOCAL_HINTS so "claude CLI on localhost" or
// "openai proxy with local headersEnv" is ALWAYS classified as a cloud agent!
const CLOUD_HINTS_RE =
  /(?:^|[^a-z0-9])(?:claude|anthropic|codex|openai|chatgpt|gemini|deepseek|grok|perplexity|openrouter|cursor)(?:$|[^a-z0-9])|(?:^|[^a-z0-9])gpt-[a-z0-9]/i;

// Restrict LOCAL_HINTS strictly to actual local model runtimes (never bare "local").
const LOCAL_RUNTIME_RE =
  /\b(?:ollama|vllm|llamacpp|mlx|lmstudio|localai)\b|llama\.cpp/i;

const PRIVACY_KV_KEY = 'privacy_shield_mode';
let runtimeModeOverride: PrivacyShieldMode | null = null;
let loadedFromKv = false;

export function getPrivacyShieldMode(): PrivacyShieldMode {
  if (runtimeModeOverride) return runtimeModeOverride;
  if (!loadedFromKv) {
    loadedFromKv = true;
    try {
      const persisted = getHubKv(PRIVACY_KV_KEY)?.trim().toLowerCase() as PrivacyShieldMode | undefined;
      if (persisted && VALID_PRIVACY_MODES.has(persisted)) {
        runtimeModeOverride = persisted;
        return persisted;
      }
    } catch { /* DB may not be ready in isolated bootstrap */ }
  }
  const raw = (process.env.PRIVACY_SHIELD ?? 'redact').trim().toLowerCase() as PrivacyShieldMode;
  if (VALID_PRIVACY_MODES.has(raw)) {
    return raw;
  }
  return 'redact';
}

export function setPrivacyShieldMode(mode: PrivacyShieldMode): void {
  runtimeModeOverride = mode;
  loadedFromKv = true;
  try {
    setHubKv(PRIVACY_KV_KEY, mode);
  } catch { /* best effort */ }
}

/** Reload `privacyShieldMode` from SQLite `hub_kv` (used after simulated Hub restart). */
export function reloadPrivacyShieldMode(): PrivacyShieldMode {
  runtimeModeOverride = null;
  loadedFromKv = false;
  return getPrivacyShieldMode();
}

/**
 * Determine whether an agent executes strictly locally/privately (e.g., Ollama,
 * vLLM, llama.cpp, MLX, LM Studio, LocalAI, or local non-cloud binaries) versus
 * a cloud-backed AI CLI/API (Claude, Codex, OpenAI, Gemini, DeepSeek, Grok, etc.).
 */
export function isLocalPrivateAgent(agent: Pick<AgentRow, 'name' | 'binary' | 'description' | 'capabilities' | 'driver'>): boolean {
  const caps = (() => {
    try { return (JSON.parse(agent.capabilities || '[]') as string[]).join(' '); } catch { return ''; }
  })();
  const hay = `${agent.name} ${agent.binary} ${agent.description ?? ''} ${caps}`;
  if (CLOUD_HINTS_RE.test(hay)) return false;
  if (LOCAL_RUNTIME_RE.test(hay)) return true;
  if (agent.driver === 'http' && /https:\/\/(?!(?:localhost|127\.0\.0\.1)\b)/i.test(hay)) {
    return false;
  }
  // Local non-cloud scripts/CLIs/MCP tools without cloud vendor hints remain local.
  return true;
}

// Ephemeral RAM-only vault mapping per taskId (placeholder -> real secret) and
// short-lived raw-intent stash so SQLite `tasks.intent` NEVER writes raw secrets to disk.
const VAULT_TTL_MS = 15 * 60_000;
const vaultStore = new Map<string, { expiresAt: number; entries: Map<string, string> }>();
const stashedRawIntents = new Map<string, { expiresAt: number; rawIntent: string }>();

function pruneVaults(): void {
  const now = Date.now();
  for (const [k, v] of vaultStore) {
    if (v.expiresAt <= now) vaultStore.delete(k);
  }
  for (const [k, v] of stashedRawIntents) {
    if (v.expiresAt <= now) stashedRawIntents.delete(k);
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
    redacted = redacted.replace(rule.re, (match, ...rest) => {
      // `rest` contains capture groups followed by `(offset, fullString)`
      const groups = rest.slice(0, -2).map(g => (typeof g === 'string' ? g : ''));
      if (rule.validate && !rule.validate(match, ...groups)) {
        return match;
      }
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
    vaultStore.set(opts.pseudonymizeTaskId, {
      expiresAt: Date.now() + VAULT_TTL_MS,
      entries: vaultMap,
    });
  }
  return { findings, redacted };
}

/**
 * Scrub secrets from a task's intent BEFORE `insertTask()` writes to SQLite,
 * keeping the original raw intent strictly in ephemeral RAM (`stashedRawIntents`)
 * for dispatch (e.g. to local Ollama or pseudonymized vault setup) with zero disk write.
 */
export function scrubIntentForStorage(taskId: string, intent: string): string {
  const { findings, redacted } = scanSecrets(intent);
  if (findings.length === 0) return intent;
  pruneVaults();
  stashedRawIntents.set(taskId, {
    expiresAt: Date.now() + VAULT_TTL_MS,
    rawIntent: intent,
  });
  return redacted;
}

/** Scrub arbitrary text before writing to SQLite tables (e.g. `orchestration_runs`). */
export function scrubTextForStorage(text: string): string {
  return scanSecrets(text).redacted;
}

/** Peek or consume the RAM-only raw intent stashed at `insertTask()` time. */
export function getStashedRawIntent(taskId: string, consume = false): string | undefined {
  const entry = stashedRawIntents.get(taskId);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    stashedRawIntents.delete(taskId);
    return undefined;
  }
  if (consume) stashedRawIntents.delete(taskId);
  return entry.rawIntent;
}

export function clearStashedRawIntent(taskId: string): void {
  stashedRawIntents.delete(taskId);
}

/**
 * Rehydrate reversible vault placeholders (`__AA_VAULT_*__`) in a cloud model's
 * returned code/text back to the operator's real local values in RAM.
 */
export function rehydrateVaultOutput(taskId: string, output: string, consume = false): string {
  const vault = vaultStore.get(taskId);
  if (!vault || vault.expiresAt <= Date.now()) {
    if (vault) vaultStore.delete(taskId);
    return output;
  }
  let restored = output;
  for (const [placeholder, realValue] of vault.entries) {
    if (restored.includes(placeholder)) {
      restored = restored.split(placeholder).join(realValue);
    }
  }
  if (consume) {
    vaultStore.delete(taskId);
    stashedRawIntents.delete(taskId);
  }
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

  // `warn` mode or local/private agent — pass intact in RAM while surfacing findings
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
