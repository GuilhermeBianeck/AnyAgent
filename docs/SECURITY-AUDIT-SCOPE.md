# AnyAgent External Security Audit Scope & Readiness Pack

This document prepares **AnyAgent** (v1.0 Zero-Trust Fabric) for an independent third-party cryptographic and penetration-testing audit.

---

## 1. System Trust Boundaries & Attack Surfaces

| Boundary | Component | Transport / Exposure | Security Controls |
|---|---|---|---|
| **B1. MCP & A2A HTTP API** | `hub/src/mcp.ts`, `hub/src/a2a.ts`, `hub/src/oauth.ts` | Loopback default (`127.0.0.1:3000`); optional native TLS | Constant-time SHA-256 Bearer/OAuth 2.1 + PKCE (`S256`) auth, `node_id`-bound scoped tokens, read-only enforcement, per-session isolation, RFC 7515 Ed25519 JWS signed A2A Agent Card & webhooks, SSRF guard on push URLs |
| **B2. Worker WebSocket Gateway & Tool-Poisoning Firewall** | `hub/src/gateway.ts`, `hub/src/hub-identity.ts`, `hub/src/declare.ts`, `hub/src/injection-guard.ts` | `ws://` / `wss://` (`:8080`) | Mutual Ed25519 challenge-response (`hubSignature` + pinned `hubFingerprint`), strict loopback check rejecting proxy headers (`X-Forwarded-For`, `Forwarded`, `Via`), connection cap & per-IP auth rate limiting, `4403` immediate revocation, `agent_pins` quarantine (`definition_hash` TOCTOU guard), active MCP Tool-Poisoning auto-quarantine (Unicode Tag/Bidi smuggling + `<IMPORTANT>` hijacks) & nonce-delimited pipeline handoff firewall |
| **B3. Local Admin Socket** | `hub/src/admin-socket.ts`, `cli/src/commands/ctl.ts` | Unix domain socket (`0600`) | Owner-only filesystem permissions, bounded JSON request bodies, headless control plane |
| **B4. Operator Console PWA & Enterprise OIDC SSO** | `hub/src/console.ts`, `hub/src/console-auth.ts`, `hub/src/enterprise-auth.ts` | Loopback default (`127.0.0.1:3030`) | Strict CSP (`default-src 'self'`, `frame-ancestors 'none'`), `X-Frame-Options: DENY`, CSRF double-guard (`X-AnyAgent-CSRF: 1` + same-origin), HMAC-SHA256 `HttpOnly; SameSite=Strict` cookies persisted in SQLite, single-use CLI magic links, loopback-only Tailscale header trust, WebAuthn P-256/Ed25519 with `signCount` anti-clone, RBAC (`viewer`/`operator`/`admin`), standards-compliant **OIDC Authorization Code + PKCE (`S256`) + JWKS** SSO (legacy XML/SAML intentionally excluded to eliminate XSW attack surface) |
| **B5. Worker Execution, Worktrees & Sandboxing** | `worker/src/sandbox.ts`, `worker/src/worktree.ts`, `worker/src/drivers/*`, `worker-lite/src/*` | Local OS, ephemeral Git worktree & OCI runtime | Worker-local `(binary, args)` allowlist (SEC-03), fail-closed `allowedCwds` canonical boundary check (no symlink/traversal escape), isolated ephemeral `git worktree add --detach` + allowlisted `verifyCommand` (`shell: false`) in both Node `worker` and Rust `anyagent-worker-lite`, env allowlist (`sanitizeEnv`), macOS `sandbox-exec` Seatbelt, Linux `bwrap` mount/PID/net namespaces, hardened OCI/microVM container (`--read-only`, `--cap-drop=ALL`, `no-new-privileges`, `--network=none`, `--pids-limit`) |
| **B6. Policy, Privacy Vault & Verifiable Receipts** | `hub/src/policy.ts`, `hub/src/cedar.ts`, `hub/src/privacy-shield.ts`, `hub/src/receipts.ts` | In-process Hub evaluator & ledger | Declarative SQLite priority policies + official **`@cedar-policy/cedar-wasm`** Policy-as-Code engine (strict forbid-overrides-permit semantics, fail-closed evaluation), Reversible RAM-Only Privacy Vault (`__AA_VAULT_*__` pseudonymization with zero disk writes), and Ed25519 hash-chained verifiable execution receipts (`prevHash → receiptHash`) |
| **B7. Zero-Knowledge Blind Relay** | `relay/src/index.mjs`, `hub/src/plugins/blind-relay.ts`, `companions/apple/` | Public/self-hosted HTTPS relay | Ephemeral `X25519` + `HKDF-SHA256` + `AES-256-GCM` (`anyagent-e2e-v1`) with `channelId` AAD binding; relay enforces strict 6-field opaque whitelist, RAM-only bounded storage, TTL eviction, rate limits |

---

## 2. Cryptographic Inventory

| Use Case | Algorithm / Construction | Implementation | Key Storage / Mode |
|---|---|---|---|
| Hub & Worker Mutual Auth | **Ed25519** (SPKI/PKCS8 DER) + SHA-256 fingerprint | Node `crypto`, Rust `ed25519-dalek`, Python `cryptography` | `hub/data/hub-key.json` (`0600`), worker `.env` (`0600`) |
| Verifiable Execution Receipts | **Ed25519** over `SHA-256(prevHash:payloadJson)` hash chain | `hub/src/receipts.ts`, `hub/src/hub-identity.ts` | SQLite `execution_receipts` + `/.well-known/jwks.json` |
| A2A Agent Card & Push Webhooks | **RFC 7515 EdDSA (Ed25519)** detached & compact JWS | `hub/src/hub-identity.ts` | Hub Ed25519 identity (`/.well-known/jwks.json`) |
| OAuth 2.1 & OIDC PKCE | **SHA-256 (`S256`)**, hashed token storage (`SHA-256`) | `hub/src/oauth.ts`, `hub/src/enterprise-auth.ts` | SQLite (`oauth_tokens`, `mcp_tokens`) |
| Console Sessions | **HMAC-SHA256** signed cookies + `SHA-256` SQLite lookup | `hub/src/console-auth.ts` | Key derived from `hub-key.json` (`0600`) |
| WebAuthn Passkeys | **ES256 (P-256)** & **Ed25519**, monotonic `signCount` | `hub/src/console-auth.ts` | SQLite `console_passkeys` |
| Web Push VAPID | **ECDSA P-256** uncompressed 65-byte key | `hub/src/console-auth.ts` | `hub/data/vapid-key.json` (`0600`) |
| Enterprise SSO (OIDC) | **RS256 / ES256 / EdDSA** JWKS + **SHA-256 (`S256`)** PKCE | `hub/src/enterprise-auth.ts` | IdP OIDC discovery + HTTPS JWKS endpoint |
| Policy-as-Code Evaluation | Official **`@cedar-policy/cedar-wasm`** authorization engine | `hub/src/cedar.ts` (`@cedar-policy/cedar-wasm`) | `CEDAR_POLICY_FILE` / `/api/cedar` |
| Blind E2E Wakeup Relay | **X25519** + **HKDF-SHA256** (`salt = epk`) + **AES-256-GCM** (`AAD = channelId`) | `hub/src/plugins/blind-relay.ts`, Swift `CryptoKit`, Kotlin JCA | Companion device keychain / secure enclave |

---

## 3. Recommended External Penetration Test Focus Areas

1. **OIDC Authorization Code + PKCE (`S256`) & `@cedar-policy/cedar-wasm` Authorization Boundaries:** Verify OIDC `state` / PKCE verifier binding, JWKS `kid` rotation handling, `iss`/`aud`/`exp` enforcement, and strict forbid-overrides-permit evaluation in `@cedar-policy/cedar-wasm` across all control surfaces. (Enterprise SSO is standardized strictly on OIDC + PKCE + JWKS; legacy XML/SAML is excluded by design.)
2. **Container, Worktree & OS Sandbox Escape Testing:** Test symlink races on `allowedCwds` and ephemeral `git worktree` sandboxes, allowlisted `verifyCommand` argument boundaries (`shell: false`), macOS Seatbelt profile bypasses, Linux `bwrap` namespace configuration, and OCI `--volume` mount escapes across Node `worker` and Rust `anyagent-worker-lite`.
3. **MCP Tool-Poisoning, Indirect Prompt Injection & RAM Privacy Vault Isolation:** Fuzz Unicode smuggling / covert prompt-injection vectors against `hub/src/injection-guard.ts` and verify zero secret persistence or cross-task leakage in `hub/src/privacy-shield.ts` (`anyagent demo-security`).
4. **PostgreSQL Wire Protocol v3 Adapter:** Fuzz framing, SCRAM-SHA-256/TLS upgrade (`SSLRequest`) for non-local Postgres deployments, and SQL escaping on `NOTIFY` payloads.
5. **Protocol v3 WebSocket State Machines & WebAuthn RP Binding:** Fuzz `pair`, `auth`, `declare`, `spawn`, and `kill` JSON-RPC interleavings across Node, Python, and Rust (`worker-lite`) implementations, plus strict WebAuthn RP ID hash (`SHA-256(rpId)`) enforcement behind reverse proxies.
