/**
 * Build + runtime metadata — shown in /health and CLI `status`.
 *
 * `version` is read from package.json at require time. `started_at` is captured once
 * on first import so it survives throughout the hub's lifetime.
 */

import { readFileSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { hubRoot } from './paths.js';

interface BuildInfo {
  version: string;
  node: string;
  started_at: number;
}

// Injected by the SEA bundler (cli/bundle.mjs) via `define`. When running
// from hub/dist under `npm start`, this is undefined and we fall back to
// reading hub/package.json at runtime.
declare const __ANYAGENT_VERSION__: string | undefined;

let cached: BuildInfo | null = null;

function readVersionFrom(pkgPath: string): string | undefined {
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as { version?: string };
    return typeof pkg.version === 'string' && pkg.version.length > 0 ? pkg.version : undefined;
  } catch {
    return undefined;
  }
}

export function getBuildInfo(): BuildInfo {
  if (cached) return cached;
  let version = '0.0.0';
  if (typeof __ANYAGENT_VERSION__ === 'string' && __ANYAGENT_VERSION__.length > 0) {
    version = __ANYAGENT_VERSION__;
  } else {
    // Prefer package.json next to this compiled module so ANYAGENT_HUB_DIR
    // overrides (data dir) never mask the hub package version (RT-11).
    let fromModule: string | undefined;
    try {
      const here = dirname(fileURLToPath(import.meta.url));
      fromModule = readVersionFrom(resolve(here, '..', 'package.json'));
    } catch {
      // CJS bundle fallback
    }
    version = fromModule ?? readVersionFrom(join(hubRoot(), 'package.json')) ?? '0.0.0';
  }
  cached = {
    version,
    node: process.version,
    started_at: Date.now(),
  };
  return cached;
}

export function uptimeSeconds(): number {
  return Math.floor((Date.now() - getBuildInfo().started_at) / 1000);
}

export function formatUptime(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  if (m < 60) return `${m}m ${seconds % 60}s`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h`;
}
