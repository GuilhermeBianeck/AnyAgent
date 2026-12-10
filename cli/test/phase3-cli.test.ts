/**
 * Phase 3 CLI tests: SEA-aware `anyagent service` generator + `anyagent recipes` CLI.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import {
  buildServiceSpec,
  renderLaunchdPlist,
  renderSystemdUnit,
  runService,
} from '../src/commands/service.js';
import { runRecipes } from '../src/commands/recipes.js';

const RECIPES_DIR = resolve(process.cwd(), '..', 'recipes');

test('P3.1 SEA-aware `anyagent service`: generates clean macOS launchd plist and Linux systemd --user unit', async () => {
  // 1. SEA binary mode on macOS
  const seaMac = buildServiceSpec({
    role: 'hub',
    platform: 'darwin',
    workDir: '/srv/anyagent-hub',
    execPath: '/usr/local/bin/anyagent',
    isSea: true,
    homeDir: '/Users/alice',
  });
  assert.deepEqual(seaMac.programArgs, ['/usr/local/bin/anyagent', 'hub']);
  assert.equal(seaMac.env.ANYAGENT_HEADLESS, '1');
  assert.equal(seaMac.unitPath, '/Users/alice/Library/LaunchAgents/com.anyagent.hub.plist');
  const plist = renderLaunchdPlist(seaMac);
  assert.match(plist, /<string>\/usr\/local\/bin\/anyagent<\/string>/);
  assert.match(plist, /<string>hub<\/string>/);
  assert.match(plist, /<key>ANYAGENT_HEADLESS<\/key>/);

  // 2. SEA binary mode on Linux for worker with anyagent.yaml
  const seaLinux = buildServiceSpec({
    role: 'worker',
    platform: 'linux',
    workDir: '/home/bob/worker',
    configPath: '/home/bob/worker/anyagent.yaml',
    execPath: '/home/bob/.local/bin/anyagent',
    isSea: true,
    homeDir: '/home/bob',
  });
  assert.deepEqual(seaLinux.programArgs, [
    '/home/bob/.local/bin/anyagent', 'worker', '--config', '/home/bob/worker/anyagent.yaml',
  ]);
  assert.equal(seaLinux.unitPath, '/home/bob/.config/systemd/user/anyagent-worker.service');
  const unit = renderSystemdUnit(seaLinux);
  assert.match(unit, /ExecStart=\/home\/bob\/\.local\/bin\/anyagent worker --config \/home\/bob\/worker\/anyagent\.yaml/);
  assert.match(unit, /WantedBy=default\.target/);
  assert.ok(!unit.includes('ProtectHome=true'), 'systemd user unit must never break /home checkouts');

  // 3. Dry-run CLI execution returns 0
  const code = await runService(['install', 'hub', '--dry-run', '--platform', 'linux', '--dir', '/tmp/aa-dry']);
  assert.equal(code, 0);
});

test('P3.2 `anyagent recipes` CLI verifies manifest and applies recipes to disk', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'anyagent-cli-recipes-'));
  try {
    const verifyCode = await runRecipes(['verify', '--dir', RECIPES_DIR]);
    assert.equal(verifyCode, 0);

    const outYaml = join(tmp, 'anyagent.yaml');
    const applyCode = await runRecipes(['apply', 'ollama,codex', '--dir', RECIPES_DIR, '--out', outYaml]);
    assert.equal(applyCode, 0);
    assert.ok(existsSync(outYaml));
    const text = readFileSync(outYaml, 'utf-8');
    assert.match(text, /name: ollama/);
    assert.match(text, /name: codex/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
