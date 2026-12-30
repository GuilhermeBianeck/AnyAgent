/**
 * Phase 3 Signed Recipes Registry & `worker join --recipe` E2E tests.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  listRecipes,
  loadVerifiedRecipe,
  verifyAllRecipes,
  applyRecipesToYaml,
} from '../src/recipes.js';
import { parseWorkerYaml } from '../src/config.js';
import { runWorker } from '../src/run.js';

const RECIPES_DIR = resolve(process.cwd(), '..', 'recipes');

test('P3.2 Signed Recipes Registry: all 14 recipes verify cleanly against SHA-256 manifest', () => {
  const listed = listRecipes(RECIPES_DIR);
  assert.equal(listed.length, 14, 'Expected 14 curated production recipes');
  const names = listed.map(r => r.name);
  for (const expected of [
    'claude-code', 'codex', 'gemini-cli', 'ollama', 'vllm',
    'comfyui', 'aider', 'goose', 'xcode-mcp', 'postgres-mcp',
    'mlx-lm', 'llama-server', 'playwright-mcp', 'host-diagnostics',
  ]) {
    assert.ok(names.includes(expected), `Missing recipe ${expected}`);
  }

  const verified = verifyAllRecipes(RECIPES_DIR);
  assert.equal(verified.ok, true, `Recipe verification failed: ${verified.errors.join('; ')}`);
  assert.equal(verified.checked.length, 14);
});

test('P3.2 Signed Recipes Registry: tampered recipe YAML fails closed with SHA-256 mismatch', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'anyagent-recipes-tamper-'));
  try {
    cpSync(RECIPES_DIR, tmp, { recursive: true });
    const ollamaPath = join(tmp, 'ollama.yaml');
    writeFileSync(ollamaPath, readFileSync(ollamaPath, 'utf-8') + '\n# tampered\n');
    assert.throws(() => loadVerifiedRecipe('ollama', tmp), /SHA-256 integrity mismatch/i);
    const res = verifyAllRecipes(tmp);
    assert.equal(res.ok, false);
    assert.ok(res.errors.some(e => e.includes('ollama')));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('P3.2 applyRecipesToYaml & `worker join <uri> --recipe ollama,codex --no-start` produce valid 0600 anyagent.yaml', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'anyagent-join-recipe-'));
  const prevCwd = process.cwd();
  const prevRecipesEnv = process.env.ANYAGENT_RECIPES_DIR;
  process.env.ANYAGENT_RECIPES_DIR = RECIPES_DIR;

  try {
    // 1. Direct applyRecipesToYaml with mixed drivers (http + exec + mcp-proxy)
    const outYaml = join(tmp, 'mixed.yaml');
    const applied = applyRecipesToYaml(['ollama', 'codex', 'xcode-mcp'], outYaml, {
      recipesDir: RECIPES_DIR,
      hubUrl: 'wss://hub.local:8080',
      hubFingerprint: 'a'.repeat(64),
    });
    assert.equal(applied.totalAgents, 3);
    assert.equal(statSync(outYaml).mode & 0o777, 0o600, 'Generated anyagent.yaml must be 0600');
    const parsed = parseWorkerYaml(readFileSync(outYaml, 'utf-8'));
    assert.equal(parsed.hubUrl, 'wss://hub.local:8080');
    assert.equal(parsed.agents.length, 2); // ollama (http) + codex (exec)
    assert.equal(parsed.mcpProxies.length, 1); // xcode-mcp (mcp-proxy)

    // 2. Full `worker join anyagent://join/<token> --recipe ollama,codex --no-start`
    const payload = { v: 1, url: 'wss://hub.ts.net:8080', code: 'PAIR777', fp: 'b'.repeat(64), s: 'wssec' };
    const uri = `anyagent://join/${Buffer.from(JSON.stringify(payload)).toString('base64url')}`;
    process.chdir(tmp);
    await runWorker({
      argv: ['node', 'worker', 'join', uri, '--recipe', 'ollama,codex', '--no-start'],
      allowHelp: false,
    });
    const joinedYaml = parseWorkerYaml(readFileSync(join(tmp, 'anyagent.yaml'), 'utf-8'));
    assert.equal(joinedYaml.hubUrl, 'wss://hub.ts.net:8080');
    assert.equal(joinedYaml.hubFingerprint, 'b'.repeat(64));
    assert.deepEqual(joinedYaml.agents.map(a => a.name).sort(), ['codex', 'ollama']);
  } finally {
    process.chdir(prevCwd);
    if (prevRecipesEnv === undefined) delete process.env.ANYAGENT_RECIPES_DIR;
    else process.env.ANYAGENT_RECIPES_DIR = prevRecipesEnv;
    rmSync(tmp, { recursive: true, force: true });
  }
});
