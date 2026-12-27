import type { Server } from 'node:http';

export interface BlindRelayHandle {
  server: Server;
  port: number;
  url: string;
  inspectRawStorage(): Array<{ channelId: string; entries: Array<{ seq: number; receivedAt: number; envelope: Record<string, unknown> }> }>;
  close(): Promise<void>;
}

export function validateOpaqueEnvelope(obj: unknown): Record<string, unknown> | null;
export function startBlindRelayServer(opts?: {
  port?: number;
  host?: string;
  ttlMs?: number;
  publishToken?: string;
  maxChannels?: number;
  maxSubscribers?: number;
}): Promise<BlindRelayHandle>;
