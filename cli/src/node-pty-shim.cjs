/**
 * node-pty loader shim — swapped in at bundle time for node-pty/lib/utils.js.
 *
 * Why this exists
 * ---------------
 * node-pty ships platform-specific .node files under prebuilds/. Its original
 * loadNativeModule() does `require('./prebuilds/<platform>-<arch>/pty.node')`,
 * which depends on a real filesystem layout. SEA binaries have no filesystem
 * — there's just the blob. So we embed pty.node as a SEA asset and, at first
 * call, write it to a tempdir and dlopen() it directly.
 *
 * esbuild rewrites `require('./utils')` inside node-pty/lib/unixTerminal.js
 * (and others) to import this file. The exports match exactly what the
 * original utils.js provided: `loadNativeModule` + `assign`.
 *
 * Exists in CJS (.cjs) because it's consumed by other CJS code that's been
 * transpiled from CommonJS-source node-pty — the loader call sites use CJS
 * require, so a CJS shim keeps things uniform.
 */

'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

function assign(target, ...sources) {
  for (const source of sources) {
    for (const key of Object.keys(source)) target[key] = source[key];
  }
  return target;
}

// node:sea is only present in Node 22+. Wrap in try/catch so we still run on
// older Node for tests.
function seaModule() {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('node:sea');
  } catch {
    return null;
  }
}

/** Cache: module name → loaded native module (only loaded once per process). */
const cache = new Map();

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function isOwnedPrivateDir(dirPath) {
  try {
    const st = fs.lstatSync(dirPath);
    if (st.isSymbolicLink() || !st.isDirectory()) return false;
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) return false;
    if (process.platform !== 'win32' && (st.mode & 0o022) !== 0) return false;
    return true;
  } catch {
    return false;
  }
}

function isOwnedPrivateFile(filePath) {
  try {
    const st = fs.lstatSync(filePath);
    if (st.isSymbolicLink() || !st.isFile()) return false;
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) return false;
    if (process.platform !== 'win32' && (st.mode & 0o022) !== 0) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Pick a per-user private 0700 directory for extracted native binaries (SEC-04).
 * Never reuses a shared world-writable path under /tmp without ownership + mode verification.
 */
function resolveCacheDir() {
  const suffix = `pty-${process.versions.node}`;
  const candidates = [];
  if (process.platform !== 'win32' && process.env.XDG_RUNTIME_DIR) {
    candidates.push(path.join(process.env.XDG_RUNTIME_DIR, 'anyagent', suffix));
  }
  const home = os.homedir();
  if (home) {
    candidates.push(path.join(home, '.cache', 'anyagent', suffix));
  }

  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      try { fs.chmodSync(dir, 0o700); } catch { /* ignore on non-POSIX */ }
      if (isOwnedPrivateDir(dir)) return dir;
    } catch {
      // Try next candidate
    }
  }

  // Last-resort unique per-process private directory (never a predictable /tmp name).
  const fallback = fs.mkdtempSync(path.join(os.tmpdir(), 'anyagent-pty-'));
  try { fs.chmodSync(fallback, 0o700); } catch { /* ignore on non-POSIX */ }
  return fallback;
}

/**
 * Write `incoming` Buffer into `cacheDir/fileName` only if missing or if its
 * SHA-256 digest / ownership / mode fail verification. Uses atomic temp-file
 * write + chmod + rename so dlopen never observes a partial or tampered file.
 */
function extractBufferToCache(cacheDir, fileName, incoming, fileMode) {
  if (!isOwnedPrivateDir(cacheDir)) {
    throw new Error(`[node-pty-shim] Refusing to use unsafe cache directory: ${cacheDir}`);
  }
  const dst = path.join(cacheDir, fileName);
  const expectedHash = sha256(incoming);

  let validExisting = false;
  if (isOwnedPrivateFile(dst)) {
    try {
      const existing = fs.readFileSync(dst);
      if (existing.length === incoming.length && sha256(existing) === expectedHash) {
        validExisting = true;
      }
    } catch {
      validExisting = false;
    }
  }

  if (!validExisting) {
    // Reject symlinks at destination before replacing.
    try {
      const st = fs.lstatSync(dst);
      if (st.isSymbolicLink()) {
        throw new Error(`[node-pty-shim] Refusing to overwrite symlink at ${dst}`);
      }
    } catch (err) {
      if (err && err.code !== 'ENOENT') throw err;
    }
    const tmpName = `.${fileName}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
    const tmpPath = path.join(cacheDir, tmpName);
    fs.writeFileSync(tmpPath, incoming, { mode: fileMode, flag: 'wx' });
    try { fs.chmodSync(tmpPath, fileMode); } catch { /* best effort on non-POSIX */ }
    fs.renameSync(tmpPath, dst);
  }

  // Always enforce mode even on cache hit.
  try { fs.chmodSync(dst, fileMode); } catch { /* best effort */ }
  return dst;
}

// Extract a SEA asset to a cached per-user path with SHA-256 verification.
function extractAsset(cacheDir, key, fileName, fileMode) {
  const sea = seaModule();
  let assetBuf;
  try {
    assetBuf = sea.getAsset(key);
  } catch (err) {
    throw new Error(`[node-pty-shim] SEA asset '${key}' not embedded. Rebuild the binary. ` + (err && err.message));
  }
  return extractBufferToCache(cacheDir, fileName, Buffer.from(assetBuf), fileMode);
}

function loadFromSea(name) {
  const sea = seaModule();
  if (!sea || typeof sea.isSea !== 'function' || !sea.isSea()) return null;

  // node-pty needs both:
  //   - pty.node          (the native addon, loaded via dlopen)
  //   - spawn-helper      (an executable the addon launches to prepare the TTY)
  // Both live in the same private per-user directory at runtime.
  const cacheDir = resolveCacheDir();

  const nodePath = extractAsset(cacheDir, `${name}.node`, `${name}.node`, 0o600);

  // spawn-helper is only built and used by node-pty on macOS (see binding.gyp OS=="mac").
  if (name === 'pty' && process.platform === 'darwin') {
    try {
      // 0o700 — the binary needs the executable bit so posix_spawnp can run it.
      extractAsset(cacheDir, 'spawn-helper', 'spawn-helper', 0o700);
    } catch (err) {
      // If this fails, posix_spawnp later will throw "posix_spawnp failed"
      // with no context. Surface here so operators see the root cause.
      throw new Error('[node-pty-shim] Failed to extract spawn-helper: ' + (err && err.message));
    }
  }

  // dlopen the .node addon
  const mod = { exports: {} };
  process.dlopen(mod, nodePath);
  // `dir` ends with a separator because node-pty's code does
  // `native.dir + '/spawn-helper'` — trailing slash avoids a double slash,
  // but either works because path.resolve normalizes.
  return { dir: cacheDir + path.sep, module: mod.exports };
}

function loadFromDisk(name) {
  // Reproduces node-pty's original search order for when the shim runs outside
  // SEA context (e.g., `node dist/main.cjs` or `node packaging/sea/build/main.cjs` during local dev).
  const dirs = ['build/Release', 'build/Debug', `prebuilds/${process.platform}-${process.arch}`];
  const relatives = [
    '..',
    '.',
    path.resolve(__dirname, '../../../worker/node_modules/node-pty'),
    path.resolve(__dirname, '../../worker/node_modules/node-pty'),
    path.resolve(__dirname, '../worker/node_modules/node-pty'),
  ];
  let lastError;
  for (const d of dirs) {
    for (const r of relatives) {
      const dir = path.isAbsolute(r) ? path.join(r, d) + path.sep : r + '/' + d + '/';
      try {
        return { dir, module: require(path.join(dir, name + '.node')) };
      } catch (e) {
        lastError = e;
      }
    }
  }
  throw new Error(
    `[node-pty-shim] Failed to load native module ${name}.node outside SEA. ` +
    `Checked: ${dirs.join(', ')}. Last error: ${lastError && lastError.message}`,
  );
}

function loadNativeModule(name) {
  const cached = cache.get(name);
  if (cached) return cached;
  const viaSea = loadFromSea(name);
  const result = viaSea ?? loadFromDisk(name);
  cache.set(name, result);
  return result;
}

module.exports = {
  loadNativeModule,
  assign,
  _testHooks: {
    resolveCacheDir,
    extractBufferToCache,
    isOwnedPrivateDir,
    isOwnedPrivateFile,
  },
};
