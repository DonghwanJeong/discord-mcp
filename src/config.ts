import { isSnowflake } from "./snowflake.js";

export interface ServerConfig {
  token?: string;
  apiBase: string;
  defaultGuildId?: string;
  allowedGuildIds?: Set<string>;
  requestTimeoutMs: number;
  maxScanChannels: number;
  maxScanMessagesPerChannel: number;
}

function readPositiveInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) {
    return fallback;
  }

  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function readAllowedGuildIds(): Set<string> | undefined {
  const raw = process.env.DISCORD_ALLOWED_GUILD_IDS;
  if (!raw) {
    return undefined;
  }

  const ids = raw
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);

  return ids.length > 0 ? new Set(ids) : undefined;
}

export function loadConfig(): ServerConfig {
  const defaultGuildId = process.env.DISCORD_DEFAULT_GUILD_ID?.trim();

  if (defaultGuildId && !isSnowflake(defaultGuildId)) {
    throw new Error("DISCORD_DEFAULT_GUILD_ID must be a Discord snowflake.");
  }

  return {
    token: process.env.DISCORD_BOT_TOKEN?.trim(),
    apiBase: (process.env.DISCORD_API_BASE || "https://discord.com/api/v10").replace(/\/+$/, ""),
    defaultGuildId: defaultGuildId || undefined,
    allowedGuildIds: readAllowedGuildIds(),
    requestTimeoutMs: readPositiveInt("DISCORD_REQUEST_TIMEOUT_MS", 30_000),
    maxScanChannels: readPositiveInt("DISCORD_MAX_SCAN_CHANNELS", 20),
    maxScanMessagesPerChannel: readPositiveInt("DISCORD_MAX_SCAN_MESSAGES_PER_CHANNEL", 300)
  };
}

export function resolveGuildId(config: ServerConfig, guildId?: string): string {
  const resolved = guildId || config.defaultGuildId;
  if (!resolved) {
    throw new Error("guild_id is required because DISCORD_DEFAULT_GUILD_ID is not set.");
  }

  if (!isSnowflake(resolved)) {
    throw new Error("guild_id must be a Discord snowflake.");
  }

  if (config.allowedGuildIds && !config.allowedGuildIds.has(resolved)) {
    throw new Error(`Guild ${resolved} is not in DISCORD_ALLOWED_GUILD_IDS.`);
  }

  return resolved;
}
