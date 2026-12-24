"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { decisionEmbed, publishSuggestionDiscordDisposition } = require("./support-suggestion-discord-disposition");

const at = new Date("2026-03-05T12:00:00Z");
const suggestion = {
  issueNumber: 42, status: "not_implementing", title: "Greater leverage", createdAt: at,
  discordMessageId: "123",
};
const entry = { at, status: suggestion.status, publicUpdate: "This proposal is outside the current roadmap." };
const webhook = {
  gameOrigin: "https://game.test", url: new URL("https://discord.com/api/webhooks/1/test?wait=true"),
  channelId: "22",
};
const originalUrl = "https://discord.com/channels/1/22/123";

function setup({ claimCount = 1, sendStatus = 200, discordUrl = originalUrl } = {}) {
  const writes = [];
  const requests = [];
  const args = {
    suggestions: {
      updateOne: async (filter, update, options) => {
        writes.push({ filter, update, options });
        return { modifiedCount: writes.length === 1 ? claimCount : 1 };
      },
    },
    suggestion,
    entry,
    webhook,
    now: at,
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      if (init.method === "POST") {
        return { ok: sendStatus === 200, status: sendStatus, json: async () => ({ id: "987", channel_id: "22" }) };
      }
      return { ok: true, json: async () => ({ ...suggestion, createdAt: at.toISOString(), discordUrl }) };
    },
  };
  return { args, writes, requests };
}

test("labels each supported status on the existing Suggestions app card", () => {
  for (const [status, label] of [
    ["planned", "Planned"], ["in_progress", "In progress"], ["not_implementing", "Not implementing"],
  ]) {
    const card = decisionEmbed(suggestion, { ...entry, status }, "https://game.test/feedback/42", originalUrl);
    assert.equal(card.title, `${label}: S#42`);
    assert.equal(card.fields[0].value, entry.publicUpdate);
    assert.equal(card.url, "https://game.test/feedback/42");
  }
});

test("claims one verified decision, posts via the webhook, and saves the message receipt", async () => {
  const { args, writes, requests } = setup();
  assert.deepEqual(await publishSuggestionDiscordDisposition(args), { status: "posted", messageId: "987" });
  assert.equal(writes.length, 2);
  assert.equal(writes[1].update.$set["statusHistory.$[event].discordDisposition"].messageId, "987");
  const payload = JSON.parse(requests[1].init.body);
  assert.deepEqual(payload.allowed_mentions, { parse: [] });
  assert.equal(payload.embeds[0].title, "Not implementing: S#42");
});

test("leaves an existing in-flight claim alone", async () => {
  const { args, requests } = setup({ claimCount: 0 });
  assert.deepEqual(await publishSuggestionDiscordDisposition(args), { status: "already_claimed" });
  assert.equal(requests.length, 1);
});

test("releases a claim when Discord explicitly declines delivery", async () => {
  const { args, writes } = setup({ sendStatus: 429 });
  assert.deepEqual(await publishSuggestionDiscordDisposition(args), { status: "rejected", httpStatus: 429 });
  assert.equal(writes[1].update.$unset["statusHistory.$[event].discordDisposition"], "");
});

test("requires the game to confirm the original message in the configured channel", async () => {
  const { args, writes } = setup({ discordUrl: "https://discord.com/channels/1/55/123" });
  assert.deepEqual(await publishSuggestionDiscordDisposition(args), { status: "unverified_discord_post" });
  assert.equal(writes.length, 0);
});
