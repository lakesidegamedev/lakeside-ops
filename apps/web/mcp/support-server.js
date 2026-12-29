// Support MCP gives agents read access to tickets & suggestions for the
// A House Divided game, INCLUDING their screenshots (returned as MCP image
// blocks so a vision-capable agent actually sees the bug) and the AI triage
// assessment, plus WRITE-scoped tools to correct report content and to link
// reports to the long-running tracker. Streamable HTTP + scoped bearer-token auth.
//   node mcp/support-server.js   (default :9735)
require("dotenv").config({ quiet: true, path: require("path").join(__dirname, "..", ".env") });
require("dotenv").config({ quiet: true, path: require("path").join(__dirname, "..", "mcp-discord.env") });
const { z } = require("zod");
const { McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js");
const { createServer } = require("../packages/mcp-server");
const store = require("../knowledge-store");
const tokens = require("../agent-tokens");
const merge = require("./support-tracker");
const { ticketReplyState } = require("../ticket-reply-status");
const { syncTerminalTicketTracker } = require("./support-terminal");
const { maybePostOpsFindings, maybePostOpsHealRequest, maybePostTicketResolution, maybePostTicketChannelUpdate, decodeHtmlEntities, ticketPublicUrl } = require("../ticket-ship-notify");
const {
  getResolution,
  isTerminalStatus,
  nextResolutionVersion,
  normalizeResolution,
} = require("../ticket-receipt");

const { registerReopen } = require("./support-reopen");
const { registerInvestigations } = require("./support-investigations");

const { registerCreateSuggestion } = require("./support-create-suggestion");
const { registerCreateTicket, createSupportTicket, findGuildMemberByUsername, GUILD_ID } = require("./support-create-ticket");
const { registerWebIntake, createSessionVerifier, createStandingCheck } = require("./support-web-intake");
const { registerMerge } = require("./support-merge");
const { isSuggestionDone, requestSuggestionAnnouncement } = require("./support-suggestion-announce");
const { saveSuggestionDisposition } = require("./support-suggestion-disposition");
const {
  isDiscordSuggestionDisposition,
  publishSuggestionDiscordDisposition,
  resolveSuggestionWebhook,
} = require("./support-suggestion-discord-disposition");

const PORT = parseInt(process.env.SUPPORT_MCP_PORT || "9735", 10);
const OPEN_TICKET = { status: { $nin: ["closed", "resolved", "rejected"] } };
const BOT_TOKEN = process.env.DISCORD_BOT_TOKEN;

function mechanicsTicketTrackerStatus(kind, ticket, status) {
  if (kind !== "ticket" || !["gameplay", "mechanics"].includes(String(ticket.category || "").toLowerCase())) {
    return null;
  }
  switch (String(status).toLowerCase()) {
    case "open":
    case "triaging":
      return "open";
    case "in_progress":
      return "active";
    case "blocked":
    case "parked":
      return "blocked";
    default:
      return null;
  }
}

// Discord attachment URLs are signed and expire (~24h). Mint fresh ones with the
// bot token so a vision agent can still load old tickets' screenshots.
async function refreshDiscordUrls(urls) {
  const dUrls = (urls || []).filter((u) => /\b(cdn|media)\.discord(app)?\.(com|net)\b/.test(u));
  if (!dUrls.length || !BOT_TOKEN) return {};
  try {
    const r = await fetch("https://discord.com/api/v10/attachments/refresh-urls", {
      method: "POST", headers: { Authorization: "Bot " + BOT_TOKEN, "Content-Type": "application/json", "User-Agent": "ahd-support-mcp/1.0" },
      body: JSON.stringify({ attachment_urls: dUrls }), signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return {};
    const d = await r.json(); const map = {};
    (d.refreshed_urls || []).forEach((x) => { map[x.original] = x.refreshed; });
    return map;
  } catch { return {}; }
}

// ticket_status is what people and agents read: Open, Closed, or "Closed,
// merged into N". status stays the stored value because Keir's ticket logic
// still compares it; nothing should show it to a person.
const { ticketStatusLabel, isTicketClosed } = require("../ticket-status");

function normalizeGameCode(value) {
  const raw = String(value || "").trim().toLowerCase();
  if (raw === "awd" || raw === "world" || raw === "a-world-divided" || raw === "a world divided" || raw === "realpolitik" || raw === "rp") {
    return "awd";
  }
  if (raw === "ahd" || raw === "main" || raw === "a-house-divided" || raw === "a house divided") {
    return "ahd";
  }
  return null;
}

function inferGame(doc) {
  const explicit = normalizeGameCode(doc?.game || doc?.world || doc?.product);
  if (explicit) return explicit;
  const candidateUrl = String(doc?.intake?.candidatePageUrl || "").toLowerCase();
  if (candidateUrl.includes("world.ahousedividedgame.com")) return "awd";
  const tags = Array.isArray(doc?.tags) ? doc.tags : [];
  for (const tag of tags) {
    const t = String(tag || "").trim().toLowerCase();
    if (t === "awd" || t === "world" || t === "a-world-divided" || t === "realpolitik" || t === "2027-world") {
      return "awd";
    }
  }
  const text = `${String(doc?.title || "")} ${String(doc?.description || "")}`.toLowerCase();
  if (text.includes("world.ahousedividedgame.com") || text.includes("a world divided")) return "awd";
  return "ahd";
}

function gameLabel(code) {
  return code === "awd" ? "A World Divided" : "A House Divided";
}

function matchesGameFilter(doc, game) {
  if (!game || game === "all") return true;
  return inferGame(doc) === game;
}

const ticketShape = (t) => {
  const game = inferGame(t);
  return {
  game,
  gameLabel: gameLabel(game),
  ticket_status: ticketStatusLabel(t),
  resolutionAttribution: t.resolutionAttribution || null,
  kind: "ticket", number: t.ticketNumber, title: t.title, category: t.category, status: t.status,
  conversation: { channelId: t.discordChannelId || null, previousChannelId: t.reopenRequest?.oldChannelId || null, reopenRequestId: t.reopenRequest?.state === "complete" ? t.reopenRequest.id : null, reopenedAt: t.reopenRequest?.state === "complete" ? t.reopenRequest.completedAt : null },
  supportRecentVisits: t.supportRecentVisits || [], description: t.description, reporter: t.reporter || t.discordDisplayName || t.discordUsername || null,
  images: t.imageUrls || [], tags: t.tags || [], messages: (t.messages || []).map((m) => (typeof m === "string" ? m : m.content || m.text)).filter(Boolean),
  statusHistory: t.statusHistory || [], createdAt: t.createdAt, updatedAt: t.updatedAt, fixSessionId: t.fixSessionId || null,
  trackerItemId: t.trackerItemId || null, copyRefusals: t.copyRefusals || [], resolution: t.resolution || null, publicUpdates: t.publicUpdates || [],
  // Keir 11.1: what Discord stored for each evidence chart on a reply (ids and status only, no links).
  evidenceDeliveries: (t.evidenceDeliveries || []).map((e) => ({ presentation: e.presentation, updateKey: e.updateKey, status: e.status, reason: e.receipt?.reason || null, messageId: e.receipt?.messageId || null, attachmentId: e.receipt?.attachmentId || null, at: e.receipt?.at || e.at || null })), receiptUrl: t.category === "investigation" ? null : ticketPublicUrl(t.ticketNumber), notificationPolicy: { progressDeliveryDefault: false, receiptLinkKinds: ["opening", "resolution"] }, contextRequest: t.contextRequest || null,
  intake: t.intake ? {
    cardMessageId: t.intake.cardMessageId || null,
    receiptUrl: t.intake.receiptUrl || null,
    candidatePageUrl: t.intake.candidatePageUrl || null,
    pageDescription: t.intake.pageDescription || null,
    platformLabel: t.intake.platformLabel || null,
    gameVersion: t.intake.gameVersion || null,
    clientVersion: t.intake.clientVersion || null,
    pageConfirmed: Boolean(t.intake.pageConfirmed),
    platformConfirmed: Boolean(t.intake.platformConfirmed),
    awaitingReply: t.intake.awaitingReply || null,
    revision: Number(t.intake.revision || 0),
  } : null,
  closedAt: t.closedAt || null, closedBy: t.closedBy || null, resolvedAt: t.resolvedAt || null, resolvedBy: t.resolvedBy || null,
  mergedInto: t.mergedInto ?? null, mergedAt: t.mergedAt || null, mergedBy: t.mergedBy || null,
  mergedTickets: (t.mergedTickets || []).map((m) => ({ number: m.ticketNumber, discordUserId: m.discordUserId || null, mergedAt: m.mergedAt || null, mergedBy: m.mergedBy || null })),
  };
};
const suggestionShape = (s) => {
  const game = inferGame(s);
  return {
  game,
  gameLabel: gameLabel(game),
  kind: "suggestion", number: s.issueNumber, title: s.title, category: s.category, gameSystem: s.gameSystem || null,
  status: s.status, triageStatus: s.triageStatus || null, description: s.description, context: s.context || null,
  images: s.screenshotUrl ? [s.screenshotUrl] : [], tags: s.tags || [], priority: s.priority, impact: s.impact || null,
  statusHistory: s.statusHistory || [], createdAt: s.createdAt, fixSessionId: s.fixSessionId || null, assessmentId: s.assessmentId || null,
  trackerItemId: s.trackerItemId || null,
  };
};

async function fetchImageBlock(url) {
  try {
    const r = await fetch(url, { headers: { "User-Agent": "ahd-support-mcp/1.0" }, signal: AbortSignal.timeout(7000) });
    if (!r.ok) return null;
    const mimeType = r.headers.get("content-type") || "image/png";
    if (!/^image\//.test(mimeType)) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 5 * 1024 * 1024) return null; // skip > 5MB
    return { type: "image", data: buf.toString("base64"), mimeType };
  } catch { return null; }
}

// Every refused player post is kept on the ticket, whichever agent wrote it,
// so a support review can see what nearly reached the player (2026-11-01).
async function logCopyRefusal(Tickets, key, entry) {
  try {
    await Tickets.updateOne(key, { $push: { copyRefusals: { $each: [{ at: new Date(), ...entry, match: String(entry.match || "").slice(0, 160), kind: String(entry.kind || "").slice(0, 200) }], $slice: -50 } } });
  } catch { /* logging must never block the refusal itself */ }
}

async function main() {
  const db = await store.getDb(process.env.MONGODB_URI);
  await tokens.ensureIndexes(db);
  const Tickets = db.collection("tickets"), Suggestions = db.collection("suggestions"), Assessments = db.collection("assessments");
  const TrackerItems = db.collection(merge.TRACKER_COLLECTION);
  // Durable ticket history: every message, post, finding and resolution,
  // kept after Discord deletes the channel (Keir slim-down stage 1).
  const history = require("./support-history");
  const historyCfg = history.configFromEnv();
  history.startRecorder(db, historyCfg);

  async function getAssessment(kind, number) {
    return Assessments.findOne({ targetType: kind, displayNumber: number }, { sort: { createdAt: -1 } });
  }

  function buildServer(auth) {
    const server = new McpServer({ name: "ops-support", version: "1.0.0" });

    server.tool("support_list", "List support tickets and/or player suggestions, filterable by status/tag/category/game (ahd or awd). Returns summaries (number, game, title, status, tags, whether it has a screenshot).",
      { kind: z.enum(["ticket", "suggestion", "all"]).optional().default("all"),
        game: z.enum(["ahd", "awd", "all"]).optional().default("all"),
        status: z.string().optional(), tag: z.string().optional(),
        includeReplyState: z.boolean().optional().describe("Include the first recorded Discord reply in the current ticket channel."),
        category: z.string().optional(), openOnly: z.boolean().optional().default(false), limit: z.number().int().min(1).max(60).optional().default(25) },
      async ({ kind, game, status, tag, category, openOnly, includeReplyState, limit }) => {
        const out = [];
        const fetchLimit = game && game !== "all" ? Math.min(limit * 4, 200) : limit;
        const q = {}; if (status) q.status = status; if (tag) q.tags = tag; if (category) q.category = category;
        if (kind !== "suggestion") {
          const tq = { ...q, category: category && category !== "investigation" ? category : { $ne: "investigation" } }; if (category === "investigation") tq._id = { $exists: false }; if (openOnly) Object.assign(tq, OPEN_TICKET);
          (await Tickets.find(tq).sort({ createdAt: -1 }).limit(fetchLimit).toArray()).filter((t) => matchesGameFilter(t, game)).forEach((t) => { const s = ticketShape(t); out.push({ kind: s.kind, game: s.game, number: s.number, title: s.title, ticket_status: s.ticket_status, status: s.status, category: s.category, tags: s.tags, hasImage: s.images.length > 0, createdAt: s.createdAt, ...(includeReplyState ? { replyState: ticketReplyState(t, GUILD_ID) } : {}) }); });
        }
        if (kind !== "ticket") {
          const sq = { ...q }; if (openOnly) sq.status = { $nin: ["closed", "resolved", "rejected", "done", "completed"] };
          (await Suggestions.find(sq).sort({ createdAt: -1 }).limit(fetchLimit).toArray()).filter((g) => matchesGameFilter(g, game)).forEach((g) => { const s = suggestionShape(g); out.push({ kind: s.kind, game: s.game, number: s.number, title: s.title, status: s.status, category: s.category, tags: s.tags, hasImage: s.images.length > 0, createdAt: s.createdAt }); });
        }
        out.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
        return jsonResult({ count: out.length, game, items: out.slice(0, limit) });
      });

    server.tool("support_get", "Full detail of one ticket or suggestion — description, messages/context, status history, the linked AI triage assessment, durable resolution receipt, public update delivery history, AND its screenshots returned as viewable images.",
      { kind: z.enum(["ticket", "suggestion"]), number: z.number().int() },
      async ({ kind, number }) => {
        const doc = kind === "ticket" ? await Tickets.findOne({ ticketNumber: number }) : await Suggestions.findOne({ issueNumber: number });
        if (!doc || kind === "ticket" && doc.category === "investigation" && !auth?.scopes?.write) return errorResult(`${kind} #${number} not found`);
        const item = kind === "ticket" ? ticketShape(doc) : suggestionShape(doc);
        const a = await getAssessment(kind, number);
        const assessment = a ? { summary: a.summary, recommendation: a.recommendation || a.recommendedAction, affectedFiles: a.affectedFiles || [], complexity: a.complexity, risk: a.risk, nextSteps: a.nextSteps, confidence: a.confidence, likelyAlreadyFixed: a.likelyAlreadyFixed, tags: a.tags, model: a.model } : null;
        const content = [{ type: "text", text: JSON.stringify({ ...item, assessment }, null, 2) }];
        // attach screenshots as viewable image blocks; refresh expired Discord links first
        const refreshed = await refreshDiscordUrls(item.images);
        for (const url of item.images.slice(0, 4)) {
          const block = await fetchImageBlock(refreshed[url] || url);
          if (block) content.push(block); else content.push({ type: "text", text: `[image unavailable: ${url}]` });
        }
        return { content };
      });

    server.tool("support_search", "Keyword search across tickets & suggestions (title, description, tags), optionally filtered by game (ahd or awd).",
      { query: z.string(), kind: z.enum(["ticket", "suggestion", "all"]).optional().default("all"), game: z.enum(["ahd", "awd", "all"]).optional().default("all"), limit: z.number().int().min(1).max(40).optional().default(15) },
      async ({ query, kind, game, limit }) => {
        const rx = { $regex: query.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), $options: "i" };
        const filt = { $or: [{ title: rx }, { description: rx }, { tags: rx }] };
        const fetchLimit = game && game !== "all" ? Math.min(limit * 4, 200) : limit;
        const out = [];
        if (kind !== "suggestion") (await Tickets.find({ ...filt, category: { $ne: "investigation" } }).limit(fetchLimit).toArray()).filter((t) => matchesGameFilter(t, game)).forEach((t) => { const s = ticketShape(t); out.push({ kind: "ticket", game: s.game, number: s.number, title: s.title, ticket_status: s.ticket_status, status: s.status, tags: s.tags, hasImage: s.images.length > 0 }); });
        if (kind !== "ticket") (await Suggestions.find(filt).limit(fetchLimit).toArray()).filter((g) => matchesGameFilter(g, game)).forEach((g) => { const s = suggestionShape(g); out.push({ kind: "suggestion", game: s.game, number: s.number, title: s.title, status: s.status, tags: s.tags, hasImage: s.images.length > 0 }); });
        return jsonResult({ query, game, count: out.length, results: out.slice(0, limit) });
      });

    server.tool("support_with_images", "List tickets/suggestions that have a screenshot — the visual bugs a vision agent can actually inspect via support_get.",
      { kind: z.enum(["ticket", "suggestion", "all"]).optional().default("all"), game: z.enum(["ahd", "awd", "all"]).optional().default("all"), limit: z.number().int().min(1).max(40).optional().default(20) },
      async ({ kind, game, limit }) => {
        const fetchLimit = game && game !== "all" ? Math.min(limit * 4, 200) : limit;
        const out = [];
        if (kind !== "suggestion") (await Tickets.find({ category: { $ne: "investigation" }, imageUrls: { $exists: true, $ne: [] } }).sort({ createdAt: -1 }).limit(fetchLimit).toArray()).filter((t) => matchesGameFilter(t, game)).forEach((t) => out.push({ kind: "ticket", game: inferGame(t), number: t.ticketNumber, title: t.title, ticket_status: ticketStatusLabel(t), status: t.status, images: (t.imageUrls || []).length }));
        if (kind !== "ticket") (await Suggestions.find({ screenshotUrl: { $nin: [null, ""] } }).sort({ createdAt: -1 }).limit(fetchLimit).toArray()).filter((g) => matchesGameFilter(g, game)).forEach((g) => out.push({ kind: "suggestion", game: inferGame(g), number: g.issueNumber, title: g.title, status: g.status, images: 1 }));
        return jsonResult({ game, count: out.length, items: out.slice(0, limit) });
      });

    server.tool("support_stats", "Support overview: ticket/suggestion counts by status, category & game (ahd/awd), top tags, how many have screenshots, open backlog.", {}, async () => {
      const byStatus = async (col, field) => (await col.aggregate([{ $group: { _id: `$${field}`, n: { $sum: 1 } } }, { $sort: { n: -1 } }]).toArray()).map((x) => `${x._id || "?"}:${x.n}`);
      const byGame = async (col, extra = {}) => {
        const counts = { ahd: 0, awd: 0 };
        const rows = await col.find(extra, { projection: { game: 1, world: 1, product: 1, tags: 1, title: 1, description: 1, "intake.candidatePageUrl": 1 } }).toArray();
        for (const row of rows) counts[inferGame(row)] += 1;
        return [`ahd:${counts.ahd}`, `awd:${counts.awd}`];
      };
      // Open or Closed counts, the words people use; byStatus keeps the stored split for diagnostics.
      const byTicketStatus = async () => {
        const counts = { Open: 0, Closed: 0 };
        for (const x of await Tickets.aggregate([{ $group: { _id: { status: "$status", merged: { $ne: [{ $ifNull: ["$mergedInto", null] }, null] } }, n: { $sum: 1 } } }]).toArray())
          counts[isTicketClosed({ status: x._id.status, mergedInto: x._id.merged ? 1 : null }) ? "Closed" : "Open"] += x.n;
        return [`Open:${counts.Open}`, `Closed:${counts.Closed}`];
      };
      const topTags = async (col) => (await col.aggregate([{ $unwind: "$tags" }, { $group: { _id: "$tags", n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 10 }]).toArray()).map((x) => `${x._id}(${x.n})`);
      return jsonResult({
        tickets: { total: await Tickets.countDocuments(), open: await Tickets.countDocuments(OPEN_TICKET), byGame: await byGame(Tickets), openByGame: await byGame(Tickets, OPEN_TICKET), byTicketStatus: await byTicketStatus(), byStatus: await byStatus(Tickets, "status"), byCategory: await byStatus(Tickets, "category"), withImages: await Tickets.countDocuments({ imageUrls: { $exists: true, $ne: [] } }) },
        suggestions: { total: await Suggestions.countDocuments(), byGame: await byGame(Suggestions), byStatus: await byStatus(Suggestions, "status"), byCategory: await byStatus(Suggestions, "category"), withImages: await Suggestions.countDocuments({ screenshotUrl: { $nin: [null, ""] } }) },
        topTags: await topTags(Suggestions),
      });
    });

    server.tool(
      "support_set_status",
      "Update a non-terminal status of a ticket or suggestion (WRITE-scoped token required). Appends an entry to statusHistory. Gameplay and mechanics ticket statuses also sync their tracker item: open or triaging maps to open, in_progress maps to active, and blocked or parked maps to blocked. For a ticket becoming resolved or closed, call support_resolve. For suggestions, public_update publishes the explanation on the original in-game timeline. With a new Planned, In progress, or Not implementing decision it also posts a card through the existing Suggestions app. A completed suggestion triggers the existing Implemented card.",
      {
        kind: z.enum(["ticket", "suggestion"]),
        number: z.number().int(),
        status: z.string().min(1).max(40),
        note: z.string().max(500).optional(),
        public_update: z.string().trim().min(1).max(1400).optional(),
        public_update_stage: z.enum(["testing", "live"]).optional(),
      },
      async ({ kind, number, status, note, public_update, public_update_stage }) => {
        if (!auth || auth.scopes?.write !== true) return errorResult("write scope required — this token is read-only");
        if (kind === "ticket" && (public_update || public_update_stage)) {
          return errorResult("For ticket receipts, use support_public_update.");
        }
        if (public_update_stage && !public_update) {
          return errorResult("Add public_update when recording a testing or live milestone.");
        }
        const col = kind === "ticket" ? Tickets : Suggestions;
        const key = kind === "ticket" ? { ticketNumber: number } : { issueNumber: number };
        const existing = await col.findOne(key);
        if (!existing) return errorResult(`${kind} #${number} not found`);
        if (kind === "ticket" && isTerminalStatus(status)) {
          return errorResult("terminal ticket status requires support_resolve with a user-facing message, actions, follow-up, and source");
        }
        const now = new Date();
        const entry = { status, at: now, by: auth.name || "agent", source: "mcp" };
        if (note) entry.note = note;
        const trackerStatus = mechanicsTicketTrackerStatus(kind, existing, status);
        let trackerFields = {};
        if (trackerStatus) {
          const built = merge.buildTrackerUpsert(kind, number, existing.title, {
            status: trackerStatus,
            updated_by: auth.name || "agent",
          }, now.getTime());
          if (built.error) return errorResult(built.error);
          await TrackerItems.updateOne({ id: built.id }, built.update, { upsert: true });
          trackerFields = { trackerItemId: built.id, trackerUpdatedAt: now };
        }
        let publicUpdate;
        if (public_update) {
          const result = await saveSuggestionDisposition({
            suggestions: Suggestions,
            existing,
            number,
            entry,
            message: public_update,
            stage: public_update_stage,
          });
          if (result.error) return errorResult(result.error);
          publicUpdate = result.publicUpdate;
        } else {
          await col.updateOne(key, {
            $set: {
              status,
              updatedAt: now,
              ...trackerFields,
            },
            $push: { statusHistory: entry },
          });
        }
        let announcement =
          kind === "suggestion" && isSuggestionDone(status) ? await requestSuggestionAnnouncement() : null;
        if (kind === "suggestion" && public_update && isDiscordSuggestionDisposition(status)) {
          const decisionEntry = status !== existing.status
            ? { ...entry, publicUpdate: public_update }
            : existing.statusHistory?.at(-1);
          if (decisionEntry?.publicUpdate === public_update && !decisionEntry.event) {
            try {
              const webhook = await resolveSuggestionWebhook({ db });
              announcement = await publishSuggestionDiscordDisposition({
                suggestions: Suggestions,
                suggestion: { ...existing, status },
                entry: decisionEntry,
                webhook,
              });
            } catch {
              announcement = { status: "unconfirmed" };
            }
          }
        }
        return jsonResult({
          ok: true,
          kind,
          number,
          previousStatus: existing.status ?? null,
          status,
          ...(publicUpdate ? { publicUpdate } : {}),
          ...(announcement ? { announcement } : {}),
        });
      }
    );

    server.tool(
      "support_resolve",
      "Record a durable end-user resolution receipt, complete the linked support tracker item, and notify the ticket channel once (WRITE-scoped). If the ticket has never been linked, this creates the canonical tracker item before the terminal ticket write. Use this for every agent, operations, or Discord resolution. Include plain player-facing wording, concrete actions taken, and any follow-up. Never post directly with discord_send. Ops posts the outcome in the ticket channel; the bot sends the reporter a final DM with the receipt link and closes the channel. This is the only supported way for an agent to mark a ticket resolved or closed.",
      {
        number: z.number().int(),
        status: z.enum(["resolved", "closed"]).optional().default("resolved"),
        ticket_only: z.boolean().optional().describe("Keep the detailed resolution in the private ticket conversation."),
        message: z.string().min(1).max(5000).describe("plain-language summary the player can understand"),
        actions: z.array(z.string().min(1).max(500)).max(12).optional().default([]).describe("specific player-facing actions completed"),
        followUp: z.string().max(2000).optional().describe("what the player should do next, if anything"),
        source: z.enum(["discord", "agent", "ops"]).optional().default("agent"),
        attribution: z.object({
          agent: z.string().min(1).max(80).describe("Agent that did the resolution work, e.g. keir, independent of who closes it"),
          jobId: z.string().min(1).max(160).optional().describe("Resolver job ID when known"),
          evidence: z.string().min(1).max(1000).describe("Evidence for resolution credit, such as a job, fix or verified answer"),
        }).optional().describe("Credit the resolver when closing on its behalf. Existing credit is preserved when omitted."),
      },
      async ({ number, status, message, actions, followUp, source, attribution, ticket_only }) => {
        if (!auth || auth.scopes?.write !== true) return errorResult("write scope required — this token is read-only");
        const key = { ticketNumber: number };
        const existing = await Tickets.findOne(key);
        if (!existing) return errorResult(`ticket #${number} not found`);
        if (existing.category !== "investigation") {
          const voice = require("./player-copy-guard").voiceProblem(message) || require("./player-copy-guard").unnamedDecision(message) || require("./player-copy-guard").internalTerm(message);
          if (voice) {
            await logCopyRefusal(Tickets, key, { tool: "support_resolve", by: auth.name || "agent", match: voice.match, kind: voice.kind });
            return errorResult(`Not resolved: "${voice.match}" in the player's receipt is ${voice.kind}.`);
          }
        }
        const now = new Date();
        const prior = getResolution(existing);
        // Ticket 1736 (2026-11-01): a detailed resolution was replaced twelve
        // hours later by a one-line "Closed in Discord" receipt, and its post
        // failed because the channel was already gone. Closing a resolved
        // ticket keeps the receipt the player already has and posts nothing.
        if (require("./support-delivery-gate").keepsPriorReceipt(existing, prior, status)) {
          await Tickets.updateOne(key, {
            $set: { status, updatedAt: now, closedAt: now, closedBy: auth.name || "agent" },
            $push: { statusHistory: { status, at: now, by: auth.name || "agent", source: "mcp", note: "closed; earlier resolution receipt kept" } },
          });
          return jsonResult({ ok: true, kind: "ticket", number, ticket_status: "Closed", status, receipt: prior, receiptKept: true, notification: { status: "not_requested", reason: "the player already has the resolution receipt" } });
        }
        const proposed = normalizeResolution({ message, actions, followUp, source }, { by: auth.name || "agent", now });
        const privateReply = require("../ticket-private-reply");
        const narrow = privateReply.isNarrowed({ ticket: existing, ticketOnly: ticket_only });
        const deliveryReceipt = nextResolutionVersion(existing.resolution, proposed);
        const receipt = narrow
          ? { ...deliveryReceipt, message: privateReply.genericMessage("resolution"), actions: [], followUp: null }
          : deliveryReceipt;
        const sameResolution = prior && prior.receiptId === receipt.receiptId && existing.status === status;
        const update = {
          $set: {
            status,
            updatedAt: now,
            resolution: receipt,
            ...(narrow ? { "privateEvidence.at": existing.privateEvidence?.at || now } : {}),
            ...(status === "closed" ? { closedAt: now, closedBy: auth.name || "agent" } : { resolvedAt: now, resolvedBy: auth.name || "agent" }),
          },
        };
        const credit = require("./support-attribution").resolutionAttribution(existing, attribution, { by: auth.name || "agent", now });
        if (credit) update.$set.resolutionAttribution = credit;
        if (!sameResolution) {
          update.$push = {
            statusHistory: {
              status,
              at: now,
              by: auth.name || "agent",
              source: "mcp",
              note: "resolution receipt recorded",
            },
          };
        }
        const supersededReceiptKey = `resolution:${receipt.receiptId}`;
        const correctionOptions = prior && prior.receiptId !== receipt.receiptId
          ? {
              arrayFilters: [
                {
                  "old.kind": "resolution",
                  "old.key": { $ne: supersededReceiptKey },
                },
              ],
            }
          : undefined;
        if (correctionOptions) {
          update.$set["publicUpdates.$[old].supersededAt"] = now;
        }
        let trackerSync;
        try {
          trackerSync = await syncTerminalTicketTracker({
            trackerItems: TrackerItems,
            tickets: Tickets,
            ticketKey: key,
            ticket: existing,
            number,
            resolution: receipt,
            by: auth.name || "agent",
            now,
          });
        } catch (e) {
          return errorResult(`could not complete tracker state: ${e.message}`);
        }
        await Tickets.updateOne(
          key,
          update,
          correctionOptions
        );
        const notification = await maybePostTicketResolution(db, { ticketNumber: number, resolution: deliveryReceipt, by: auth.name || "agent" });
        const refreshed = await Tickets.findOne(key);
        return jsonResult({
          ok: true,
          kind: "ticket",
          number,
          ticket_status: ticketStatusLabel(refreshed || { status }),
          status,
          receipt: getResolution(refreshed || { resolution: receipt }),
          receiptUrl: existing.category === "investigation" ? null : ticketPublicUrl(number),
          trackerItemId: trackerSync.trackerItemId,
          notification,
        });
      }
    );

    server.tool("support_update", "Correct the content of a ticket or suggestion (WRITE-scoped token required): title, description, category, tags, game (ahd/awd), plus gameSystem/priority/impact/context on suggestions. Only supplied fields are written. The edit is recorded in statusHistory with the status unchanged.",
      { kind: z.enum(["ticket", "suggestion"]), number: z.number().int(),
        title: z.string().min(1).max(200).optional(), description: z.string().min(1).max(8000).optional(),
        category: z.string().min(1).max(60).optional(), tags: z.array(z.string().min(1).max(40)).max(20).optional(),
        game: z.enum(["ahd", "awd"]).optional(),
        gameSystem: z.string().min(1).max(60).optional(), priority: z.string().min(1).max(20).optional(),
        impact: z.string().min(1).max(2000).optional(), context: z.string().min(1).max(8000).optional() },
      async ({ kind, number, ...fields }) => {
        if (!auth || auth.scopes?.write !== true) return errorResult("write scope required — this token is read-only");
        const col = kind === "ticket" ? Tickets : Suggestions;
        const key = kind === "ticket" ? { ticketNumber: number } : { issueNumber: number };
        const existing = await col.findOne(key);
        if (!existing) return errorResult(`${kind} #${number} not found`);
        if (kind === "ticket" && fields.category && fields.category !== existing.category && (fields.category === "investigation" || existing.category === "investigation")) return errorResult("Investigation privacy cannot be changed through category edits");
        const now = new Date();
        const built = merge.buildContentUpdate(kind, existing, fields, auth.name || "agent", now);
        if (built.error) return errorResult(built.error);
        await col.updateOne(key, { $set: built.set, $push: { statusHistory: built.historyEntry } });
        return jsonResult({ ok: true, kind, number, updatedFields: Object.keys(built.set).filter((k) => k !== "updatedAt") });
      });

    server.tool("support_tracker_sync", "Link a ticket or suggestion to the long-running tracker (WRITE-scoped token required). Creates or updates one tracker item keyed support-<kind>-<number> with the given project/realm/phase/status/title/body/blocked_by/tags, records the report as its source, and stores the tracker id back on the report. Re-running converges on the same item.",
      { kind: z.enum(["ticket", "suggestion"]), number: z.number().int(),
        project: z.string().min(1).max(80).optional(), realm: z.string().min(1).max(80).optional(),
        phase: z.string().min(1).max(80).optional(),
        status: z.enum(["open", "active", "blocked", "done_branch", "done_dev", "done_prod", "done", "dropped"]).optional(),
        title: z.string().min(1).max(200).optional(), body: z.string().min(1).max(8000).optional(),
        blocked_by: z.string().min(1).max(500).optional(), tags: z.array(z.string().min(1).max(40)).max(20).optional(),
        updated_by: z.string().min(1).max(80).optional() },
      async ({ kind, number, ...trackerArgs }) => {
        if (!auth || auth.scopes?.write !== true) return errorResult("write scope required — this token is read-only");
        const col = kind === "ticket" ? Tickets : Suggestions;
        const key = kind === "ticket" ? { ticketNumber: number } : { issueNumber: number };
        const existing = await col.findOne(key);
        if (!existing) return errorResult(`${kind} #${number} not found`);
        const nowMs = Date.now();
        const built = merge.buildTrackerUpsert(kind, number, existing.title, trackerArgs, nowMs);
        if (built.error) return errorResult(built.error);
        await TrackerItems.updateOne({ id: built.id }, built.update, { upsert: true });
        await col.updateOne(key, { $set: { trackerItemId: built.id, trackerUpdatedAt: new Date(nowMs) } });
        return jsonResult({ ok: true, kind, number, trackerItemId: built.id });
      });

    server.tool("support_tracker_note", "Append a dated progress note to the tracker item linked to a ticket or suggestion (WRITE-scoped token required). The report must already be linked via support_tracker_sync.",
      { kind: z.enum(["ticket", "suggestion"]), number: z.number().int(),
        body: z.string().min(1).max(2000), updated_by: z.string().min(1).max(80).optional() },
      async ({ kind, number, body, updated_by }) => {
        if (!auth || auth.scopes?.write !== true) return errorResult("write scope required — this token is read-only");
        const col = kind === "ticket" ? Tickets : Suggestions;
        const key = kind === "ticket" ? { ticketNumber: number } : { issueNumber: number };
        const existing = await col.findOne(key);
        if (!existing) return errorResult(`${kind} #${number} not found`);
        if (!existing.trackerItemId) return errorResult(`${kind} #${number} is not linked to the tracker. Call support_tracker_sync first.`);
        const nowMs = Date.now();
        const parent = await TrackerItems.findOne({ id: existing.trackerItemId });
        const built = merge.buildTrackerNote(existing.trackerItemId, body, updated_by, parent && parent.project, nowMs);
        if (built.error) return errorResult(built.error);
        await TrackerItems.insertOne(built.doc);
        return jsonResult({ ok: true, kind, number, trackerItemId: existing.trackerItemId, noteId: built.id });
      });

    server.tool(
      "support_public_update",
      "Record a non-terminal progress update on a ticket's public receipt and, when `deliver` is true, deliver in the requested mode (WRITE-scoped). delivery_mode reply posts a visible new message for a player answer; card edits the existing intake card for background milestones. Use for meaningful deployment milestones or investigation findings, not every message. The `kind` sets an explicit stage label (production = Fix live, development = Fix in testing, heal = Game data corrected, progress = Update recorded); the card keeps a concise summary while the full update remains on the receipt timeline. Progress updates omit the receipt link.",
      {
        kind: z.enum(["ticket"]),
        number: z.number().int(),
        update_kind: z.enum(["development", "heal", "production", "progress", "context"]).default("progress"),
        delivery_mode: z.enum(["card", "reply"]).optional().default("reply"),
        ticket_only: z.boolean().optional().describe("Narrowing only. The exact text goes to the reporter's channel; the public receipt gets generic status text. Set by Keir's broker after a private reporter read. A server without this field drops it silently, so callers must check the schema first. Once used, every later update on the ticket is ticket-only."),
        message: z.string().min(1).max(1400),
        deliver: z.boolean().optional().default(false),
        andy_message_id: z.string().min(17).max(22).optional().describe("Record a message already posted by Andy. The server verifies the author, ticket channel and exact text. Use with deliver:false so the message is sent once."),
        evidence: z.string().regex(/^[a-f0-9]{32}$/).optional().describe("Set by Keir's broker only: a chart or report link staged for this ticket's reply. Verified against the ticket and the evidence store; attached to the reply's first message."),
        update_key: z.string().regex(/^keir-[a-f0-9]{24}$/).optional().describe("Set by Keir's broker only: a stable key for an answer bound to staged evidence, so a retried call reuses the same update instead of posting twice."),
        reply_to: z.string().regex(/^\d{16,20}$/).optional().describe("Set by Keir's broker only: the request this reply answers. Used only after it is verified as a human message in this ticket's channel."),
      },
      async ({ kind, number, update_kind, message: rawMessage, deliver, delivery_mode, evidence, ticket_only, update_key, reply_to, andy_message_id }) => {
        if (!auth || auth.scopes?.write !== true) return errorResult("write scope required — this token is read-only");
        // Discord and the receipt show text literally, so an escaped "&#39;" must never be stored.
        const message = decodeHtmlEntities(rawMessage);
        const col = Tickets;
        const key = { ticketNumber: number };
        const existing = await col.findOne(key);
        if (!existing) return errorResult(`ticket #${number} not found`);
        let directReceipt;
        if (andy_message_id) {
          if (deliver || evidence || reply_to || update_key) return errorResult("Use an Andy delivery receipt by itself. It records an existing Discord message.");
          directReceipt = await require("./support-delivery-gate").andyDeliveryReceipt(existing.discordChannelId, andy_message_id, rawMessage.trim());
          if (!directReceipt) return errorResult("Discord could not verify Andy's message in this ticket channel.");
        }
        // Ticket 1743 (2026-11-01): updates kept going to a ticket that staff
        // had merged and closed, and failed against a deleted channel. Say
        // where the conversation lives now instead of attempting the post.
        const refusal = deliver ? require("./support-delivery-gate").deliveryRefusal(existing, number) : null;
        if (refusal) return errorResult(refusal);
        if (deliver && existing.category !== "investigation") {
          const leak = require("./player-copy-guard").internalTerm(message);
          if (leak) await logCopyRefusal(Tickets, key, { tool: "support_public_update", by: auth.name || "agent", match: leak.match, kind: leak.kind });
          if (leak) return errorResult(`Not delivered: "${leak.match}" is ${leak.kind}. Players see what changed and where the fix is (being built, in testing, on the sandbox, live on the main server), never PRs, issues, CI or branches.`);
          const voice = require("./player-copy-guard").voiceProblem(message) || require("./player-copy-guard").unnamedDecision(message);
          if (voice) {
            await logCopyRefusal(Tickets, key, { tool: "support_public_update", by: auth.name || "agent", match: voice.match, kind: voice.kind });
            return errorResult(`Not delivered: "${voice.match}" is ${voice.kind}.`);
          }
        }
        const now = new Date();
        // Keir 11.1: stable for a broker-staged evidence answer, fresh otherwise.
        const updateKey = directReceipt ? `andy-discord:${andy_message_id}`
          : require("../ticket-evidence-attach").supportUpdateKey(update_kind, update_key);
        // A staged private chart implies ticket-only even without the option.
        const narrow = require("../ticket-private-reply").isNarrowed({ ticket: existing, ticketOnly: ticket_only === true || Boolean(evidence) });
        const receiptUrl = existing.category === "investigation" ? null : ticketPublicUrl(number);
        // Delivered updates are inserted by maybePostTicketChannelUpdate, which
        // claims the key itself. Pre-inserting a "pending" entry here made it
        // read our own claim as a concurrent send and skip the post.
        // "not_requested" stays out of the retry loop, which re-sends "skipped".
        if (!deliver) {
          const exact = String(message).trim().slice(0, 1400);
          if (narrow) {
            const pr = require("../ticket-private-reply");
            await pr.savePrivateReply(db, existing, { key: updateKey, kind: update_kind, text: exact, deliveryMode: delivery_mode, now });
            await pr.markTicket(col, existing, now);
          }
          const recordKey = directReceipt ? { ...key, "publicUpdates.key": { $ne: updateKey } } : key;
          await col.updateOne(recordKey, {
            $push: {
              publicUpdates: {
                key: updateKey,
                kind: update_kind,
                message: narrow ? require("../ticket-private-reply").genericMessage(update_kind) : exact,
                ...(narrow ? { ticketOnly: true } : {}),
                ...(directReceipt ? { deliveryMode: "reply" } : {}),
                at: now,
                receiptUrl: receiptUrl || null,
                delivery: directReceipt || { status: "not_requested" },
              },
            },
            $set: { updatedAt: now },
          });
        }
        let deliveryResult = null;
        if (deliver) {
          deliveryResult = await maybePostTicketChannelUpdate(db, {
            ticketNumber: number,
            key: updateKey,
            kind: update_kind,
            ...(narrow ? { ticketOnly: true } : {}),
            deliveryMode: delivery_mode,
            message,
            receiptUrl,
            ...(evidence ? { evidence } : {}),
            ...(reply_to && delivery_mode === "reply" ? { replyTo: reply_to } : {}),
          });
        }
        // The ticket record keeps neither who posted nor a ticket-only reply's
        // exact text; the history does. Never blocks the post itself.
        await history.notePost(db, { ticketNumber: number, key: updateKey, by: auth.name || "agent", text: String(message).trim().slice(0, 1400), updateKind: update_kind, deliveryMode: delivery_mode, ticketOnly: narrow, at: now }).catch((e) => console.error(`[ticket-history] post ${number}: ${e.message}`));
        return jsonResult({
          ok: true,
          kind: "ticket",
          number,
          updateKey,
          update_kind,
          delivered: Boolean(directReceipt) || deliver,
          ...(narrow ? { ticketOnly: true } : {}),
          delivery: directReceipt ? { ...directReceipt, posted: true } : deliveryResult,
        });
      });

    server.tool(
      "support_notify_ops_findings",
      "Post ticket-repair findings to Discord #operations with \"PR on the way\" (WRITE-scoped). Call once immediately before opening the development PR. Never posts to ticket channels. Idempotent per ticket.",
      {
        kind: z.enum(["ticket"]).optional().default("ticket"),
        number: z.number().int(),
        findings: z.string().min(1).max(1800).describe("1–2 short paragraphs: root cause / diagnosis (not the code-change summary)"),
        title: z.string().max(200).optional(),
      },
      async ({ number, findings, title }) => {
        if (!auth || auth.scopes?.write !== true) {
          return errorResult("write scope required — this token is read-only");
        }
        const result = await maybePostOpsFindings(db, {
          ticketNumber: number,
          findings,
          title,
        });
        return jsonResult(result);
      }
    );

    server.tool(
      "support_notify_ops_heal",
      "Request an ADMIN database heal in Discord #operations (WRITE-scoped). Ticket-repair agents must NEVER apply heals themselves (no heal_apply / mongosh writes). Call this when live data needs a heal; an admin will run it. Idempotent for the same reason text.",
      {
        kind: z.enum(["ticket"]).optional().default("ticket"),
        number: z.number().int(),
        reason: z.string().min(1).max(1200).describe("why a heal is needed (corrupt rows / who / what)"),
        plan: z.string().max(1200).optional().describe("proposed heal steps or heal-ops defect id for the admin"),
        env: z.enum(["prod", "sandbox", "dev"]).optional().default("prod"),
        title: z.string().max(200).optional(),
      },
      async ({ number, reason, plan, env, title }) => {
        if (!auth || auth.scopes?.write !== true) {
          return errorResult("write scope required — this token is read-only");
        }
        const result = await maybePostOpsHealRequest(db, {
          ticketNumber: number,
          reason,
          plan,
          env,
          title,
        });
        return jsonResult(result);
      }
    );

    registerInvestigations(server, { auth, db, z, jsonResult, errorResult });

    registerCreateSuggestion(server, { auth, Tickets, Suggestions, Intake: db.collection("agentSuggestionIntake"), z, jsonResult, errorResult });
    registerCreateTicket(server, { auth, Tickets, z, jsonResult, errorResult, ticketPublicUrl });
    registerReopen(server, { auth, Tickets, TrackerItems, z, jsonResult, errorResult, ticketPublicUrl });

    registerMerge(server, { auth, Tickets, z, jsonResult, errorResult });
    history.registerHistoryTools(server, { db, z, jsonResult, errorResult, cfg: historyCfg });
    return server;
  }

  const { app } = createServer({
    name: "support-mcp", version: "1.0.0", port: PORT, bind: process.env.MCP_BIND || "127.0.0.1",
    authorize: req => tokens.validate(db, req.headers.authorization), buildServer,
  });
  // Public ticket form on lakesidegames.net, proxied here by Caddy.
  registerWebIntake(app, {
    createTicket: (options) => createSupportTicket({ ...options, ticketPublicUrl }),
    findMember: findGuildMemberByUsername,
    verifySession: createSessionVerifier(),
    checkStanding: createStandingCheck(db),
  });
  // Keir 11.1 evidence report and tracker pages (lakesidegames.net/support/evidence/<id>, proxied by Caddy).
  require("./evidence-pages").registerEvidencePages(app, {
    verifySession: createSessionVerifier(),
    ...require("./evidence-pages").createDbLookups(db),
    staffDiscordIds: (process.env.EVIDENCE_STAFF_DISCORD_IDS || [process.env.KEIR_OWNER_ID, process.env.KEIR_SUPPORT_DELEGATES].filter(Boolean).join(",")).split(",").map((s) => s.trim()).filter((s) => /^\d{5,30}$/.test(s)),
  });
}
function jsonResult(o) { return { content: [{ type: "text", text: JSON.stringify(o, null, 2) }] }; }
function errorResult(m) { return { content: [{ type: "text", text: "Error: " + m }], isError: true }; }
function rpcErr(code, message) { return { jsonrpc: "2.0", error: { code, message }, id: null }; }
main().catch((e) => { console.error("[support-mcp] fatal:", e); process.exit(1); });
