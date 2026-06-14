import { snowflakeToIso } from "./snowflake.js";
import type { DiscordChannel, DiscordMessage, DiscordUser } from "./types.js";

const CHANNEL_TYPES: Record<number, string> = {
  0: "text",
  2: "voice",
  4: "category",
  5: "announcement",
  10: "announcement_thread",
  11: "public_thread",
  12: "private_thread",
  13: "stage",
  15: "forum",
  16: "media"
};

const MESSAGE_CHANNEL_TYPES = new Set([0, 5, 10, 11, 12, 15, 16]);

export interface ChannelIndex {
  byId: Map<string, DiscordChannel>;
  parentNameById: Map<string, string>;
}

export interface MessageLocation {
  guildId?: string;
  channelId: string;
  channelName?: string;
  author?: string;
  timestamp?: string;
  jumpUrl: string;
}

export function channelTypeName(type: number): string {
  return CHANNEL_TYPES[type] || `type_${type}`;
}

export function isMessageChannel(channel: DiscordChannel): boolean {
  return MESSAGE_CHANNEL_TYPES.has(channel.type);
}

export function buildChannelIndex(channels: DiscordChannel[]): ChannelIndex {
  const byId = new Map(channels.map((channel) => [channel.id, channel]));
  const parentNameById = new Map<string, string>();

  for (const channel of channels) {
    if (channel.type === 4 && channel.name) {
      parentNameById.set(channel.id, channel.name);
    }
  }

  return { byId, parentNameById };
}

export function displayChannelName(channel?: DiscordChannel, index?: ChannelIndex): string | undefined {
  if (!channel?.name) {
    return undefined;
  }

  const parentName = channel.parent_id ? index?.parentNameById.get(channel.parent_id) : undefined;
  return parentName ? `${parentName} / #${channel.name}` : `#${channel.name}`;
}

export function displayUser(user?: DiscordUser): string | undefined {
  if (!user) {
    return undefined;
  }

  const name = user.global_name || user.username || "unknown";
  return `${name} (${user.id})${user.bot ? " [bot]" : ""}`;
}

export function jumpUrl(message: Pick<DiscordMessage, "id" | "channel_id" | "guild_id">, fallbackGuildId?: string): string {
  const guild = message.guild_id || fallbackGuildId || "@me";
  return `https://discord.com/channels/${guild}/${message.channel_id}/${message.id}`;
}

export function compactWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function truncate(value: string, maxLength: number): string {
  if (value.length <= maxLength) {
    return value;
  }

  return `${value.slice(0, Math.max(0, maxLength - 1))}…`;
}

export function messageSnippet(message: DiscordMessage, maxLength = 500): string {
  const content = compactWhitespace(message.content || "");
  if (content) {
    return truncate(content, maxLength);
  }

  const parts: string[] = [];
  if (message.attachments?.length) {
    parts.push(`attachments: ${message.attachments.map((item) => item.filename).join(", ")}`);
  }

  if (message.embeds?.length) {
    parts.push(`embeds: ${message.embeds.map((embed) => embed.title || embed.url || embed.type || "embed").join(", ")}`);
  }

  return parts.length ? `[no text content; ${truncate(parts.join("; "), maxLength)}]` : "[no text content]";
}

export function messageTimestamp(message: DiscordMessage): string | undefined {
  return message.timestamp || snowflakeToIso(message.id);
}

export function describeMessageLocation(
  message: DiscordMessage,
  channel?: DiscordChannel,
  index?: ChannelIndex,
  fallbackGuildId?: string
): MessageLocation {
  return {
    guildId: message.guild_id || fallbackGuildId,
    channelId: message.channel_id,
    channelName: displayChannelName(channel, index),
    author: displayUser(message.author),
    timestamp: messageTimestamp(message),
    jumpUrl: jumpUrl(message, fallbackGuildId)
  };
}

export function formatMessage(
  message: DiscordMessage,
  channel?: DiscordChannel,
  index?: ChannelIndex,
  fallbackGuildId?: string,
  options: { includeContent?: boolean; number?: number } = {}
): string {
  const location = describeMessageLocation(message, channel, index, fallbackGuildId);
  const heading = options.number ? `${options.number}.` : "-";
  const channelPart = location.channelName ? `${location.channelName} (${location.channelId})` : location.channelId;
  const authorPart = location.author || "unknown author";
  const timestamp = location.timestamp || "unknown time";
  const edited = message.edited_timestamp ? " edited" : "";
  const pinned = message.pinned ? " pinned" : "";
  const flags = [edited, pinned].filter(Boolean).join(",");
  const flagText = flags ? ` [${flags.trim()}]` : "";
  const lines = [
    `${heading} ${timestamp}${flagText}`,
    `   location: ${channelPart}`,
    `   author: ${authorPart}`,
    `   jump: ${location.jumpUrl}`
  ];

  if (options.includeContent ?? true) {
    lines.push(`   snippet: ${messageSnippet(message)}`);
  }

  if (message.attachments?.length) {
    lines.push(`   attachments: ${message.attachments.map((item) => item.filename).join(", ")}`);
  }

  return lines.join("\n");
}

export function formatChannel(channel: DiscordChannel, index: ChannelIndex): string {
  const name = displayChannelName(channel, index) || "(unnamed)";
  const parts = [
    `${name}`,
    `id=${channel.id}`,
    `type=${channelTypeName(channel.type)}`
  ];

  if (channel.nsfw) {
    parts.push("nsfw=true");
  }

  if (channel.topic) {
    parts.push(`topic="${truncate(compactWhitespace(channel.topic), 160)}"`);
  }

  return `- ${parts.join(" | ")}`;
}
