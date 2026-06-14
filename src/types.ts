export type Snowflake = string;

export interface DiscordUser {
  id: Snowflake;
  username?: string;
  global_name?: string | null;
  discriminator?: string;
  bot?: boolean;
}

export interface DiscordAttachment {
  id: Snowflake;
  filename: string;
  size?: number;
  url?: string;
  content_type?: string;
}

export interface DiscordEmbed {
  title?: string;
  description?: string;
  url?: string;
  type?: string;
  provider?: {
    name?: string;
    url?: string;
  };
}

export interface DiscordMessage {
  id: Snowflake;
  channel_id: Snowflake;
  guild_id?: Snowflake;
  author?: DiscordUser;
  content?: string;
  timestamp?: string;
  edited_timestamp?: string | null;
  pinned?: boolean;
  mention_everyone?: boolean;
  attachments?: DiscordAttachment[];
  embeds?: DiscordEmbed[];
  mentions?: DiscordUser[];
  referenced_message?: DiscordMessage | null;
}

export interface DiscordChannel {
  id: Snowflake;
  type: number;
  guild_id?: Snowflake;
  name?: string | null;
  topic?: string | null;
  parent_id?: Snowflake | null;
  position?: number;
  nsfw?: boolean;
  last_message_id?: Snowflake | null;
  owner_id?: Snowflake;
  thread_metadata?: {
    archived?: boolean;
    archive_timestamp?: string;
    locked?: boolean;
  };
}

export interface DiscordGuild {
  id: Snowflake;
  name: string;
  approximate_member_count?: number;
  approximate_presence_count?: number;
}

export interface DiscordCurrentUser extends DiscordUser {
  verified?: boolean;
  mfa_enabled?: boolean;
}

export interface DiscordSearchResponse {
  doing_deep_historical_index?: boolean;
  documents_indexed?: number;
  total_results: number;
  messages: DiscordMessage[][];
  threads?: DiscordChannel[];
}

export interface ActiveThreadsResponse {
  threads: DiscordChannel[];
  members?: unknown[];
}

export interface DiscordApiErrorBody {
  message?: string;
  code?: number;
  retry_after?: number;
  documents_indexed?: number;
}
