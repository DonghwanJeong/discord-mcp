import { isMessageChannel } from "./format.js";
import type { DiscordChannel, DiscordMessage } from "./types.js";

export type MatchMode = "all_terms" | "any_term" | "phrase" | "regex";

export interface LocalMatch {
  message: DiscordMessage;
  score: number;
}

function tokenize(query: string): string[] {
  return query
    .split(/\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

export function channelMatchesName(channel: DiscordChannel, query?: string): boolean {
  if (!query) {
    return true;
  }

  const haystack = `${channel.name || ""} ${channel.topic || ""}`.toLowerCase();
  return haystack.includes(query.toLowerCase());
}

export function eligibleChannels(
  channels: DiscordChannel[],
  options: {
    channelIds?: string[];
    channelNameQuery?: string;
    includeThreads?: boolean;
  }
): DiscordChannel[] {
  const wanted = options.channelIds ? new Set(options.channelIds) : undefined;

  return channels.filter((channel) => {
    if (!isMessageChannel(channel)) {
      return false;
    }

    if (!options.includeThreads && [10, 11, 12].includes(channel.type)) {
      return false;
    }

    if (wanted && !wanted.has(channel.id)) {
      return false;
    }

    return channelMatchesName(channel, options.channelNameQuery);
  });
}

export function matchMessage(
  message: DiscordMessage,
  query: string,
  mode: MatchMode,
  caseSensitive: boolean
): LocalMatch | null {
  const rawContent = message.content || "";
  const content = caseSensitive ? rawContent : rawContent.toLowerCase();
  const normalizedQuery = caseSensitive ? query : query.toLowerCase();

  if (!normalizedQuery.trim()) {
    return null;
  }

  if (mode === "regex") {
    let regex: RegExp;
    try {
      regex = new RegExp(query, caseSensitive ? "u" : "iu");
    } catch (error) {
      throw new Error(`Invalid regex: ${error instanceof Error ? error.message : String(error)}`);
    }

    const match = regex.exec(rawContent);
    return match ? { message, score: 100 + (match[0]?.length || 0) } : null;
  }

  if (mode === "phrase") {
    return content.includes(normalizedQuery) ? { message, score: 100 + normalizedQuery.length } : null;
  }

  const terms = tokenize(normalizedQuery);
  if (terms.length === 0) {
    return null;
  }

  const hits = terms.filter((term) => content.includes(term));
  const matched = mode === "all_terms" ? hits.length === terms.length : hits.length > 0;

  if (!matched) {
    return null;
  }

  const phraseBonus = content.includes(normalizedQuery) ? 50 : 0;
  return { message, score: hits.length * 10 + phraseBonus };
}

export function rankMatches(matches: LocalMatch[]): LocalMatch[] {
  return [...matches].sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }

    return BigInt(b.message.id) > BigInt(a.message.id) ? 1 : -1;
  });
}
