/**
 * Signed/Integrity-Pinned Recipes Registry Loader & Merger (Phase 3 — P3.2).
 *
 * Verifies SHA-256 hashes against `recipes/manifest.json` fail-closed before
 * applying any recipe into a worker's `anyagent.yaml` (used by both
 * `anyagent worker join <uri> --recipe ollama,codex` and `anyagent recipes`).
 */

import { createHash } from 'crypto';
import { existsSync, readFileSync, writeFileSync, chmodSync, mkdirSync } from 'fs';
import { dirname, join, resolve } from 'path';
import YAML from 'yaml';
import { parseWorkerYaml } from './config.js';

export interface RecipeManifestEntry {
  file: string;
  sha256: string;
  driver: string;
  description: string;
  capabilities: string[];
}

export interface RecipeManifest {
  version: number;
  hashAlgorithm: string;
  recipes: Record<string, RecipeManifestEntry>;
}

export interface LoadedRecipe {
  name: string;
  entry: RecipeManifestEntry;
  rawYaml: string;
  agents: Array<Record<string, unknown>>;
}

export interface EmbeddedRecipesPayload {
  manifestRaw: string;
  files: Record<string, string>;
}

function getEmbeddedRecipes(): EmbeddedRecipesPayload | null {
  const payload = (globalThis as { __ANYAGENT_EMBEDDED_RECIPES__?: EmbeddedRecipesPayload }).__ANYAGENT_EMBEDDED_RECIPES__;
  if (
    payload &&
    typeof payload === 'object' &&
    typeof payload.manifestRaw === 'string' &&
    payload.files &&
    typeof payload.files === 'object'
  ) {
    return payload;
  }
  return null;
}

function tryFindRecipesDir(explicitDir?: string): string | null {
  if (explicitDir) {
    const resolved = resolve(explicitDir);
    if (existsSync(join(resolved, 'manifest.json'))) return resolved;
    throw new Error(`Could not locate recipes/manifest.json in "${resolved}".`);
  }
  if (process.env.ANYAGENT_RECIPES_DIR?.trim()) {
    const envDir = resolve(process.env.ANYAGENT_RECIPES_DIR.trim());
    if (existsSync(join(envDir, 'manifest.json'))) return envDir;
    throw new Error(`Could not locate recipes/manifest.json in ANYAGENT_RECIPES_DIR="${envDir}".`);
  }

  const candidates = [
    join(process.cwd(), 'recipes'),
    resolve(process.cwd(), '..', 'recipes'),
    resolve(process.cwd(), '..', '..', 'recipes'),
  ];

  for (const dir of candidates) {
    if (existsSync(join(dir, 'manifest.json'))) return resolve(dir);
  }
  return null;
}

export function findRecipesDir(explicitDir?: string): string {
  const found = tryFindRecipesDir(explicitDir);
  if (found) return found;
  throw new Error(
    'Could not locate recipes/manifest.json. Run from the AnyAgent repository root or set ANYAGENT_RECIPES_DIR.',
  );
}

export function loadRecipeManifest(recipesDir?: string): { dir: string; manifest: RecipeManifest } {
  const diskDir = tryFindRecipesDir(recipesDir);
  let dirLabel: string;
  let raw: string;
  if (diskDir) {
    dirLabel = diskDir;
    raw = readFileSync(join(diskDir, 'manifest.json'), 'utf-8');
  } else {
    const embedded = getEmbeddedRecipes();
    if (!embedded) {
      throw new Error(
        'Could not locate recipes/manifest.json. Run from the AnyAgent repository root or set ANYAGENT_RECIPES_DIR.',
      );
    }
    dirLabel = '<embedded>';
    raw = embedded.manifestRaw;
  }
  const parsed = JSON.parse(raw) as Partial<RecipeManifest>;
  if (parsed.version !== 1 || !parsed.recipes || typeof parsed.recipes !== 'object') {
    throw new Error(`Invalid recipes manifest at ${dirLabel === '<embedded>' ? dirLabel : join(dirLabel, 'manifest.json')}`);
  }
  return { dir: dirLabel, manifest: parsed as RecipeManifest };
}

export function listRecipes(recipesDir?: string): Array<{ name: string } & RecipeManifestEntry> {
  const { manifest } = loadRecipeManifest(recipesDir);
  return Object.entries(manifest.recipes)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, entry]) => ({ name, ...entry }));
}

export function loadVerifiedRecipe(name: string, recipesDir?: string): LoadedRecipe {
  const cleanName = name.trim();
  const { dir, manifest } = loadRecipeManifest(recipesDir);
  const entry = manifest.recipes[cleanName];
  if (!entry) {
    const avail = Object.keys(manifest.recipes).sort().join(', ');
    throw new Error(`Unknown recipe "${cleanName}". Available recipes: ${avail}`);
  }
  if (!entry.file || entry.file.includes('/') || entry.file.includes('\\') || entry.file.includes('..')) {
    throw new Error(`Unsafe recipe filename in manifest for "${cleanName}": ${entry.file}`);
  }
  let rawBuf: Buffer;
  if (dir === '<embedded>') {
    const embedded = getEmbeddedRecipes();
    const rawText = embedded?.files[entry.file];
    if (typeof rawText !== 'string') {
      throw new Error(`Embedded recipe file missing for "${cleanName}": ${entry.file}`);
    }
    rawBuf = Buffer.from(rawText, 'utf-8');
  } else {
    const filePath = join(dir, entry.file);
    if (!existsSync(filePath)) {
      throw new Error(`Recipe file missing for "${cleanName}": ${filePath}`);
    }
    rawBuf = readFileSync(filePath);
  }
  const actualSha = createHash('sha256').update(rawBuf).digest('hex');
  if (actualSha.toLowerCase() !== entry.sha256.toLowerCase()) {
    throw new Error(
      `SHA-256 integrity mismatch for recipe "${cleanName}" (expected ${entry.sha256}, got ${actualSha}). Refusing to apply tampered recipe.`,
    );
  }

  const rawYaml = rawBuf.toString('utf-8');
  const parsed = YAML.parse(rawYaml) as Record<string, unknown>;
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.agents) || parsed.agents.length === 0) {
    throw new Error(`Invalid recipe "${cleanName}": expected non-empty "agents" array`);
  }

  // Validate recipe agents strictly through parseWorkerYaml (fail-closed)
  parseWorkerYaml(YAML.stringify({ worker: { maxConcurrency: 4 }, agents: parsed.agents }));

  return {
    name: cleanName,
    entry,
    rawYaml,
    agents: parsed.agents as Array<Record<string, unknown>>,
  };
}

export function verifyAllRecipes(recipesDir?: string): { ok: boolean; checked: string[]; errors: string[] } {
  const { manifest } = loadRecipeManifest(recipesDir);
  const checked: string[] = [];
  const errors: string[] = [];
  for (const name of Object.keys(manifest.recipes).sort()) {
    try {
      loadVerifiedRecipe(name, recipesDir);
      checked.push(name);
    } catch (err) {
      errors.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { ok: errors.length === 0, checked, errors };
}

export function applyRecipesToYaml(
  recipeNames: string[],
  outPath: string,
  opts?: { recipesDir?: string; hubUrl?: string; hubFingerprint?: string; workerName?: string },
): { path: string; appliedRecipes: string[]; totalAgents: number } {
  const cleaned = recipeNames.map(s => s.trim()).filter(Boolean);
  if (cleaned.length === 0) {
    throw new Error('At least one recipe name is required');
  }

  const loaded = cleaned.map(n => loadVerifiedRecipe(n, opts?.recipesDir));

  let doc: Record<string, unknown> = {};
  if (existsSync(outPath)) {
    const existing = YAML.parse(readFileSync(outPath, 'utf-8'));
    if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
      doc = existing as Record<string, unknown>;
    }
  }

  const hubObj = (doc.hub && typeof doc.hub === 'object' ? { ...(doc.hub as Record<string, unknown>) } : {}) as Record<string, unknown>;
  if (opts?.hubUrl) hubObj.url = opts.hubUrl;
  if (opts?.hubFingerprint) hubObj.fingerprint = opts.hubFingerprint;
  if (Object.keys(hubObj).length > 0) doc.hub = hubObj;

  const workerObj = (doc.worker && typeof doc.worker === 'object' ? { ...(doc.worker as Record<string, unknown>) } : {}) as Record<string, unknown>;
  if (opts?.workerName && !workerObj.name) workerObj.name = opts.workerName;
  if (workerObj.maxConcurrency === undefined) workerObj.maxConcurrency = 4;
  doc.worker = workerObj;

  const existingAgents = Array.isArray(doc.agents) ? (doc.agents as Array<Record<string, unknown>>) : [];
  const byName = new Map<string, Record<string, unknown>>();
  for (const a of existingAgents) {
    if (typeof a?.name === 'string') byName.set(a.name, a);
  }
  for (const r of loaded) {
    for (const a of r.agents) {
      if (typeof a.name === 'string') byName.set(a.name, a);
    }
  }
  doc.agents = [...byName.values()];

  const yamlText = `# Generated by AnyAgent recipes (${cleaned.join(', ')})\n` + YAML.stringify(doc);
  // Fail-closed validation before writing
  parseWorkerYaml(yamlText);

  mkdirSync(dirname(resolve(outPath)), { recursive: true });
  writeFileSync(outPath, yamlText, { mode: 0o600 });
  try { chmodSync(outPath, 0o600); } catch { /* non-POSIX */ }

  return {
    path: resolve(outPath),
    appliedRecipes: cleaned,
    totalAgents: (doc.agents as unknown[]).length,
  };
}
