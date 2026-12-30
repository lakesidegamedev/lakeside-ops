"use strict";
// Everything written to a player is posted by Andy. The game's own bot keeps the
// ticket form, its buttons and the channels, and never speaks in a conversation.
// There is no fallback: a message under the wrong name is worse than a retry.
const MISSING = "Andy's Discord account is not set up on this server";

function andyToken(env = process.env) {
  return String(env.ANDY_DISCORD_BOT_TOKEN || "").trim();
}

module.exports = { andyToken, MISSING };
