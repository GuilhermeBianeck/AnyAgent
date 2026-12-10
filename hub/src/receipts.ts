/**
 * Cryptographic Verifiable Execution Receipts & Tamper-Evident Hash Chain.
 *
 * Addresses the 2026 unsolved orchestration gap: non-repudiation & verifiable
 * execution. Every dispatched/terminal task produces an Ed25519-signed receipt
 * (`AnyAgentReceiptV1`) chained via `prevHash` -> `receiptHash` in SQLite.
 *
 * Any external auditor or enterprise verifier can verify offline against
 * `GET /.well-known/jwks.json` that:
 *   1. Each receipt was genuinely signed by the Hub's Ed25519 identity.
 *   2. Exact hashes of intent, pinned agent definition (`definitionHash`),
 *      policy/privacy decisions, and execution output were never altered.
 *   3. No audit row was silently deleted, modified, or reordered (`prevHash` chain).
 */

import { createHash, randomBytes } from 'crypto';
import {
  getLatestExecutionReceipt,
  insertExecutionReceipt,
  listAllExecutionReceiptsAsc,
  listExecutionReceipts,
  getExecutionReceiptsByTask,
  type ExecutionReceiptRow,
} from './db.js';
import { getHubIdentity, signHubPayloadHex, verifyHubPayloadHex } from './hub-identity.js';

export const GENESIS_HASH = '0'.repeat(64);

export interface ExecutionReceiptPayload {
  v: 1;
  receiptId: string;
  prevHash: string;
  taskId: string;
  phase: 'dispatched' | 'completed' | 'denied';
  principalId: string;
  surface: string;
  agentName: string;
  nodeId: string;
  agentDefinitionHash: string;
  intentSha256: string;
  outputSha256: string;
  policyEngine: string;
  policyAction: string;
  privacyMode: string;
  secretsProtectedCount: number;
  injectionRisk: string;
  status: string;
  timestamp: string;
}

export interface SignedExecutionReceipt {
  seq: number;
  receiptId: string;
  taskId: string;
  prevHash: string;
  receiptHash: string;
  payload: ExecutionReceiptPayload;
  hubFingerprint: string;
  hubPublicKey: string;
  hubSignature: string;
}

export function sha256Text(text: string): string {
  return createHash('sha256').update(text, 'utf-8').digest('hex');
}

function hydrateReceipt(row: ExecutionReceiptRow): SignedExecutionReceipt {
  return {
    seq: row.seq,
    receiptId: row.receipt_id,
    taskId: row.task_id,
    prevHash: row.prev_hash,
    receiptHash: row.receipt_hash,
    payload: JSON.parse(row.payload_json) as ExecutionReceiptPayload,
    hubFingerprint: row.hub_fingerprint,
    hubPublicKey: row.hub_public_key,
    hubSignature: row.hub_signature,
  };
}

/**
 * Append a new Ed25519-signed execution receipt chained to the latest ledger hash.
 */
export function issueExecutionReceipt(input: {
  taskId: string;
  phase: ExecutionReceiptPayload['phase'];
  principalId: string;
  surface: string;
  agentName: string;
  nodeId: string;
  agentDefinitionHash?: string;
  intent: string;
  output?: string;
  policyEngine?: string;
  policyAction?: string;
  privacyMode?: string;
  secretsProtectedCount?: number;
  injectionRisk?: string;
  status: string;
}): SignedExecutionReceipt {
  const prev = getLatestExecutionReceipt();
  const prevHash = prev?.receipt_hash ?? GENESIS_HASH;
  const receiptId = `rcpt_${randomBytes(8).toString('hex')}`;
  const payload: ExecutionReceiptPayload = {
    v: 1,
    receiptId,
    prevHash,
    taskId: input.taskId,
    phase: input.phase,
    principalId: input.principalId,
    surface: input.surface,
    agentName: input.agentName,
    nodeId: input.nodeId,
    agentDefinitionHash: input.agentDefinitionHash ?? '',
    intentSha256: sha256Text(input.intent),
    outputSha256: sha256Text(input.output ?? ''),
    policyEngine: input.policyEngine ?? 'default',
    policyAction: input.policyAction ?? 'allow',
    privacyMode: input.privacyMode ?? 'redact',
    secretsProtectedCount: input.secretsProtectedCount ?? 0,
    injectionRisk: input.injectionRisk ?? 'clean',
    status: input.status,
    timestamp: new Date().toISOString(),
  };

  const payloadJson = JSON.stringify(payload);
  const receiptHash = sha256Text(`${prevHash}:${payloadJson}`);
  const hub = getHubIdentity();
  const hubSignature = signHubPayloadHex(`${receiptHash}:${payloadJson}`);

  const row = insertExecutionReceipt({
    receipt_id: receiptId,
    task_id: input.taskId,
    prev_hash: prevHash,
    receipt_hash: receiptHash,
    payload_json: payloadJson,
    hub_fingerprint: hub.fingerprint,
    hub_public_key: hub.publicKeyHex,
    hub_signature: hubSignature,
  });
  return hydrateReceipt(row);
}

export interface ReceiptChainVerification {
  valid: boolean;
  checkedCount: number;
  headHash: string;
  errors: Array<{ seq: number; receiptId: string; reason: string }>;
}

/**
 * Cryptographically verify the entire receipt ledger (hash links + SHA-256
 * payload commitments + Ed25519 Hub signatures). Detects row tampering,
 * deletion, or reordering.
 */
export function verifyReceiptChain(): ReceiptChainVerification {
  const rows = listAllExecutionReceiptsAsc();
  const errors: ReceiptChainVerification['errors'] = [];
  let expectedPrev = GENESIS_HASH;

  for (const row of rows) {
    if (row.prev_hash !== expectedPrev) {
      errors.push({
        seq: row.seq,
        receiptId: row.receipt_id,
        reason: `Broken chain link: expected prev_hash ${expectedPrev.slice(0, 12)}…, got ${row.prev_hash.slice(0, 12)}…`,
      });
    }
    const recomputedHash = sha256Text(`${row.prev_hash}:${row.payload_json}`);
    if (recomputedHash !== row.receipt_hash) {
      errors.push({
        seq: row.seq,
        receiptId: row.receipt_id,
        reason: 'Payload hash mismatch (row tampered)',
      });
    }
    const sigOk = verifyHubPayloadHex(`${row.receipt_hash}:${row.payload_json}`, row.hub_signature, row.hub_public_key);
    if (!sigOk) {
      errors.push({
        seq: row.seq,
        receiptId: row.receipt_id,
        reason: 'Ed25519 Hub signature verification failed',
      });
    }
    expectedPrev = row.receipt_hash;
  }

  return {
    valid: errors.length === 0,
    checkedCount: rows.length,
    headHash: expectedPrev,
    errors,
  };
}

export function getRecentReceipts(limit = 50): SignedExecutionReceipt[] {
  return listExecutionReceipts(limit).map(hydrateReceipt);
}

export function getReceiptsForTask(taskId: string): SignedExecutionReceipt[] {
  return getExecutionReceiptsByTask(taskId).map(hydrateReceipt);
}
