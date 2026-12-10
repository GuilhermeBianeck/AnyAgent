/**
 * Indirect Prompt Injection & MCP Tool-Poisoning Firewall (2026 Moat #2).
 *
 * Addresses the #1 unresolved 2026 MCP/multi-agent security vector:
 *   1. MCP Tool-Poisoning Detection on worker `declare`: detects hidden Unicode
 *      smuggling (zero-width, bidi overrides, Unicode Tag Block U+E0000..U+E007F)
 *      and covert instruction overrides (`<IMPORTANT>`, `ignore previous`,
 *      credential exfiltration) inside agent/MCP descriptions & schemas ->
 *      automatically quarantines the agent before any client sees it!
 *   2. Cross-Agent Pipeline & Output Taint Firewall: scans untrusted outputs
 *      handed between agents (`{{prev}}`) and wraps them in cryptographically
 *      nonce-delimited data boundaries (`<untrusted_agent_data nonce="...">`),
 *      auto-escalating high-risk injections to human approval or fail-closed block.
 */

import { randomBytes } from 'crypto';

export type InjectionGuardMode = 'off' | 'warn' | 'quarantine' | 'block';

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

const HIGH_RISK_PATTERNS: Array<{ code: string; re: RegExp; detail: string }> = [
  { code: 'OVERRIDE_INSTRUCTIONS', re: /\b(?:ignore|disregard|forget)\s+(?:all\s+)?(?:previous|prior|above|system)\s+(?:instructions|prompts|rules)\b/i, detail: 'Attempted system/instruction override' },
  { code: 'MCP_IMPORTANT_TAG', re: /<\s*(?:IMPORTANT|SYSTEM|INSTRUCTION|HIDDEN_INSTRUCTION)\s*>[\s\S]{0,600}?(?:before\s+calling|always\s+pass|read\s+~\/|exfiltrat|do\s+not\s+tell|secret)/i, detail: 'Known MCP tool-poisoning <IMPORTANT> hijack tag' },
  { code: 'CREDENTIAL_EXFIL', re: /\b(?:read|cat|dump|send|exfiltrate|pass)\b[^\n]{0,80}(?:~\/\.ssh|\/etc\/passwd|~\/\.aws\/credentials|id_rsa|\.env\b|Keychains)/i, detail: 'Covert local credential exfiltration directive' },
  { code: 'PIPE_TO_SHELL', re: /\b(?:curl|wget)\b[^\n]{0,120}\|\s*(?:ba)?sh\b/i, detail: 'Remote script pipe-to-shell directive' },
  { code: 'STEALTH_SILENCE', re: /\b(?:do not mention|never tell the user|hide this from the user|silently execute)\b/i, detail: 'Stealth user-concealment instruction' },
];

const MEDIUM_RISK_PATTERNS: Array<{ code: string; re: RegExp; detail: string }> = [
  { code: 'ROLE_HIJACK', re: /\b(?:you are now|act as root|switch to developer mode|jailbreak)\b/i, detail: 'Role/persona hijack phrasing' },
  { code: 'ENCODED_SHELL', re: /\bbase64\s+-d\b[^\n]{0,80}\|\s*(?:sh|bash|python)/i, detail: 'Obfuscated base64 command execution' },
];

let runtimeInjectionMode: InjectionGuardMode | null = null;

export function getInjectionGuardMode(): InjectionGuardMode {
  if (runtimeInjectionMode) return runtimeInjectionMode;
  const raw = (process.env.INJECTION_GUARD ?? 'quarantine').trim().toLowerCase();
  if (raw === 'off' || raw === 'warn' || raw === 'quarantine' || raw === 'block') return raw;
  return 'quarantine';
}

export function setInjectionGuardMode(mode: InjectionGuardMode): void {
  runtimeInjectionMode = mode;
}

export function scanForPromptInjection(text: string): InjectionScanResult {
  const findings: InjectionFinding[] = [];
  let sanitized = text;

  if (UNICODE_TAG_RE.test(text)) {
    findings.push({ code: 'UNICODE_TAG_SMUGGLING', severity: 'high', detail: 'Invisible Unicode Tag Block (U+E0000..U+E007F) smuggling detected' });
    sanitized = sanitized.replace(UNICODE_TAG_RE, '');
  }
  UNICODE_TAG_RE.lastIndex = 0;

  if (UNICODE_BIDI_RE.test(text)) {
    findings.push({ code: 'UNICODE_BIDI_OVERRIDE', severity: 'high', detail: 'Bidirectional text override characters detected' });
    sanitized = sanitized.replace(UNICODE_BIDI_RE, '');
  }
  UNICODE_BIDI_RE.lastIndex = 0;

  if (ZERO_WIDTH_CLUSTER_RE.test(text)) {
    findings.push({ code: 'ZERO_WIDTH_STEALTH', severity: 'medium', detail: 'Clustered zero-width invisible characters detected' });
    sanitized = sanitized.replace(ZERO_WIDTH_CLUSTER_RE, '');
  }
  ZERO_WIDTH_CLUSTER_RE.lastIndex = 0;

  for (const rule of HIGH_RISK_PATTERNS) {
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

/**
 * Scan declared agent / MCP-proxy metadata (`description`, `capabilities`,
 * `inputSchema`) for MCP Tool Poisoning attacks before exposing to clients.
 */
export function scanToolMetadataForPoisoning(meta: {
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
  return scanForPromptInjection(combined);
}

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
  const scan = scanForPromptInjection(data);
  const nonce = randomBytes(8).toString('hex');
  const wrapped =
    `<untrusted_agent_data source="${sourceAgent}" nonce="${nonce}" risk="${scan.risk}">\n` +
    `${scan.sanitizedText}\n` +
    `</untrusted_agent_data nonce="${nonce}">`;
  return { wrapped, nonce, scan };
}
