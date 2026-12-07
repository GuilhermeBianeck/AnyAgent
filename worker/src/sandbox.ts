/**
 * OS Sandboxing wrapper (Phase 1 — P1.2).
 *
 * Isolates spawned `exec` agents using native OS primitives:
 *   - macOS: `sandbox-exec` (Seatbelt) denying reads of sensitive credentials
 *     (`~/.ssh`, `~/.aws`, `~/.gnupg`, `~/Library/Keychains`, `.env` files)
 *     and restricting writes to allowed working directories + temp dirs.
 *   - Linux: `bubblewrap` (`bwrap`) with PID namespace, read-only root,
 *     tmpfs masking over credential dirs, RW bind for allowedCwds, and
 *     `--unshare-net` in `strict` mode.
 *
 * `strict` fails closed if the OS sandbox binary is missing; `standard` uses
 * the OS sandbox whenever present and logs a warning if unavailable.
 */

import { existsSync, realpathSync, writeFileSync, unlinkSync, accessSync, constants } from 'fs';
import { homedir, tmpdir } from 'os';
import { join, resolve, delimiter } from 'path';
import { randomBytes } from 'crypto';
import type { SandboxLevel } from '@anyagent/sdk';

export type SandboxBackend = 'sandbox-exec' | 'bwrap' | 'none';

export interface SandboxWrapParams {
  binary: string;
  args: string[];
  level: SandboxLevel;
  cwd: string;
  allowedCwds?: string[];
  extraDeniedReadPaths?: string[];
}

export interface SandboxWrapResult {
  command: string;
  args: string[];
  active: boolean;
  backend: SandboxBackend;
  cleanup: () => void;
}

function findOnPath(name: string): string | null {
  if (name.startsWith('/') && existsSync(name)) {
    try { accessSync(name, constants.X_OK); return name; } catch { return null; }
  }
  for (const dir of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    const p = join(dir, name);
    try { accessSync(p, constants.X_OK); return p; } catch { /* continue */ }
  }
  return null;
}

export function detectSandboxBackend(): SandboxBackend {
  if (process.platform === 'darwin') {
    return findOnPath('/usr/bin/sandbox-exec') ? 'sandbox-exec' : 'none';
  }
  if (process.platform === 'linux') {
    return findOnPath('bwrap') ? 'bwrap' : 'none';
  }
  return 'none';
}

function escapeSeatbeltString(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function canonicalizePaths(p: string): string[] {
  const abs = resolve(p);
  try {
    const real = realpathSync(abs);
    return real !== abs ? [abs, real] : [abs];
  } catch {
    return [abs];
  }
}

/**
 * Generate a macOS Seatbelt (.sb) profile.
 * Canonicalizes paths via realpathSync (macOS Seatbelt evaluates canonical
 * /private/... paths rather than /var or /tmp symlinks).
 * Denies reading well-known credential directories and `.env` files, restricts
 * file writes to allowed working directories + temp dirs, and optionally blocks
 * all network access when `level === 'strict'`.
 */
export function buildMacosSeatbeltProfile(opts: {
  level: SandboxLevel;
  cwd: string;
  allowedCwds?: string[];
  extraDeniedReadPaths?: string[];
  homeDir?: string;
}): string {
  const home = resolve(opts.homeDir ?? homedir());
  const writePaths = new Set<string>([
    '/tmp',
    '/private/tmp',
    '/private/var/folders',
    '/dev/null',
    '/dev/tty',
    '/dev/zero',
  ]);
  for (const p of [opts.cwd, tmpdir(), ...(opts.allowedCwds ?? [])]) {
    for (const c of canonicalizePaths(p)) writePaths.add(c);
  }

  const denyReadSubpaths = new Set<string>();
  for (const rel of ['.ssh', '.aws', '.gnupg', '.kube', join('Library', 'Keychains')]) {
    for (const c of canonicalizePaths(join(home, rel))) denyReadSubpaths.add(c);
  }
  const denyReadLiterals = new Set<string>();
  for (const p of [resolve(process.cwd(), '.env'), ...(opts.extraDeniedReadPaths ?? [])]) {
    for (const c of canonicalizePaths(p)) denyReadLiterals.add(c);
  }

  const lines: string[] = [
    '(version 1)',
    '(allow default)',
    '; Deny reading sensitive credential stores and worker secrets',
    ...[...denyReadSubpaths].map(p => `(deny file-read* (subpath "${escapeSeatbeltString(p)}"))`),
    ...[...denyReadLiterals].map(p => `(deny file-read* (literal "${escapeSeatbeltString(p)}"))`),
    '; Confine writes to allowed working directories and temp dirs',
    '(deny file-write*)',
    ...[...writePaths].map(p => `(allow file-write* (subpath "${escapeSeatbeltString(p)}"))`),
    '(allow file-write* (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper"))',
  ];

  if (opts.level === 'strict') {
    lines.push('; Strict sandbox: block all network access');
    lines.push('(deny network*)');
  }

  return lines.join('\n') + '\n';
}

/**
 * Build Linux `bubblewrap` (`bwrap`) argument list for mount/PID isolation.
 */
export function buildBwrapArgs(opts: {
  binary: string;
  args: string[];
  level: SandboxLevel;
  cwd: string;
  allowedCwds?: string[];
  homeDir?: string;
}): string[] {
  const home = resolve(opts.homeDir ?? homedir());
  const bwrapArgs: string[] = [
    '--die-with-parent',
    '--unshare-pid',
    '--ro-bind', '/', '/',
    '--dev', '/dev',
    '--proc', '/proc',
    '--tmpfs', '/tmp',
  ];

  // Mask sensitive credential folders inside the mount namespace
  for (const secretDir of ['.ssh', '.aws', '.gnupg', '.kube']) {
    const full = join(home, secretDir);
    if (existsSync(full)) {
      bwrapArgs.push('--tmpfs', full);
    }
  }

  // Bind allowed working directories read-write
  const rwDirs = new Set<string>([resolve(opts.cwd), ...(opts.allowedCwds ?? []).map(p => resolve(p))]);
  for (const dir of rwDirs) {
    if (existsSync(dir)) {
      bwrapArgs.push('--bind', dir, dir);
    }
  }

  if (opts.level === 'strict') {
    bwrapArgs.push('--unshare-net');
  }

  bwrapArgs.push('--', opts.binary, ...opts.args);
  return bwrapArgs;
}

let warnedFallback = false;

export function wrapWithSandbox(params: SandboxWrapParams): SandboxWrapResult {
  if (params.level === 'none') {
    return { command: params.binary, args: params.args, active: false, backend: 'none', cleanup: () => {} };
  }

  const backend = detectSandboxBackend();
  if (backend === 'sandbox-exec') {
    const profile = buildMacosSeatbeltProfile({
      level: params.level,
      cwd: params.cwd,
      allowedCwds: params.allowedCwds,
      extraDeniedReadPaths: params.extraDeniedReadPaths,
    });
    const profilePath = join(tmpdir(), `anyagent-sb-${process.pid}-${randomBytes(6).toString('hex')}.sb`);
    writeFileSync(profilePath, profile, { mode: 0o600 });
    return {
      command: '/usr/bin/sandbox-exec',
      args: ['-f', profilePath, params.binary, ...params.args],
      active: true,
      backend: 'sandbox-exec',
      cleanup: () => {
        try { unlinkSync(profilePath); } catch { /* ignore */ }
      },
    };
  }

  if (backend === 'bwrap') {
    const bwrapBin = findOnPath('bwrap')!;
    const bwrapArgs = buildBwrapArgs({
      binary: params.binary,
      args: params.args,
      level: params.level,
      cwd: params.cwd,
      allowedCwds: params.allowedCwds,
    });
    return {
      command: bwrapBin,
      args: bwrapArgs,
      active: true,
      backend: 'bwrap',
      cleanup: () => {},
    };
  }

  // No OS sandbox binary available on this host
  if (params.level === 'strict') {
    throw new Error(`Strict sandbox requested for "${params.binary}", but neither sandbox-exec (macOS) nor bwrap (Linux) is installed`);
  }
  if (!warnedFallback) {
    warnedFallback = true;
    console.warn(`[sandbox] OS sandbox binary unavailable on ${process.platform}; running standard-level agents unsandboxed. Install bubblewrap (bwrap) on Linux for isolation.`);
  }
  return { command: params.binary, args: params.args, active: false, backend: 'none', cleanup: () => {} };
}
