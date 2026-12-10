/**
 * Zero-dependency Cedar-Compatible Policy-as-Code Engine (Phase 5 — P5.2).
 *
 * Parses and evaluates deterministic Cedar policy statements with strict
 * Cedar forbid-overrides-permit semantics:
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

function stripComments(src: string): string {
  return src.replace(/\/\/[^\n]*/g, '');
}

function parseEntityRef(raw: string): CedarEntityRef {
  const m = raw.trim().match(/^([A-Za-z_][A-Za-z0-9_:]*)::"([^"]*)"$/);
  if (!m) throw new Error(`Invalid Cedar entity reference: "${raw.trim()}"`);
  return { type: m[1], id: m[2] };
}

function parseScopePart(clause: string, expectedVar: 'principal' | 'action' | 'resource'): CedarScopeMatcher {
  const c = clause.trim();
  if (c === expectedVar) return { op: 'any' };
  const eqMatch = c.match(new RegExp(`^${expectedVar}\\s*==\\s*(.+)$`));
  if (eqMatch) return { op: '==', entity: parseEntityRef(eqMatch[1]) };
  const inMatch = c.match(new RegExp(`^${expectedVar}\\s+in\\s+(.+)$`));
  if (inMatch) return { op: 'in', entity: parseEntityRef(inMatch[1]) };
  throw new Error(`Invalid Cedar ${expectedVar} scope clause: "${c}"`);
}

function splitTopLevelCommas(s: string): string[] {
  const parts: string[] = [];
  let cur = '';
  let inStr = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '"' && s[i - 1] !== '\\') inStr = !inStr;
    if (ch === ',' && !inStr) {
      parts.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

/** Parse one or more Cedar policies from text (throws on syntax errors — fail closed). */
export function parseCedarPolicies(source: string): CedarPolicy[] {
  const clean = stripComments(source).trim();
  if (!clean) return [];

  // Split statements terminated by `;` outside quotes/braces
  const stmts: string[] = [];
  let cur = '';
  let depth = 0;
  let inStr = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch === '"' && clean[i - 1] !== '\\') inStr = !inStr;
    if (!inStr) {
      if (ch === '{' || ch === '(') depth++;
      else if (ch === '}' || ch === ')') depth = Math.max(0, depth - 1);
      else if (ch === ';' && depth === 0) {
        if (cur.trim()) stmts.push(cur.trim());
        cur = '';
        continue;
      }
    }
    cur += ch;
  }
  if (cur.trim()) stmts.push(cur.trim());

  return stmts.map((stmt, idx) => {
    const annotations: Record<string, string> = {};
    let rest = stmt;
    while (rest.startsWith('@')) {
      const m = rest.match(/^@([A-Za-z_][A-Za-z0-9_]*)\("([^"]*)"\)\s*/);
      if (!m) throw new Error(`Invalid Cedar annotation near: ${rest.slice(0, 40)}`);
      annotations[m[1]] = m[2];
      rest = rest.slice(m[0].length);
    }

    const headMatch = rest.match(/^(permit|forbid)\s*\(([\s\S]*?)\)\s*([\s\S]*)$/);
    if (!headMatch) {
      throw new Error(`Invalid Cedar policy syntax at policy #${idx + 1}: ${rest.slice(0, 60)}`);
    }
    const effect = headMatch[1] as 'permit' | 'forbid';
    const scopeParts = splitTopLevelCommas(headMatch[2]);
    if (scopeParts.length !== 3) {
      throw new Error(`Cedar policy #${idx + 1} must specify (principal, action, resource)`);
    }
    const principal = parseScopePart(scopeParts[0], 'principal');
    const action = parseScopePart(scopeParts[1], 'action');
    const resource = parseScopePart(scopeParts[2], 'resource');

    let whenExpr: string | undefined;
    let unlessExpr: string | undefined;
    const tail = headMatch[3].trim();
    if (tail) {
      const whenMatch = tail.match(/\bwhen\s*\{([\s\S]*?)\}/);
      if (whenMatch) whenExpr = whenMatch[1].trim();
      const unlessMatch = tail.match(/\bunless\s*\{([\s\S]*?)\}/);
      if (unlessMatch) unlessExpr = unlessMatch[1].trim();
      if (!whenMatch && !unlessMatch) {
        throw new Error(`Unexpected trailing Cedar clause at policy #${idx + 1}: ${tail.slice(0, 40)}`);
      }
    }

    return {
      id: annotations.id || `policy_${idx + 1}`,
      effect,
      annotations,
      principal,
      action,
      resource,
      whenExpr,
      unlessExpr,
    };
  });
}

// ---------------------------------------------------------------------------
// Safe Recursive-Descent Condition Evaluator (zero eval / zero Function)
// ---------------------------------------------------------------------------

type Tok =
  | { t: 'op'; v: string }
  | { t: 'str'; v: string }
  | { t: 'num'; v: number }
  | { t: 'bool'; v: boolean }
  | { t: 'ident'; v: string }
  | { t: 'punc'; v: string };

function tokenizeExpr(expr: string): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) { i++; continue; }
    const two = expr.slice(i, i + 2);
    if (['&&', '||', '==', '!=', '<=', '>='].includes(two)) {
      toks.push({ t: 'op', v: two });
      i += 2;
      continue;
    }
    if (['!', '<', '>'].includes(ch)) {
      toks.push({ t: 'op', v: ch });
      i++;
      continue;
    }
    if (['(', ')', '[', ']', ','].includes(ch)) {
      toks.push({ t: 'punc', v: ch });
      i++;
      continue;
    }
    if (ch === '"') {
      let s = '';
      i++;
      while (i < expr.length && expr[i] !== '"') {
        if (expr[i] === '\\' && i + 1 < expr.length) { s += expr[i + 1]; i += 2; }
        else { s += expr[i++]; }
      }
      i++; // closing quote
      toks.push({ t: 'str', v: s });
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '-' && /[0-9]/.test(expr[i + 1] ?? ''))) {
      let n = ch;
      i++;
      while (i < expr.length && /[0-9.]/.test(expr[i])) n += expr[i++];
      toks.push({ t: 'num', v: Number(n) });
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let id = ch;
      i++;
      while (i < expr.length && /[A-Za-z0-9_.-]/.test(expr[i])) id += expr[i++];
      if (id === 'true') toks.push({ t: 'bool', v: true });
      else if (id === 'false') toks.push({ t: 'bool', v: false });
      else if (['like', 'in', 'contains'].includes(id)) toks.push({ t: 'op', v: id });
      else toks.push({ t: 'ident', v: id });
      continue;
    }
    throw new Error(`Unexpected token "${ch}" in Cedar expression`);
  }
  return toks;
}

function globLike(value: string, pattern: string): boolean {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`, 'i').test(value);
}

function resolvePath(path: string, env: Record<string, unknown>): unknown {
  const parts = path.split('.');
  let cur: unknown = env;
  for (const p of parts) {
    if (cur && typeof cur === 'object' && p in (cur as Record<string, unknown>)) {
      cur = (cur as Record<string, unknown>)[p];
    } else {
      return undefined;
    }
  }
  return cur;
}

function evaluateCondition(expr: string, req: CedarRequest): boolean {
  const toks = tokenizeExpr(expr);
  let pos = 0;
  const env: Record<string, unknown> = {
    principal: req.principal,
    action: req.action,
    resource: req.resource,
    context: req.context,
  };

  const peek = () => toks[pos];
  const next = () => toks[pos++];

  const parseOr = (): unknown => {
    let left = parseAnd();
    while (peek()?.t === 'op' && (peek() as { v: string }).v === '||') {
      next();
      const right = parseAnd();
      left = Boolean(left) || Boolean(right);
    }
    return left;
  };

  const parseAnd = (): unknown => {
    let left = parseUnary();
    while (peek()?.t === 'op' && (peek() as { v: string }).v === '&&') {
      next();
      const right = parseUnary();
      left = Boolean(left) && Boolean(right);
    }
    return left;
  };

  const parseUnary = (): unknown => {
    if (peek()?.t === 'op' && (peek() as { v: string }).v === '!') {
      next();
      return !Boolean(parseUnary());
    }
    return parseComparison();
  };

  const parseComparison = (): unknown => {
    const left = parsePrimary();
    const t = peek();
    if (t?.t === 'op' && ['==', '!=', '<', '<=', '>', '>=', 'like', 'in', 'contains'].includes(t.v)) {
      next();
      const right = parsePrimary();
      switch (t.v) {
        case '==': return left === right;
        case '!=': return left !== right;
        case '<': return Number(left) < Number(right);
        case '<=': return Number(left) <= Number(right);
        case '>': return Number(left) > Number(right);
        case '>=': return Number(left) >= Number(right);
        case 'like': return globLike(String(left ?? ''), String(right ?? ''));
        case 'contains':
          if (Array.isArray(left)) return left.includes(right);
          return String(left ?? '').toLowerCase().includes(String(right ?? '').toLowerCase());
        case 'in':
          if (Array.isArray(right)) return right.includes(left);
          return String(right ?? '').includes(String(left ?? ''));
      }
    }
    return left;
  };

  const parsePrimary = (): unknown => {
    const t = next();
    if (!t) return false;
    if (t.t === 'str' || t.t === 'num' || t.t === 'bool') return t.v;
    if (t.t === 'ident') return resolvePath(t.v, env);
    if (t.t === 'punc' && t.v === '(') {
      const v = parseOr();
      if (peek()?.t === 'punc' && (peek() as { v: string }).v === ')') next();
      return v;
    }
    if (t.t === 'punc' && t.v === '[') {
      const arr: unknown[] = [];
      while (peek() && !(peek()?.t === 'punc' && (peek() as { v: string }).v === ']')) {
        arr.push(parseOr());
        if (peek()?.t === 'punc' && (peek() as { v: string }).v === ',') next();
      }
      if (peek()?.t === 'punc' && (peek() as { v: string }).v === ']') next();
      return arr;
    }
    return undefined;
  };

  return Boolean(parseOr());
}

function matchesScope(policy: CedarPolicy, req: CedarRequest): boolean {
  // Principal matcher
  if (policy.principal.op === '==' && policy.principal.entity) {
    if (policy.principal.entity.id !== req.principal.id) return false;
  } else if (policy.principal.op === 'in' && policy.principal.entity) {
    const { type, id } = policy.principal.entity;
    if (type === 'Role') {
      if (req.principal.role !== id) return false;
    } else if (type === 'Group') {
      if (!(req.principal.groups ?? []).includes(id)) return false;
    } else if (req.principal.id !== id) {
      return false;
    }
  }

  // Action matcher
  if (policy.action.op !== 'any' && policy.action.entity) {
    if (policy.action.entity.id !== req.action) return false;
  }

  // Resource matcher
  if (policy.resource.op === '==' && policy.resource.entity) {
    const eid = policy.resource.entity.id;
    const fq = req.resource.nodeAlias ? `${req.resource.name}@${req.resource.nodeAlias}` : req.resource.name;
    if (eid !== req.resource.name && eid !== fq) return false;
  } else if (policy.resource.op === 'in' && policy.resource.entity) {
    const { type, id } = policy.resource.entity;
    if (type === 'Node') {
      if (req.resource.nodeAlias !== id) return false;
    } else if (type === 'Driver') {
      if (req.resource.driver !== id) return false;
    } else if (type === 'Sandbox') {
      if (req.resource.sandbox !== id) return false;
    } else if (req.resource.name !== id) {
      return false;
    }
  }

  return true;
}

/**
 * Evaluate parsed Cedar policies against a request using strict forbid-overrides-permit.
 */
export function evaluateCedarPolicies(policies: CedarPolicy[], req: CedarRequest): CedarDecision {
  if (policies.length === 0) {
    return { decision: 'abstain', matchedPolicyIds: [], reason: 'No Cedar policies loaded' };
  }

  const forbids: CedarPolicy[] = [];
  const permits: CedarPolicy[] = [];
  const approvals: CedarPolicy[] = [];

  for (const pol of policies) {
    if (!matchesScope(pol, req)) continue;
    if (pol.whenExpr && !evaluateCondition(pol.whenExpr, req)) continue;
    if (pol.unlessExpr && evaluateCondition(pol.unlessExpr, req)) continue;

    if (pol.effect === 'forbid') {
      forbids.push(pol);
    } else if (pol.annotations.require_approval === 'true') {
      approvals.push(pol);
    } else {
      permits.push(pol);
    }
  }

  if (forbids.length > 0) {
    return {
      decision: 'forbid',
      matchedPolicyIds: forbids.map(p => p.id),
      reason: `Forbidden by Cedar policy [${forbids.map(p => p.id).join(', ')}]`,
    };
  }
  if (approvals.length > 0) {
    return {
      decision: 'require_approval',
      matchedPolicyIds: approvals.map(p => p.id),
      reason: `Approval required by Cedar policy [${approvals.map(p => p.id).join(', ')}]`,
    };
  }
  if (permits.length > 0) {
    return {
      decision: 'permit',
      matchedPolicyIds: permits.map(p => p.id),
      reason: `Permitted by Cedar policy [${permits.map(p => p.id).join(', ')}]`,
    };
  }
  return {
    decision: 'abstain',
    matchedPolicyIds: [],
    reason: 'No matching Cedar policy',
  };
}

// ---------------------------------------------------------------------------
// Live Policy Store (loaded from CEDAR_POLICY_FILE or API updates)
// ---------------------------------------------------------------------------

let activeCedarSource = '';
let activeCedarPolicies: CedarPolicy[] = [];

export function initCedarFromEnv(): void {
  const filePath = process.env.CEDAR_POLICY_FILE?.trim();
  if (!filePath || !existsSync(filePath)) return;
  const src = readFileSync(filePath, 'utf-8');
  setCedarPolicySource(src);
  console.log(`[cedar] Loaded ${activeCedarPolicies.length} Cedar policy statement(s) from ${filePath}`);
}

export function setCedarPolicySource(source: string): CedarPolicy[] {
  const parsed = parseCedarPolicies(source); // validates fail-closed before replacing
  activeCedarSource = source;
  activeCedarPolicies = parsed;
  return parsed;
}

export function getCedarPolicySource(): { source: string; policies: CedarPolicy[] } {
  return { source: activeCedarSource, policies: activeCedarPolicies };
}

export function evaluateActiveCedar(req: CedarRequest): CedarDecision {
  return evaluateCedarPolicies(activeCedarPolicies, req);
}
