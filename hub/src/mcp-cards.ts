/**
 * SEP-2127 MCP Server Cards & AI Catalog Discovery (Phase 2 — P2.2).
 *
 * Publishes unauthenticated, non-sensitive discovery documents so MCP clients,
 * registries, and orchestrators can inspect AnyAgent Hub's endpoints,
 * capabilities, protocol versions, and authentication methods:
 *   GET /.well-known/mcp/server-card.json
 *   GET /mcp/server-card
 *   GET /.well-known/ai-catalog.json
 */

import { getBuildInfo } from './build-info.js';
import { getAgentList, getWorkerList } from './manager.js';
import { a2aEnabled, AGENT_CARD_PATH } from './a2a.js';
import { MCP_APP_FLEET_URI, MCP_APP_TASK_CARD_URI } from './mcp-apps.js';

export const MCP_SERVER_CARD_WELL_KNOWN_PATH = '/.well-known/mcp/server-card.json';
export const MCP_SERVER_CARD_PATH = '/mcp/server-card';
export const AI_CATALOG_PATH = '/.well-known/ai-catalog.json';

export function buildMcpServerCard(baseUrl: string): Record<string, unknown> {
  const info = getBuildInfo();
  const workers = getWorkerList();
  const agents = getAgentList();
  const onlineWorkers = workers.filter(w => w.online).length;
  const oauthEnabled = process.env.OAUTH_ENABLED !== '0';

  const card: Record<string, unknown> = {
    schemaVersion: '2026-07-28',
    serverInfo: {
      name: 'anyagent-hub',
      title: 'AnyAgent',
      version: info.version,
      description: 'Self-hosted, privacy-first, model-agnostic multi-machine agent bridge (CLI, PTY, HTTP, remote stdio MCP-proxy) over mutual-Ed25519 WSS.',
    },
    protocolVersions: ['2026-07-28', '2025-11-25'],
    transport: {
      type: 'streamable-http',
      endpoint: `${baseUrl}/mcp`,
      modes: ['smart', 'compact', 'explicit'],
      defaultMode: (process.env.MCP_TOOL_MODE || 'smart').toLowerCase(),
    },
    capabilities: {
      tools: { listChanged: true },
      resources: { subscribe: false, listChanged: false },
      tasks: {
        extension: 'io.modelcontextprotocol/tasks',
        methods: ['tasks/get', 'tasks/list', 'tasks/cancel', 'tasks/result', 'tasks/update'],
      },
      progressNotifications: true,
      mcpApps: [MCP_APP_TASK_CARD_URI, MCP_APP_FLEET_URI],
    },
    authentication: {
      required: true,
      schemes: oauthEnabled ? ['bearer', 'oauth2'] : ['bearer'],
      ...(oauthEnabled
        ? {
            oauth2: {
              protectedResourceMetadata: `${baseUrl}/.well-known/oauth-protected-resource`,
              authorizationServerMetadata: `${baseUrl}/.well-known/oauth-authorization-server`,
              pkceRequired: true,
              codeChallengeMethods: ['S256'],
            },
          }
        : {}),
    },
    fleetSummary: {
      workersTotal: workers.length,
      workersOnline: onlineWorkers,
      agentsApproved: agents.length,
    },
  };

  if (a2aEnabled()) {
    card.a2a = {
      agentCardUrl: `${baseUrl}${AGENT_CARD_PATH}`,
      jwksUrl: `${baseUrl}/.well-known/jwks.json`,
      streaming: true,
      pushNotifications: true,
    };
  }

  return card;
}

export function buildAiCatalog(baseUrl: string): Record<string, unknown> {
  const info = getBuildInfo();
  const entries: Array<Record<string, unknown>> = [
    {
      id: 'anyagent-mcp',
      protocol: 'mcp',
      name: 'AnyAgent Hub (MCP)',
      version: info.version,
      serverCardUrl: `${baseUrl}${MCP_SERVER_CARD_WELL_KNOWN_PATH}`,
      endpoint: `${baseUrl}/mcp`,
      auth: process.env.OAUTH_ENABLED !== '0' ? ['bearer', 'oauth2'] : ['bearer'],
    },
  ];
  if (a2aEnabled()) {
    entries.push({
      id: 'anyagent-a2a',
      protocol: 'a2a',
      name: 'AnyAgent Hub (A2A)',
      version: info.version,
      agentCardUrl: `${baseUrl}${AGENT_CARD_PATH}`,
      endpoint: `${baseUrl}/a2a`,
      jwksUrl: `${baseUrl}/.well-known/jwks.json`,
      auth: process.env.OAUTH_ENABLED !== '0' ? ['bearer', 'oauth2'] : ['bearer'],
    });
  }
  return {
    schemaVersion: '1.0',
    provider: 'AnyAgent',
    generatedAt: new Date().toISOString(),
    services: entries,
  };
}
