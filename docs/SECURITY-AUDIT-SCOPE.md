# AnyAgent External Security Audit Scope & Readiness Pack

This document prepares **AnyAgent** (Phases 0–5 / Cut-Line 3) for an independent third-party cryptographic and penetration-testing audit prior to Enterprise GA.

---

## 1. System Trust Boundaries & Attack Surfaces

| Boundary | Component | Transport / Exposure | Security Controls |
|---|---|---|---|
| **B1. MCP & A2A HTTP API** | `hub/src/mcp.ts`, `hub/src/a2a.ts`, `hub/src/oauth.ts` | Loopback default (`127.0.0.1:3000`); optional native TLS | Constant-time SHA-256 Bearer/OAuth 2.1 + PKCE (`S256`) auth, `node_id`-bound scoped tokens, read-only enforcement, per-session isolation, RFC 7515 Ed25519 JWS signed A2A Agent Card & webhooks, SSRF guard on push URLs |
| **B2. Worker WebSocket Gateway** | `hub/src/gateway.ts`, `hub/src/hub-identity.ts` | `ws://` / `wss://` (`:8080`) | Mutual Ed25519 challenge-response (`hubSignature` + pinned `hubFingerprint`), strict loopback check rejecting proxy headers (`X-Forwarded-For`, `Forwarded`, `Via`), connection cap & per-IP auth rate limiting, `4403` immediate revocation, `agent_pins` quarantine (`definition_hash` TOCTOU guard) |
| **B3. Local Admin Socket** | `hub/src/admin-socket.ts`, `cli/src/commands/ctl.ts` | Unix domain socket (`0600`) | Owner-only filesystem permissions, bounded JSON request bodies, headless control plane |
| **B4. Operator Console PWA** | `hub/src/console.ts`, `hub/src/console-auth.ts`, `hub/src/enterprise-auth.ts` | Loopback default (`127.0.0.1:3030`) | Strict CSP (`default-src 'self'`, `frame-ancestors 'none'`), `X-Frame-Options: DENY`, CSRF double-guard (`X-AnyAgent-CSRF: 1` + same-origin), HMAC-SHA256 `HttpOnly; SameSite=Strict` cookies persisted in SQLite, single-use CLI magic links, loopback-only Tailscale header trust, WebAuthn P-256/Ed25519 with `signCount` anti-clone, RBAC (`viewer`/`operator`/`admin`), OIDC PKCE+JWKS, SAML 2.0 XML RSA-SHA256 verification |
| **B5. Worker Execution & Sandboxing** | `worker/src/sandbox.ts`, `worker/src/drivers/*`, `worker-lite/src/sandbox.rs` | Local OS & OCI runtime | Worker-local `(binary, args)` allowlist (SEC-03), fail-closed `allowedCwds` canonical boundary check (no symlink/traversal escape), env allowlist (`sanitizeEnv`), macOS `sandbox-exec` Seatbelt, Linux `bwrap` mount/PID/net namespaces, hardened OCI/microVM container (`--read-only`, `--cap-drop=ALL`, `no-new-privileges`, `--network=none`, `--pids-limit`) |
| **B6. Policy & Governance** | `hub/src/policy.ts`, `hub/src/cedar.ts` | In-process Hub evaluator | Declarative SQLite priority policies + Cedar Policy-as-Code with strict forbid-overrides-permit semantics and fail-closed parser |
| **B7. Zero-Knowledge Blind Relay** | `relay/src/index.mjs`, `hub/src/plugins/blind-relay.ts`, `companions/apple/` | Public/self-hosted HTTPS relay | Ephemeral `X25519` + `HKDF-SHA256` + `AES-256-GCM` (`anyagent-e2e-v1`) with `channelId` AAD binding; relay enforces strict 6-field opaque whitelist, RAM-only bounded storage, TTL eviction, rate limits |

---

## 2. Cryptographic Inventory

| Use Case | Algorithm / Construction | Implementation | Key Storage / Mode |
|---|---|---|---|
| Hub & Worker Mutual Auth | **Ed25519** (SPKI/PKCS8 DER) + SHA-256 fingerprint | Node `crypto`, Rust `ed25519-dalek`, Python `cryptography` | `hub/data/hub-key.json` (`0600`), worker `.env` (`0600`) |
| A2A Agent Card & Push Webhooks | **RFC 7515 EdDSA (Ed25519)** detached & compact JWS | `hub/src/hub-identity.ts` | Hub Ed25519 identity (`/.well-known/jwks.json`) |
| OAuth 2.1 & OIDC PKCE | **SHA-256 (`S256`)**, hashed token storage (`SHA-256`) | `hub/src/oauth.ts`, `hub/src/enterprise-auth.ts` | SQLite (`oauth_tokens`, `mcp_tokens`) |
| Console Sessions | **HMAC-SHA256** signed cookies + `SHA-256` SQLite lookup | `hub/src/console-auth.ts` | Key derived from `hub-key.json` (`0600`) |
| WebAuthn Passkeys | **ES256 (P-256)** & **Ed25519**, monotonic `signCount` | `hub/src/console-auth.ts` | SQLite `console_passkeys` |
| Web Push VAPID | **ECDSA P-256** uncompressed 65-byte key | `hub/src/console-auth.ts` | `hub/data/vapid-key.json` (`0600`) |
| Enterprise SSO | **RS256 / ES256 / EdDSA** JWKS (OIDC); **RSA-SHA256** XML Sig (SAML) | `hub/src/enterprise-auth.ts` | IdP JWKS / `SAML_IDP_CERT_PEM` |
| Blind E2E Wakeup Relay | **X25519** + **HKDF-SHA256** (`salt = epk`) + **AES-256-GCM** (`AAD = channelId`) | `hub/src/plugins/blind-relay.ts`, Swift `CryptoKit`, Kotlin JCA | Companion device keychain / secure enclave |

---

## 3. Recommended External Penetration Test Focus Areas

1. **SAML 2.0 XML Canonicalization / Signature Wrapping (XSW):** Verify strict `<Assertion>` digest binding against XML comment injection and multi-assertion wrapping attacks before enabling SAML in regulated deployments.
2. **Container & OS Sandbox Escape Testing:** Test symlink races on `allowedCwds`, macOS Seatbelt profile bypasses, Linux `bwrap` namespace configuration, and OCI `--volume` mount escapes across Docker, Podman, and Apple Containerization.
3. **PostgreSQL Wire Protocol v3 Adapter:** Fuzz framing, SCRAM-SHA-256/TLS upgrade (`SSLRequest`) for non-local Postgres deployments, and SQL escaping on `NOTIFY` payloads.
4. **Protocol v3 WebSocket State Machines:** Fuzz `pair`, `auth`, `declare`, `spawn`, and `kill` JSON-RPC interleavings across Node, Python, and Rust (`worker-lite`) implementations.
5. **WebAuthn Origin & RP ID Binding:** Verify strict RP ID hash (`SHA-256(rpId)`) enforcement when deploying behind custom reverse proxies.
