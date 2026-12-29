/**
 * Quickstart multi-model auto-discovery tests.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { discoverLocalAgents, renderQuickstartYaml } from '../src/commands/quickstart.js';

test('quickstart discovers ALL installed CLIs, local Ollama HTTP models, and optional ChatGPT API without leaking keys', async () => {
  const discovered = await discoverLocalAgents({
    installedBinariesOverride: ['claude', 'codex', 'gemini'],
    ollamaModelsOverride: ['llama3.2:latest', 'qwen2.5-coder:7b'],
    env: { OPENAI_API_KEY: 'sk-test-never-written-to-yaml' },
  });

  const names = discovered.map(a => a.name);
  assert.deepEqual(names, ['claude', 'codex', 'gemini', 'ollama_llama3_2_latest', 'ollama_qwen2_5_coder_7b', 'chatgpt']);

  const yaml = renderQuickstartYaml(discovered);
  assert.match(yaml, /maxConcurrency: 4/);
  assert.match(yaml, /format: ollama/);
  assert.match(yaml, /Authorization: "OPENAI_API_KEY"/);
  assert.ok(!yaml.includes('OPENAI_BEARER_HEADER'), 'must not rely on ephemeral child-only OPENAI_BEARER_HEADER');
  assert.ok(!yaml.includes('sk-test-never-written-to-yaml'), 'API key must never be written into anyagent.yaml');
});
