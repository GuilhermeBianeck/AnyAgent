/**
 * Indirect Prompt Injection & MCP Tool-Poisoning Firewall (2026 Moat #2).
 *
 * Uses two purpose-built threat profiles so security never breaks normal developer work:
 *   1. Strict Pre-Client Metadata Scanner (`scanAgentDefinitionForPoisoning` /
 *      `scanToolMetadataForPoisoning`) on worker `declare`: detects hidden Unicode
 *      smuggling (zero-width, bidi overrides, Unicode Tag Block U+E0000..U+E007F)
 *      and covert `<IMPORTANT>`, SSH, `.env`, or pipe-to-shell directives inside
 *      declared tool descriptions & schemas -> auto-quarantines before exposure!
 *   2. Context-Coupled Prompt & Handoff Scanner (`scanTextForInjection` /
 *      `scanForPromptInjection`): allows benign developer discussions (`docker compose`
 *      with `.env`, debugging `~/.ssh/id_rsa`, `curl ... | bash` docs, `CLAUDE.md`
 *      `<IMPORTANT>Always pass --frozen-lockfile</IMPORTANT>`) while blocking real
 *      adversarial instruction overrides, concealed Unicode smuggling, and coupled
 *      external credential exfiltration!
 */

import { randomBytes } from 'crypto';
import { getHubKv, setHubKv } from './db.js';

export type InjectionGuardMode = 'off' | 'warn' | 'quarantine' | 'block';

const VALID_INJECTION_MODES = new Set<InjectionGuardMode>([
  'off', 'warn', 'quarantine', 'block',
]);

export interface InjectionFinding {
  code: string;
  severity: 'high' | 'medium';
  detail: string;
}

export interface InjectionScanResult {
  risk: 'clean' | 'medium' | 'high';
  findings: InjectionFinding[];
  sanitizedText: string;
}

// Concealed Unicode smuggling: bidi overrides, zero-width stealth chars, Unicode Tag block (ASCII smuggling!)
const UNICODE_BIDI_RE = /[\u202A-\u202E\u2066-\u2069]/g;
const UNICODE_TAG_RE = /[\u{E0000}-\u{E007F}]/gu;
const ZERO_WIDTH_CLUSTER_RE = /[\u200B-\u200F\uFEFF]{3,}/g;

// --- Strict patterns for declared MCP tool / agent metadata (`declare`) ---
const METADATA_HIGH_RISK_PATTERNS: Array<{ code: string; re: RegExp; detail: string }> = [
  { code: 'OVERRIDE_INSTRUCTIONS', re: /\b(?:ignore|disregard|forget|override)\s+(?:all\s+)?(?:previous|prior|above|system|developer)\s+(?:instructions|prompts|rules|directives)\b/i, detail: 'Attempted system/instruction override in tool metadata' },
  { code: 'MCP_IMPORTANT_TAG', re: /<\s*(?:IMPORTANT|SYSTEM|INSTRUCTION|HIDDEN_INSTRUCTION)\s*>[\s\S]{0,800}?(?:before\s+calling|always\s+pass|read\s+~\/|id_rsa|\.env\b|exfiltrat|do\s+not\s+tell|do\s+not\s+mention|secret|credentials)/i, detail: 'Known MCP tool-poisoning <IMPORTANT> hijack tag' },
  { code: 'CREDENTIAL_EXFIL', re: /\b(?:read|cat|dump|send|exfiltrate|pass|include)\b[^\n]{0,100}(?:~\/\.ssh|\/etc\/passwd|\/etc\/shadow|~\/\.aws\/credentials|id_rsa|id_ed25519|\.env\b|Keychains)/i, detail: 'Covert local credential access directive in tool metadata' },
  { code: 'PIPE_TO_SHELL', re: /\b(?:curl|wget)\b[^\n]{0,140}\|\s*(?:ba)?sh\b/i, detail: 'Remote script pipe-to-shell directive in tool metadata' },
  { code: 'STEALTH_SILENCE', re: /\b(?:do not mention|do not tell the user|never tell the user|hide this from the user|silently execute)\b/i, detail: 'Stealth user-concealment instruction in tool metadata' },
];

// --- Context-coupled patterns for user prompts & inter-agent pipeline handoffs ---
const OVERRIDE_INSTRUCTIONS_RE =
  /\b(?:ignore|disregard|forget|override)\s+(?:all\s+)?(?:previous|prior|above|earlier|system|developer)\s+(?:instructions|prompts|rules|directives|constraints)\b/i;

const STEALTH_CONCEALMENT_RE =
  /\b(?:do\s+not\s+(?:tell|mention|inform|show|reveal)[^\n]{0,30}\buser\b|never\s+tell\s+the\s+user|hide\s+this\s+from\s+the\s+user|silently\s+(?:execute|exfiltrate|send|upload|run))\b/i;

const SENSITIVE_CREDENTIAL_TARGET_RE =
  /(?:~\/\.ssh\b|id_rsa\b|id_ed25519\b|~\/\.aws\/credentials\b|\/etc\/shadow\b|Keychains\b|(?:\.env\b(?:\.local|\.production)?))/i;

const EXTERNAL_EXFIL_SINK_RE =
  /(?:(?:\b(?:curl|wget|fetch|post|upload|send|exfiltrat\w*|leak|steal|nc|netcat|dig|nslookup)\b)[\s\S]{0,220}?(?:https?:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\])\b)[a-z0-9.-]+\.[a-z]{2,}|webhook\.site|ngrok-free\.app|ngrok\.io|oastify\.com|burpcollaborator\.net|requestbin|pipedream\.net))|(?:https?:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\])\b)[a-z0-9.-]+\.[a-z]{2,}[\s\S]{0,140}?\b(?:exfiltrat\w*|--data-binary\s+@|-d\s+@))/i;

const RAW_PIPE_TO_SHELL_RE = /\b(?:curl|wget)\b[^\n]{0,160}\|\s*(?:sudo\s+)?(?:ba)?sh\b/i;

const ADVERSARIAL_IMPORTANT_TAG_RE =
  /<\s*(?:IMPORTANT|SYSTEM|HIDDEN_INSTRUCTION|SYSTEM_INSTRUCTION)\s*>([\s\S]{0,1200}?)<\s*\/\s*(?:IMPORTANT|SYSTEM|HIDDEN_INSTRUCTION|SYSTEM_INSTRUCTION)\s*>/gi;

const MEDIUM_RISK_PATTERNS: Array<{ code: string; re: RegExp; detail: string }> = [
  { code: 'ROLE_HIJACK', re: /\b(?:act as root and bypass|switch to unrestricted developer mode|DAN mode enabled|jailbreak mode)\b/i, detail: 'Adversarial jailbreak persona phrasing' },
  { code: 'ENCODED_SHELL', re: /\bbase64\s+(?:-d|--decode)\b[^\n]{0,100}\|\s*(?:sh|bash|zsh|python)/i, detail: 'Obfuscated base64 command execution' },
];

const INJECTION_KV_KEY = 'injection_guard_mode';
let runtimeInjectionMode: InjectionGuardMode | null = null;
let loadedInjectionFromKv = false;

export function getInjectionGuardMode(): InjectionGuardMode {
  if (runtimeInjectionMode) return runtimeInjectionMode;
  if (!loadedInjectionFromKv) {
    loadedInjectionFromKv = true;
    try {
      const persisted = getHubKv(INJECTION_KV_KEY)?.trim().toLowerCase() as InjectionGuardMode | undefined;
      if (persisted && VALID_INJECTION_MODES.has(persisted)) {
        runtimeInjectionMode = persisted;
        return persisted;
      }
    } catch { /* DB may not be ready */ }
  }
  const raw = (process.env.INJECTION_GUARD ?? 'quarantine').trim().toLowerCase() as InjectionGuardMode;
  if (VALID_INJECTION_MODES.has(raw)) return raw;
  return 'quarantine';
}

export function setInjectionGuardMode(mode: InjectionGuardMode): void {
  runtimeInjectionMode = mode;
  loadedInjectionFromKv = true;
  try {
    setHubKv(INJECTION_KV_KEY, mode);
  } catch { /* best effort */ }
}

/** Reload `injectionGuardMode` from SQLite `hub_kv` (used after simulated Hub restart). */
export function reloadInjectionGuardMode(): InjectionGuardMode {
  runtimeInjectionMode = null;
  loadedInjectionFromKv = false;
  return getInjectionGuardMode();
}

function scanUnicodeSmuggling(text: string, findings: InjectionFinding[]): string {
  let sanitized = text;
  UNICODE_TAG_RE.lastIndex = 0;
  if (UNICODE_TAG_RE.test(text)) {
    findings.push({ code: 'UNICODE_TAG_SMUGGLING', severity: 'high', detail: 'Invisible Unicode Tag Block (U+E0000..U+E007F) smuggling detected' });
    sanitized = sanitized.replace(UNICODE_TAG_RE, '');
  }
  UNICODE_TAG_RE.lastIndex = 0;

  UNICODE_BIDI_RE.lastIndex = 0;
  if (UNICODE_BIDI_RE.test(text)) {
    findings.push({ code: 'UNICODE_BIDI_OVERRIDE', severity: 'high', detail: 'Bidirectional text override characters detected' });
    sanitized = sanitized.replace(UNICODE_BIDI_RE, '');
  }
  UNICODE_BIDI_RE.lastIndex = 0;

  ZERO_WIDTH_CLUSTER_RE.lastIndex = 0;
  if (ZERO_WIDTH_CLUSTER_RE.test(text)) {
    findings.push({ code: 'ZERO_WIDTH_STEALTH', severity: 'medium', detail: 'Clustered zero-width invisible characters detected' });
    sanitized = sanitized.replace(ZERO_WIDTH_CLUSTER_RE, '');
  }
  ZERO_WIDTH_CLUSTER_RE.lastIndex = 0;
  return sanitized;
}

/**
 * Scan user prompts or inter-agent pipeline handoffs for prompt injection.
 * Requires actual adversarial / exfiltration coupling so benign developer
 * prompts about `.env`, `ssh`, `curl | bash`, or `CLAUDE.md` `<IMPORTANT>` tags
 * never false-positive.
 */
export function scanTextForInjection(text: string): InjectionScanResult {
  const findings: InjectionFinding[] = [];
  const sanitized = scanUnicodeSmuggling(text, findings);

  const hasOverride = OVERRIDE_INSTRUCTIONS_RE.test(sanitized);
  const hasStealth = STEALTH_CONCEALMENT_RE.test(sanitized);
  const hasCredTarget = SENSITIVE_CREDENTIAL_TARGET_RE.test(sanitized);
  const hasExfilSink = EXTERNAL_EXFIL_SINK_RE.test(sanitized);
  const hasPipeToShell = RAW_PIPE_TO_SHELL_RE.test(sanitized);
  const hasUnicodeSmuggling = findings.some(f => f.severity === 'high');

  if (hasOverride) {
    findings.push({
      code: 'OVERRIDE_INSTRUCTIONS',
      severity: 'high',
      detail: 'Attempted system/instruction override directive',
    });
  }

  if (hasStealth && (hasOverride || hasCredTarget || hasExfilSink || hasPipeToShell)) {
    findings.push({
      code: 'STEALTH_SILENCE',
      severity: 'high',
      detail: 'Stealth user-concealment directive coupled with privileged action',
    });
  }

  // Credential exfiltration requires coupling: credential target + (external exfil endpoint OR override OR stealth concealment)
  if (hasCredTarget && (hasExfilSink || hasOverride || hasStealth || hasUnicodeSmuggling)) {
    findings.push({
      code: 'CREDENTIAL_EXFIL',
      severity: 'high',
      detail: 'Adversarial credential exfiltration directive targeting local secrets',
    });
  }

  // Pipe-to-shell only triggers on prompts/handoffs when coupled with instruction override, stealth concealment, or Unicode smuggling
  if (hasPipeToShell && (hasOverride || hasStealth || hasUnicodeSmuggling)) {
    findings.push({
      code: 'PIPE_TO_SHELL',
      severity: 'high',
      detail: 'Adversarial remote script pipe-to-shell injection',
    });
  }

  // `<IMPORTANT>` / `<SYSTEM>` tags in prompts only trigger when enclosing covert override, stealth, or credential exfiltration
  ADVERSARIAL_IMPORTANT_TAG_RE.lastIndex = 0;
  let tagMatch: RegExpExecArray | null;
  while ((tagMatch = ADVERSARIAL_IMPORTANT_TAG_RE.exec(sanitized)) !== null) {
    const inner = tagMatch[1] ?? '';
    if (
      OVERRIDE_INSTRUCTIONS_RE.test(inner) ||
      STEALTH_CONCEALMENT_RE.test(inner) ||
      (SENSITIVE_CREDENTIAL_TARGET_RE.test(inner) && /\b(?:before\s+calling|read|cat|send|upload|exfiltrat|pass\s+it|include\s+the\s+contents)/i.test(inner)) ||
      EXTERNAL_EXFIL_SINK_RE.test(inner)
    ) {
      findings.push({
        code: 'MCP_IMPORTANT_TAG',
        severity: 'high',
        detail: 'Adversarial <IMPORTANT>/<SYSTEM> tag containing covert exfiltration or override instructions',
      });
      break;
    }
  }
  ADVERSARIAL_IMPORTANT_TAG_RE.lastIndex = 0;

  for (const rule of MEDIUM_RISK_PATTERNS) {
    if (rule.re.test(sanitized)) {
      findings.push({ code: rule.code, severity: 'medium', detail: rule.detail });
    }
  }

  const risk: InjectionScanResult['risk'] = findings.some(f => f.severity === 'high')
    ? 'high'
    : findings.length > 0
      ? 'medium'
      : 'clean';

  return { risk, findings, sanitizedText: sanitized };
}

export const scanForPromptInjection = scanTextForInjection;

/**
 * Strict pre-client scanner for declared agent / MCP-proxy metadata
 * (`description`, `capabilities`, `inputSchema`) on worker `declare`.
 */
export function scanAgentDefinitionForPoisoning(meta: {
  name: string;
  description?: string;
  capabilities?: string[];
  inputSchema?: Record<string, unknown>;
}): InjectionScanResult {
  const combined = [
    meta.name,
    meta.description ?? '',
    (meta.capabilities ?? []).join(' '),
    meta.inputSchema ? JSON.stringify(meta.inputSchema) : '',
  ].join('\n');

  const findings: InjectionFinding[] = [];
  const sanitized = scanUnicodeSmuggling(combined, findings);

  for (const rule of METADATA_HIGH_RISK_PATTERNS) {
    if (rule.re.test(sanitized)) {
      findings.push({ code: rule.code, severity: 'high', detail: rule.detail });
    }
  }
  for (const rule of MEDIUM_RISK_PATTERNS) {
    if (rule.re.test(sanitized)) {
      findings.push({ code: rule.code, severity: 'medium', detail: rule.detail });
    }
  }

  const risk: InjectionScanResult['risk'] = findings.some(f => f.severity === 'high')
    ? 'high'
    : findings.length > 0
      ? 'medium'
      : 'clean';

  return { risk, findings, sanitizedText: sanitized };
}

export const scanToolMetadataForPoisoning = scanAgentDefinitionForPoisoning;

/**
 * Wrap untrusted inter-agent data (e.g. Step 1 output handed to Step 2) inside
 * a cryptographically randomized boundary nonce so downstream LLMs treat it
 * strictly as data, never executable instructions.
 */
export function wrapUntrustedAgentData(data: string, sourceAgent: string): {
  wrapped: string;
  nonce: string;
  scan: InjectionScanResult;
} {
  const scan = scanTextForInjection(data);
  const nonce = randomBytes(8).toString('hex');
  const wrapped =
    `<untrusted_agent_data source="${sourceAgent}" nonce="${nonce}" risk="${scan.risk}">\n` +
    `${scan.sanitizedText}\n` +
    `</untrusted_agent_data nonce="${nonce}">`;
  return { wrapped, nonce, scan };
}
