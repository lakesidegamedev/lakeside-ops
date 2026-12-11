"use strict";
// Approval cards to the owner, in the owner's direct-message channel with
// Keir's bot, and the owner's answers back. The owner clicks a button on the
// card (the game's Discord bot appends the verdict to the card, as for old
// Keir's cards, and it is read back here), or, as a fallback, replies to the
// card with a letter or yes or no. A typed answer gets a check mark reaction.

const fs = require("node:fs");
const { createHash } = require("node:crypto");
const path = require("node:path");

const API = "https://discord.com/api/v10";
const { verdictFrom, optionLabel, buttonId } = require("./ownercopy");
const { accessFor } = require("./public");
const DISCORD_EPOCH = 1420070400000n;
const DECISION_REPLY_WINDOW_MS = 2 * 60 * 60 * 1000;
const ID = /\b((?:decision|promote|compensation)-[0-9a-f]{10})\b/i;

/** Turn an owner reply into { status, text } for an approval of `kind`. */
function parseAnswer(content, approval) {
  const t = String(content || "").replace(ID, "").trim();
  const letter = /^\(?([A-D])\)?(?:[\s.,:!)]|$)/i.exec(t);
  if (approval?.kind === "decision" && letter) {
    const i = letter[1].toUpperCase().charCodeAt(0) - 65;
    const option = optionLabel(approval.payload?.options?.[i]);
    if (option) return { status: "answered", text: `${letter[1].toUpperCase()}) ${option}${t.length > 2 ? ` (${t.slice(1).trim()})` : ""}` };
  }
  if (/^(?:no|decline[d]?|reject(?:ed)?|deny|denied|don't|do not)\b/i.test(t)) return { status: "declined", text: t };
  if (/^(?:yes|approve[d]?|ok(?:ay)?|go|do it|ship it|pay it|confirmed?)\b/i.test(t)) return { status: "approved", text: t };
  return { status: "answered", text: t };
}

function snowflakeTime(id) {
  return /^\d{16,22}$/.test(id || "") ? Number((BigInt(id) >> 22n) + DISCORD_EPOCH) : null;
}

function waitLabel(milliseconds) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  const parts = [[86400, "d"], [3600, "h"], [60, "m"], [1, "s"]]
    .map(([unit, label], index, units) => [Math.floor(seconds % (units[index - 1]?.[0] || Infinity) / unit), label])
    .filter(([value]) => value > 0);
  return parts.slice(0, 2).map(([value, label]) => `${value}${label}`).join(" ") || "0s";
}

function outcomeFor(card, messageId) {
  if (card.voidReason) return `**Void.** ${card.voidReason}`;
  const vote = card.vote;
  if (!vote) return "**Answered.**";
  const label = card.test ? "Test response recorded" : vote.answer.status === "approved" ? "Approved" : vote.answer.status === "declined" ? "Declined" : "Answered";
  const choice = vote.choice ? ` · **${vote.choice}**` : "";
  const start = card.sentAt ?? snowflakeTime(messageId);
  const when = vote.at ? ` · <t:${Math.floor(vote.at / 1000)}:f>` : "";
  const waited = start != null && vote.at ? ` · Waited **${waitLabel(vote.at - start)}**` : "";
  return `**${label}** by <@${vote.actor}>${choice}${when}${waited}`;
}

function choiceFor(approval, answer, test) {
  if (answer.status === "approved") return test ? "Approve test" : "Approve";
  if (answer.status === "declined") return test ? "Decline test" : "Decline";
  const letter = /^([A-F])\)/.exec(answer.text || "")?.[1];
  const option = letter && optionLabel(approval?.payload?.options?.[letter.charCodeAt(0) - 65]);
  return option ? `${letter}. ${option}` : null;
}

function createOwnerDm({ token, channel, ownerIds, mirrorOperatorIds = ownerIds, delegateId, stateFile, fetchImpl = fetch, now = Date.now }) {
  const headers = { Authorization: `Bot ${token}`, "Content-Type": "application/json" };
  let data = { cards: {}, after: null };
  let repliesCurrent = false;
  let mirror;
  try { data = JSON.parse(fs.readFileSync(stateFile, "utf8")); } catch { /* fresh */ }
  const save = () => { fs.mkdirSync(path.dirname(stateFile), { recursive: true, mode: 0o700 }); fs.writeFileSync(stateFile + ".tmp", JSON.stringify(data), { mode: 0o600 }); fs.renameSync(stateFile + ".tmp", stateFile); };
  const ready = Boolean(token && channel);

  async function api(method, route, body) {
    const r = await fetchImpl(`${API}${route}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`discord ${method} ${route.split("?")[0]} ${r.status}`);
    return r.status === 204 ? null : r.json();
  }

  /** Check the channel is reachable (read only). */
  async function check() {
    if (!ready) return { ok: false, reason: "owner DM channel or bot token not configured" };
    const c = await api("GET", `/channels/${channel}`);
    return { ok: true, type: c.type };
  }

  async function configureMirror({ guildId, channelId, applicationId, roles }) {
    const target = await api("GET", `/channels/${channelId}`);
    const everyone = target.permission_overwrites?.find((overwrite) => overwrite.id === guildId && overwrite.type === 0);
    if (target.guild_id !== guildId || target.type !== 0 || target.name !== "dev-bot" ||
        !(BigInt(everyone?.deny || 0) & 1024n)) throw new Error("Approval cards require a private #dev-bot channel.");
    mirror = { guildId, channelId, applicationId, roles: new Map(roles.map((role) => [role.id, role])) };
  }

  function updateMirrorRoles(type, event) {
    if (!mirror || (event.guild_id || event.id) !== mirror.guildId) return;
    if (type === "GUILD_CREATE") mirror.roles = new Map((event.roles || []).map((role) => [role.id, role]));
    else if (type === "GUILD_ROLE_DELETE") mirror.roles.delete(event.role_id);
    else if (type === "GUILD_ROLE_CREATE" || type === "GUILD_ROLE_UPDATE") mirror.roles.set(event.role.id, event.role);
  }

  const nonce = (destination, id) => createHash("sha256").update(`${destination}:${id}`).digest("hex").slice(0, 24);

  async function sendEvidenceRequest({ ticket, key, record, tried }) {
    if (!ready) return { sent: false, reason: "Owner DM is unavailable." };
    const target = await api("GET", `/channels/${channel}`);
    if (target.type !== 1 || !target.recipients?.some((user) => ownerIds.includes(String(user.id)))) {
      return { sent: false, reason: "The configured channel is not a verified owner DM." };
    }
    const message = await api("POST", `/channels/${channel}/messages`, {
      content: `Ticket #${ticket} needs a record. Please reply in the ticket.\n\n${record}\n\nAlready checked: ${tried}`,
      allowed_mentions: { parse: [] }, nonce: nonce(channel, `evidence:${ticket}:${key}`), enforce_nonce: true,
    });
    if (message?.channel_id !== channel || !message.id) return { sent: false, reason: "Discord did not confirm delivery." };
    return { sent: true, messageId: message.id };
  }

  function staffCard(card) {
    return {
      content: card.content,
      embeds: (card.embeds || []).map((embed) => ({ ...embed, footer: { text: "Developers can respond here. Either copy resolves the same card." } })),
      components: (card.components || []).map((row) => ({
        ...row,
        components: row.components.filter((button) => !button.custom_id?.includes(":explain:"))
          .map((button) => button.custom_id ? { ...button, custom_id: button.custom_id.replace("keir_decision:", "keir_slim_approval:") } : button),
      })).filter((row) => row.components.length),
    };
  }

  async function flushMirrors(approvalOf, canSend, ticketStatus) {
    if (!mirror || !canSend()) return;
    for (const card of Object.values(data.cards)) {
      if (!card.open || card.mirrorId || !card.rendered) continue;
      const approval = card.test ? null : approvalOf(card.ticket, card.id);
      if (!card.test && approval?.status !== "pending") continue;
      if (approval?.payload?.retiredCompanyRepair) continue;
      if (!card.test) {
        const status = await ticketStatus(card.ticket);
        if (status === "inactive") closeCard(card.id, "The ticket is closed.");
        if (status !== "active") continue;
      }
      const visible = card.rendered;
      const reply = await api("POST", `/channels/${mirror.channelId}/messages`, {
        ...staffCard(visible), allowed_mentions: { parse: [] }, nonce: nonce(mirror.channelId, card.id), enforce_nonce: true,
      });
      if (!reply?.id || reply.channel_id !== mirror.channelId) throw new Error("Discord did not confirm the approval card in #dev-bot.");
      card.mirrorId = reply.id;
      card.mirrorChannel = mirror.channelId;
      card.mirrorContent = reply.content;
      delete card.rendered;
      save();
    }
  }

  /** card: { content, embeds, components } from ownercopy.renderCard. */
  async function sendCard({ ticket, kind, id, card, test = false }) {
    if (!ready) return { sent: false, reason: "owner DM channel or bot token not configured" };
    const previous = Object.entries(data.cards).find(([, saved]) => saved.id === id);
    if (previous) return { sent: true, messageId: previous[0] };
    // The card is rendered with the game bot's ids for the #dev-bot mirror. In
    // the owner DM Keir answers its own buttons, so rewrite them to the ids this
    // service handles and drop the explain button (a typed reply covers it).
    const dmCard = {
      ...card,
      components: (card.components || []).map((row) => ({
        ...row,
        components: (row.components || [])
          .filter((b) => !String(b.custom_id || "").includes(":explain:"))
          .map((b) => (String(b.custom_id || "").startsWith("keir_decision:") ? { ...b, custom_id: b.custom_id.replace("keir_decision:", "keir_slim_approval:") } : b)),
      })).filter((row) => row.components.length),
    };
    const m = await api("POST", `/channels/${channel}/messages`, { content: card.content.slice(0, 1990), embeds: card.embeds, components: dmCard.components,
      allowed_mentions: { parse: [] }, nonce: nonce(channel, id), enforce_nonce: true });
    data.cards[m.id] = { ticket, kind, id, content: m.content, open: true, sentAt: now(), rendered: dmCard, ...(test ? { test: true } : {}) };
    save();
    return { sent: true, messageId: m.id };
  }

  async function voteFromInteraction(event, approvalOf, canSend, ticketAvailable) {
    const match = /^keir_slim_approval:(approve|reject|choose[1-6]):([a-f0-9]{12})$/.exec(event.data?.custom_id || "");
    if (!match || event.type !== 3) return;
    const user = event.member?.user || event.user;
    // Buttons work in the owner DM as well as the #dev-bot mirror. Player-only
    // mode has no mirror; the card the owner is holding must still answer.
    const dm = String(event.channel_id) === String(channel) && ownerIds.includes(String(user?.id));
    const mirrored = mirror && event.application_id === mirror.applicationId &&
      event.guild_id === mirror.guildId && event.channel_id === mirror.channelId;
    if (!dm && !mirrored) return;
    const card = dm
      ? data.cards[String(event.message?.id)]
      : Object.values(data.cards).find((entry) => entry.mirrorId === event.message?.id && entry.mirrorChannel === mirror.channelId);
    const respond = (content) => api("POST", `/interactions/${event.id}/${event.token}/callback`, { type: 4, data: { content, flags: 64, allowed_mentions: { parse: [] } } });
    if (!card || buttonId(card.id) !== match[2]) return respond("This approval card is unavailable.");
    if (!canSend()) return respond("Keir is paused. Try again when it resumes.");
    if (!user?.id || user.bot) return respond("Developer access is required.");
    if (!dm && accessFor({ authorId: user.id, memberRoleIds: event.member.roles, roles: mirror.roles, ownerIds: mirrorOperatorIds }) !== "engineering") return respond("Developer access is required.");
    if (!card.test && !ticketAvailable(card.ticket)) return respond("This ticket is closed or paused.");
    const approval = card.test ? { status: "pending" } : approvalOf(card.ticket, card.id);
    if (!card.open || card.vote || approval?.status !== "pending") return respond("This card has already been answered.");
    if (approval.payload?.retiredCompanyRepair && !ownerIds.includes(String(user.id))) return respond("The owner approves this live repair.");
    const choice = Number(match[1].slice(-1));
    const option = optionLabel(approval.payload?.options?.[choice - 1]);
    if (match[1].startsWith("choose") && !option) return respond("This option is no longer available.");
    const answer = option ? { status: "answered", text: `${String.fromCharCode(64 + choice)}) ${option}` }
      : { status: match[1] === "approve" ? "approved" : "declined", text: match[1] === "approve" ? "approved" : "declined" };
    card.vote = { actor: user.id, fromMirror: true, answer, choice: choiceFor(approval, answer, card.test), at: snowflakeTime(event.id) ?? now() };
    save();
    return respond(card.test ? "Test response recorded. No game action was taken." : "Your response was recorded.");
  }

  /**
   * New owner answers: [{ ticket, approvalId, messageId, answer?: {status, text}, content? }].
   * Button verdicts carry `answer`; typed replies carry `content` for parseAnswer.
   * approvalOf(ticket, id) returns the stored approval (for option labels).
   */
  async function answers(approvalOf = () => null) {
    repliesCurrent = false;
    if (!ready) return [];
    const out = [];
    // 1 clicked buttons: the verdict line appended to the card's text
    for (const [mid, card] of Object.entries(data.cards)) {
      if (!card.open) continue;
      if (card.vote) {
        out.push({ ticket: card.ticket, approvalId: card.id, messageId: mid, clicked: true, test: card.test, ...card.vote });
        continue;
      }
      let msg; try { msg = await api("GET", `/channels/${channel}/messages/${mid}`); } catch { continue; }
      if (card.vote || !card.open) continue;
      const approval = approvalOf(card.ticket, card.id);
      const v = verdictFrom(msg.content, card.content, approval);
      if (!v || !ownerIds.includes(String(v.actor))) continue;
      const answer = { status: v.status, text: v.text };
      card.vote = { actor: v.actor, answer, choice: choiceFor(approval, answer, card.test), at: Date.parse(msg.edited_timestamp) || now() };
      out.push({ ticket: card.ticket, approvalId: card.id, messageId: mid, ...card.vote, test: card.test, clicked: true });
    }
    // 2 typed replies (fallback)
    if (!data.after) {
      const last = await api("GET", `/channels/${channel}/messages?limit=1`);
      data.after = last[0]?.id || "0"; save();
      return out;
    }
    const msgs = await api("GET", `/channels/${channel}/messages?after=${data.after}&limit=50`);
    const ordered = [...msgs].sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
    for (const m of ordered) {
      data.after = m.id;
      if (!ownerIds.includes(String(m.author?.id))) continue;
      const refId = m.message_reference?.message_id;
      const ref = refId && data.cards[refId];
      const named = ID.exec(m.content || "");
      const card = ref || (named && Object.values(data.cards).find((c) => c.id.toLowerCase() === named[1].toLowerCase()));
      if (card && card.open !== false && !card.vote) {
        const approval = approvalOf(card.ticket, card.id);
        const answer = parseAnswer(m.content, approval);
        card.vote = { actor: m.author.id, answer, choice: choiceFor(approval, answer, card.test), typedMessage: m.id, at: snowflakeTime(m.id) ?? now() };
        out.push({ ticket: card.ticket, approvalId: card.id, messageId: m.id, ...card.vote, test: card.test });
      }
    }
    repliesCurrent = msgs.length < 50;
    save();
    return out;
  }

  /** A card answered elsewhere (CLI, ticket channel) stops being polled. */
  function closeCard(approvalId, voidReason) {
    const card = Object.values(data.cards).find((entry) => entry.id === approvalId && entry.open);
    if (card) { card.open = false; if (voidReason) card.voidReason = voidReason; save(); }
  }

  function retireInactive(ticketAvailable) {
    for (const card of Object.values(data.cards)) {
      if (card.open && !card.test && !ticketAvailable(card.ticket)) closeCard(card.id, "The ticket is closed.");
    }
  }

  async function closeMirrors() {
    for (const [messageId, card] of Object.entries(data.cards)) {
      if (card.open || card.mirrorClosed || (!card.mirrorId && !card.voidReason && !card.vote)) continue;
      const outcome = outcomeFor(card, messageId);
      const finalize = (destination, id, original) => api("PATCH", `/channels/${destination}/messages/${id}`, {
        content: `${original}\n\n${outcome}`, components: [], allowed_mentions: { parse: [] },
      });
      await finalize(channel, messageId, card.content);
      if (card.mirrorId) await finalize(card.mirrorChannel, card.mirrorId, card.mirrorContent);
      card.mirrorClosed = true;
      save();
    }
  }

  async function escalatePendingDecisions({ approvalOf, activeTicket, canSend }) {
    if (!ready || !repliesCurrent || !/^\d+$/.test(delegateId || "") || ownerIds.includes(delegateId) || !canSend()) return;
    for (const [messageId, card] of Object.entries(data.cards)) {
      if (!card.open || card.vote || card.kind !== "decision" || card.escalatedAt) continue;
      const sentAt = card.sentAt ?? (/^\d+$/.test(messageId) ? Number((BigInt(messageId) >> 22n) + DISCORD_EPOCH) : Infinity);
      if (now() - sentAt < DECISION_REPLY_WINDOW_MS) continue;
      const ticketLink = activeTicket(card.ticket);
      const approval = approvalOf(card.ticket, card.id);
      if (!ticketLink || approval?.status !== "pending") continue;
      if (approval.payload?.retiredCompanyRepair) continue;

      // If the original message cannot be checked, defer instead of inferring silence.
      const ownerMessage = await api("GET", `/channels/${channel}/messages/${messageId}`);
      const verdict = verdictFrom(ownerMessage.content, card.content, approval);
      if (verdict && ownerIds.includes(String(verdict.actor))) continue;

      const dm = await api("POST", "/users/@me/channels", { recipient_id: delegateId });
      if (dm?.type !== 1 || !/^\d+$/.test(dm.id) || !dm.recipients?.some((user) => user.id === delegateId)) {
        throw new Error("Discord did not confirm the intended support delegate DM.");
      }
      if (!card.open || approvalOf(card.ticket, card.id)?.status !== "pending" || !activeTicket(card.ticket) || !canSend()) continue;
      const question = approval.payload?.question || approval.summary;
      const options = (approval.payload?.options || []).map((option) => optionLabel(option)).filter(Boolean);
      const text = [
        `Pending decision for ticket #${card.ticket}`,
        ticketLink, String(question).slice(0, 500),
        ...options.map((label, index) => `${String.fromCharCode(65 + index)}) ${String(label).slice(0, 160)}`),
        "The owner decision card has gone unanswered for two hours.",
      ].join("\n");
      const nonce = createHash("sha256").update(`${delegateId}:${card.id}`).digest("hex").slice(0, 24);
      const sent = await api("POST", `/channels/${dm.id}/messages`, {
        content: text, allowed_mentions: { parse: [] }, nonce, enforce_nonce: true,
      });
      if (sent?.channel_id !== dm.id || !sent.id) throw new Error("Support delegate DM delivery was not confirmed.");
      card.escalatedAt = now();
      card.escalationMessageId = sent.id;
      save();
    }
  }

  async function acknowledge(messageId) {
    await api("PUT", `/channels/${channel}/messages/${messageId}/reactions/${encodeURIComponent("✅")}/@me`).catch(() => {});
  }

  return { ready, check, mirrorReady: () => Boolean(mirror), configureMirror, updateMirrorRoles, sendCard, sendEvidenceRequest, flushMirrors, voteFromInteraction, answers, retireInactive, closeMirrors, escalatePendingDecisions, acknowledge, closeCard, parseAnswer };
}

module.exports = { createOwnerDm, parseAnswer };
