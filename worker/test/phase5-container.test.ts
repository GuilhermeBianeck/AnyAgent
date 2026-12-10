/**
 * Phase 5 (P5.1) OCI / microVM `container` sandbox driver tests.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parseWorkerYaml } from '../src/config.js';
import { buildContainerRunArgs, wrapWithSandbox } from '../src/sandbox.js';
import { spawnExecDriver } from '../src/drivers/exec.js';

test('P5.1 YAML config validates sandbox:container and fails closed on missing/unsafe image', () => {
  const valid = parseWorkerYaml(`
worker:
  name: edge-box
  maxConcurrency: 2
agents:
  - name: py-box
    driver: exec
    binary: python3
    args: ["-c", "print('ok')"]
    sandbox: container
    container:
      image: python:3.12-slim
      network: none
      memory: 256m
      cpus: "0.5"
      pidsLimit: 64
`);
  assert.equal(valid.agents.length, 1);
  assert.equal(valid.agents[0].sandbox, 'container');
  assert.equal(valid.agents[0].container?.image, 'python:3.12-slim');
  assert.equal(valid.agents[0].container?.memory, '256m');
  assert.equal(valid.agents[0].container?.pidsLimit, 64);

  // Missing container.image fails closed
  assert.throws(() => parseWorkerYaml(`
agents:
  - name: bad
    binary: sh
    sandbox: container
`), /container\.image/i);

  // Flag injection in image name rejected fail-closed
  assert.throws(() => parseWorkerYaml(`
agents:
  - name: bad2
    binary: sh
    sandbox: container
    container:
      image: "--privileged"
`), /invalid container\.image/i);
});

test('P5.1 buildContainerRunArgs emits least-privilege flags for Docker/Podman and Apple microVM container', () => {
  const dir = mkdtempSync(join(tmpdir(), 'anyagent-oci-test-'));
  try {
    const dockerArgs = buildContainerRunArgs({
      kind: 'docker',
      binary: 'node',
      args: ['script.js'],
      cwd: dir,
      container: { image: 'node:22-alpine', network: 'none', memory: '512m', cpus: '1.0', pidsLimit: 128, readOnly: true },
    });
    assert.ok(dockerArgs.includes('--cap-drop=ALL'));
    assert.ok(dockerArgs.includes('--security-opt=no-new-privileges:true'));
    assert.ok(dockerArgs.includes('--read-only'));
    assert.ok(dockerArgs.includes('--network'));
    assert.equal(dockerArgs[dockerArgs.indexOf('--network') + 1], 'none');
    assert.equal(dockerArgs[dockerArgs.indexOf('--pids-limit') + 1], '128');
    assert.ok(dockerArgs.slice(-3).join(' ') === 'node:22-alpine node script.js');

    const appleArgs = buildContainerRunArgs({
      kind: 'container',
      binary: 'python3',
      args: ['run.py'],
      cwd: dir,
      container: { image: 'python:3.12-slim', network: 'none', memory: '512m', cpus: '1.0', readOnly: true },
    });
    assert.ok(appleArgs.includes('--volume'));
    assert.ok(appleArgs.includes('--workdir'));
    assert.ok(appleArgs.includes('--read-only'));
    assert.equal(appleArgs.slice(-3).join(' '), 'python:3.12-slim python3 run.py');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('P5.1 spawnExecDriver executes through OCI runtime and fails closed when runtime is unavailable', async () => {
  if (process.platform === 'win32') return;
  const dir = mkdtempSync(join(tmpdir(), 'anyagent-oci-run-'));
  const fakeRuntime = join(dir, 'fake-docker.sh');
  writeFileSync(
    fakeRuntime,
    '#!/bin/sh\necho "OCI_ARGS:$*"\ncat\n',
    { mode: 0o755 },
  );
  chmodSync(fakeRuntime, 0o755);

  const prevRt = process.env.ANYAGENT_CONTAINER_RUNTIME;
  try {
    // 1. Missing runtime fails closed (never falls back to host execution!)
    process.env.ANYAGENT_CONTAINER_RUNTIME = join(dir, 'nonexistent-docker');
    assert.throws(() => wrapWithSandbox({
      binary: 'echo',
      args: ['hi'],
      level: 'container',
      cwd: dir,
      container: { image: 'alpine:3.20' },
    }), /no OCI runtime/i);

    // 2. Valid runtime runs through hardened container argv and passes context over stdin
    process.env.ANYAGENT_CONTAINER_RUNTIME = fakeRuntime;
    const chunks: string[] = [];
    let resultText = '';
    const exitCode = await new Promise<number>((resolve) => {
      spawnExecDriver(
        {
          agent: {
            name: 'boxed',
            driver: 'exec',
            binary: 'python3',
            args: ['-c', 'print(1)'],
            description: 'OCI boxed agent',
            capabilities: ['python'],
            concurrency: 1,
            sandbox: 'container',
            cwd: dir,
            allowedCwds: [dir],
            container: { image: 'python:3.12-slim', network: 'none', memory: '256m', cpus: '0.5', pidsLimit: 64, readOnly: true },
          },
          taskId: 'task_oci_1',
          context: 'hello container',
        },
        {
          onSpawned() {},
          onChunk(_stream, text) { chunks.push(text); },
          onStatus() {},
          onProgress() {},
          onResult(text) { resultText = text; },
          onError() {},
          onExit(code) { resolve(code); },
        },
      );
    });
    assert.equal(exitCode, 0);
    const full = chunks.join('') + resultText;
    assert.match(full, /--cap-drop=ALL/);
    assert.match(full, /python:3\.12-slim python3 -c print\(1\)/);
    assert.match(full, /hello container/);
  } finally {
    if (prevRt === undefined) delete process.env.ANYAGENT_CONTAINER_RUNTIME;
    else process.env.ANYAGENT_CONTAINER_RUNTIME = prevRt;
    rmSync(dir, { recursive: true, force: true });
  }
});
