/**
 * Driver 3: `http` (Native Streaming HTTP / SSE Driver — Phase 1, P1.2).
 *
 * Talks directly to local/LAN model & workflow APIs without subprocess overhead:
 *   - `ollama`  (/api/chat or /api/generate NDJSON streaming)
 *   - `openai`  (/v1/chat/completions SSE or JSON — vLLM, llama.cpp, LiteLLM, LM Studio)
 *   - `comfyui` (/prompt + poll /history/{prompt_id} returning generated image artifacts)
 *   - `raw`     (generic local REST endpoint)
 *
 * Worker-local auth headers (`headersEnv`) are resolved strictly from the
 * worker's local environment and never sent to or stored on the Hub.
 */

import type { LocalAgentConfig, HttpDriverConfig } from '../config.js';
import type { DriverCallbacks, DriverHandle } from './types.js';
import { capHeadTail, MAX_CAPTURED_BYTES } from './exec.js';

export interface HttpSpawnOptions {
  agent: LocalAgentConfig;
  taskId?: string;
  executionId?: string;
  context?: string;
  toolArgs?: Record<string, unknown>;
}

export function resolveLocalHttpHeaders(cfg: HttpDriverConfig, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(cfg.headers ?? {}),
  };
  if (cfg.headersEnv) {
    for (const [headerName, envVarName] of Object.entries(cfg.headersEnv)) {
      const val = env[envVarName];
      if (val) {
        headers[headerName] = headerName.toLowerCase() === 'authorization' && !val.includes(' ')
          ? `Bearer ${val}`
          : val;
      }
    }
  }
  return headers;
}

async function runOllama(
  cfg: HttpDriverConfig,
  prompt: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  cb: DriverCallbacks,
): Promise<string> {
  const stream = cfg.stream !== false;
  const isGenerate = cfg.url.endsWith('/api/generate');
  const body = isGenerate
    ? { model: cfg.model, prompt, stream }
    : { model: cfg.model, messages: [{ role: 'user', content: prompt }], stream };

  const res = await fetch(cfg.url, {
    method: cfg.method ?? 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Ollama HTTP ${res.status}: ${errText.slice(0, 300)}`);
  }

  if (!stream || !res.body) {
    const data = await res.json() as { message?: { content?: string }; response?: string };
    return data.message?.content ?? data.response ?? JSON.stringify(data);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let full = '';
  let chunks = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      try {
        const obj = JSON.parse(line) as { message?: { content?: string }; response?: string };
        const delta = obj.message?.content ?? obj.response ?? '';
        if (delta) {
          full += delta;
          chunks++;
          cb.onChunk('stdout', delta);
          if (chunks % 20 === 0) cb.onStatus(`streaming (${full.length} chars)`);
        }
      } catch { /* ignore partial/non-JSON lines */ }
    }
  }
  return full;
}

async function runOpenAiCompat(
  cfg: HttpDriverConfig,
  prompt: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  cb: DriverCallbacks,
): Promise<string> {
  const stream = cfg.stream !== false;
  const res = await fetch(cfg.url, {
    method: cfg.method ?? 'POST',
    headers,
    body: JSON.stringify({
      model: cfg.model,
      messages: [{ role: 'user', content: prompt }],
      stream,
    }),
    signal,
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`OpenAI-compat HTTP ${res.status}: ${errText.slice(0, 300)}`);
  }

  const contentType = res.headers.get('content-type') ?? '';
  if (!stream || !res.body || !contentType.includes('text/event-stream')) {
    const data = await res.json() as { choices?: Array<{ message?: { content?: string }; text?: string }> };
    return data.choices?.[0]?.message?.content ?? data.choices?.[0]?.text ?? JSON.stringify(data);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let full = '';
  let chunks = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        const obj = JSON.parse(payload) as { choices?: Array<{ delta?: { content?: string } }> };
        const delta = obj.choices?.[0]?.delta?.content ?? '';
        if (delta) {
          full += delta;
          chunks++;
          cb.onChunk('stdout', delta);
          if (chunks % 20 === 0) cb.onStatus(`streaming (${full.length} chars)`);
        }
      } catch { /* ignore malformed SSE event */ }
    }
  }
  return full;
}

async function runComfyUi(
  cfg: HttpDriverConfig,
  prompt: string,
  toolArgs: Record<string, unknown> | undefined,
  headers: Record<string, string>,
  signal: AbortSignal,
  cb: DriverCallbacks,
): Promise<string> {
  const base = cfg.url.replace(/\/+$/, '');
  let workflow: unknown = toolArgs?.prompt ?? toolArgs;
  if (!workflow) {
    try {
      workflow = JSON.parse(prompt);
    } catch {
      workflow = { prompt };
    }
  }

  const queueRes = await fetch(`${base}/prompt`, {
    method: 'POST',
    headers,
    body: JSON.stringify(typeof workflow === 'object' && workflow && 'prompt' in workflow ? workflow : { prompt: workflow }),
    signal,
  });
  if (!queueRes.ok) {
    throw new Error(`ComfyUI /prompt HTTP ${queueRes.status}`);
  }
  const queued = await queueRes.json() as { prompt_id?: string };
  const promptId = queued.prompt_id;
  if (!promptId) throw new Error('ComfyUI did not return prompt_id');
  cb.onStatus(`ComfyUI queued: ${promptId}`);

  // Poll /history/<prompt_id> until outputs appear or aborted
  for (let i = 0; i < 600; i++) {
    if (signal.aborted) throw new Error('Cancelled');
    const histRes = await fetch(`${base}/history/${encodeURIComponent(promptId)}`, { headers, signal });
    if (histRes.ok) {
      const hist = await histRes.json() as Record<string, { outputs?: Record<string, { images?: Array<{ filename: string; subfolder?: string; type?: string }> }> }>;
      const entry = hist[promptId];
      if (entry?.outputs) {
        const images: string[] = [];
        for (const nodeOut of Object.values(entry.outputs)) {
          for (const img of nodeOut.images ?? []) {
            const q = new URLSearchParams({
              filename: img.filename,
              ...(img.subfolder ? { subfolder: img.subfolder } : {}),
              ...(img.type ? { type: img.type } : {}),
            });
            images.push(`- ${img.filename} (${base}/view?${q.toString()})`);
          }
        }
        return images.length > 0
          ? `ComfyUI job \`${promptId}\` complete:\n${images.join('\n')}`
          : `ComfyUI job \`${promptId}\` complete (no image outputs).`;
      }
    }
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error(`ComfyUI job ${promptId} timed out waiting for history`);
}

async function runRawHttp(
  cfg: HttpDriverConfig,
  prompt: string,
  toolArgs: Record<string, unknown> | undefined,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<string> {
  const method = (cfg.method ?? 'POST').toUpperCase();
  const res = await fetch(cfg.url, {
    method,
    headers,
    body: method === 'GET' || method === 'HEAD' ? undefined : JSON.stringify(toolArgs ?? { intent: prompt }),
    signal,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
  return text;
}

export function spawnHttpDriver(opts: HttpSpawnOptions, cb: DriverCallbacks): DriverHandle {
  const cfg = opts.agent.http;
  if (!cfg) {
    throw new Error(`Agent "${opts.agent.name}" uses driver "http" without http config`);
  }

  const controller = new AbortController();
  let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
  if (opts.agent.timeoutMs && opts.agent.timeoutMs > 0) {
    timeoutTimer = setTimeout(() => controller.abort(new Error(`HTTP timeout after ${opts.agent.timeoutMs}ms`)), opts.agent.timeoutMs);
    timeoutTimer.unref?.();
  }

  cb.onSpawned(process.pid);

  const headers = resolveLocalHttpHeaders(cfg);
  const prompt = opts.context ?? '';
  const format = cfg.format ?? 'raw';

  void (async () => {
    try {
      let result: string;
      if (format === 'ollama') {
        result = await runOllama(cfg, prompt, headers, controller.signal, cb);
      } else if (format === 'openai') {
        result = await runOpenAiCompat(cfg, prompt, headers, controller.signal, cb);
      } else if (format === 'comfyui') {
        result = await runComfyUi(cfg, prompt, opts.toolArgs, headers, controller.signal, cb);
      } else {
        result = await runRawHttp(cfg, prompt, opts.toolArgs, headers, controller.signal);
      }
      if (timeoutTimer) clearTimeout(timeoutTimer);
      cb.onResult(capHeadTail(result.trim(), MAX_CAPTURED_BYTES));
      cb.onExit(0);
    } catch (err) {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      const msg = err instanceof Error ? err.message : String(err);
      cb.onError(msg);
      cb.onExit(1);
    }
  })();

  return {
    executionId: opts.executionId,
    taskId: opts.taskId,
    pid: process.pid,
    kill: () => {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      controller.abort(new Error('Cancelled by Hub'));
    },
  };
}
