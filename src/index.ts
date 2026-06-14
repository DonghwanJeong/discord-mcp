#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { loadConfig, resolveGuildId } from "./config.js";
import { DiscordApiError, DiscordClient, DiscordConfigError, DiscordIndexingError } from "./discord.js";
import {
  buildChannelIndex,
  describeMessageLocation,
  formatChannel,
  formatMessage,
  isMessageChannel
} from "./format.js";
import { eligibleChannels, matchMessage, rankMatches } from "./search.js";
import { isSnowflake, timestampToSnowflake } from "./snowflake.js";
import type { DiscordChannel, DiscordMessage } from "./types.js";
import { parseDiscordMessageUrl } from "./url.js";

const config = loadConfig();
const discord = new DiscordClient({
  token: config.token,
  apiBase: config.apiBase,
  requestTimeoutMs: config.requestTimeoutMs
});

const server = new McpServer({
  name: "discord-message-finder",
  version: "0.1.0"
});

const snowflakeSchema = z.string().regex(/^\d{16,20}$/, "Must be a Discord snowflake.");
const optionalGuildSchema = snowflakeSchema.optional().describe("Discord guild/server ID. Uses DISCORD_DEFAULT_GUILD_ID when omitted.");
const isoTimestampSchema = z.string().datetime({ offset: true }).or(z.string().datetime()).optional();

const hasFilterSchema = z.enum([
  "image",
  "sound",
  "video",
  "file",
  "sticker",
  "embed",
  "link",
  "poll",
  "snapshot",
  "-image",
  "-sound",
  "-video",
  "-file",
  "-sticker",
  "-embed",
  "-link",
  "-poll",
  "-snapshot"
]);

const authorTypeSchema = z.enum(["user", "bot", "webhook", "-user", "-bot", "-webhook"]);

function textResponse(text: string) {
  return {
    content: [
      {
        type: "text" as const,
        text
      }
    ]
  };
}

function errorText(error: unknown): string {
  if (error instanceof DiscordConfigError) {
    return `Configuration error: ${error.message}`;
  }

  if (error instanceof DiscordIndexingError) {
    const indexed = error.documentsIndexed !== undefined ? ` documents_indexed=${error.documentsIndexed}.` : "";
    return `Discord search index is not ready. Retry after ${error.retryAfterSeconds}s.${indexed}`;
  }

  if (error instanceof DiscordApiError) {
    return error.message;
  }

  return error instanceof Error ? error.message : String(error);
}

async function runTool(operation: () => Promise<string>) {
  try {
    return textResponse(await operation());
  } catch (error) {
    return textResponse(errorText(error));
  }
}

async function channelIndexForGuild(guildId: string, includeActiveThreads = true) {
  const channels = await discord.getGuildChannels(guildId);

  if (includeActiveThreads) {
    try {
      const activeThreads = await discord.getActiveGuildThreads(guildId);
      channels.push(...activeThreads.threads);
    } catch (error) {
      // Active threads are helpful context, but channel listing/search should still work without them.
      console.error(`Failed to fetch active threads for guild ${guildId}: ${errorText(error)}`);
    }
  }

  return {
    channels,
    index: buildChannelIndex(channels)
  };
}

function resolveMessageLocator(input: {
  message_url?: string;
  guild_id?: string;
  channel_id?: string;
  message_id?: string;
}): { guildId?: string; channelId: string; messageId: string } {
  if (input.message_url) {
    const parsed = parseDiscordMessageUrl(input.message_url);
    if (!parsed) {
      throw new Error("message_url must be a Discord message URL like https://discord.com/channels/{guild}/{channel}/{message}.");
    }

    return {
      guildId: input.guild_id || parsed.guildId,
      channelId: parsed.channelId,
      messageId: parsed.messageId
    };
  }

  if (!input.channel_id || !input.message_id) {
    throw new Error("Provide either message_url or both channel_id and message_id.");
  }

  return {
    guildId: input.guild_id,
    channelId: input.channel_id,
    messageId: input.message_id
  };
}

function flattenSearchMessages(groups: DiscordMessage[][]): DiscordMessage[] {
  const seen = new Set<string>();
  const messages: DiscordMessage[] = [];

  for (const group of groups || []) {
    for (const message of group) {
      if (!seen.has(message.id)) {
        seen.add(message.id);
        messages.push(message);
      }
    }
  }

  return messages;
}

function buildNativeSearchQuery(input: {
  query?: string;
  channel_ids?: string[];
  author_types?: string[];
  author_ids?: string[];
  mentions?: string[];
  mentions_role_ids?: string[];
  replied_to_user_ids?: string[];
  replied_to_message_ids?: string[];
  pinned?: boolean;
  has?: string[];
  link_hostnames?: string[];
  attachment_filenames?: string[];
  attachment_extensions?: string[];
  before_message_id?: string;
  after_message_id?: string;
  before_timestamp?: string;
  after_timestamp?: string;
  sort_by?: "timestamp" | "relevance";
  sort_order?: "asc" | "desc";
  include_nsfw?: boolean;
  limit?: number;
  offset?: number;
  slop?: number;
}) {
  const maxId = input.before_message_id || (input.before_timestamp ? timestampToSnowflake(input.before_timestamp, "max") : undefined);
  const minId = input.after_message_id || (input.after_timestamp ? timestampToSnowflake(input.after_timestamp, "min") : undefined);

  return {
    content: input.query,
    channel_id: input.channel_ids,
    author_type: input.author_types,
    author_id: input.author_ids,
    mentions: input.mentions,
    mentions_role_id: input.mentions_role_ids,
    replied_to_user_id: input.replied_to_user_ids,
    replied_to_message_id: input.replied_to_message_ids,
    pinned: input.pinned,
    has: input.has,
    link_hostname: input.link_hostnames,
    attachment_filename: input.attachment_filenames,
    attachment_extension: input.attachment_extensions,
    max_id: maxId,
    min_id: minId,
    sort_by: input.sort_by,
    sort_order: input.sort_order,
    include_nsfw: input.include_nsfw,
    limit: input.limit,
    offset: input.offset,
    slop: input.slop
  };
}

async function fetchChannelMessagesPaginated(channelId: string, limit: number, before?: string): Promise<DiscordMessage[]> {
  const messages: DiscordMessage[] = [];
  let cursor = before;

  while (messages.length < limit) {
    const batchLimit = Math.min(100, limit - messages.length);
    const batch = await discord.getChannelMessages(channelId, {
      limit: batchLimit,
      before: cursor
    });

    if (batch.length === 0) {
      break;
    }

    messages.push(...batch);
    cursor = batch[batch.length - 1]?.id;

    if (batch.length < batchLimit || !cursor) {
      break;
    }
  }

  return messages;
}

function sortMessagesChronologically(messages: DiscordMessage[]): DiscordMessage[] {
  return [...messages].sort((a, b) => {
    if (BigInt(a.id) === BigInt(b.id)) {
      return 0;
    }

    return BigInt(a.id) < BigInt(b.id) ? -1 : 1;
  });
}

server.registerTool(
  "check_discord_access",
  {
    description: "Check whether the Discord bot token works and whether a guild can be read.",
    inputSchema: {
      guild_id: optionalGuildSchema
    }
  },
  async (input) =>
    runTool(async () => {
      const user = await discord.getCurrentUser();
      const lines = [
        `Token works as: ${user.global_name || user.username || "unknown"} (${user.id})${user.bot ? " [bot]" : ""}`,
        `API base: ${config.apiBase}`
      ];

      if (input.guild_id || config.defaultGuildId) {
        const guildId = resolveGuildId(config, input.guild_id);
        const guild = await discord.getGuild(guildId);
        const channels = await discord.getGuildChannels(guildId);
        const readableCandidates = channels.filter(isMessageChannel);
        lines.push(`Guild: ${guild.name} (${guild.id})`);
        lines.push(`Channels visible to bot: ${channels.length} total, ${readableCandidates.length} message-capable candidates.`);
      } else {
        lines.push("No guild checked. Provide guild_id or set DISCORD_DEFAULT_GUILD_ID.");
      }

      lines.push("Needed permissions for useful results: View Channel + Read Message History in target channels.");
      lines.push("Needed application setting for content search/results: MESSAGE CONTENT INTENT.");
      return lines.join("\n");
    })
);

server.registerTool(
  "list_guild_channels",
  {
    description: "List Discord guild channels and active threads so the assistant can identify where to search.",
    inputSchema: {
      guild_id: optionalGuildSchema,
      include_active_threads: z.boolean().default(true),
      only_message_channels: z.boolean().default(true),
      name_query: z.string().min(1).max(100).optional().describe("Optional case-insensitive match against channel name or topic.")
    }
  },
  async (input) =>
    runTool(async () => {
      const guildId = resolveGuildId(config, input.guild_id);
      const { channels, index } = await channelIndexForGuild(guildId, input.include_active_threads);
      const filtered = channels
        .filter((channel) => !input.only_message_channels || isMessageChannel(channel))
        .filter((channel) => {
          if (!input.name_query) {
            return true;
          }

          const haystack = `${channel.name || ""} ${channel.topic || ""}`.toLowerCase();
          return haystack.includes(input.name_query.toLowerCase());
        })
        .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));

      if (filtered.length === 0) {
        return `No channels matched in guild ${guildId}.`;
      }

      return [`Channels in guild ${guildId} (${filtered.length}):`, ...filtered.map((channel) => formatChannel(channel, index))].join("\n");
    })
);

server.registerTool(
  "search_guild_messages",
  {
    description: "Search Discord guild messages with native Discord search. Best for finding where a past discussion happened.",
    inputSchema: {
      guild_id: optionalGuildSchema,
      query: z.string().min(1).max(1024).optional().describe("Content query. Omit when filtering only by author, attachment, pin, link, etc."),
      channel_ids: z.array(snowflakeSchema).max(500).optional(),
      author_types: z.array(authorTypeSchema).max(3).optional(),
      author_ids: z.array(snowflakeSchema).max(100).optional(),
      mentions: z.array(snowflakeSchema).max(100).optional(),
      mentions_role_ids: z.array(snowflakeSchema).max(100).optional(),
      replied_to_user_ids: z.array(snowflakeSchema).max(100).optional(),
      replied_to_message_ids: z.array(snowflakeSchema).max(100).optional(),
      pinned: z.boolean().optional(),
      has: z.array(hasFilterSchema).max(9).optional(),
      link_hostnames: z.array(z.string().min(1).max(256)).max(100).optional(),
      attachment_filenames: z.array(z.string().min(1).max(1024)).max(100).optional(),
      attachment_extensions: z.array(z.string().min(1).max(256)).max(100).optional(),
      before_message_id: snowflakeSchema.optional(),
      after_message_id: snowflakeSchema.optional(),
      before_timestamp: isoTimestampSchema.describe("ISO timestamp. Converted to Discord max_id."),
      after_timestamp: isoTimestampSchema.describe("ISO timestamp. Converted to Discord min_id."),
      sort_by: z.enum(["timestamp", "relevance"]).default("timestamp"),
      sort_order: z.enum(["asc", "desc"]).default("desc"),
      include_nsfw: z.boolean().default(false),
      limit: z.number().int().min(1).max(25).default(10),
      offset: z.number().int().min(0).max(9975).default(0),
      slop: z.number().int().min(0).max(100).default(2)
    }
  },
  async (input) =>
    runTool(async () => {
      const guildId = resolveGuildId(config, input.guild_id);
      const query = buildNativeSearchQuery(input);
      const [search, channelData] = await Promise.all([
        discord.searchGuildMessages(guildId, query),
        channelIndexForGuild(guildId, true)
      ]);
      const messages = flattenSearchMessages(search.messages);
      const header = [
        `Discord search results for guild ${guildId}`,
        `total_results: ${search.total_results}`,
        `returned: ${messages.length}`,
        `deep_historical_indexing: ${Boolean(search.doing_deep_historical_index)}`
      ];

      if (search.documents_indexed !== undefined) {
        header.push(`documents_indexed: ${search.documents_indexed}`);
      }

      if (messages.length === 0) {
        return `${header.join("\n")}\nNo messages returned. Try a broader query, a smaller offset, or find_in_recent_history.`;
      }

      const formatted = messages.map((message, index) =>
        formatMessage(
          message,
          channelData.index.byId.get(message.channel_id),
          channelData.index,
          guildId,
          { number: index + 1 }
        )
      );

      return [...header, "", ...formatted].join("\n");
    })
);

server.registerTool(
  "find_in_recent_history",
  {
    description: "Scan recent channel history locally. Useful when native Discord search indexing is delayed or a bounded recent search is needed.",
    inputSchema: {
      guild_id: optionalGuildSchema,
      query: z.string().min(1).max(300),
      match_mode: z.enum(["all_terms", "any_term", "phrase", "regex"]).default("all_terms"),
      case_sensitive: z.boolean().default(false),
      channel_ids: z.array(snowflakeSchema).max(50).optional(),
      channel_name_query: z.string().min(1).max(100).optional(),
      include_threads: z.boolean().default(true),
      max_channels: z.number().int().min(1).max(50).default(10),
      messages_per_channel: z.number().int().min(1).max(1000).default(100),
      before_message_id: snowflakeSchema.optional(),
      limit: z.number().int().min(1).max(50).default(10)
    }
  },
  async (input) =>
    runTool(async () => {
      const guildId = resolveGuildId(config, input.guild_id);
      const maxChannels = Math.min(input.max_channels, config.maxScanChannels);
      const messagesPerChannel = Math.min(input.messages_per_channel, config.maxScanMessagesPerChannel);
      const { channels, index } = await channelIndexForGuild(guildId, input.include_threads);
      const candidates = eligibleChannels(channels, {
        channelIds: input.channel_ids,
        channelNameQuery: input.channel_name_query,
        includeThreads: input.include_threads
      }).slice(0, maxChannels);

      if (candidates.length === 0) {
        return `No message-capable channels matched in guild ${guildId}.`;
      }

      const matches = [];
      const errors: string[] = [];

      for (const channel of candidates) {
        try {
          const messages = await fetchChannelMessagesPaginated(channel.id, messagesPerChannel, input.before_message_id);
          for (const message of messages) {
            const match = matchMessage(message, input.query, input.match_mode, input.case_sensitive);
            if (match) {
              matches.push(match);
            }
          }
        } catch (error) {
          errors.push(`${channel.name || channel.id}: ${errorText(error)}`);
        }
      }

      const ranked = rankMatches(matches).slice(0, input.limit);
      const header = [
        `Recent-history scan for guild ${guildId}`,
        `channels_scanned: ${candidates.length}`,
        `messages_per_channel_limit: ${messagesPerChannel}`,
        `matches_found: ${matches.length}`,
        `returned: ${ranked.length}`
      ];

      if (errors.length) {
        header.push(`channel_errors: ${errors.length}`);
      }

      if (ranked.length === 0) {
        const errorDetails = errors.length ? `\n\nSkipped channels:\n${errors.map((item) => `- ${item}`).join("\n")}` : "";
        return `${header.join("\n")}\nNo matching recent messages found.${errorDetails}`;
      }

      const formatted = ranked.map((match, idx) => {
        const channel = index.byId.get(match.message.channel_id);
        return `${formatMessage(match.message, channel, index, guildId, { number: idx + 1 })}\n   local_score: ${match.score}`;
      });

      const errorDetails = errors.length ? ["", "Skipped channels:", ...errors.map((item) => `- ${item}`)] : [];
      return [...header, "", ...formatted, ...errorDetails].join("\n");
    })
);

server.registerTool(
  "locate_message",
  {
    description: "Locate one exact Discord message from a jump URL or channel/message IDs.",
    inputSchema: {
      message_url: z.string().url().optional(),
      guild_id: optionalGuildSchema,
      channel_id: snowflakeSchema.optional(),
      message_id: snowflakeSchema.optional()
    }
  },
  async (input) =>
    runTool(async () => {
      const locator = resolveMessageLocator(input);
      const channel = await discord.getChannel(locator.channelId);
      const guildId = locator.guildId || channel.guild_id;

      if (guildId) {
        resolveGuildId(config, guildId);
      }

      const message = await discord.getChannelMessage(locator.channelId, locator.messageId);
      const index = buildChannelIndex([channel]);
      const location = describeMessageLocation(message, channel, index, guildId);

      return [
        "Message located:",
        `guild_id: ${location.guildId || "@me"}`,
        `channel: ${location.channelName || channel.name || locator.channelId} (${locator.channelId})`,
        `message_id: ${locator.messageId}`,
        `author: ${location.author || "unknown"}`,
        `timestamp: ${location.timestamp || "unknown"}`,
        `jump: ${location.jumpUrl}`,
        "",
        formatMessage(message, channel, index, guildId)
      ].join("\n");
    })
);

server.registerTool(
  "get_message_context",
  {
    description: "Fetch one Discord message plus surrounding messages before and after it.",
    inputSchema: {
      message_url: z.string().url().optional(),
      guild_id: optionalGuildSchema,
      channel_id: snowflakeSchema.optional(),
      message_id: snowflakeSchema.optional(),
      before: z.number().int().min(0).max(50).default(5),
      after: z.number().int().min(0).max(50).default(5)
    }
  },
  async (input) =>
    runTool(async () => {
      const locator = resolveMessageLocator(input);
      const channel = await discord.getChannel(locator.channelId);
      const guildId = locator.guildId || channel.guild_id;

      if (guildId) {
        resolveGuildId(config, guildId);
      }

      const [target, beforeMessages, afterMessages] = await Promise.all([
        discord.getChannelMessage(locator.channelId, locator.messageId),
        input.before > 0
          ? discord.getChannelMessages(locator.channelId, { before: locator.messageId, limit: input.before })
          : Promise.resolve([]),
        input.after > 0
          ? discord.getChannelMessages(locator.channelId, { after: locator.messageId, limit: input.after })
          : Promise.resolve([])
      ]);
      const messages = sortMessagesChronologically([...beforeMessages, target, ...afterMessages]);
      const index = buildChannelIndex([channel]);

      return [
        `Context for ${locator.messageId} in ${channel.name ? `#${channel.name}` : locator.channelId}`,
        `messages_returned: ${messages.length}`,
        "",
        ...messages.map((message, idx) => {
          const marker = message.id === locator.messageId ? " <target>" : "";
          return `${formatMessage(message, channel, index, guildId, { number: idx + 1 })}${marker}`;
        })
      ].join("\n");
    })
);

server.registerTool(
  "read_channel_messages",
  {
    description: "Read messages from a Discord channel with before/after/around pagination.",
    inputSchema: {
      guild_id: optionalGuildSchema,
      channel_id: snowflakeSchema,
      limit: z.number().int().min(1).max(100).default(25),
      before_message_id: snowflakeSchema.optional(),
      after_message_id: snowflakeSchema.optional(),
      around_message_id: snowflakeSchema.optional()
    }
  },
  async (input) =>
    runTool(async () => {
      const boundCount = [input.before_message_id, input.after_message_id, input.around_message_id].filter(Boolean).length;
      if (boundCount > 1) {
        throw new Error("Use only one of before_message_id, after_message_id, or around_message_id.");
      }

      if (input.guild_id) {
        resolveGuildId(config, input.guild_id);
      }

      const channel = await discord.getChannel(input.channel_id);
      const guildId = input.guild_id || channel.guild_id;

      if (guildId) {
        resolveGuildId(config, guildId);
      }

      const messages = await discord.getChannelMessages(input.channel_id, {
        limit: input.limit,
        before: input.before_message_id,
        after: input.after_message_id,
        around: input.around_message_id
      });
      const ordered = sortMessagesChronologically(messages);
      const index = buildChannelIndex([channel]);

      if (ordered.length === 0) {
        return `No messages returned for channel ${input.channel_id}.`;
      }

      return [
        `Messages from ${channel.name ? `#${channel.name}` : input.channel_id}`,
        `returned: ${ordered.length}`,
        "",
        ...ordered.map((message, idx) => formatMessage(message, channel, index, guildId, { number: idx + 1 }))
      ].join("\n");
    })
);

if (config.allowedGuildIds) {
  for (const guildId of config.allowedGuildIds) {
    if (!isSnowflake(guildId)) {
      throw new Error(`Invalid DISCORD_ALLOWED_GUILD_IDS entry: ${guildId}`);
    }
  }
}

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error) => {
  console.error(errorText(error));
  process.exit(1);
});
