import assert from "node:assert/strict";
import test from "node:test";
import { messageSnippet } from "../build/format.js";
import { snowflakeToIso, timestampToSnowflake } from "../build/snowflake.js";
import { parseDiscordMessageUrl } from "../build/url.js";

test("parseDiscordMessageUrl extracts guild, channel, and message IDs", () => {
  assert.deepEqual(
    parseDiscordMessageUrl("https://discord.com/channels/123456789012345678/223456789012345678/323456789012345678"),
    {
      guildId: "123456789012345678",
      channelId: "223456789012345678",
      messageId: "323456789012345678"
    }
  );
});

test("parseDiscordMessageUrl supports DM URLs", () => {
  assert.deepEqual(
    parseDiscordMessageUrl("https://discord.com/channels/@me/223456789012345678/323456789012345678"),
    {
      guildId: undefined,
      channelId: "223456789012345678",
      messageId: "323456789012345678"
    }
  );
});

test("timestampToSnowflake creates parseable snowflakes", () => {
  const id = timestampToSnowflake("2024-01-01T00:00:00.000Z", "min");
  assert.equal(snowflakeToIso(id), "2024-01-01T00:00:00.000Z");
});

test("messageSnippet falls back to attachment names", () => {
  assert.equal(
    messageSnippet({
      id: "323456789012345678",
      channel_id: "223456789012345678",
      attachments: [{ id: "423456789012345678", filename: "report.pdf" }]
    }),
    "[no text content; attachments: report.pdf]"
  );
});
