/**
 * Chat Plugin registry (Phase 1 — P1.3).
 * Loads optional EventBus-driven chat integrations (Discord, Slack) cleanly.
 */

import { createDiscordPlugin } from './discord.js';
import { createSlackPlugin } from './slack.js';
import type { ChatPlugin } from './types.js';

export type { ChatPlugin } from './types.js';
export { createDiscordPlugin } from './discord.js';
export { createSlackPlugin } from './slack.js';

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

  for (const p of plugins) {
    await p.start();
    console.log(`[hub] Chat plugin enabled: ${p.name}`);
  }

  return {
    plugins,
    async stopAll() {
      for (const p of plugins) {
        try { await p.stop(); } catch { /* ignore */ }
      }
    },
  };
}
