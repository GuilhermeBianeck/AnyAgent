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
import type { ContainerSandboxConfig } from './config.js';

export type ContainerRuntimeKind = 'docker' | 'podman' | 'container';
export type SandboxBackend = 'sandbox-exec' | 'bwrap' | 'docker' | 'podman' | 'container' | 'none';

export interface SandboxWrapParams {
  binary: string;
  args: string[];
  level: SandboxLevel;
  cwd: string;
  allowedCwds?: string[];
  extraDeniedReadPaths?: string[];
  container?: ContainerSandboxConfig;
  envAllowlist?: string[];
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

const CLI_STATE_REL_DIRS = [
  '.claude',
  '.codex',
  '.gemini',
  '.aider',
  join('.config', 'goose'),
] as const;

function isBroadHomeOrRoot(targetPath: string, homeSet: ReadonlySet<string>): boolean {
  for (const c of canonicalizePaths(targetPath)) {
    if (c === '/' || homeSet.has(c)) return true;
  }
  return false;
}

/**
 * Generate a macOS Seatbelt (.sb) profile.
 * Canonicalizes paths via realpathSync (macOS Seatbelt evaluates canonical
 * /private/... paths rather than /var or /tmp symlinks).
 * Denies reading well-known credential directories and `.env` files, restricts
 * file writes to allowed working directories + temp dirs + coding CLI state dirs,
 * NEVER grants broad `(allow file-write* (subpath "$HOME"))` even if `cwd === $HOME`,
 * and optionally blocks all network access when `level === 'strict'`.
 */
export function buildMacosSeatbeltProfile(opts: {
  level: SandboxLevel;
  cwd: string;
  binary?: string;
  allowedCwds?: string[];
  writePaths?: string[];
  extraDeniedReadPaths?: string[];
  homeDir?: string;
}): string {
  const home = resolve(opts.homeDir ?? homedir());
  const homeSet = new Set<string>(['/', ...canonicalizePaths(home)]);

  const writePaths = new Set<string>([
    '/tmp',
    '/private/tmp',
    '/private/var/folders',
    '/dev/null',
    '/dev/tty',
    '/dev/zero',
  ]);

  for (const c of canonicalizePaths(tmpdir())) {
    if (!homeSet.has(c)) writePaths.add(c);
  }

  if (isBroadHomeOrRoot(opts.cwd, homeSet)) {
    console.warn(
      `[sandbox] Warning: agent cwd (${resolve(opts.cwd)}) equals $HOME; refusing to grant Seatbelt write access to entire $HOME (restricting writes to /tmp and CLI state dirs).`,
    );
  } else {
    for (const c of canonicalizePaths(opts.cwd)) writePaths.add(c);
  }

  for (const p of [...(opts.allowedCwds ?? []), ...(opts.writePaths ?? [])]) {
    if (isBroadHomeOrRoot(p, homeSet)) continue;
    for (const c of canonicalizePaths(p)) writePaths.add(c);
  }

  // Allow coding CLIs (claude, codex, gemini, aider, goose) to write session/auth state
  // under their dedicated state folders without exposing ~/.zshrc or ~/Library/LaunchAgents.
  for (const rel of CLI_STATE_REL_DIRS) {
    for (const c of canonicalizePaths(join(home, rel))) writePaths.add(c);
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

  // Bind allowed working directories read-write (never bind entire $HOME or /)
  const homeSet = new Set<string>(['/', ...canonicalizePaths(home)]);
  const rwDirs = new Set<string>();
  for (const candidate of [resolve(opts.cwd), ...(opts.allowedCwds ?? []).map(p => resolve(p))]) {
    if (!isBroadHomeOrRoot(candidate, homeSet)) {
      rwDirs.add(candidate);
    }
  }
  for (const rel of CLI_STATE_REL_DIRS) {
    rwDirs.add(join(home, rel));
  }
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

export function detectContainerRuntime(
  preferred?: ContainerSandboxConfig['runtime'],
): { kind: ContainerRuntimeKind; binary: string } | null {
  const envOverride = process.env.ANYAGENT_CONTAINER_RUNTIME?.trim();
  if (envOverride) {
    const resolved = findOnPath(envOverride);
    if (!resolved) return null;
    const lower = envOverride.toLowerCase();
    const kind: ContainerRuntimeKind = lower.includes('podman')
      ? 'podman'
      : lower.endsWith('/container') || lower === 'container'
        ? 'container'
        : 'docker';
    return { kind, binary: resolved };
  }

  const order: ContainerRuntimeKind[] = preferred && preferred !== 'auto'
    ? [preferred]
    : process.platform === 'darwin'
      ? ['container', 'podman', 'docker']
      : ['podman', 'docker'];

  for (const kind of order) {
    const bin = findOnPath(kind);
    if (bin) return { kind, binary: bin };
  }
  return null;
}

const SAFE_IMAGE_RE = /^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,255}$/;
const SAFE_LIMIT_RE = /^[0-9]+(\.[0-9]+)?[kKmMgG]?$/;

/**
 * Build hardened OCI (`docker` / `podman`) or Apple Containerization (`container` microVM)
 * arguments with least-privilege isolation (`--read-only`, `--cap-drop=ALL`,
 * `no-new-privileges`, `--network=none` by default, PID/memory/CPU limits,
 * workspace-only RW bind mount).
 */
export function buildContainerRunArgs(opts: {
  kind: ContainerRuntimeKind;
  binary: string;
  args: string[];
  cwd: string;
  container: ContainerSandboxConfig;
  envAllowlist?: string[];
}): string[] {
  const { kind, container } = opts;
  if (!SAFE_IMAGE_RE.test(container.image)) {
    throw new Error(`Unsafe container image reference: "${container.image}"`);
  }
  const memory = container.memory && SAFE_LIMIT_RE.test(container.memory) ? container.memory : '512m';
  const cpus = container.cpus && SAFE_LIMIT_RE.test(container.cpus) ? container.cpus : '1.0';
  const pidsLimit = Math.max(8, Math.min(4096, Math.floor(container.pidsLimit ?? 128)));
  const network = container.network ?? 'none';
  const canonCwd = canonicalizePaths(opts.cwd).pop() ?? resolve(opts.cwd);

  const envFlags: string[] = [];
  for (const key of opts.envAllowlist ?? []) {
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && process.env[key] !== undefined) {
      envFlags.push('-e', `${key}=${process.env[key]}`);
    }
  }

  if (kind === 'container') {
    // Apple Containerization microVM CLI (`container run ...`)
    const vmArgs: string[] = [
      'run', '--rm', '-i',
      '--memory', memory,
      '--cpus', cpus,
      '--network', network,
      '--volume', `${canonCwd}:/workspace`,
      '--workdir', '/workspace',
      ...envFlags,
    ];
    if (container.readOnly !== false) vmArgs.push('--read-only');
    for (const mount of container.extraMounts ?? []) {
      vmArgs.push('--volume', `${mount}:ro`);
    }
    vmArgs.push(container.image, opts.binary, ...opts.args);
    return vmArgs;
  }

  // Standard OCI CLI (`docker` / `podman`)
  const ociArgs: string[] = [
    'run', '--rm', '-i',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges:true',
    '--pids-limit', String(pidsLimit),
    '--memory', memory,
    '--cpus', cpus,
    '--network', network,
    '--tmpfs', '/tmp:rw,noexec,nosuid,size=64m',
    '-v', `${canonCwd}:/workspace:rw`,
    '-w', '/workspace',
    ...envFlags,
  ];
  if (container.readOnly !== false) {
    ociArgs.push('--read-only');
  }
  for (const mount of container.extraMounts ?? []) {
    ociArgs.push('-v', `${mount}:ro`);
  }
  ociArgs.push(container.image, opts.binary, ...opts.args);
  return ociArgs;
}

let warnedFallback = false;

export function wrapWithSandbox(params: SandboxWrapParams): SandboxWrapResult {
  if (params.level === 'none') {
    return { command: params.binary, args: params.args, active: false, backend: 'none', cleanup: () => {} };
  }

  if (params.level === 'container') {
    if (!params.container?.image) {
      throw new Error(`Container sandbox requested for "${params.binary}", but container.image is not configured`);
    }
    const rt = detectContainerRuntime(params.container.runtime);
    if (!rt) {
      throw new Error(`Container sandbox requested for "${params.binary}", but no OCI runtime (docker, podman, or Apple container) was found on PATH`);
    }
    const runArgs = buildContainerRunArgs({
      kind: rt.kind,
      binary: params.binary,
      args: params.args,
      cwd: params.cwd,
      container: params.container,
      envAllowlist: params.envAllowlist,
    });
    return {
      command: rt.binary,
      args: runArgs,
      active: true,
      backend: rt.kind,
      cleanup: () => {},
    };
  }

  const backend = detectSandboxBackend();
  if (backend === 'sandbox-exec') {
    const profile = buildMacosSeatbeltProfile({
      level: params.level,
      cwd: params.cwd,
      binary: params.binary,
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
