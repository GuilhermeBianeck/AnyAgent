/**
 * Append-only JSON-lines file with size-based rotation (file → file.1 → … →
 * file.N). Shared by the event log, network log, and MCP audit log.
 * Caches directory readiness and tracked byte size in memory to avoid
 * redundant mkdirSync/statSync syscalls on every write while preserving
 * synchronous durability and 0600 file permissions.
 */

import { mkdirSync, appendFileSync, statSync, renameSync, existsSync, unlinkSync, chmodSync } from 'fs';
import { dirname } from 'path';

export interface JsonlWriter {
  readonly path: string;
  append(record: object): void;
}

export function createJsonlWriter(path: string, maxBytes: number, maxFiles: number): JsonlWriter {
  let dirReady = false;
  let approxBytes = -1;

  function ensureDir(): void {
    if (dirReady) return;
    try {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      dirReady = true;
    } catch { /* best effort */ }
  }

  function currentSize(): number {
    if (approxBytes >= 0) return approxBytes;
    try {
      approxBytes = existsSync(path) ? statSync(path).size : 0;
    } catch {
      approxBytes = 0;
    }
    return approxBytes;
  }

  function rotateIfNeeded(incomingBytes: number): void {
    try {
      if (currentSize() + incomingBytes < maxBytes) return;
      if (!existsSync(path)) {
        approxBytes = 0;
        return;
      }
      const oldest = `${path}.${maxFiles}`;
      if (existsSync(oldest)) unlinkSync(oldest);
      for (let i = maxFiles - 1; i >= 1; i--) {
        const from = `${path}.${i}`;
        if (existsSync(from)) renameSync(from, `${path}.${i + 1}`);
      }
      renameSync(path, `${path}.1`);
      try { chmodSync(`${path}.1`, 0o600); } catch { /* ignore */ }
      approxBytes = 0;
    } catch {
      // ignore
    }
  }

  return {
    path,
    append(record: object): void {
      ensureDir();
      try {
        const line = JSON.stringify(record) + '\n';
        const byteLen = Buffer.byteLength(line);
        rotateIfNeeded(byteLen);
        appendFileSync(path, line, { mode: 0o600 });
        approxBytes = Math.max(0, approxBytes) + byteLen;
      } catch {
        // best effort
      }
    },
  };
}
