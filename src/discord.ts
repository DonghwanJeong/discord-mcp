import type {
  ActiveThreadsResponse,
  DiscordApiErrorBody,
  DiscordChannel,
  DiscordCurrentUser,
  DiscordGuild,
  DiscordMessage,
  DiscordSearchResponse
} from "./types.js";

interface RequestOptions {
  query?: Record<string, string | number | boolean | Array<string | number | boolean> | undefined>;
  retry429?: number;
}

export interface DiscordClientConfig {
  token?: string;
  apiBase: string;
  requestTimeoutMs: number;
}

export class DiscordApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly path: string,
    public readonly body?: DiscordApiErrorBody | string
  ) {
    super(formatDiscordError(status, path, body));
  }
}

export class DiscordIndexingError extends Error {
  constructor(
    public readonly retryAfterSeconds: number,
    public readonly documentsIndexed?: number
  ) {
    super(`Discord search index is not ready. Retry after ${retryAfterSeconds}s.`);
  }
}

export class DiscordConfigError extends Error {}

function formatDiscordError(status: number, path: string, body?: DiscordApiErrorBody | string): string {
  if (typeof body === "string") {
    return body ? `Discord API ${status} for ${path}: ${body}` : `Discord API ${status} for ${path}`;
  }

  const message = body?.message ? `: ${body.message}` : "";
  const code = body?.code ? ` (code ${body.code})` : "";
  return `Discord API ${status} for ${path}${message}${code}`;
}

function appendQuery(url: URL, query?: RequestOptions["query"]): void {
  if (!query) {
    return;
  }

  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) {
      continue;
    }

    const values = Array.isArray(value) ? value : [value];
    for (const item of values) {
      url.searchParams.append(key, String(item));
    }
  }
}

async function readResponseBody(response: Response): Promise<DiscordApiErrorBody | string | undefined> {
  const text = await response.text();
  if (!text) {
    return undefined;
  }

  try {
    return JSON.parse(text) as DiscordApiErrorBody;
  } catch {
    return text;
  }
}

function retryAfterMs(response: Response, body?: DiscordApiErrorBody | string): number {
  if (typeof body === "object" && body?.retry_after !== undefined) {
    return Math.ceil(body.retry_after * 1000);
  }

  const header = response.headers.get("retry-after");
  if (header) {
    const seconds = Number.parseFloat(header);
    if (Number.isFinite(seconds)) {
      return Math.ceil(seconds * 1000);
    }
  }

  return 1000;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class DiscordClient {
  constructor(private readonly config: DiscordClientConfig) {}

  private assertConfigured(): string {
    if (!this.config.token) {
      throw new DiscordConfigError("DISCORD_BOT_TOKEN is not set.");
    }

    return this.config.token;
  }

  private async request<T>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
    const token = this.assertConfigured();
    const retry429 = options.retry429 ?? 2;
    const url = new URL(`${this.config.apiBase}${path}`);
    appendQuery(url, options.query);

    for (let attempt = 0; ; attempt += 1) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), this.config.requestTimeoutMs);

      try {
        const response = await fetch(url, {
          method,
          headers: {
            Authorization: `Bot ${token}`,
            Accept: "application/json",
            "User-Agent": "discord-message-finder-mcp/0.1.0"
          },
          signal: controller.signal
        });

        const body = await readResponseBody(response);

        if (response.status === 202 && typeof body === "object") {
          throw new DiscordIndexingError(body.retry_after ?? 2, body.documents_indexed);
        }

        if (response.status === 429 && attempt < retry429) {
          await delay(retryAfterMs(response, body) + 100);
          continue;
        }

        if (!response.ok) {
          throw new DiscordApiError(response.status, path, body);
        }

        return body as T;
      } catch (error) {
        if (error instanceof DiscordApiError || error instanceof DiscordIndexingError) {
          throw error;
        }

        if (error instanceof Error && error.name === "AbortError") {
          throw new Error(`Discord API request timed out after ${this.config.requestTimeoutMs}ms: ${path}`);
        }

        throw error;
      } finally {
        clearTimeout(timeout);
      }
    }
  }

  getCurrentUser(): Promise<DiscordCurrentUser> {
    return this.request<DiscordCurrentUser>("GET", "/users/@me");
  }

  getGuild(guildId: string): Promise<DiscordGuild> {
    return this.request<DiscordGuild>("GET", `/guilds/${guildId}`, {
      query: {
        with_counts: true
      }
    });
  }

  getGuildChannels(guildId: string): Promise<DiscordChannel[]> {
    return this.request<DiscordChannel[]>("GET", `/guilds/${guildId}/channels`);
  }

  getActiveGuildThreads(guildId: string): Promise<ActiveThreadsResponse> {
    return this.request<ActiveThreadsResponse>("GET", `/guilds/${guildId}/threads/active`);
  }

  getChannel(channelId: string): Promise<DiscordChannel> {
    return this.request<DiscordChannel>("GET", `/channels/${channelId}`);
  }

  getChannelMessage(channelId: string, messageId: string): Promise<DiscordMessage> {
    return this.request<DiscordMessage>("GET", `/channels/${channelId}/messages/${messageId}`);
  }

  getChannelMessages(
    channelId: string,
    query: {
      limit?: number;
      before?: string;
      after?: string;
      around?: string;
    }
  ): Promise<DiscordMessage[]> {
    return this.request<DiscordMessage[]>("GET", `/channels/${channelId}/messages`, { query });
  }

  searchGuildMessages(
    guildId: string,
    query: Record<string, string | number | boolean | Array<string | number | boolean> | undefined>
  ): Promise<DiscordSearchResponse> {
    return this.request<DiscordSearchResponse>("GET", `/guilds/${guildId}/messages/search`, { query });
  }
}
