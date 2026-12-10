# AnyAgent Zero-Knowledge Blind E2E Wakeup Relay

RAM-only, zero-dependency, self-hostable wakeup relay routing strictly opaque `anyagent-e2e-v1` envelopes (**X25519 + HKDF-SHA256 + AES-256-GCM**) between an AnyAgent Hub and native Apple/Android/CLI companions.

## Cryptographic Contract (`anyagent-e2e-v1`)

- **Key Agreement:** Ephemeral X25519 ECDH against the companion's raw 32-byte X25519 public key.
- **KDF:** `HKDF-SHA256(ikm = sharedSecret, salt = epkRaw32, info = "anyagent-blind-relay-v1:" + channelId, len = 32)`.
- **AEAD:** `AES-256-GCM` with 12-byte random nonce and `AAD = "anyagent-e2e-v1:" + channelId`.
- **Zero-Knowledge Guarantee:** The relay rejects any request containing fields outside `{ v, alg, epk, nonce, ciphertext, tag }` and stores envelopes strictly in bounded RAM with TTL eviction.

## Run

```bash
RELAY_HOST=0.0.0.0 RELAY_PORT=8788 node relay/src/index.mjs
```
