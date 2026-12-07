/**
 * Modular Chat Plugin interface (Phase 1 — P1.3).
 *
 * Chat frontends (Telegram, Discord, Slack) subscribe solely to the Hub's
 * typed EventBus and control-plane functions — keeping transport formatting
 * decoupled from core scheduling and governance.
 */

export interface ChatPlugin {
  readonly name: string;
  start(): void | Promise<void>;
  stop(): void | Promise<void>;
}

export interface ChatPluginNotifyOptions {
  /** Mirror passive MCP/A2A task completions (default false, matches PRIVACY.md). */
  notifyMcp?: boolean;
}
