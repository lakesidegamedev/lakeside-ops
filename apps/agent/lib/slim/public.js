"use strict";
const { moderationChannel } = require("./intake");
// Public mentions: Keir notices when someone names it ("Keir", "Keith"),
// @-mentions it or replies to it in a public channel, and makes a
// conservative call. It answers only a clear game question with a factual
// answer from live data, once, in a short reply. It stays silent on banter,
// opinions, balance debates, moderation and anyone's ticket; account or
// money matters get one pointer to open a ticket. Every decision is logged
// with its reason.

const fs = require("node:fs");
const path = require("node:path");

const { wantsReview } = require("./pr-review");

const VIEW = 1n << 10n;
const STAFF_REPLY_VERSION = 9;

/** Text channels members can see, outside excluded categories and names. */
function publicChannels(channels, roles, { guildId, memberRole = "Member", excludeCategories = /dev|archiv|ticket|staff|mod|admin|corporate warfare|grand century|margin of victory/i, excludeNames = /^(?:ticket-|mod-|staff|admin|log|rules$|announcements$|welcome$|starboard$|applications$)/i } = {}) {
  const member = roles.find((r) => r.name === memberRole);
  const byId = new Map(channels.map((c) => [c.id, c]));
  const view = (c, roleId) => {
    const o = (c?.permission_overwrites || []).find((x) => x.id === roleId);
    if (!o) return null;
    if (BigInt(o.deny) & VIEW) return false;
    if (BigInt(o.allow) & VIEW) return true;
    return null;
  };
  return channels.filter((c) => [0, 5].includes(c.type)).filter((c) => {
    const cat = byId.get(c.parent_id);
    if (cat && excludeCategories.test(cat.name || "")) return false;
    if (excludeNames.test(c.name || "")) return false;
    const everyone = view(c, guildId) ?? view(cat, guildId);
    const members = member ? view(c, member.id) ?? view(cat, member.id) : null;
    return members === true || (everyone !== false && members !== false);
  }).map((c) => ({ id: c.id, name: c.name, last: c.last_message_id || null }));
}

/** Whether a message is addressed to Keir: by name, by @-mention, or as a reply to Keir. */
function mentionsKeir(msg, { botId, names = ["keir", "keith"] }) {
  const text = String(msg.content || "");
  if (botId && (msg.mentions || []).some((u) => u.id === botId)) return true;
  if (botId && new RegExp(`<@!?${botId}>`).test(text)) return true;
  if (botId && msg.referenced_message?.author?.id === botId) return true;
  return new RegExp(`\\b(?:${names.map((n) => n.replace(/[^a-z]/gi, "")).join("|")})\\b`, "i").test(text);
}

const SILENT = [
  [/\b(?:report(?:ed|ing)?|harass\w*|abus\w*|scam\w*|alts?|alt accounts?|multi-?account\w*|cheat\w*|exploit\w*|bann?(?:ed|ing|s)?|mute[ds]?|kick(?:ed)?|toxic|slurs?)\b/i, "moderation"],
  [/\btickets?\b|#\d{3,5}\b/i, "about a ticket"],
  [/\b(?:egg|egg3901|owner|dev(?:s|eloper)?s?)\b.{0,40}\b(?:think|said|want|decid|plan|should|will)\b/i, "speaking for the team"],
  [/\b(?:what do you think|your (?:opinion|take|thoughts)|do you (?:like|agree)|(?:is|are) (?:it|this|that|the \w+) (?:broken|op|overpowered|unfair|balanced|good|bad|dumb|stupid)|nerf|buff)\b/i, "opinion or balance debate"],
];
const TICKET = /\b(?:refunds?|compensat\w*|reimburs\w*|my (?:money|cash|funds|balance|account|savings|bank account)|lost (?:my|all|the) (?:money|cash|funds)|log ?in|login|password|e-?mail|hack(?:ed)?|recover\w*|locked out|delete[ds]? my|reset my|charged|payments?|patreon|subscription)\b/i;

/** The cheap, code-only first call. action: silent | ticket | judge. */
function prefilter(text, { names = ["keir", "keith"], replyContext = "" } = {}) {
  const bare = String(text || "").replace(/<@!?\d+>/g, " ").replace(new RegExp(`\\b(?:${names.join("|")})\\b`, "gi"), " ").replace(/\s+/g, " ").trim();
  const followUp = replyContext && /\?|\b(?:look into|check|investigate|help with|figure out)\b/i.test(bare);
  if (!followUp && bare.replace(/[^a-z0-9]/gi, "").length < 8) return { action: "silent", reason: "too short to be a question" };
  const context = followUp ? `${text}\n${replyContext}` : text;
  for (const [rx, reason] of SILENT) if (rx.test(context)) return { action: "silent", reason };
  if (TICKET.test(context)) return { action: "ticket", reason: "account or money matter" };
  if (followUp) return { action: "judge", reason: "asked to look into a game report" };
  if (!/\?|\b(?:why|how|what|when|where|which|who|can(?:'t|not)?|does|do|is|are|should)\b/i.test(bare)) return { action: "silent", reason: "not a question" };
  return { action: "judge", reason: "possible game question" };
}

function createPublicLog(file) {
  return (entry) => { try { fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); fs.appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n", { mode: 0o600 }); } catch { /* audit log is best effort */ } };
}

function createMentionPoster({ discord, assertLive }) {
  return async (m, reply, phase) => {
    assertLive();
    const { text, chart, preview } = typeof reply === "string" ? { text: reply } : reply;
    const route = `/channels/${m.channelId}/messages`;
    const progressNonce = { "review-start": "rs", "review-check": "rc", "review-ci": "ri", "rollout-result": "rr", "post-merge-deploy": "pd", "merge-wait": "mw", "merge-conflict": "mc", "patch-start": "ps", "patch-check": "pc" }[phase];
    const payload = {
      content: text.slice(0, 1900), nonce: progressNonce ? `${progressNonce}${m.messageId}` : m.messageId, enforce_nonce: true,
      message_reference: { message_id: m.messageId, fail_if_not_exists: false },
      allowed_mentions: { parse: [], replied_user: !phase || phase === "rollout-result" },
    };
    const image = preview || chart;
    if (!image) return discord("POST", route, payload);
    const filename = preview ? "design-preview.png" : "gameplay-chart.png";
    const form = new FormData();
    form.set("payload_json", JSON.stringify({ ...payload,
      attachments: [{ id: 0, filename, description: image.description.slice(0, 1024) }],
    }));
    form.set("files[0]", new Blob([Buffer.from(image.png, "base64")], { type: "image/png" }), filename);
    const result = await discord("POST", route, form);
    if (!result?.attachments?.some((attachment) => attachment.filename === filename)) throw new Error("Discord did not confirm the " + (preview ? "preview" : "chart") + " attachment.");
    return result;
  };
}

/**
 * Decides each mention once. limits: { channelMinutes, perHour }.
 * judge(m) -> { posted: bool, reason } runs the model wake; post(m, text) replies.
 */
function createPublicResponder({ skipStaffChannel, stateFile, log, judge, post, mayAct, staffReply, beginTyping = () => () => {}, now = () => Date.now(), limits = { channelMinutes: 10, perHour: 6 }, maxStaffConcurrency = 3, pointer = "This sounds like something for a support ticket. Please open one with /ticket and the team will look at your account there." }) {
  let data = { handled: [], replies: [] };
  try { data = JSON.parse(fs.readFileSync(stateFile, "utf8")); } catch { /* fresh */ }
  data.staffPending ||= {};
  const save = () => {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true, mode: 0o700 });
    fs.writeFileSync(stateFile + ".tmp", JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(stateFile + ".tmp", stateFile);
  };
  const markHandled = (id) => { data.handled = [...data.handled, id].slice(-2000); };
  const reviewInFlight = new Set();
  const staffInFlight = new Set();
  const isReview = (m) => m.access === "engineering" && wantsReview(m);

  async function deliver(entry) {
    const m = entry.message;
    let stopTyping = () => {};
    try {
      if (skipStaffChannel && await skipStaffChannel(m)) {
        markHandled(m.messageId);
        delete data.staffPending[m.messageId];
        save();
        return;
      }
      stopTyping = beginTyping(m);
      if (!entry.reply || entry.replyVersion !== STAFF_REPLY_VERSION) {
        entry.reply = await staffReply(m, async (phase, text) => {
          entry.progress ||= {};
          if (entry.progress[phase] || !mayAct()) return;
          try {
            await post(m, text, phase);
            entry.progress[phase] = true;
            save();
          } catch (e) {
            log({ channelId: m.channelId, messageId: m.messageId, decision: "staff progress failed", reason: e.message });
          }
        });
        entry.replyVersion = STAFF_REPLY_VERSION;
        save();
      }
      if (!mayAct()) return;
      if (!entry.reply?.silent) await post(m, entry.reply);
      markHandled(m.messageId);
      delete data.staffPending[m.messageId];
      save();
      log({ channelId: m.channelId, messageId: m.messageId, decision: "staff reply" });
    } catch (e) {
      entry.retryAt = now() + Math.max(30000, e.retryMs || 0);
      save();
      log({ channelId: m.channelId, messageId: m.messageId, decision: e.waitingForChecks ? "watching GitHub checks" : "staff reply pending", reason: e.message });
    } finally {
      stopTyping();
    }
  }

  async function retryStaff() {
    if (!mayAct()) return;
    const due = Object.values(data.staffPending).filter((entry) => !(entry.retryAt > now()));
    const reviews = due.filter(({ message }) => isReview(message) && !reviewInFlight.has(message.messageId));
    const reviewDeliveries = reviews.map(async (entry) => {
      const id = entry.message.messageId;
      reviewInFlight.add(id);
      try { await deliver(entry); } finally { reviewInFlight.delete(id); }
    });
    const capacity = Math.max(0, maxStaffConcurrency - staffInFlight.size);
    const staffBatch = due.filter(({ message }) => !isReview(message) && !staffInFlight.has(message.messageId)).slice(0, capacity);
    const staffDeliveries = staffBatch.map(async (entry) => {
      const id = entry.message.messageId;
      staffInFlight.add(id);
      try { await deliver(entry); } finally { staffInFlight.delete(id); }
    });
    await Promise.all([...reviewDeliveries, ...staffDeliveries]);
  }
  const limited = (channelId) => {
    const t = now();
    data.replies = data.replies.filter((r) => t - r.at < 3600000);
    if (data.replies.some((r) => r.channelId === channelId && t - r.at < limits.channelMinutes * 60000)) return `channel rate limit (one reply per ${limits.channelMinutes} minutes)`;
    if (data.replies.length >= limits.perHour) return `hourly rate limit (${limits.perHour} replies)`;
    return null;
  };
  function acceptStaff(m) {
    if (data.handled.includes(m.messageId)) return Promise.resolve({ decision: "skipped" });
    if (!data.staffPending[m.messageId]) { data.staffPending[m.messageId] = { message: m }; save(); }
    return retryStaff().then(() => ({ decision: data.staffPending[m.messageId] ? "pending" : "staff reply" }));
  }
  async function handle(m) {
    const base = { channel: m.channelName, channelId: m.channelId, messageId: m.messageId, author: m.authorName, text: String(m.content || "").slice(0, 300) };
    if (data.handled.includes(m.messageId)) return { decision: "skipped", reason: "already handled" };
    if ((m.staff || m.advisory) && staffReply) return acceptStaff(m);
    markHandled(m.messageId); save();
    if (!mayAct()) { log({ ...base, decision: "skipped", reason: "not live or kill switch on" }); return { decision: "skipped" }; }
    const pre = prefilter(m.content, { replyContext: m.directPlayerRequest ? m.replyContext : "" });
    if (pre.action === "silent") { log({ ...base, decision: "skipped", reason: pre.reason }); return { decision: "skipped", reason: pre.reason }; }
    const busy = !m.directPlayerRequest && limited(m.channelId);
    if (busy) { log({ ...base, decision: "skipped", reason: busy }); return { decision: "skipped", reason: busy }; }
    if (pre.action === "ticket") {
      await post(m, pointer);
      data.replies.push({ channelId: m.channelId, at: now() }); save();
      log({ ...base, decision: "pointed to a ticket", reason: pre.reason });
      return { decision: "pointed" };
    }
    let r;
    try { r = await judge(m); } catch (e) { r = { posted: false, reason: `judge failed: ${e.message}` }; }
    if (r.posted) { data.replies.push({ channelId: m.channelId, at: now() }); save(); }
    log({ ...base, decision: r.posted ? "answered" : "skipped", reason: r.reason || (r.posted ? "clear game question" : "judged not to answer"), ...(r.text ? { reply: r.text.slice(0, 500) } : {}) });
    return { decision: r.posted ? "answered" : "skipped", reason: r.reason };
  }
  return { handle, retryStaff, acceptStaff };
}

const DEVELOPERS = new Set(["Admin", "Administrator", "Developer", "Junior Developer"]);
const MODERATORS = new Set(["Moderator", "Server Moderator", "Head Moderator"]);

function accessFor({ authorId, memberRoleIds, roles, ownerIds = [], staffIds = [] }) {
  if (ownerIds.includes(authorId)) return "engineering";
  const memberRoles = (memberRoleIds || []).map((id) => roles.get(id)).filter(Boolean);
  if (memberRoles.some((r) => DEVELOPERS.has(r.name) || (BigInt(r.permissions || 0) & 8n))) return "engineering";
  if (staffIds.includes(authorId) || memberRoles.some((r) => MODERATORS.has(r.name))) return "moderation";
  return "player";
}

/** Use Discord's actor roles, never the message text, to admit a staff request. */
function createMentionRouter({ guildId, botId, staffIds, ownerIds, developmentChannel, allowsPublicChannel, onMention, guild = {} }) {
  let roles = new Map((guild.roles || []).map((r) => [r.id, r]));
  let channels = new Map((guild.channels || []).map((c) => [c.id, c]));
  return function dispatch(type, data) {
    if ((data.guild_id || (type === "GUILD_CREATE" ? data.id : null)) !== guildId) return;
    if (type === "GUILD_CREATE") {
      roles = new Map((data.roles || []).map((r) => [r.id, r]));
      channels = new Map([...(data.channels || []), ...(data.threads || [])].map((c) => [c.id, c]));
    } else if (["CHANNEL_CREATE", "CHANNEL_UPDATE", "CHANNEL_DELETE", "THREAD_CREATE", "THREAD_UPDATE", "THREAD_DELETE"].includes(type)) {
      if (type.endsWith("_DELETE")) channels.delete(data.id); else channels.set(data.id, data);
    } else if (["GUILD_ROLE_CREATE", "GUILD_ROLE_UPDATE", "GUILD_ROLE_DELETE"].includes(type)) {
      if (type === "GUILD_ROLE_DELETE") roles.delete(data.role_id); else roles.set(data.role.id, data.role);
    } else if (type === "MESSAGE_CREATE") {
      if (!data.author || data.author.bot || data.author.id === botId || data.webhook_id) return;
      const replyToKeir = data.referenced_message?.author?.id === botId;
      const direct = (data.mentions || []).some((u) => u.id === botId) || replyToKeir;
      if (!direct) return;
      // Discord includes the replied-to author in mentions even for a reaction GIF.
      const content = String(data.content || "").trim();
      const embeddedGif = (data.embeds || []).some(embed => embed.type === "gifv" && embed.url === content);
      const gifLink = /^https:\/\/(?:www\.)?(?:klipy\.com\/gifs|tenor\.com\/view|giphy\.com\/gifs)\/[^\s]+$/i.test(content);
      if (replyToKeir && (embeddedGif || gifLink || (!content && data.sticker_items?.length && !data.attachments?.length))) return;
      const room = channels.get(data.channel_id);
      const parentId = channels.get(data.channel_id)?.parent_id;
      if ([channels.get(data.channel_id), channels.get(parentId)].some(c => moderationChannel(c?.name))) return;
      const access = allowsPublicChannel ? "player" :
        accessFor({ authorId: data.author.id, memberRoleIds: data.member?.roles, roles, ownerIds, staffIds });
      if (allowsPublicChannel) {
        const destination = [10, 11].includes(room?.type) ? channels.get(parentId) : room;
        if (!destination || /^dev-(?:bot|chat(?:-\d+)?)$/i.test(destination.name) ||
            !allowsPublicChannel(destination.id)) return;
      } else if (access === "player") return;
      const configuredDevelopmentChannel = Boolean(developmentChannel && (data.channel_id === developmentChannel || parentId === developmentChannel));
      const dev = configuredDevelopmentChannel || (room?.type === 0 && /^dev-chat(?:-\d+)?$/.test(room.name));
      const quotedReference = data.referenced_message?.message_reference;
      const replyParentId = quotedReference?.channel_id && quotedReference.channel_id !== data.channel_id ? undefined : quotedReference?.message_id;
      return onMention({ staff: !allowsPublicChannel, directPlayerRequest: Boolean(allowsPublicChannel), access, guildId,
        developmentChannel: dev, configuredDevelopmentChannel, replyToKeir, keirId: botId, replyParentId,
        coordinationReference: replyToKeir ? data.referenced_message.id : undefined,
        replyMessageId: data.referenced_message?.id, attachments: data.attachments, replyAttachments: data.referenced_message?.attachments,
        replyContext: String(data.referenced_message?.content || "").slice(0, 1700), channelId: data.channel_id, parentId: channels.get(data.channel_id)?.parent_id, channelName: channels.get(data.channel_id)?.name || "Discord",
        messageId: data.id, authorId: data.author.id, authorName: data.author.global_name || data.author.username,
        content: data.content || "", at: data.timestamp });
    }
  };
}

module.exports = { accessFor, publicChannels, mentionsKeir, prefilter, createMentionPoster, createPublicResponder, createMentionRouter, createPublicLog };
