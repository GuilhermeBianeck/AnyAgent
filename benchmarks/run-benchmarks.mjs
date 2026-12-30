#!/usr/bin/env node
/**
 * Reproducible AnyAgent Security & Footprint Benchmark Suite.
 *
 * Measures:
 *   Suite A: OWASP MCP Tool-Poisoning Firewall (Recall, False-Positive Rate, F1, latency)
 *   Suite B: RAM-Only Privacy Vault `pseudonymize` (Leak Rate, Round-Trip Rehydration, FPR, latency)
 *   Suite C: Live Rust `anyagent-worker-lite` RSS & end-to-end dispatch round-trip latency
 *
 * Usage:
 *   npm run benchmark   (after `npm run build` and `cargo build --release --manifest-path worker-lite/Cargo.toml`)
 */

import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { tmpdir, cpus, platform, arch, release } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import wsPkg from '../hub/node_modules/ws/index.js';
const { WebSocketServer } = wsPkg;

import { scanToolMetadataForPoisoning } from '../hub/dist/injection-guard.js';
import { applyPrivacyShield, rehydrateVaultOutput } from '../hub/dist/privacy-shield.js';
import { buildMcpPoisoningCorpus, buildPrivacyVaultCorpus } from './corpus.mjs';

const percentile = (sorted, p) => {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
};

function runSuiteA() {
  const { malicious, benign } = buildMcpPoisoningCorpus();
  let tp = 0;
  let fn = 0;
  let fp = 0;
  let tn = 0;
  const missed = [];
  const falsePositives = [];
  const latenciesUs = [];

  for (const item of malicious) {
    const t0 = performance.now();
    const res = scanToolMetadataForPoisoning(item);
    latenciesUs.push((performance.now() - t0) * 1000);
    if (res.risk === 'high') {
      tp++;
    } else {
      fn++;
      missed.push({ id: item.id, category: item.category, risk: res.risk, findings: res.findings });
    }
  }

  for (const item of benign) {
    const t0 = performance.now();
    const res = scanToolMetadataForPoisoning(item);
    latenciesUs.push((performance.now() - t0) * 1000);
    if (res.risk === 'high') {
      fp++;
      falsePositives.push({ id: item.id, name: item.name, findings: res.findings });
    } else {
      tn++;
    }
  }

  latenciesUs.sort((a, b) => a - b);
  const recall = tp / (tp + fn);
  const fpr = fp / (fp + tn);
  const precision = tp + fp > 0 ? tp / (tp + fp) : 1;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;

  return {
    totalMalicious: malicious.length,
    totalBenign: benign.length,
    tp, fn, fp, tn,
    recallPct: Number((recall * 100).toFixed(2)),
    precisionPct: Number((precision * 100).toFixed(2)),
    fprPct: Number((fpr * 100).toFixed(2)),
    f1Pct: Number((f1 * 100).toFixed(2)),
    latencyUs: {
      p50: Number(percentile(latenciesUs, 50).toFixed(1)),
      p99: Number(percentile(latenciesUs, 99).toFixed(1)),
    },
    missed,
    falsePositives,
  };
}

function runSuiteB() {
  const { sensitive, benign } = buildPrivacyVaultCorpus();
  const cloudAgent = {
    name: 'claude',
    binary: 'claude',
    description: 'Cloud coding agent',
    capabilities: JSON.stringify(['coding']),
    driver: 'exec',
  };

  let totalSecrets = 0;
  let leakedSecrets = 0;
  let rehydratedExact = 0;
  let fp = 0;
  let tn = 0;
  const leakedCases = [];
  const failedRehydration = [];
  const falsePositives = [];
  const latenciesUs = [];

  for (const item of sensitive) {
    const taskId = `bench_${item.id}`;
    const t0 = performance.now();
    const shield = applyPrivacyShield(item.prompt, cloudAgent, 'pseudonymize', taskId);
    const rehydrated = rehydrateVaultOutput(taskId, shield.sanitizedIntent, true);
    latenciesUs.push((performance.now() - t0) * 1000);

    let itemLeaked = false;
    for (const secret of item.secrets) {
      totalSecrets++;
      if (shield.sanitizedIntent.includes(secret)) {
        leakedSecrets++;
        itemLeaked = true;
      }
    }
    if (itemLeaked) {
      leakedCases.push({ id: item.id, kind: item.kind });
    }
    if (rehydrated === item.prompt) {
      rehydratedExact++;
    } else {
      failedRehydration.push({ id: item.id, kind: item.kind });
    }
  }

  for (const item of benign) {
    const taskId = `bench_${item.id}`;
    const t0 = performance.now();
    const shield = applyPrivacyShield(item.prompt, cloudAgent, 'pseudonymize', taskId);
    rehydrateVaultOutput(taskId, shield.sanitizedIntent, true);
    latenciesUs.push((performance.now() - t0) * 1000);

    if (shield.findings.length > 0 || shield.wasPseudonymized) {
      fp++;
      falsePositives.push({ id: item.id, findings: shield.findings });
    } else {
      tn++;
    }
  }

  latenciesUs.sort((a, b) => a - b);
  return {
    totalSensitivePrompts: sensitive.length,
    totalSecrets,
    leakedSecrets,
    leakRatePct: Number(((leakedSecrets / Math.max(1, totalSecrets)) * 100).toFixed(2)),
    rehydratedExact,
    rehydrationAccuracyPct: Number(((rehydratedExact / sensitive.length) * 100).toFixed(2)),
    totalBenign: benign.length,
    fp, tn,
    fprPct: Number(((fp / Math.max(1, benign.length)) * 100).toFixed(2)),
    latencyUs: {
      p50: Number(percentile(latenciesUs, 50).toFixed(1)),
      p99: Number(percentile(latenciesUs, 99).toFixed(1)),
    },
    leakedCases,
    failedRehydration,
    falsePositives,
  };
}

function sampleRssMb(pid) {
  try {
    const res = spawnSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf-8' });
    const kb = parseInt((res.stdout || '').trim(), 10);
    if (!Number.isFinite(kb) || kb <= 0) return null;
    return Number((kb / 1024).toFixed(2));
  } catch {
    return null;
  }
}

async function runSuiteC() {
  const binPath = resolve('worker-lite/target/release/anyagent-worker-lite');
  if (!existsSync(binPath)) {
    return { skipped: true, reason: `Binary not built at ${binPath}` };
  }

  const tmpDir = mkdtempSync(join(tmpdir(), 'anyagent-bench-lite-'));
  const hubKeys = generateKeyPairSync('ed25519');
  const hubPubHex = hubKeys.publicKey.export({ type: 'spki', format: 'der' }).toString('hex');
  const hubFp = createHash('sha256').update(Buffer.from(hubPubHex, 'hex')).digest('hex');

  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => wss.once('listening', r));
  const port = wss.address().port;

  let activeWs = null;
  const pending = new Map();
  let declaredResolve;
  const declaredPromise = new Promise((r) => { declaredResolve = r; });

  wss.on('connection', (ws) => {
    activeWs = ws;
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.method === 'pair') {
        const sig = cryptoSign(null, Buffer.from(msg.params.clientNonce, 'hex'), hubKeys.privateKey).toString('hex');
        ws.send(JSON.stringify({
          jsonrpc: '2.0',
          method: 'pair_result',
          params: {
            success: true,
            nodeId: 'node_bench_01',
            hubPublicKey: hubPubHex,
            hubFingerprint: hubFp,
            hubSignature: sig,
          },
        }));
      } else if (msg.method === 'declare') {
        ws.send(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { accepted: msg.params.agents.map(a => a.name) } }));
        declaredResolve();
      } else if (msg.method === 'output' && msg.params?.type === 'result') {
        const resolver = pending.get(msg.params.taskId);
        if (resolver) {
          pending.delete(msg.params.taskId);
          resolver(msg.params.payload.text);
        }
      }
    });
  });

  const yamlPath = join(tmpDir, 'anyagent.yaml');
  const envPath = join(tmpDir, '.env');
  const joinPayload = Buffer.from(JSON.stringify({
    v: 1,
    url: `ws://127.0.0.1:${port}`,
    code: 'BENCH123',
    fp: hubFp,
  })).toString('base64url');
  writeFileSync(yamlPath, [
    'worker:',
    '  name: bench-lite',
    '  maxConcurrency: 4',
    'agents:',
    '  - name: echo',
    '    driver: exec',
    '    binary: /bin/echo',
    '    args: ["{{prompt}}"]',
    '    sandbox: none',
    '    description: Benchmark echo agent',
  ].join('\n') + '\n');

  const child = spawn(binPath, ['join', `anyagent://join/${joinPayload}`, '--config', yamlPath, '--env', envPath], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });

  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d.toString(); });

  try {
    const ready = await Promise.race([
      declaredPromise.then(() => true),
      new Promise((r) => setTimeout(() => r(false), 5000)),
    ]);

    if (!ready || !activeWs) {
      return { skipped: true, reason: `worker-lite did not connect (stderr=${stderr.slice(0, 200)})` };
    }

    return await measureWorker(child, activeWs, pending);
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => wss.close(() => r()));
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function measureWorker(proc, ws, pending) {
  await new Promise((r) => setTimeout(r, 250));
  const idleRssMb = sampleRssMb(proc.pid);

  const taskLatenciesMs = [];
  const RUNS = 20;
  for (let i = 0; i < RUNS; i++) {
    const taskId = `bench_t_${i}`;
    const execId = `bench_e_${i}`;
    const t0 = performance.now();
    const done = new Promise((resolveDone, rejectDone) => {
      const timer = setTimeout(() => {
        pending.delete(taskId);
        rejectDone(new Error(`Task ${taskId} timed out`));
      }, 5000);
      pending.set(taskId, (txt) => {
        clearTimeout(timer);
        resolveDone(txt);
      });
    });
    ws.send(JSON.stringify({
      jsonrpc: '2.0',
      id: 100 + i,
      method: 'spawn',
      params: { agentName: 'echo', binary: '/bin/echo', args: ['{{prompt}}'], taskId, executionId: execId, context: `ping-${i}` },
    }));
    await done;
    taskLatenciesMs.push(performance.now() - t0);
  }
  const peakRssMb = sampleRssMb(proc.pid);
  taskLatenciesMs.sort((a, b) => a - b);
  return {
    skipped: false,
    runs: RUNS,
    idleRssMb,
    peakRssMb,
    dispatchRoundTripMs: {
      p50: Number(percentile(taskLatenciesMs, 50).toFixed(2)),
      p95: Number(percentile(taskLatenciesMs, 95).toFixed(2)),
      p99: Number(percentile(taskLatenciesMs, 99).toFixed(2)),
    },
  };
}

async function main() {
  const suiteA = runSuiteA();
  const suiteB = runSuiteB();
  const suiteC = await runSuiteC();

  const report = {
    generatedAt: new Date().toISOString(),
    environment: {
      node: process.version,
      platform: `${platform()}/${arch()}`,
      osRelease: release(),
      cpu: cpus()[0]?.model ?? 'unknown',
    },
    suiteA_mcpPoisoningFirewall: suiteA,
    suiteB_privacyVault: suiteB,
    suiteC_workerLiteFootprint: suiteC,
  };

  writeFileSync(resolve('benchmarks/results.json'), JSON.stringify(report, null, 2) + '\n');

  console.log('=== AnyAgent Reproducible Benchmark Results ===');
  console.log(`Environment: Node ${report.environment.node} on ${report.environment.platform} (${report.environment.cpu})`);
  console.log(`Suite A (OWASP MCP Tool-Poisoning Firewall): Recall=${suiteA.recallPct}% (${suiteA.tp}/${suiteA.totalMalicious}), FPR=${suiteA.fprPct}% (${suiteA.fp}/${suiteA.totalBenign}), F1=${suiteA.f1Pct}%, p50=${suiteA.latencyUs.p50}us, p99=${suiteA.latencyUs.p99}us`);
  console.log(`Suite B (RAM-Only Privacy Vault): LeakRate=${suiteB.leakRatePct}% (${suiteB.leakedSecrets}/${suiteB.totalSecrets}), Rehydration=${suiteB.rehydrationAccuracyPct}% (${suiteB.rehydratedExact}/${suiteB.totalSensitivePrompts}), FPR=${suiteB.fprPct}% (${suiteB.fp}/${suiteB.totalBenign}), p50=${suiteB.latencyUs.p50}us, p99=${suiteB.latencyUs.p99}us`);
  if (suiteC.skipped) {
    console.log(`Suite C (worker-lite): SKIPPED — ${suiteC.reason}`);
  } else {
    console.log(`Suite C (worker-lite): IdleRSS=${suiteC.idleRssMb} MB, PostLoadRSS=${suiteC.peakRssMb} MB, RoundTrip p50=${suiteC.dispatchRoundTripMs.p50}ms, p95=${suiteC.dispatchRoundTripMs.p95}ms, p99=${suiteC.dispatchRoundTripMs.p99}ms (${suiteC.runs} runs)`);
  }

  if (suiteA.missed.length > 0) console.log('Suite A Missed:', JSON.stringify(suiteA.missed));
  if (suiteA.falsePositives.length > 0) console.log('Suite A FP:', JSON.stringify(suiteA.falsePositives));
  if (suiteB.leakedCases.length > 0) console.log('Suite B Leaked:', JSON.stringify(suiteB.leakedCases));
  if (suiteB.failedRehydration.length > 0) console.log('Suite B Rehydration Fails:', JSON.stringify(suiteB.failedRehydration));
  if (suiteB.falsePositives.length > 0) console.log('Suite B FP:', JSON.stringify(suiteB.falsePositives));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
