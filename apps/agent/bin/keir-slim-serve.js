#!/usr/bin/env node
"use strict";
// The slim Keir service. Needs KEIR_SLIM_MODE=live; refuses to start otherwise.
// Every poll (KEIR_SLIM_POLL_MS, 20 s):
//   - new messages on open tickets become session events (lib/slim/intake.js)
//   - the owner's answers to approval cards are recorded and woken
//   - due reminders (minutes, or after the next game turn) wake their ticket
//   - messages held by a pause or the kill switch are delivered once clear
// At most KEIR_SLIM_MAX_WAKES sessions run at once. A heartbeat is written to
// <state>/heartbeat.json every poll.
// Stop everything: node bin/keir-slim.js stop "reason" (or systemctl stop keir-slim).

const fs = require("node:fs");
const path = require("node:path");
const { slimConfig } = require("../lib/slim/config");
const { createRuntime } = require("../lib/slim/runtime");
const { renderCard } = require("../lib/slim/ownercopy");
const { createSlimMcp } = require("../lib/slim/mcp");
const { readAgentToken } = require("../lib/operator/token");
const { createKillSwitch } = require("../lib/operator/killswitch");
const intake = require("../lib/slim/intake");
const { createOwnerDm, parseAnswer } = require("../lib/slim/owner-dm");
const S = require("../lib/slim/state");
const { createFastWatch, createLimiter, createResponseClock } = require("../lib/slim/fastwatch");
const { createPresence } = require("../lib/operator/presence");
const { createFeedbackServer } = require("../lib/slim/feedback");

const gameControlToken = process.env.KEIR_GAME_CONTROL_TOKEN;
delete process.env.KEIR_GAME_CONTROL_TOKEN; // Keep the service credential out of provider and workspace children.
const cfg = slimConfig();
const playerOnly = process.env.KEIR_SLIM_PLAYER_ONLY === "1";
const staffChannels = new Set((process.env.KEIR_SLIM_STAFF_CHANNELS || "").split(",").filter(Boolean));
if (cfg.mode !== "live") { console.error(`keir-slim-serve: KEIR_SLIM_MODE is ${cfg.mode}; it only runs live. Nothing started.`); process.exit(2); }
const log = (...a) => console.log(new Date().toISOString(), ...a);

const killSwitch = createKillSwitch({ file: cfg.killSwitchFile });
const mcp = createSlimMcp({ configFile: cfg.mcpConfig, readToken: readAgentToken(cfg.agentEnvFile), gate: (what) => killSwitch.assertClear(what) });
const ownerDm = createOwnerDm({ token: process.env.DISCORD_BOT_TOKEN, channel: cfg.ownerDmChannel, ownerIds: cfg.ownerIds, mirrorOperatorIds: cfg.fullOperatorIds, delegateId: cfg.decisionDelegateId, stateFile: path.join(cfg.stateDir, "owner-dm.json") });
const approvalOf = (ticket, id) => rt.store.load(ticket).approvals.find((approval) => approval.id === id) || null;
const pendingAnswers = new Set();
function approvalTicketClosed(ticket) {
  return rt.store.load(ticket).closed || intakeState.data.tickets[ticket]?.open === false;
}

function approvalTicketAvailable(ticket) {
  return !approvalTicketClosed(ticket) && !rt.store.load(ticket).paused;
}

async function approvalTicketStatus(ticket) {
  if (approvalTicketClosed(ticket)) return "inactive";
  if (rt.store.load(ticket).paused) return "paused";
  const record = await mcp.call("support", "support_get", { kind: "ticket", number: ticket }, false).catch(() => null);
  const status = String(record?.status || "").toLowerCase();
  if (Number(record?.number) !== Number(ticket) || !status) return "unknown";
  return ["closed", "resolved", "merged"].includes(status) ? "inactive" : "active";
}

const approvalTestFile = path.join(cfg.stateDir, "approval-test.request");
const approvalsLive = () => !killSwitch.state().engaged;

// Discord, as Keir's bot: typing indicator and the fast "did a person write" reads.
async function discord(method, route, body) {
  const channelId = /^\/channels\/(\d+)(?:[/?]|$)/.exec(route)?.[1];
  if (playerOnly && staffChannels.has(channelId)) {
    throw Object.assign(new Error("Staff channel access is disabled"), { status: 403 });
  }
  const multipart = body instanceof FormData;
  const r = await fetch(`https://discord.com/api/v10${route}`, { method, headers: { Authorization: `Bot ${process.env.DISCORD_BOT_TOKEN}`, ...(body && !multipart ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: multipart ? body : JSON.stringify(body) } : {}), signal: AbortSignal.timeout(10000) });
  if (!r.ok) {
    const err = new Error(`discord ${method} ${route.split("?")[0]} ${r.status}`);
    err.status = r.status;
    if (r.status === 429) err.retryMs = 1000 * Number(r.headers.get("retry-after"));
    throw err;
  }
  return r.status === 204 ? null : r.json();
}
const presence = createPresence({ discord, allowed: () => !killSwitch.state().engaged });
const typing = new Map(); // ticket -> { end, timer }
function startTyping(ticket, channelId) {
  if (!channelId || typing.has(ticket)) return false;
  const end = presence.begin(channelId);
  // A wake normally ends it; never type for more than 4 minutes without one.
  const timer = setTimeout(() => stopTyping(ticket), 4 * 60000);
  typing.set(ticket, { end, timer });
  return true;
}
function stopTyping(ticket) {
  const t = typing.get(ticket);
  if (!t) return;
  clearTimeout(t.timer); t.end(); typing.delete(ticket);
}
const clock = createResponseClock({ append: (line) => fs.appendFileSync(path.join(cfg.stateDir, "response-times.jsonl"), JSON.stringify(line) + "\n", { mode: 0o600 }) });

const rt = createRuntime({
  mode: "live", mcp, log: (m) => log(m),
  alert: async ({ ticket, reason }) => {
    log(`[keir-slim] ticket ${ticket} paused: ${reason}`);
    await mcp.call("ops-knowledge", "kanban_add", {
      product: "a-house-divided", area: "support", kind: "support", lane: "now", impact: "high", ticket: Number(ticket), ticket_role: "own",
      alert_key: `keir-budget-pause:${ticket}`, actor: "keir",
      title: `Ticket ${ticket} paused by Keir budget limit`,
      detail: `Keir paused ticket ${ticket}: ${reason}\n\nDaily wake allowances renew at 00:00 UTC. A cumulative time limit needs an operator decision.`,
    }, true).catch((e) => log(`budget pause alert failed for ticket ${ticket}: ${e.message}`));
  },
  notifyOwner: async (req) => (await approvalTicketStatus(req.ticket)) === "active"
    ? ownerDm.sendCard({ ...req, card: renderCard(req) })
    : { sent: false, reason: "The support ticket could not be confirmed active." },
  notifyEvidence: ownerDm.sendEvidenceRequest,
  onEffect: (ticket, e) => { if (e.kind === "post" || e.kind === "resolve") { stopTyping(ticket); clock.posted(ticket, e.at); } },
  onWake: (r) => {
    stopTyping(r.ticket);
    if (clock.pending(r.ticket).length && !r.effects.some((e) => e.kind === "post" || e.kind === "resolve")) clock.wakeEnded(r.ticket);
    const line = { at: new Date().toISOString(), startedAt: r.startedAt, provider: cfg.provider, model: cfg.model, effort: cfg.effort, ticket: r.ticket, minutes: r.minutes, finished: r.finished, error: r.error, timedOut: r.timedOut, posts: r.effects.filter((e) => e.kind === "post").length, effects: r.effects.map((e) => e.kind), ruleHits: r.ruleHits.map((h) => h.rule), calls: r.calls.length };
    fs.appendFileSync(path.join(cfg.stateDir, "wakes.jsonl"), JSON.stringify(line) + "\n", { mode: 0o600 });
    log(`ticket ${r.ticket} wake: ${JSON.stringify(line)}`);
  },
});

// At most N wakes at once; owner and staff messages jump the queue.
const limiter = createLimiter(cfg.maxConcurrentWakes);
const limited = (fn, opts) => limiter.run(fn, opts);
const urgentOf = (events) => (events || []).some((e) => e.role === "owner" || e.role === "staff" || e.role === "approval");
// One slot per ticket: new messages join its queued wake, or one follow-up wake if it is running.
const queue = require("../lib/slim/fastwatch").createTicketQueue({ limiter, urgentOf, run: (n, events, opts) => rt.host.deliver(n, events, opts), log: (m) => log(m) });
const deliver = (n, events, opts) => queue.deliver(n, events, opts);
const approvedRepairs = require("../lib/slim/approved-repairs").createApprovedRepairs({
  file: path.join(cfg.stateDir, "approved-repairs.json"), mcp,
  mayAct: approvalsLive, ticketStatus: approvalTicketStatus, log,
  isOwner: actor => cfg.ownerIds.includes(actor),
  executeRetiredRepair: args => require("../lib/slim/retired-company-repair").executeRetiredCompanyRepair(mcp, args),
  wakeTicket: (ticket, event) => { rt.host.enqueue(ticket, event); tickSoon(); },
});

const intakeState = intake.createIntakeState(path.join(cfg.stateDir, "intake.json"));
let first = !Object.keys(intakeState.data.tickets).length;
let lastTurn = null;
let polling = false;

const checkCoverage = require("../lib/slim/channel-coverage").createChannelCoverage({
  mcp, isStopped: () => killSwitch.state().engaged,
  listChannels: () => mcp.call("discord", "discord_channels", {}, false),
  getTicket: async number => {
    try {
      const record = await mcp.call("support", "support_get", { kind: "ticket", number }, false);
      if (record?.text === `Error: ticket #${number} not found`) return { missing: true };
      return record;
    } catch (e) {
      if (e.message.includes(`ticket #${number} not found`)) return { missing: true };
      throw e;
    }
  },
});
let coverageAt = 0, unmatchedChannels = [];

async function tick() {
  if (polling) return;
  polling = true;
  const beat = { at: new Date().toISOString(), mode: cfg.mode, killSwitch: killSwitch.state().engaged, ...limiter.stats(), typing: [...typing.keys()], errors: [] };
  try {
    // 1 intake
    try {
      const items = await intake.poll({ mcp, cfg, state: intakeState, first,
        staffSourced: (n, e) => rt.store.load(n).staffSourceTimes?.includes(`${e.authorId}:${Date.parse(e.at)}`),
      });
      first = false;
      for (const it of items) {
        if (it.reopened) {
          const state = rt.store.load(it.ticket);
          state.closed = false;
          state.reopenedAt = new Date().toISOString();
          rt.store.save(state);
        }
        if (it.names?.length) rt.host.setPlayerNames(it.ticket, it.names);
        if (it.category) { const s0 = rt.store.load(it.ticket); if (s0.category !== it.category) { s0.category = it.category; rt.store.save(s0); } }
        if (it.takeover && it.lastHumanAt) { const s = rt.store.load(it.ticket); s.lastHumanAt = it.lastHumanAt; rt.store.save(s); }
        // A brand-new ticket: typing at once and the clock from when it opened.
        if (it.isNew && it.channelId && !rt.store.load(it.ticket).paused) {
          startTyping(it.ticket, it.channelId);
          if (it.openedAt) clock.message(it.ticket, { messageId: `opened-${it.ticket}`, at: it.openedAt, typingAt: new Date().toISOString() });
        }
        log(`ticket ${it.ticket}: ${it.events.length} event(s)${it.takeover ? " (takeover)" : it.isNew ? ` (new, typing ${it.openedAt ? Date.now() - Date.parse(it.openedAt) : "?"} ms after it opened)` : ""}`);
        deliver(it.ticket, it.events, { intro: it.intro });
      }
      beat.openTickets = Object.entries(intakeState.data.tickets).filter(([, t]) => t.open).map(([n]) => Number(n));
      // Fast pickup watches every open ticket channel Keir may answer in, plus the owner's DM.
      for (const [n, t] of Object.entries(intakeState.data.tickets)) {
        if (t.open && t.channelId && !rt.store.load(n).paused) fast.watch(t.channelId, { ticket: Number(n) });
        else if (t.channelId) fast.unwatch(t.channelId);
      }
      if (cfg.ownerDmChannel) fast.watch(cfg.ownerDmChannel, { dm: true });
    } catch (e) { beat.errors.push(`intake: ${e.message}`); }
    if (Date.now() - coverageAt >= 5 * 60000) {
      coverageAt = Date.now();
      try { unmatchedChannels = await checkCoverage(intakeState.data.tickets); }
      catch (e) { beat.errors.push(`channel coverage: ${e.message}`); }
    }
    beat.unmatchedTicketChannels = unmatchedChannels;
    // 2 owner answers
    try {
      if (approvalsLive() && fs.existsSync(approvalTestFile) && ownerDm.ready) {
        const id = fs.readFileSync(approvalTestFile, "utf8").trim();
        if (!/^promote-[a-f0-9]{10}$/.test(id)) throw new Error("Invalid approval test request.");
        const card = renderCard({ ticket: 0, id, kind: "promote", payload: {
          what: "Test only", why: "This checks approval delivery and permissions. Responding has no game effect.",
        } });
        card.content = "**Keir approval test**";
        card.embeds[0].title = "Can you respond to this approval card?";
        card.components[0].components[0].label = "Approve test";
        card.components[0].components[1].label = "Decline test";
        const delivery = await ownerDm.sendCard({ ticket: 0, id, kind: "promote", card, test: true });
        if (!delivery.sent) throw new Error(delivery.reason);
        fs.unlinkSync(approvalTestFile);
      }
      ownerDm.retireInactive((ticket) => !approvalTicketClosed(ticket));
      for (const a of await ownerDm.answers(approvalOf)) {
        if (a.test) {
          ownerDm.closeCard(a.approvalId);
          log(`approval test ${a.approvalId}: ${a.answer.status} by ${a.actor}`);
          continue;
        }
        const approval = approvalOf(a.ticket, a.approvalId);
        if (!approval || approval.status !== "pending" || pendingAnswers.has(a.approvalId)) continue;
        const ans = a.answer || parseAnswer(a.content, approval);
        pendingAnswers.add(a.approvalId);
        limited(async () => {
          const status = await approvalTicketStatus(a.ticket);
          if (status === "inactive") ownerDm.closeCard(a.approvalId, "The ticket is closed.");
          if (status !== "active" || !approvalsLive()) return;
          if (approvalOf(a.ticket, a.approvalId)?.status !== "pending") return;
          const by = cfg.ownerIds.includes(a.actor) ? "owner" : `developer ${a.actor}`;
          log(`ticket ${a.ticket}: ${by} answered ${a.approvalId}: ${ans.status}`);
          const queued = approvedRepairs.record(a.ticket, approval, ans, a.actor);
          startTyping(a.ticket, intakeState.data.tickets[a.ticket]?.channelId);
          const wake = rt.host.answer(a.ticket, a.approvalId, { ...ans, by });
          ownerDm.closeCard(a.approvalId);
          if (queued) void approvedRepairs.tick().catch(e => log(`Repair follow-up: ${e.message}`));
          if (a.typedMessage || !a.clicked) void ownerDm.acknowledge(a.typedMessage || a.messageId);
          return wake;
        }, { urgent: true }).catch((e) => log(`answer failed: ${e.message}`)).finally(() => pendingAnswers.delete(a.approvalId));
      }
      // Cards answered elsewhere (CLI, ticket channel) stop being polled.
      for (const n of rt.store.list()) for (const x of rt.store.load(n).approvals) if (x.status !== "pending") ownerDm.closeCard(x.id);
      if (approvalsLive()) {
        await ownerDm.flushMirrors(approvalOf, approvalsLive, approvalTicketStatus);
        await ownerDm.closeMirrors();
      }
      await ownerDm.escalatePendingDecisions({
        approvalOf,
        canSend: () => !killSwitch.state().engaged,
        activeTicket: (ticket) => {
          const entry = intakeState.data.tickets[ticket];
          const state = rt.store.load(ticket);
          return entry?.open && entry.channelId && cfg.guildId && !state.closed && !state.paused
            ? `https://discord.com/channels/${cfg.guildId}/${entry.channelId}`
            : null;
        },
      });
    } catch (e) { beat.errors.push(`owner answers: ${e.message}`); }
    // 3 fixes going live: wake the ticket the moment its watched fix is on the game
    try {
      await require("../lib/slim/deploy").checkLiveWatches({ store: rt.store, repo: cfg.gameRepo, releasesFile: cfg.deployReleasesFile, deliver, log: (m) => log(m) });
    } catch (e) { beat.errors.push(`live watch: ${e.message}`); }
    // 4 reminders and held messages
    try {
      let turn = null;
      try { turn = (await mcp.call("engine", "engine_health", {}, false)).turn ?? null; } catch { /* turn unknown this poll */ }
      const turned = turn != null && lastTurn != null && turn !== lastTurn;
      if (turn != null) lastTurn = turn;
      const busy = new Set(queue.busy());
      for (const n of rt.store.list()) {
        const s = rt.store.load(n);
        if (s.closed || intake.SKIP_CATEGORIES.has(s.category)) continue;
        if (s.paused?.by === "budget" && intakeState.data.tickets[n]?.open) rt.host.refreshDailyBudget(s);
        if (s.paused) continue;
        if (intakeState.data.tickets[n]?.open && S.reconcileCompletion(s)) rt.store.save(s);
        const r = s.reminder;
        const due = r && ((r.minutes && Date.now() >= Date.parse(r.setAt) + r.minutes * 60000) || (!r.minutes && turned));
        const pendingFile = path.join(cfg.stateDir, "pending", `ticket-${n}.json`);
        const held = fs.existsSync(pendingFile) && JSON.parse(fs.readFileSync(pendingFile, "utf8") || "[]").length > 0;
        const canReview = intakeState.data.tickets[n]?.open && !busy.has(n) && !killSwitch.state().engaged;
        const review = canReview ? S.closureReviewEvent(s) : null;
        const evidenceReviews = canReview ? S.evidenceReviewEvents(s) : [];
        for (const event of evidenceReviews) rt.host.enqueue(n, event);
        const events = [];
        if (due) events.push({ role: "reminder", at: new Date().toISOString(), text: `${r.reason}${turned ? ` (turn ${turn} has run)` : ""}` });
        if (review) events.push(review);
        if (events.length) deliver(n, events);
        else if (evidenceReviews.length || (held && !killSwitch.state().engaged)) deliver(n, []);
      }
    } catch (e) { beat.errors.push(`reminders: ${e.message}`); }
  } finally {
    Object.assign(beat, limiter.stats());
    fs.writeFileSync(path.join(cfg.stateDir, "heartbeat.json"), JSON.stringify(beat), { mode: 0o600 });
    if (beat.errors.length) log(`poll errors: ${beat.errors.join("; ")}`);
    polling = false;
  }
}

// Fast pickup: a person's new message starts typing now and runs intake now, not at the next slow poll.
let soon = [];
function tickSoon() {
  for (const t of soon) clearTimeout(t);
  // The message reaches the ticket history a few seconds after Discord; look again until it is there.
  soon = [2500, 5000, 9000, 15000, 25000].map((ms) => setTimeout(() => tick().catch(() => {}), ms));
}
const fast = createFastWatch({
  discord, botId: null, log: (m) => log(m),
  onHuman: async (h) => {
    if (h.dm) { if (cfg.ownerIds.includes(String(h.authorId))) tickSoon(); return; }
    const st = rt.store.load(h.ticket);
    if (st.paused || st.closed || killSwitch.state().engaged) return;
    const started = startTyping(h.ticket, h.channelId);
    clock.message(h.ticket, { messageId: h.messageId, at: h.at, typingAt: new Date().toISOString() });
    log(`ticket ${h.ticket}: new message ${h.messageId}${started ? ", typing" : ""} (${Date.now() - Date.parse(h.at)} ms after it was sent)`);
    tickSoon();
  },
});

// Public channels: one decision at a time, never taking a ticket's slot.
// The Discord bot still uses the existing /api/summon/feedback route.
function startFeedback() {
  const releaseFile = process.env.KEIR_SLIM_RELEASES_FILE || "/opt/keir-slim/releases.jsonl";
  const releaseHistory = fs.existsSync(releaseFile)
    ? fs.readFileSync(releaseFile, "utf8").trim().split("\n").flatMap((line) => {
      try { return [JSON.parse(line)]; } catch { return []; }
    }).reverse()
    : [];
  let botIdentity;
  const server = createFeedbackServer({
    file: path.join(cfg.stateDir, "answer-feedback.json"),
    discord,
    identity: () => botIdentity ||= (async () => {
      const me = await discord("GET", "/users/@me");
      const guildId = cfg.guildId || (await discord("GET", "/users/@me/guilds"))?.[0]?.id;
      return { botId: me.id, guildId };
    })().catch((err) => { botIdentity = null; throw err; }),
    describeAnswer: (ticket, messageId) => {
      const post = rt.store.load(ticket).posts.find((entry) => entry.messageIds?.includes(messageId));
      const release = post && releaseHistory.find((entry) => Date.parse(entry.at) <= Date.parse(post.at));
      return post ? { source: "slim", release: release?.sha || null } : { source: "support", release: null };
    },
    staffIds: [...cfg.staffIds, ...cfg.fullOperatorIds],
    log,
  });
  server.on("error", (err) => log(`Discord feedback server: ${err.code || "listener error"}`));
  server.listen(Number(process.env.KEIR_SLIM_FEEDBACK_PORT || 9763), "127.0.0.1", () => log("Discord feedback callback listening"));
}

async function startPublic() {
  const pub = require("../lib/slim/public");
  const guildId = cfg.guildId || (await discord("GET", "/users/@me/guilds"))?.[0]?.id;
  const me = await discord("GET", "/users/@me");
  if (!guildId || !me?.id) throw new Error("Discord mentions unavailable: no guild or bot id");
  const audit = pub.createPublicLog(path.join(cfg.stateDir, "public-mentions.jsonl"));
  const post = pub.createMentionPoster({ discord, assertLive: () => killSwitch.assertClear("A mention reply") });
  const makeJudge = (options) => require("../lib/slim/public-judge").createPublicJudge({
    cfg, sessions: rt.sessions, toolServer: rt.toolServer, adapters: rt.adaptersFor(0), discord, log, ...options,
  });
  const judge = makeJudge({ post });
  let coordination;
  const ownerChannels = new Set();
  function trackOwnerChannel(c) {
    ownerChannels.delete(c.id);
    if (!playerOnly && c.type === 0 && /^(?:dev-bot|dev-chat(?:-\d+)?)$/.test(c.name)) ownerChannels.add(c.id);
  }
  const ownerOrigin = (channel, actor) => ownerChannels.has(channel) && cfg.fullOperatorIds.includes(actor);
  const projectChannel = channel => ownerChannels.has(channel);
  const productionRole = require("../lib/slim/developer-work").createProductionRoleAccess({
    guildId, discord, projectChannel, roleId: cfg.productionDeveloperRoleId,
  });
  const developerOrigin = require("../lib/slim/developer-work").createDeveloperAccess({ guildId, discord, projectChannel });
  const developerAccess = async m => m.guildId === guildId && m.access === "engineering" &&
    (ownerOrigin(m.channelId, m.authorId) || await developerOrigin(m.channelId, m.authorId));
  const authorized = m => m.guildId === guildId && m.access === "engineering" && ownerOrigin(m.channelId, m.authorId);
  const ownerOps = require("../lib/slim/owner-operations").createOwnerOperations({
    authorized: async m => m.guildId === guildId && m.access === "engineering" &&
      ownerChannels.has(m.channelId) && (cfg.operationsIds.includes(m.authorId) || await productionRole(m.channelId, m.authorId)),
    canInspect: m => m.guildId === guildId && m.access === "engineering" && ownerChannels.has(m.channelId),
    mayAct: () => cfg.mode === "live" && approvalsLive(), discord, mcp, file: path.join(cfg.stateDir, "owner-operations.sqlite"),
  });
  function assignOwnerWork(m, outcome) {
    if (!coordination) throw new Error("The project coordinator is unavailable.");
    return coordination.submitOwnerWork(m, outcome);
  }
  const operatorActions = require("../lib/slim/operator-actions").createOperatorActions({
    guildId, operatorIds: cfg.fullOperatorIds, ownerOrigin, productionRole, supportChannel: channelId => publicIntakeChannels.has(channelId),
    mayAct: () => cfg.mode === "live" && approvalsLive(), discord, mcp, token: gameControlToken,
    file: path.join(cfg.stateDir, "operator-actions.sqlite"),
  });
  const publicIntakeChannels = new Set();
  const githubMergeAuthor = m => authorized(m) ? cfg.githubAuthorIds[m.authorId] : null;
  const { createPrReviewer, mergeCommand } = require("../lib/slim/pr-review");
  const gameplayJudge = makeJudge({ analysis: true, operatorActions, developerAccess, ownerAccess: authorized, inspectOperations: ownerOps.inspect, assignOwnerWork,
    developerOperations: {
      review_or_merge: m => {
        if (mergeCommand(m) && !githubMergeAuthor(m)) return null;
        if (require("../lib/slim/pr-target").unsupportedPr(m.content,m.replyContext,cfg.gameRepoSlug)) return null;
        return reviewPullRequest(m, async () => {});
      },
      rollout: m => rollouts.request(m),
      release_configuration: m => configHeals.request(m),
      moderation: m => moderationActions.request(m),
    },
  });
  const configHeals = require("../lib/slim/config-heals").createConfigHeals({
    file: path.join(cfg.stateDir, "config-heals.json"),
    mcp, operationsIds: cfg.operationsIds, productionRole, mayAct: () => cfg.mode === "live" && approvalsLive(), post,
  });
  const moderationActions = require("../lib/slim/moderation-actions").createModerationActions({
    file: path.join(cfg.stateDir, "moderation-actions.json"),
    mcp, ownerIds: cfg.fullOperatorIds, ownerNames: [...cfg.ownerHandles, ...cfg.ownerNames],
    mayAct: () => cfg.mode === "live" && approvalsLive(),
  });
  const reviewPullRequest = createPrReviewer({
    cfg, adapters: rt.adaptersFor(0), sessions: rt.sessions, toolServer: rt.toolServer, discord,
    readRampConfig: configHeals.readRampConfig,
    authorForMerge: githubMergeAuthor,
    prepareMergeConflict: assignOwnerWork,
    afterMerge: require("../lib/slim/post-merge").createPostMerge({
      adapters: rt.adaptersFor(0), repository: cfg.gameRepoSlug, mcp, assign: assignOwnerWork,
      mayAct: () => cfg.mode === "live" && approvalsLive(),
    }),
    assertLive: () => killSwitch.assertClear("Post GitHub review"),
  });
  const rollouts = require("../lib/slim/rollout-actions").createRollouts({
    file: path.join(cfg.stateDir, "rollout-plans.json"),
    mcp, ownerIds: cfg.operationsIds, productionRole, promotionStatus: rt.adaptersFor(0).promotionStatus, mayAct: approvalsLive, post,
  });
  if (!playerOnly) {
    setInterval(() => rollouts.tick().catch((e) => log(`Rollout follow-up: ${e.message}`)), 60000);
    setInterval(() => configHeals.tick().catch((e) => log(`Config heal follow-up: ${e.message}`)), 60000);
  }
  const resolveRepository = require("../lib/slim/project-repository").repositoryResolver(cfg, rt.adaptersFor(0).organizationRepositories, log);
  const staffReply = require("../lib/slim/staff-mentions").createStaffReply({
    directMerge: githubMergeAuthor,
    async developerReply(m) {
      if (!(await developerAccess(m))) return;
      const result = await gameplayJudge(m);
      if (result.text) return result.preview || result.chart ? {text:result.text, preview:result.preview, chart:result.chart} : result.text;
      if (result.timedOut) {
        await assignOwnerWork(m, m.content.slice(0,1200));
        return "I’ll follow up here.";
      }
      return {silent:true};
    },
    ownerIds: cfg.ownerIds, reviewPullRequest, rolloutAction: rollouts.request, configHeal: configHeals.request,
    moderationAction: moderationActions.request,
    ownerOperation: async m => {
      try { return await ownerOps.request(m); }
      catch (error) {
        if (!approvalsLive() || !(authorized(m) || await productionRole(m.channelId, m.authorId))) throw error;
        log(`Owner operation ${m.messageId}: ${error.message}`);
        await assignOwnerWork(m, "Trace the owner's operational request. Check the original conversation, verify the live settings and diagnose the failed operation. Report the verified result or the precise next decision.");
        return "I couldn’t verify the change. I’ve queued an investigation and will report back here.";
      }
    },
    ticketForChannel: (id) => Number(Object.entries(intakeState.data.tickets).find(([, v]) => v.channelId === id)?.[0] || 0),
    answerGameplay: gameplayJudge,
    readTicket: (number) => mcp.call("support", "support_get", { kind: "ticket", number }, false).catch(() => null),
    enqueue: (n, e, record) => {
      if (intake.SKIP_CATEGORIES.has(String(record.category).toLowerCase())) return "staff-only";
      let state = rt.store.load(n);
      if (state.paused) return "paused";
      if (["closed", "resolved", "merged"].includes(record.status)) return "closed";
      if (state.closed) { state.closed = false; rt.store.save(state); }
      rt.host.enqueue(n, e);
      tickSoon();
      return "queued";
    },
  });
  const responder = pub.createPublicResponder({
    stateFile: path.join(cfg.stateDir, "public-state.json"), log: audit, judge, post, staffReply,
    skipStaffChannel: async ({ channelId }) => {
      const channel = await discord("GET", `/channels/${channelId}`);
      const parent = [10, 11, 12].includes(channel.type) && channel.parent_id
        ? await discord("GET", `/channels/${channel.parent_id}`) : null;
      const destination = parent || channel;
      if (intake.moderationChannel(channel.name) || intake.moderationChannel(destination.name)) return true;
      const known = Object.entries(intakeState.data.tickets).find(([, entry]) => entry.channelId === destination.id);
      const ticket = known?.[0] || /^ticket-.+-(\d+)$/i.exec(destination.name)?.[1];
      if (!ticket) return false;
      const record = await mcp.call("support", "support_get", { kind: "ticket", number: Number(ticket) }, false);
      if (Number(record?.number) !== Number(ticket)) throw new Error("Could not verify ticket before a staff reply.");
      return String(record.category).toLowerCase() === "moderation";
    },
    beginTyping: ({ channelId }) => presence.begin(channelId),
    mayAct: () => cfg.mode === "live" && !killSwitch.state().engaged,
  });
  const one = createLimiter(1);
  const { createHelp, createHelpWatcher, HELP_CHANNEL } = require("../lib/slim/new-player-help");
  if (cfg.publicMentions) {
    const recent = () => discord("GET", `/channels/${HELP_CHANNEL}/messages?limit=50`);
    const help = createHelp({
      file: path.join(cfg.stateDir, "new-player-help.json"), active: () => cfg.mode === "live" && !killSwitch.state().engaged,
      staff: [...cfg.fullOperatorIds, ...cfg.staffIds], log, post, recent, judge: makeJudge({ help: true }),
      replyTimeoutMs: cfg.wakeTimeoutMs,
    });
    const helpWatch = createHelpWatcher({ recent, ingest: help.ingest, log });
    void helpWatch.tick();
    setInterval(() => helpWatch.tick(), Math.max(15000, cfg.publicPollMs));
    setInterval(() => help.tick(), cfg.publicPollMs);
  }
  const [roles, channels, application] = await Promise.all([
    discord("GET", `/guilds/${guildId}/roles`).catch(() => []),
    discord("GET", `/guilds/${guildId}/channels`).catch(() => []),
    discord("GET", "/applications/@me").catch(() => null),
  ]);
  const developmentChannel = cfg.developmentChannel || channels.find((c) => c.name === "dev-bot")?.id;
  if (!playerOnly && developmentChannel && application?.id) {
    await ownerDm.configureMirror({ guildId, channelId: developmentChannel, applicationId: application.id, roles });
  }
  const intakeChannels = new Map(channels.map(c => [c.id, c]));
  const intakeRoles = new Map(roles.map(r => [r.id, r]));
  function refreshIntakeChannels() {
    publicIntakeChannels.clear();
    pub.publicChannels([...intakeChannels.values()], [...intakeRoles.values()], { guildId }).forEach(c => publicIntakeChannels.add(c.id));
  }
  refreshIntakeChannels();
  channels.forEach(trackOwnerChannel);
  if (!playerOnly && process.env.KEIR_COORD_URL) {
    try {
      const { createClient } = require("../lib/coordination-client");
      const { createBridge } = require("../lib/slim/coordination");
      const channel = process.env.KEIR_COORD_CHANNEL;
      const developers = new Set((process.env.KEIR_COORD_DEVELOPERS || "").split(",").map(id => id.trim()).filter(Boolean));
      if (!channel || !channels.some(item => item.id === channel) || !developers.size) {
        throw new Error("Set a staff channel in this guild and an explicit developer allowlist");
      }
      const call = createClient({ url: process.env.KEIR_COORD_URL, token: process.env.KEIR_COORD_TOKEN });
      coordination = createBridge({
        call, discord, file: path.join(cfg.stateDir, "coordination.sqlite"),
        channel, developers, ownerOrigin, projectChannel, developerOrigin, mayAct: approvalsLive, log,
      });
      setInterval(() => coordination.tick(), 15_000);
      const workerTokenFile = process.env.KEIR_COORD_WORKER_TOKEN_FILE;
      if (workerTokenFile) {
        const { createProjectWorker } = require("../lib/slim/project-worker");
        const gameRepairs = require("../lib/slim/game-repairs").createGameRepairs({
          file: path.join(cfg.stateDir, "game-repairs.sqlite"), mcp,
        });
        const worker = createProjectWorker({
          call: createClient({ url: process.env.KEIR_COORD_URL, token: fs.readFileSync(workerTokenFile, "utf8").trim() }),
          cfg, sessions: rt.sessions, toolServer: rt.toolServer, adapters: rt.adaptersFor(0), gameRepairs,
          discord, channel, developers, ownerOrigin, developerOrigin, productionRole, resolveRepository, operatorActions, mayAct: approvalsLive, log, listCapabilities: server => mcp.list(server),
          progress: (origin, text, phase) => post({ channelId: origin.channel, messageId: origin.message }, text, phase),
        });
        setInterval(() => worker.tick(), 15_000);
        void worker.tick();
        log("Keir project worker is polling Discord assignments");
      }
    } catch (error) {
      log(`Coordination disabled: ${error.message}`);
    }
  }
  const onEvent = pub.createMentionRouter({
    guildId, botId: me.id, ownerIds: cfg.operationsIds, staffIds: cfg.staffIds,
    developmentChannel,
    allowsPublicChannel: playerOnly ? id => cfg.publicMentions && publicIntakeChannels.has(id) && !staffChannels.has(id) : undefined,
    guild: { roles, channels },
    onMention: (m) => {
      try {
        m.gameRepoSlug = cfg.gameRepoSlug;
        if (coordination?.accept(m, {semanticIntake: m.developmentChannel})) return;
      } catch (error) {
        log(`Coordination intake failed: ${error.message}`);
        return;
      }
      const handled = m.staff || m.advisory ? responder.acceptStaff(m) : one.run(() => responder.handle(m));
      handled.catch((e) => log(`Discord mention ${m.messageId}: ${e.message}`));
    },
  });
  require("../lib/slim/discord-events").startDiscordEvents({
    token: process.env.DISCORD_BOT_TOKEN, stateFile: path.join(cfg.stateDir, "discord-event-session.json"),
    onEvent: (type, event) => {
      if (type === "GUILD_CREATE" && event.id === guildId) {
        intakeChannels.clear();
        intakeRoles.clear();
        (event.roles || []).forEach(r => intakeRoles.set(r.id, r));
        (event.channels || []).forEach(c => intakeChannels.set(c.id, c));
        refreshIntakeChannels();
        ownerChannels.clear();
        (event.channels || []).forEach(trackOwnerChannel);
      }
      if (event.guild_id === guildId) {
        if (type === "CHANNEL_DELETE") intakeChannels.delete(event.id);
        else if (["CHANNEL_CREATE","CHANNEL_UPDATE"].includes(type)) intakeChannels.set(event.id,event);
        else if (type === "GUILD_ROLE_DELETE") intakeRoles.delete(event.role_id);
        else if (["GUILD_ROLE_CREATE","GUILD_ROLE_UPDATE"].includes(type)) intakeRoles.set(event.role.id,event.role);
        if (/^(?:CHANNEL|GUILD_ROLE)_(?:CREATE|UPDATE|DELETE)$/.test(type)) refreshIntakeChannels();
        if (type === "CHANNEL_DELETE") ownerChannels.delete(event.id);
        else if (type === "CHANNEL_CREATE" || type === "CHANNEL_UPDATE") trackOwnerChannel(event);
      }
      ownerDm.updateMirrorRoles(type, event);
      if (type === "INTERACTION_CREATE" && event.data?.custom_id?.startsWith("keir_slim_approval:")) {
        ownerDm.voteFromInteraction(event, approvalOf, approvalsLive, approvalTicketAvailable).catch(() => log("Discord approval interaction could not be completed."));
        return;
      }
      onEvent(type, event);
    }, log, messageContent: (cfg.publicMentions || Boolean(coordination)) && Boolean(application?.flags & ((1 << 18) | (1 << 19))),
  });
  if (!playerOnly) setInterval(() => responder.retryStaff().catch((e) => log(`Staff replies: ${e.message}`)), 15000);
  log(`Discord mentions: staff ${playerOnly ? "off" : "on"}, public ${cfg.publicMentions ? "on" : "off"} (guild ${guildId})`);
  if (cfg.fomcAccessChannel && cfg.fomcAccessRole) {
    try {
      const access = require("../lib/slim/fomc-discord-access").createFomcDiscordAccess({ mcp, discord, guildId,
        channelId: cfg.fomcAccessChannel, roleId: cfg.fomcAccessRole, mayAct: approvalsLive,
      });
      const sync = () => access.sync().then(result => log(`FOMC Discord access: ${JSON.stringify(result)}`))
        .catch(error => log(`FOMC Discord access sync failed: ${error.message}`));
      void sync();
      setInterval(sync, 5 * 60000);
    } catch (error) { log(`FOMC Discord access sync disabled: ${error.message}`); }
  }
}

(async () => {
  fs.mkdirSync(cfg.stateDir, { recursive: true, mode: 0o700 });
  const dm = await ownerDm.check().catch((e) => ({ ok: false, reason: e.message }));
  log(`keir-slim live: model ${cfg.provider}:${cfg.model}${cfg.effort ? `@${cfg.effort}` : ""}, poll ${cfg.pollMs} ms, max ${cfg.maxConcurrentWakes} wakes, owner DM ${dm.ok ? "reachable" : `NOT reachable (${dm.reason})`}, kill switch ${killSwitch.state().engaged ? "ENGAGED" : "clear"}`);
  if (!dm.ok) { console.error("Approval cards cannot reach the owner; refusing to start."); process.exit(3); }
  try { startFeedback(); } catch { log("Discord feedback server could not load its vote store"); }
  await tick();
  setInterval(tick, cfg.pollMs);
  setInterval(() => approvedRepairs.tick().catch(e => log(`Repair follow-up: ${e.message}`)), 60000);
  const { checkEvidenceUpdates } = require("../lib/slim/evidence-watch");
  let checkingEvidence = false;
  async function checkEvidence() {
    if (checkingEvidence || killSwitch.state().engaged) return;
    checkingEvidence = true;
    try {
      const tickets = Object.keys(intakeState.data.tickets).map(Number)
        .filter(ticket => intakeState.data.tickets[ticket].open);
      const ready = await checkEvidenceUpdates({
        tickets, store: rt.store, log,
        read: id => mcp.call("ops-knowledge", "kanban_get", { id }, false),
        enqueue: (ticket, event) => rt.host.enqueue(ticket, event),
      });
      for (const ticket of ready) deliver(ticket, []);
    } finally {
      checkingEvidence = false;
    }
  }
  const syncEvidence = () => checkEvidence().catch(e => log(`Evidence follow-up: ${e.message}`));
  void syncEvidence();
  setInterval(syncEvidence, 2 * 60000);
  function startMentions() {
    startPublic().catch((e) => {
      log(`Discord mentions failed to start: ${e.message}`);
      setTimeout(startMentions, Math.max(30000, e.retryMs || 0));
    });
  }
  startMentions();
  setInterval(() => fast.tick().catch((e) => log(`fast watch: ${e.message}`)), cfg.fastPollMs);
  // New tickets: a cheap list read every 8 seconds; one appearing runs intake at once.
  setInterval(() => intake.newTickets({ mcp, state: intakeState }).then(async (ns) => {
    if (!ns.length) return;
    log(`new ticket(s) ${ns.map((t) => t.number).join(", ")}`);
    // Typing and the clock start now, from one quick read; the full intake follows.
    for (const t of ns) {
      if (typing.has(t.number) || rt.store.load(t.number).paused) continue;
      try {
        const channelId = (await mcp.call("support", "support_get", { kind: "ticket", number: t.number }, false))?.conversation?.channelId;
        if (channelId && startTyping(t.number, channelId) && t.createdAt) {
          clock.message(t.number, { messageId: `opened-${t.number}`, at: t.createdAt, typingAt: new Date().toISOString() });
          log(`ticket ${t.number}: new, typing ${Date.now() - Date.parse(t.createdAt)} ms after it opened`);
        }
      } catch (e) { log(`ticket ${t.number}: early typing failed: ${e.message}`); }
    }
    tickSoon();
  }).catch(() => {}), 2 * cfg.fastPollMs);
})();

for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => { log(`${sig}: stopping; running wakes are cut off`); process.exit(0); });
