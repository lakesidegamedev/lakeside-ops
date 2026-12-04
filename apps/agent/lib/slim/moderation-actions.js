"use strict";

const fs = require("node:fs");
const path = require("node:path");

const UNBAN_RX = /\bunban(?:\s+(?:the\s+)?(?:user|player|account|them))?\b/i;
const EXEMPT_RX = /\b(?:add\s+(?:an?\s+)?exempt(?:ion)?|exempt(?:ion)?|dismiss\s+(?:the\s+)?(?:alt\s+)?cluster)\b/i;
const TICKET_RX = /\b(?:ticket|case)\s*#?(\d{3,6})\b/i;
const USER_RX = /\b(?:user(?:name)?|account)\s+([a-zA-Z0-9._-]{2,32})\b/i;
const GENERIC_USER_WORDS = new Set(["the", "this", "that", "for", "from", "on", "in", "to", "and", "or", "with", "of", "them", "him", "her"]);

function parseModerationAction(content) {
  const text = String(content || "").replace(/^\s*<@!?\d+>\s*/, "").trim();
  const unban = UNBAN_RX.test(text);
  const exempt = EXEMPT_RX.test(text);
  if (!unban && !exempt) return null;
  const ticketMatch = TICKET_RX.exec(text);
  const userMatch = USER_RX.exec(text);
  const username = userMatch && !GENERIC_USER_WORDS.has(userMatch[1].toLowerCase()) ? userMatch[1] : null;
  const ticket = ticketMatch ? Number(ticketMatch[1]) : 0;
  if (!ticket && !username) return { unban, exempt, ticket: 0, username: null };
  return { unban, exempt, ticket, username };
}

function createModerationActions({ file, mcp, ownerIds = [], ownerNames = [], mayAct, now = Date.now }) {
  const readState = () => (file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {});
  const entries = readState();
  const running = new Set();

  function save() {
    if (!file) return;
    const cutoff = now() - 7 * 86400000;
    for (const [id, entry] of Object.entries(entries)) {
      if (entry.at < cutoff && !running.has(id)) delete entries[id];
    }
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(entries), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  }

  async function query(collection, filter, projection, limit = 10) {
    const result = await mcp.call("heal-ops", "heal_query", {
      env: "prod",
      collection,
      filter,
      ...(projection ? { projection } : {}),
      limit,
    });
    if (!result?.ok || !Array.isArray(result.docs)) throw new Error(`Production read failed for ${collection}`);
    return result.docs;
  }

  async function applyAdhoc(spec, requestedBy, expectedIds) {
    const plan = await mcp.call("heal-ops", "heal_adhoc_plan", spec, true);
    const touched = plan?.plan?.touched?.[0];
    const ids = Array.isArray(touched?.ids) ? touched.ids : [];
    if (!plan?.ok || !plan.token?.id || !plan.plan?.affected) {
      throw new Error(plan?.error || plan?.tokenWithheld || `Dry run failed for ${spec.collection}`);
    }
    if (expectedIds && !expectedIds.every((id) => ids.includes(id))) {
      throw new Error(`Dry run target mismatch on ${spec.collection}`);
    }
    const res = await mcp.call(
      "heal-ops",
      "heal_adhoc_apply",
      { ...spec, token: plan.token.id, confirmAdminApply: true, confirmProd: true, requestedBy },
      true
    );
    if (!res?.ok) throw new Error(res?.error || `Apply failed for ${spec.collection}`);
    return res.runId || "applied";
  }

  async function resolveOwnerGameUserId(authorId, authorName) {
    const filters = [];
    if (/^\d{17,22}$/.test(String(authorId || ""))) filters.push({ discordId: String(authorId) });
    const names = [...new Set([authorName, ...ownerNames].filter((n) => typeof n === "string" && /^[a-zA-Z0-9._-]{2,32}$/.test(n)))];
    for (const username of names) filters.push({ username });
    if (!filters.length) return null;
    const docs = await query("users", { $or: filters, isAdmin: true }, { _id: 1, username: 1 }, 5);
    const match = docs.find((d) => /^[0-9a-f]{24}$/i.test(String(d._id || "")));
    return match ? String(match._id) : null;
  }

  async function resolveTargetUser(parsed) {
    const userProjection = {
      _id: 1,
      username: 1,
      isBanned: 1,
      banReason: 1,
      bannedAt: 1,
      deviceKey: 1,
      trackingId: 1,
      discordId: 1,
    };
    if (parsed.username) {
      const docs = await query("users", { username: parsed.username }, userProjection, 2);
      if (docs.length === 1) return docs[0];
    }
    if (parsed.ticket) {
      const history = await mcp.call("support", "support_history_get", { number: parsed.ticket, offset: 0, limit: 20 }, false);
      const candidates = [];
      if (history?.reporter) candidates.push({ username: String(history.reporter) });
      if (history?.character) {
        const chars = await query("characters", { name: String(history.character) }, { userId: 1 }, 2);
        for (const c of chars) {
          if (/^[0-9a-f]{24}$/i.test(String(c.userId || ""))) candidates.push({ _id: { $oid: String(c.userId) } });
        }
      }
      if (candidates.length) {
        const docs = await query("users", { $or: candidates }, userProjection, 3);
        if (docs.length === 1) return docs[0];
        if (docs.length > 1 && history?.reporter) {
          const exact = docs.find((d) => d.username === history.reporter);
          if (exact) return exact;
        }
      }
    }
    return null;
  }

  async function request(message) {
    const parsed = parseModerationAction(message.content);
    if (!parsed) return null;
    if (!message.developmentChannel || message.access !== "engineering" || !ownerIds.includes(message.authorId)) {
      return "Account unbans and exemptions can only be requested by the owner in #dev-bot.";
    }
    if (!parsed.ticket && !parsed.username) {
      return "Name the ticket number or username to unban or exempt (for example: `unban and add an exemption for ticket #1953`).";
    }
    const { messageId, authorId, authorName } = message;
    const sentAt = Date.parse(message.at);
    if (!/^\d{17,22}$/.test(String(messageId || "")) || !/^\d{17,22}$/.test(String(authorId || "")) || !Number.isFinite(sentAt)) {
      return "I could not verify the request's Discord identity.";
    }
    const existing = entries[messageId];
    if (existing?.reply) return existing.reply;
    if (running.has(messageId)) return "I’m already processing this request.";
    if (!mayAct() || now() - sentAt > 10 * 60000) {
      return "Keir is paused or this request has expired. Send a fresh request when ready.";
    }

    running.add(messageId);
    try {
      const [requestedBy, user] = await Promise.all([
        resolveOwnerGameUserId(authorId, authorName),
        resolveTargetUser(parsed),
      ]);
      if (!requestedBy) return "I could not resolve your admin account id in production to authorize the heal.";
      if (!user) {
        return parsed.ticket
          ? `I could not match a unique game account from ticket #${parsed.ticket}. Include the exact username.`
          : `I could not find a game account named \`${parsed.username}\`.`;
      }

      const operator = `keir-owner-${authorId}`;
      const tag = parsed.ticket ? `ticket #${parsed.ticket}` : `user ${user.username}`;
      const done = [];
      const runs = [];

      if (parsed.unban) {
        if (user.isBanned) {
          runs.push(await applyAdhoc({
            env: "prod",
            collection: "users",
            filter: { username: user.username, isBanned: true },
            action: { kind: "set", set: { isBanned: false } },
            expectedMax: 1,
            description: `Unban ${user.username} per owner request in #dev-bot (${tag})`,
            operator,
          }, requestedBy, [String(user._id)]));

          runs.push(await applyAdhoc({
            env: "prod",
            collection: "users",
            filter: { username: user.username, isBanned: false },
            action: { kind: "unset", unset: ["banReason", "bannedAt", "bannedShareReleaseProcessedAt", "bannedShareReleaseCorporationIds"] },
            expectedMax: 1,
            description: `Clear ban metadata for ${user.username} (${tag})`,
            operator,
          }, requestedBy, [String(user._id)]));
          done.push(`unbanned \`${user.username}\``);
        } else {
          done.push(`\`${user.username}\` was already unbanned`);
        }

        // Remove matching bannedDevices rows (deviceKey, trackingId, and linked provider hash from the same ban timestamp).
        const deviceValues = [user.deviceKey, user.trackingId].filter((v) => typeof v === "string" && v);
        let deviceDocs = deviceValues.length
          ? await query("bannedDevices", { value: { $in: deviceValues } }, { _id: 1, kind: 1, value: 1, bannedAt: 1, bannedBy: 1 }, 10)
          : [];
        if (user.bannedAt) {
          const banMs = Date.parse(user.bannedAt);
          if (Number.isFinite(banMs)) {
            const nearby = await query(
              "bannedDevices",
              {
                kind: { $in: ["discord", "google", "apple"] },
                bannedAt: { $gte: { $date: new Date(banMs - 5000).toISOString() }, $lte: { $date: new Date(banMs + 5000).toISOString() } },
              },
              { _id: 1, kind: 1, value: 1 },
              5
            );
            deviceDocs = [...deviceDocs, ...nearby];
          }
        }
        const uniqueValues = [...new Set(deviceDocs.map((d) => d.value).filter(Boolean))];
        if (uniqueValues.length) {
          runs.push(await applyAdhoc({
            env: "prod",
            collection: "bannedDevices",
            filter: { value: { $in: uniqueValues } },
            action: { kind: "delete" },
            expectedMax: uniqueValues.length,
            description: `Clear ${uniqueValues.length} bannedDevices row(s) for ${user.username} (${tag})`,
            operator,
          }, requestedBy));
          done.push(`cleared ${uniqueValues.length} banned device/login record(s)`);
        }
      }

      if (parsed.exempt) {
        const clusters = await query(
          "altClusters",
          { memberUserIds: { $oid: String(user._id) }, status: "open" },
          { _id: 1, size: 1, confidence: 1, topEvidence: 1, status: 1 },
          5
        );
        if (!clusters.length) {
          done.push("no open alt cluster found to dismiss");
        } else {
          for (const cluster of clusters) {
            const ev = Array.isArray(cluster.topEvidence) && cluster.topEvidence[0];
            const filter = ev
              ? { status: "open", size: cluster.size, topEvidence: ev }
              : { status: "open", size: cluster.size, confidence: cluster.confidence };
            runs.push(await applyAdhoc({
              env: "prod",
              collection: "altClusters",
              filter,
              action: {
                kind: "set",
                set: {
                  status: "dismissed",
                  reviewNote: `Exemption approved by owner in #dev-bot (${tag}, message ${messageId}).`,
                },
              },
              expectedMax: 1,
              description: `Dismiss alt cluster ${cluster._id} for ${user.username} (${tag})`,
              operator,
            }, requestedBy, [String(cluster._id)]));
          }
          done.push(`dismissed ${clusters.length} open alt cluster(s) as exempt`);
        }
      }

      const [afterUser] = await query("users", { username: user.username }, { isBanned: 1 }, 1);
      const statusNote = afterUser ? `Verified \`${user.username}\` (\`isBanned: ${Boolean(afterUser.isBanned)}\`).` : "";
      const reply = `Done for ${tag}: ${done.join("; ")}. ${statusNote}${runs.length ? ` Heal runs: ${runs.join(", ")}.` : ""}`.trim();
      entries[messageId] = { at: now(), reply, runs };
      save();
      return reply;
    } catch (err) {
      return `Could not complete the moderation action: ${err.message}`;
    } finally {
      running.delete(messageId);
    }
  }

  return { request };
}

module.exports = { createModerationActions, parseModerationAction };
