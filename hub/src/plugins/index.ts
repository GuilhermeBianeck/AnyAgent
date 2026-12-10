/**
 * Chat Plugin registry (Phase 1 — P1.3).
 * Loads optional EventBus-driven chat integrations (Discord, Slack) cleanly.
 */

import { createDiscordPlugin } from './discord.js';
import { createSlackPlugin } from './slack.js';
import { createWakeupPlugin } from './ntfy.js';
import { createBlindRelayPlugin } from './blind-relay.js';
import type { ChatPlugin } from './types.js';

export type { ChatPlugin } from './types.js';
export { createDiscordPlugin } from './discord.js';
export { createSlackPlugin } from './slack.js';
export { createWakeupPlugin } from './ntfy.js';
export { createBlindRelayPlugin } from './blind-relay.js';

export async function startChatPlugins(): Promise<{ plugins: ChatPlugin[]; stopAll: () => Promise<void> }> {
  const plugins: ChatPlugin[] = [];
  const notifyMcp = process.env.NOTIFY_MCP_TO_TELEGRAM === '1' || process.env.NOTIFY_MCP_TO_CHAT === '1';

  const discordUrl = process.env.DISCORD_WEBHOOK_URL?.trim();
  if (discordUrl) {
    plugins.push(createDiscordPlugin({ webhookUrl: discordUrl, notifyMcp }));
  }

  const slackUrl = process.env.SLACK_WEBHOOK_URL?.trim();
  if (slackUrl) {
    plugins.push(createSlackPlugin({ webhookUrl: slackUrl, notifyMcp }));
  }

  const ntfyUrl = process.env.NTFY_URL?.trim();
  const gotifyUrl = process.env.GOTIFY_URL?.trim();
  const gotifyToken = process.env.GOTIFY_TOKEN?.trim();
  if (ntfyUrl || (gotifyUrl && gotifyToken)) {
    plugins.push(createWakeupPlugin({
      ntfyUrl,
      ntfyToken: process.env.NTFY_TOKEN?.trim(),
      gotifyUrl,
      gotifyToken,
    }));
  }

  const blindRelayUrl = process.env.BLIND_RELAY_URL?.trim();
  const blindRelayPubKey = process.env.BLIND_RELAY_RECIPIENT_PUBKEY?.trim();
  if (blindRelayUrl && blindRelayPubKey) {
    plugins.push(createBlindRelayPlugin({
      relayUrl: blindRelayUrl,
      recipientPublicKey: blindRelayPubKey,
      channelId: process.env.BLIND_RELAY_CHANNEL_ID?.trim(),
      publishToken: process.env.BLIND_RELAY_TOKEN?.trim(),
    }));
  }

  for (const p of plugins) {
    await p.start();
    console.log(`[hub] Chat plugin enabled: ${p.name}`);
  }

  return {
    plugins,
    async stopAll() {
      const blindRelayUrl = process.env.BLIND_RELAY_URL?.trim();
  const blindRelayPubKey = process.env.BLIND_RELAY_RECIPIENT_PUBKEY?.trim();
  if (blindRelayUrl && blindRelayPubKey) {
    plugins.push(createBlindRelayPlugin({
      relayUrl: blindRelayUrl,
      recipientPublicKey: blindRelayPubKey,
      channelId: process.env.BLIND_RELAY_CHANNEL_ID?.trim(),
      publishToken: process.env.BLIND_RELAY_TOKEN?.trim(),
    }));
  }

  for (const p of plugins) {
        try { await p.stop(); } catch { /* ignore */ }
      }
    },
  };
}
