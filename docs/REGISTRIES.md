# Submitting AnyAgent to MCP & AI Catalog Registries

AnyAgent ships machine-readable discovery artifacts ready for every major MCP registry:

| Registry | Artifact / Endpoint | Submission Command / Path |
|---|---|---|
| **Official MCP Registry** (`registry.modelcontextprotocol.io`) | [`server.json`](../server.json) | `mcp-publisher publish` from repo root after tagging `vX.Y.Z` |
| **SEP-2127 Self-Discovery** | `GET /.well-known/mcp/server-card.json`, `GET /mcp/server-card`, `GET /.well-known/ai-catalog.json` | Served automatically by every AnyAgent Hub instance |
| **Smithery** | [`smithery.yaml`](../smithery.yaml) | Connect GitHub repo `GuilhermeBianeck/AnyAgent` |
| **PulseMCP & Glama** | [`server.json`](../server.json) + [`README.md`](../README.md) | Submit GitHub repo URL + Streamable HTTP transport metadata |
| **Awesome MCP Servers** | Self-hosted / Remote & Multi-Machine category | PR referencing `GuilhermeBianeck/AnyAgent` |
| **A2A Discovery** | `GET /.well-known/agent-card.json` + `GET /.well-known/jwks.json` | Opt-in via `A2A_ENABLED=1` (Ed25519 JWS §8.4.1 signed) |

## Pre-Release Verification Checklist

```bash
# 1. Verify all Node packages, prod audits, Rust worker-lite, Python SDK live E2E, and signed recipes
npm run verify:all

# 2. Verify live Hub discovery endpoints
curl -s http://127.0.0.1:3000/.well-known/mcp/server-card.json | jq .
curl -s http://127.0.0.1:3000/.well-known/ai-catalog.json | jq .
curl -s http://127.0.0.1:3000/.well-known/oauth-protected-resource | jq .
curl -s http://127.0.0.1:3000/.well-known/jwks.json | jq .
```
