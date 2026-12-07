/**
 * Global Declarative Approval Policy Engine (Phase 1 — P1.1).
 *
 * Evaluates ordered rules across (surface, agent@alias, principal_id) before
 * falling back to the global `approval_config` mode (`off | mcp | always`) and
 * per-agent trust flags.
 *
 * Rules are persisted in SQLite `approval_policies` and manageable via
 * `admin.sock` / `anyagent ctl policy`.
 */

import type { ApprovalPolicyRow, PolicyAction } from './types.js';

export interface PolicyEvaluationInput {
  surface: string;
  agentName: string;
  nodeAlias: string;
  principalId: string;
  isTrusted: boolean;
  globalMode: 'off' | 'mcp' | 'always';
  policies: ApprovalPolicyRow[];
}

export interface PolicyDecision {
  action: PolicyAction;
  matchedRuleId?: number;
  reason: string;
}

function wildcardMatch(pattern: string, value: string): boolean {
  const p = pattern.trim().toLowerCase();
  const v = value.trim().toLowerCase();
  if (p === '*' || p === v) return true;
  // Support simple glob `*` matching without regex catastrophic backtracking.
  const escaped = p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`).test(v);
}

function matchesAgentPattern(pattern: string, agentName: string, nodeAlias: string): boolean {
  const p = pattern.trim().toLowerCase();
  if (p === '*') return true;
  if (p.includes('@')) {
    return wildcardMatch(p, `${agentName}@${nodeAlias}`);
  }
  return wildcardMatch(p, agentName);
}

export function evaluateApprovalPolicy(input: PolicyEvaluationInput): PolicyDecision {
  // 1. Evaluate explicit declarative rules ordered by ascending priority (lowest number wins).
  const ordered = [...input.policies].sort((a, b) => a.priority - b.priority || a.id - b.id);
  for (const rule of ordered) {
    if (!wildcardMatch(rule.surface, input.surface)) continue;
    if (!matchesAgentPattern(rule.agent_pattern, input.agentName, input.nodeAlias)) continue;
    if (!wildcardMatch(rule.principal_pattern, input.principalId)) continue;
    return {
      action: rule.action,
      matchedRuleId: rule.id,
      reason: rule.description || `Matched policy #${rule.id} (${rule.action})`,
    };
  }

  // 2. Fallback to global approval mode + per-agent trust (100% compatible with Phase 0).
  const isRemoteApi = input.surface === 'mcp' || input.surface === 'a2a';
  const requiresByMode =
    input.globalMode === 'always' || (input.globalMode === 'mcp' && isRemoteApi);

  if (requiresByMode && !input.isTrusted) {
    return {
      action: 'require_approval',
      reason: `Global approval mode "${input.globalMode}" requires approval for ${input.agentName}@${input.nodeAlias}`,
    };
  }

  return {
    action: 'allow',
    reason: input.isTrusted ? 'Agent trusted' : 'Allowed by default policy',
  };
}
