import { isSnowflake } from "./snowflake.js";

export interface ParsedMessageUrl {
  guildId?: string;
  channelId: string;
  messageId: string;
}

export function parseDiscordMessageUrl(value: string): ParsedMessageUrl | null {
  let url: URL;

  try {
    url = new URL(value);
  } catch {
    return null;
  }

  if (!["discord.com", "www.discord.com", "discordapp.com", "www.discordapp.com"].includes(url.hostname)) {
    return null;
  }

  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length < 4 || parts[0] !== "channels") {
    return null;
  }

  const [guildId, channelId, messageId] = parts.slice(1, 4);
  if (!channelId || !messageId || !isSnowflake(channelId) || !isSnowflake(messageId)) {
    return null;
  }

  return {
    guildId: guildId === "@me" || !guildId || !isSnowflake(guildId) ? undefined : guildId,
    channelId,
    messageId
  };
}
