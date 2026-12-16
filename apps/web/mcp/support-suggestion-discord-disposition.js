"use strict";

const LABELS = new Map([
  ["planned", "Planned"],
  ["in_progress", "In progress"],
  ["not_implementing", "Not implementing"],
]);

function isDiscordSuggestionDisposition(status) {
  return LABELS.has(status);
}

function decisionEmbed(suggestion, entry, detailUrl, originalUrl) {
  return {
    title: `${LABELS.get(entry.status)}: S#${suggestion.issueNumber}`,
    description: `**${suggestion.title.slice(0, 500)}**`,
    color: 0x9b59b6,
    url: detailUrl,
    fields: [
      { name: "Decision", value: entry.publicUpdate.slice(0, 1024) },
      { name: "Details", value: `[View the suggestion](${detailUrl})` },
      ...(originalUrl ? [{ name: "Original post", value: `[View on Discord](${originalUrl})` }] : []),
    ],
    footer: { text: "A House Divided, player suggestions" },
    timestamp: new Date(entry.at).toISOString(),
  };
}

async function resolveSuggestionWebhook({
  db,
  fetchImpl = fetch,
  gameApi = process.env.AHD_GAME_API_URL || "https://www.ahousedividedgame.com",
  botApiKey = process.env.DISCORD_BOT_API_KEY,
}) {
  if (!botApiKey) return null;
  const gameOrigin = new URL(gameApi).origin;
  const channelResponse = await fetchImpl(`${gameOrigin}/api/discord-bot/channel-config`, {
    headers: { "X-Bot-Token": botApiKey },
    signal: AbortSignal.timeout(8000),
  });
  if (!channelResponse.ok) return null;
  const { suggestionsChannelId } = await channelResponse.json();
  if (!suggestionsChannelId) return null;

  const config = await db.collection("gameConfig").findOne(
    { _id: "default" },
    { projection: { discordSuggestionsWebhookUrl: 1 } },
  );
  if (!config?.discordSuggestionsWebhookUrl) return null;
  const url = new URL(config.discordSuggestionsWebhookUrl);
  if (url.protocol !== "https:" || !["discord.com", "discordapp.com"].includes(url.hostname) ||
      !url.pathname.startsWith("/api/webhooks/")) return null;
  const infoResponse = await fetchImpl(url, { signal: AbortSignal.timeout(8000) });
  if (!infoResponse.ok) return null;
  const info = await infoResponse.json();
  if (info.channel_id !== suggestionsChannelId) return null;

  url.searchParams.set("wait", "true");
  return { gameOrigin, url, channelId: suggestionsChannelId };
}

async function publishSuggestionDiscordDisposition({
  suggestions, suggestion, entry, webhook, fetchImpl = fetch, now = new Date(),
  publicCopy = entry.publicUpdate,
}) {
  if (!isDiscordSuggestionDisposition(entry.status) || !publicCopy?.trim() ||
      entry.event || suggestion.status !== entry.status) return { status: "skipped" };
  if (entry.discordDisposition?.messageId) {
    return { status: "already_posted", messageId: entry.discordDisposition.messageId };
  }
  if (!webhook) return { status: "no_webhook" };

  const detailUrl = `${webhook.gameOrigin}/feedback/${suggestion.issueNumber}`;
  const publicResponse = await fetchImpl(`${webhook.gameOrigin}/api/suggestions/public/${suggestion.issueNumber}`, {
    signal: AbortSignal.timeout(8000),
  });
  if (!publicResponse.ok) return { status: "unverified_suggestion" };
  const publicSuggestion = await publicResponse.json();
  if (publicSuggestion.status !== entry.status ||
      publicSuggestion.title !== suggestion.title ||
      publicSuggestion.createdAt !== new Date(suggestion.createdAt).toISOString()) {
    return { status: "unverified_suggestion" };
  }
  const originalUrl = publicSuggestion.discordUrl;
  const originParts = typeof originalUrl === "string" &&
    originalUrl.startsWith("https://discord.com/channels/")
    ? new URL(originalUrl).pathname.split("/")
    : [];
  if (originParts[3] !== webhook.channelId || originParts[4] !== suggestion.discordMessageId) {
    return { status: "unverified_discord_post" };
  }

  const copyField = entry.publicUpdate === publicCopy ? "publicUpdate" : "note";
  if (entry[copyField] !== publicCopy) return { status: "skipped" };
  const event = { at: entry.at, status: entry.status, [copyField]: publicCopy };
  const key = { issueNumber: suggestion.issueNumber, status: entry.status };
  const arrayFilters = [{ "event.at": entry.at, "event.status": entry.status, [`event.${copyField}`]: publicCopy }];
  const claimPath = "statusHistory.$[event].discordDisposition";
  const claim = await suggestions.updateOne(
    { ...key, statusHistory: { $elemMatch: { ...event, discordDisposition: { $exists: false } } } },
    { $set: { [claimPath]: { claimedAt: now } } },
    { arrayFilters: [{ ...arrayFilters[0], "event.discordDisposition": { $exists: false } }] },
  );
  if (claim.modifiedCount !== 1) return { status: "already_claimed" };

  const claimed = [{ ...arrayFilters[0], "event.discordDisposition.claimedAt": now }];
  let response;
  try {
    response = await fetchImpl(webhook.url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        embeds: [decisionEmbed(suggestion, { ...entry, publicUpdate: publicCopy }, detailUrl, originalUrl)],
        allowed_mentions: { parse: [] },
      }),
      signal: AbortSignal.timeout(12000),
    });
  } catch {
    return { status: "unconfirmed" };
  }
  if (!response.ok) {
    if (response.status < 500) {
      await suggestions.updateOne(
        { issueNumber: suggestion.issueNumber },
        { $unset: { [claimPath]: "" } },
        { arrayFilters: claimed },
      );
    }
    return { status: response.status < 500 ? "rejected" : "unconfirmed", httpStatus: response.status };
  }
  const posted = await response.json().catch(() => null);
  if (typeof posted?.id !== "string" || posted.channel_id !== webhook.channelId) {
    return { status: "unconfirmed" };
  }
  const receipt = await suggestions.updateOne(
    { issueNumber: suggestion.issueNumber },
    { $set: { [claimPath]: { claimedAt: now, postedAt: new Date(), messageId: posted.id } } },
    { arrayFilters: claimed },
  );
  return { status: receipt.modifiedCount === 1 ? "posted" : "unconfirmed", messageId: posted.id };
}

module.exports = {
  decisionEmbed, isDiscordSuggestionDisposition, publishSuggestionDiscordDisposition, resolveSuggestionWebhook,
};
