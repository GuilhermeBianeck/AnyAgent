/**
 * Official Cedar Policy-as-Code Engine powered by `@cedar-policy/cedar-wasm`
 * (Rust-compiled official Cedar authorization engine) (Phase 5 — P5.2).
 *
 * Parses and evaluates full official Cedar policies (`checkParsePolicySet` /
 * `isAuthorized`) with strict forbid-overrides-permit semantics, entity
 * hierarchy (`in Role::"..."`, `in Group::"..."`, `in Node::"..."`,
 * `in Driver::"..."`, `in Sandbox::"..."`), `has`, `like`, `unless`, sets, and
 * `@require_approval("true")` annotation support:
 *
 *   @id("deny-prod-rm")
 *   forbid (
 *     principal,
 *     action == Action::"run",
 *     resource == Agent::"deploy-prod"
 *   ) when {
 *     context.intent like "*rm -rf*" || principal.role != "admin"
 *   };
 *
 *   @require_approval("true")
 *   permit (
 *     principal in Role::"operator",
 *     action == Action::"run",
 *     resource
 *   ) when {
 *     context.surface == "mcp"
 *   };
 */

import { existsSync, readFileSync } from 'fs';
import * as cedar from '@cedar-policy/cedar-wasm/nodejs';
import { getHubKv, setHubKv } from './db.js';

export interface CedarEntityRef {
  type: string;
  id: string;
}

export interface CedarScopeMatcher {
  op: 'any' | '==' | 'in';
  entity?: CedarEntityRef;
}

export interface CedarPolicy {
  id: string;
  effect: 'permit' | 'forbid';
  annotations: Record<string, string>;
  principal: CedarScopeMatcher;
  action: CedarScopeMatcher;
  resource: CedarScopeMatcher;
  rawText?: string;
  ast?: cedar.PolicyJson;
  whenExpr?: string;
  unlessExpr?: string;
}

export interface CedarRequest {
  principal: {
    id: string;
    role: string;
    groups?: string[];
  };
  action: string;
  resource: {
    name: string;
    nodeAlias?: string;
    driver?: string;
    sandbox?: string;
  };
  context: Record<string, unknown>;
}

export interface CedarDecision {
  decision: 'forbid' | 'permit' | 'require_approval' | 'abstain';
  matchedPolicyIds: string[];
  reason: string;
}

function extractEntityRef(uid: cedar.EntityUidJson | undefined): CedarEntityRef | undefined {
  if (!uid) return undefined;
  if ('__entity' in uid && uid.__entity) {
    return { type: uid.__entity.type, id: uid.__entity.id };
  }
  const direct = uid as cedar.TypeAndId;
  if (typeof direct.type === 'string' && typeof direct.id === 'string') {
    return { type: direct.type, id: direct.id };
  }
  return undefined;
}

function mapConstraintToMatcher(
  constraint: cedar.PrincipalConstraint | cedar.ActionConstraint | cedar.ResourceConstraint,
): CedarScopeMatcher {
  if (constraint.op === 'All') {
    return { op: 'any' };
  }
  if (constraint.op === '==') {
    if ('entity' in constraint) {
      return { op: '==', entity: extractEntityRef(constraint.entity) };
    }
    return { op: 'any' };
  }
  if (constraint.op === 'in') {
    if ('entity' in constraint) {
      return { op: 'in', entity: extractEntityRef(constraint.entity) };
    }
    if ('entities' in constraint && constraint.entities.length > 0) {
      return { op: 'in', entity: extractEntityRef(constraint.entities[0]) };
    }
    return { op: 'any' };
  }
  if (constraint.op === 'is') {
    if (constraint.in && 'entity' in constraint.in) {
      return { op: 'in', entity: extractEntityRef(constraint.in.entity) };
    }
    return { op: 'any' };
  }
  return { op: 'any' };
}

/**
 * Split a validated Cedar policy set string into individual top-level `;`-terminated
 * policy statements in exact source order, respecting `"..."` string literals and `//` comments.
 */
function splitCedarStatements(source: string): string[] {
  const stmts: string[] = [];
  let cur = '';
  let depth = 0;
  let inStr = false;

  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (inStr) {
      cur += ch;
      if (ch === '\\' && i + 1 < source.length) {
        cur += source[++i];
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }

    // Skip `// ...` line comments outside string literals
    if (ch === '/' && source[i + 1] === '/') {
      while (i < source.length && source[i] !== '\n') i++;
      cur += '\n';
      continue;
    }

    if (ch === '"') {
      inStr = true;
      cur += ch;
      continue;
    }

    if (ch === '(' || ch === '{' || ch === '[') {
      depth++;
      cur += ch;
      continue;
    }
    if (ch === ')' || ch === '}' || ch === ']') {
      depth = Math.max(0, depth - 1);
      cur += ch;
      continue;
    }

    if (ch === ';' && depth === 0) {
      const trimmed = cur.trim();
      if (trimmed) stmts.push(`${trimmed};`);
      cur = '';
      continue;
    }

    cur += ch;
  }

  const tail = cur.trim();
  if (tail) stmts.push(tail);
  return stmts;
}

/**
 * Parse one or more Cedar policies using the official `@cedar-policy/cedar-wasm`
 * parser (`checkParsePolicySet` + `policyToJson`). Throws on invalid Cedar syntax (fail-closed).
 */
export function parseCedarPolicies(source: string): CedarPolicy[] {
  if (!source || !source.trim()) return [];

  const check = cedar.checkParsePolicySet({ staticPolicies: source });
  if (check.type === 'failure') {
    const details = check.errors.map(e => e.message).join('; ');
    throw new Error(`Invalid Cedar policy syntax: ${details}`);
  }

  const stmts = splitCedarStatements(source);
  if (stmts.length === 0) return [];

  const seenIds = new Set<string>();
  return stmts.map((stmt, idx) => {
    const jsonAns = cedar.policyToJson(stmt);
    if (jsonAns.type === 'failure') {
      const details = jsonAns.errors.map(e => e.message).join('; ');
      throw new Error(`Invalid Cedar policy #${idx + 1}: ${details}`);
    }
    const ast = jsonAns.json;
    const annotations: Record<string, string> = {};
    for (const [k, v] of Object.entries(ast.annotations ?? {})) {
      annotations[k] = v ?? '';
    }
    const id = annotations.id || `policy_${idx + 1}`;
    if (seenIds.has(id)) {
      throw new Error(`Duplicate Cedar policy id "${id}"`);
    }
    seenIds.add(id);

    return {
      id,
      effect: ast.effect,
      annotations,
      principal: mapConstraintToMatcher(ast.principal),
      action: mapConstraintToMatcher(ast.action),
      resource: mapConstraintToMatcher(ast.resource),
      rawText: stmt,
      ast,
    };
  });
}

function escapeCedarString(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function synthesizePolicyFromLegacyStruct(pol: CedarPolicy): string {
  const fmtScope = (v: 'principal' | 'action' | 'resource', m: CedarScopeMatcher): string => {
    if (m.op === 'any' || !m.entity) return v;
    return `${v} ${m.op} ${m.entity.type}::"${escapeCedarString(m.entity.id)}"`;
  };
  const anns = Object.entries(pol.annotations ?? {})
    .map(([k, val]) => `@${k}("${escapeCedarString(val)}")`)
    .join('\n');
  const whenPart = pol.whenExpr ? ` when { ${pol.whenExpr} }` : '';
  const unlessPart = pol.unlessExpr ? ` unless { ${pol.unlessExpr} }` : '';
  return `${anns ? anns + '\n' : ''}${pol.effect} (${fmtScope('principal', pol.principal)}, ${fmtScope('action', pol.action)}, ${fmtScope('resource', pol.resource)})${whenPart}${unlessPart};`;
}

function toCedarValue(val: unknown): cedar.CedarValueJson | undefined {
  if (val === null || val === undefined) return undefined;
  if (typeof val === 'boolean' || typeof val === 'string') return val;
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return undefined;
    if (Number.isSafeInteger(val)) return val;
    return { __extn: { fn: 'decimal', arg: val.toFixed(4) } };
  }
  if (Array.isArray(val)) {
    const out: cedar.CedarValueJson[] = [];
    for (const item of val) {
      const converted = toCedarValue(item);
      if (converted !== undefined) out.push(converted);
    }
    return out;
  }
  if (typeof val === 'object') {
    const rec = val as Record<string, unknown>;
    if ('__entity' in rec || '__extn' in rec) {
      return rec as cedar.CedarValueJson;
    }
    const out: Record<string, cedar.CedarValueJson> = {};
    for (const [k, v] of Object.entries(rec)) {
      const converted = toCedarValue(v);
      if (converted !== undefined) out[k] = converted;
    }
    return out;
  }
  return String(val);
}

function toCedarContext(ctx: Record<string, unknown>): cedar.Context {
  const out: cedar.Context = {};
  for (const [k, v] of Object.entries(ctx ?? {})) {
    const converted = toCedarValue(v);
    if (converted !== undefined) out[k] = converted;
  }
  return out;
}

function buildEntitiesForRequest(req: CedarRequest): {
  principal: cedar.TypeAndId;
  action: cedar.TypeAndId;
  resource: cedar.TypeAndId;
  entities: cedar.Entities;
} {
  const entityMap = new Map<string, cedar.EntityJson>();
  const putEntity = (
    type: string,
    id: string,
    attrs: Record<string, cedar.CedarValueJson>,
    parents: cedar.TypeAndId[],
  ) => {
    const key = `${type}::${id}`;
    const seenParents = new Set<string>();
    const dedupedParents: cedar.TypeAndId[] = [];
    for (const p of parents) {
      const pk = `${p.type}::${p.id}`;
      if (pk === key || seenParents.has(pk)) continue;
      seenParents.add(pk);
      dedupedParents.push(p);
    }
    entityMap.set(key, {
      uid: { type, id },
      attrs,
      parents: dedupedParents,
    });
  };

  // 1. Principal (`User::"<id>"`) with Role + Group hierarchy
  const principal: cedar.TypeAndId = { type: 'User', id: req.principal.id };
  const roleUid: cedar.TypeAndId = { type: 'Role', id: req.principal.role };
  putEntity('Role', req.principal.role, { id: req.principal.role }, []);

  const groups = (req.principal.groups ?? []).map(g => String(g)).filter(Boolean);
  const userParents: cedar.TypeAndId[] = [roleUid];
  for (const g of groups) {
    putEntity('Group', g, { id: g }, []);
    userParents.push({ type: 'Group', id: g });
  }
  putEntity(
    'User',
    req.principal.id,
    { id: req.principal.id, role: req.principal.role, groups },
    userParents,
  );

  // 2. Action (`Action::"<action>"`)
  const action: cedar.TypeAndId = { type: 'Action', id: req.action };
  putEntity('Action', req.action, {}, []);

  // 3. Resource (`Agent::"<name>"`) + hierarchy (`Agent::"<name>@<nodeAlias>"`, `Node`, `Driver`, `Sandbox`)
  const resource: cedar.TypeAndId = { type: 'Agent', id: req.resource.name };
  const hasAt = req.resource.name.includes('@');
  const atIdx = req.resource.name.lastIndexOf('@');
  const baseName = hasAt ? req.resource.name.slice(0, atIdx) : req.resource.name;
  const effectiveNodeAlias = req.resource.nodeAlias ?? (hasAt ? req.resource.name.slice(atIdx + 1) : undefined);

  const commonResourceParents: cedar.TypeAndId[] = [];
  const agentAttrs: Record<string, cedar.CedarValueJson> = {
    name: baseName,
  };
  if (effectiveNodeAlias !== undefined) {
    agentAttrs.nodeAlias = effectiveNodeAlias;
    putEntity('Node', effectiveNodeAlias, { id: effectiveNodeAlias }, []);
    commonResourceParents.push({ type: 'Node', id: effectiveNodeAlias });
  }
  if (req.resource.driver !== undefined) {
    agentAttrs.driver = req.resource.driver;
    putEntity('Driver', req.resource.driver, { id: req.resource.driver }, []);
    commonResourceParents.push({ type: 'Driver', id: req.resource.driver });
  }
  if (req.resource.sandbox !== undefined) {
    agentAttrs.sandbox = req.resource.sandbox;
    putEntity('Sandbox', req.resource.sandbox, { id: req.resource.sandbox }, []);
    commonResourceParents.push({ type: 'Sandbox', id: req.resource.sandbox });
  }

  if (effectiveNodeAlias && !hasAt) {
    const fqId = `${req.resource.name}@${effectiveNodeAlias}`;
    putEntity('Agent', fqId, { ...agentAttrs, fqn: fqId }, commonResourceParents);
    putEntity(
      'Agent',
      req.resource.name,
      { ...agentAttrs, fqn: fqId },
      [{ type: 'Agent', id: fqId }, ...commonResourceParents],
    );
  } else if (hasAt && baseName && baseName !== req.resource.name) {
    putEntity('Agent', baseName, { ...agentAttrs, fqn: req.resource.name }, commonResourceParents);
    putEntity(
      'Agent',
      req.resource.name,
      { ...agentAttrs, name: req.resource.name, fqn: req.resource.name },
      [{ type: 'Agent', id: baseName }, ...commonResourceParents],
    );
  } else {
    putEntity('Agent', req.resource.name, agentAttrs, commonResourceParents);
  }

  return {
    principal,
    action,
    resource,
    entities: Array.from(entityMap.values()),
  };
}

/**
 * Evaluate parsed Cedar policies against a request using the official
 * `@cedar-policy/cedar-wasm` `isAuthorized` engine (strict forbid-overrides-permit).
 */
export function evaluateCedarPolicies(policies: CedarPolicy[], req: CedarRequest): CedarDecision {
  if (policies.length === 0) {
    return { decision: 'abstain', matchedPolicyIds: [], reason: 'No Cedar policies loaded' };
  }

  const staticPolicies: Record<string, cedar.Policy> = {};
  const byId = new Map<string, CedarPolicy>();
  for (const pol of policies) {
    byId.set(pol.id, pol);
    staticPolicies[pol.id] = pol.ast ?? pol.rawText ?? synthesizePolicyFromLegacyStruct(pol);
  }

  const { principal, action, resource, entities } = buildEntitiesForRequest(req);
  const context = toCedarContext(req.context);

  const ans = cedar.isAuthorized({
    principal,
    action,
    resource,
    context,
    policies: { staticPolicies },
    entities,
  });

  if (ans.type === 'failure') {
    const details = ans.errors.map(e => e.message).join('; ');
    return {
      decision: 'forbid',
      matchedPolicyIds: [],
      reason: `Cedar authorization failure: ${details}`,
    };
  }

  const { decision, diagnostics } = ans.response;
  const determiningIds = diagnostics.reason;

  if (decision === 'deny') {
    if (determiningIds.length > 0) {
      return {
        decision: 'forbid',
        matchedPolicyIds: determiningIds,
        reason: `Forbidden by Cedar policy [${determiningIds.join(', ')}]`,
      };
    }
    // True AWS Cedar default-deny: when active policies include at least one
    // `permit` whitelist rule and none matched, deny (`forbid`) rather than
    // abstaining! If the operator configured ONLY `forbid` guardrail rules
    // (zero `permit` statements), unmatched requests abstain cleanly.
    const hasPermitRule = policies.some(p => p.effect === 'permit');
    if (hasPermitRule) {
      return {
        decision: 'forbid',
        matchedPolicyIds: [],
        reason: 'Denied by Cedar default-deny (no active permit policy matched)',
      };
    }
    return {
      decision: 'abstain',
      matchedPolicyIds: [],
      reason: 'No matching Cedar forbid policy',
    };
  }

  // `decision === 'allow'` (guaranteed no matching `forbid` policy in official Cedar)
  const approvalIds = determiningIds.filter(id => byId.get(id)?.annotations?.require_approval === 'true');
  if (approvalIds.length > 0) {
    return {
      decision: 'require_approval',
      matchedPolicyIds: approvalIds,
      reason: `Approval required by Cedar policy [${approvalIds.join(', ')}]`,
    };
  }

  return {
    decision: 'permit',
    matchedPolicyIds: determiningIds,
    reason: `Permitted by Cedar policy [${determiningIds.join(', ')}]`,
  };
}

// ---------------------------------------------------------------------------
// Live Policy Store (loaded from CEDAR_POLICY_FILE, SQLite hub_kv, or API updates)
// ---------------------------------------------------------------------------

const CEDAR_KV_KEY = 'cedar_policy_source';
let activeCedarSource = '';
let activeCedarPolicies: CedarPolicy[] = [];
let cedarHydratedFromKv = false;

function ensureCedarHydrated(): void {
  if (cedarHydratedFromKv) return;
  cedarHydratedFromKv = true;
  if (activeCedarPolicies.length > 0 || activeCedarSource) return;
  try {
    const persisted = getHubKv(CEDAR_KV_KEY);
    if (persisted && persisted.trim()) {
      const parsed = parseCedarPolicies(persisted);
      activeCedarSource = persisted;
      activeCedarPolicies = parsed;
    }
  } catch { /* ignore invalid or pre-init DB */ }
}

export function initCedarFromEnv(): void {
  const filePath = process.env.CEDAR_POLICY_FILE?.trim();
  if (filePath && existsSync(filePath)) {
    const src = readFileSync(filePath, 'utf-8');
    setCedarPolicySource(src);
    console.log(`[cedar] Loaded ${activeCedarPolicies.length} Cedar policy statement(s) from ${filePath} (engine v${cedar.getCedarVersion()})`);
    return;
  }
  cedarHydratedFromKv = false;
  ensureCedarHydrated();
  if (activeCedarPolicies.length > 0) {
    console.log(`[cedar] Restored ${activeCedarPolicies.length} persisted Cedar policy statement(s) from SQLite (engine v${cedar.getCedarVersion()})`);
  }
}

export function setCedarPolicySource(source: string): CedarPolicy[] {
  const parsed = parseCedarPolicies(source); // validates fail-closed via official checkParsePolicySet before replacing
  activeCedarSource = source;
  activeCedarPolicies = parsed;
  cedarHydratedFromKv = true;
  try {
    setHubKv(CEDAR_KV_KEY, source);
  } catch { /* best effort */ }
  return parsed;
}

/** Reload active Cedar policies from SQLite `hub_kv` (used to verify persistence across Hub restart). */
export function reloadCedarFromDb(): { source: string; policies: CedarPolicy[] } {
  activeCedarSource = '';
  activeCedarPolicies = [];
  cedarHydratedFromKv = false;
  ensureCedarHydrated();
  return { source: activeCedarSource, policies: activeCedarPolicies };
}

export function getCedarPolicySource(): { source: string; policies: CedarPolicy[] } {
  ensureCedarHydrated();
  return { source: activeCedarSource, policies: activeCedarPolicies };
}

export function evaluateActiveCedar(req: CedarRequest): CedarDecision {
  ensureCedarHydrated();
  return evaluateCedarPolicies(activeCedarPolicies, req);
}
