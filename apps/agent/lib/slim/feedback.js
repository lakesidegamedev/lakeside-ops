"use strict";

const fs = require("node:fs");
const http = require("node:http");
const { parseRecorded, holdsRow } = require("../operator/feedback");

const ROUTE = "/api/summon/feedback";
const RETAIN_MS = 180 * 86400000;
const snowflake = (value) => typeof value === "string" && /^\d{17,20}$/.test(value);

function createFeedbackServer({ file, discord, identity, describeAnswer = () => ({}), staffIds = [], now = Date.now, log = () => {} }) {
  let votes = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  const staff = new Set(staffIds);
  let recent = [];
  let active = 0;

  async function record(token) {
    const { botId, guildId } = await identity();
    if (!snowflake(botId) || !snowflake(guildId)) return 503;
    let reply;
    try { reply = await discord("GET", `/webhooks/${botId}/${token}/messages/@original`); }
    catch { return 422; }
    const interaction = reply?.interaction_metadata;
    const userId = interaction?.user?.id;
    const messageId = interaction?.interacted_message_id || interaction?.triggering_interaction_metadata?.interacted_message_id;
    const channelId = reply?.channel_id;
    const parsed = parseRecorded(String(reply?.content || "").replace(/^Saving feedback: /, "Thanks, feedback recorded: "));
    if (reply?.author?.id !== botId || ![userId, messageId, channelId].every(snowflake) || !parsed) return 422;

    const [answer, channel] = await Promise.all([
      discord("GET", `/channels/${channelId}/messages/${messageId}`),
      discord("GET", `/channels/${channelId}`),
    ]);
    const ticket = Number(/-(\d+)$/.exec(channel?.name || "")?.[1]);
    if (channel?.guild_id !== guildId || !Number.isSafeInteger(ticket) || ticket < 1 || answer?.id !== messageId || !holdsRow(answer, botId)) return 404;

    const at = now();
    const key = `${messageId}:${userId}`;
    const vote = {
      ...describeAnswer(ticket, messageId),
      messageId, channelId, ticket, userId,
      voter: staff.has(userId) ? "staff" : "player",
      vote: parsed.vote, reason: parsed.reason, at,
    };
    const next = Object.fromEntries(Object.entries(votes).filter(([, entry]) => at - entry.at < RETAIN_MS));
    next[key] = vote;
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(next) + "\n", { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
    votes = next;
    return 200;
  }

  return http.createServer({ requestTimeout: 15000, headersTimeout: 5000 }, async (req, res) => {
    const send = (status) => {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ ok: status === 200 }));
    };
    if (req.url !== ROUTE) return send(404);
    if (req.method !== "POST") return send(405);
    if (active >= 8) return send(429);
    active++;
    try {
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 2048) return send(413);
      }
      let token;
      try { token = JSON.parse(body)?.token; } catch { return send(400); }
      if (typeof token !== "string" || !/^[A-Za-z0-9_.-]{20,600}$/.test(token)) return send(400);
      const at = now();
      recent = recent.filter((time) => at - time < 60000);
      if (recent.length >= 60) return send(429);
      recent.push(at);
      return send(await record(token));
    } catch {
      // Discord routes can contain the interaction token.
      log("Discord feedback callback could not verify or save the vote");
      return send(502);
    } finally {
      active--;
    }
  });
}

module.exports = { createFeedbackServer };
