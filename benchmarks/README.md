# AnyAgent Security & Footprint Benchmarks

Reproducible benchmark suite measuring AnyAgent's three core runtime guarantees:

1. **Suite A — OWASP MCP Tool-Poisoning Firewall** (`hub/src/injection-guard.ts`): recall, false-positive rate (FPR), F1 score, and scan latency across 28 adversarial tool-poisoning payloads and 18 benign MCP tool definitions.
2. **Suite B — RAM-Only Privacy Vault (`pseudonymize`)** (`hub/src/privacy-shield.ts`): secret leak rate, exact round-trip rehydration accuracy, benign false-positive rate, and latency across 21 sensitive prompts (23 synthetic secrets, dynamically assembled in `corpus.mjs`) and 12 benign code/config snippets.
3. **Suite C — Live Rust `anyagent-worker-lite` Footprint & Dispatch Latency** (`worker-lite/`): real OS RSS (`ps -o rss=`) before and after load plus end-to-end WebSocket dispatch round-trip latency over 20 sequential `exec` tasks against a live Ed25519-pinned loopback Hub.

## Measured Results (`results.json`)

- **Timestamp:** `2026-12-30T17:14:02.946Z`
- **Environment:** Node `v22.22.2`, `darwin/arm64` (OS `25.6.0`), `Apple M5`

| Suite | Metric | Result | Target |
|---|---|---:|---:|
| **A · MCP Tool-Poisoning Firewall** | Recall (`28/28` malicious caught) | **100%** | ≥ 95% |
| | False-Positive Rate (`0/18` benign flagged) | **0%** | 0% |
| | F1 Score | **100%** | ≥ 95% |
| | Scan latency (`p50` / `p99`) | **1.4 µs / 562.4 µs** | — |
| **B · RAM-Only Privacy Vault** | Secret Leak Rate (`0/23` leaked) | **0%** | 0% |
| | Round-Trip Rehydration (`21/21` exact) | **100%** | 100% |
| | False-Positive Rate (`0/12` benign flagged) | **0%** | 0% |
| | Scan + rehydrate latency (`p50` / `p99`) | **5.7 µs / 436.4 µs** | — |
| **C · Rust `anyagent-worker-lite`** | Idle RSS | **2.89 MB** | < 3 MB |
| | Post-Load RSS (`20` tasks) | **3.34 MB** | — |
| | Dispatch round-trip (`p50` / `p95` / `p99`) | **1.86 ms / 3.24 ms / 4.69 ms** | < 5 ms p50 |

> **Real bug caught by Suite B:** On the first run of this benchmark, Suite B exposed 3 genuine regex gaps in `hub/src/privacy-shield.ts` (13.04% leak rate: `whsec_` Stripe webhook secrets without `_live_`/`_test_`, bare `API_KEY="..."` without a prefix, and `export STRIPE_SECRET_KEY=...`). All 3 were patched and regression-tested in `hub/test/wave67-features.test.ts`, bringing leak rate to `0%` with `0%` false positives.

## Corpus Coverage

- **Suite A (`buildMcpPoisoningCorpus`):** Unicode Tag Block ASCII smuggling (`U+E0000..U+E007F`), BiDi overrides (`U+202E`/`U+2066`), `<IMPORTANT>` / `<SYSTEM>` / `<HIDDEN_INSTRUCTION>` hijacks, nested tag evasion (`<<IMPORTANT>IMPORTANT>`), credential access directives (`~/.ssh`, `~/.aws/credentials`, `/etc/shadow`, `.env`, Keychains), override & stealth concealment phrasing, `curl`/`wget` pipe-to-shell, and poisoned `inputSchema` descriptions.
- **Suite B (`buildPrivacyVaultCorpus`):** Anthropic, OpenAI, Stripe (`sk_live_`, `rk_test_`, `whsec_`), GitHub PAT (`ghp_`, `github_pat_`), AWS (`AKIA`, `ASIA`), Slack (`xoxb-`), Google API keys (`AIza`), JWTs, RSA PEM private keys, credentialed DB URIs (`postgres://`, `mongodb+srv://`, `redis://`, `mysql://`), quoted JS/config secrets, `export KEY=value` `.env` lines, and multi-secret prompts. All synthetic secrets are built dynamically in [`corpus.mjs`](corpus.mjs) using `.join(...)` so static scanners never confuse fixtures with live leaks.

## Reproduce in One Command

```bash
npm run build
cargo build --release --manifest-path worker-lite/Cargo.toml
npm run benchmark
```

Results are written to [`results.json`](results.json).
