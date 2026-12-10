"use strict";
const { SKIP_CATEGORIES } = require("./intake");
// The per-ticket session host. Each ticket has one continuing session; new
// events (player, staff or owner messages, an owner's answer, a reminder) are
// added to it in order, one wake at a time per ticket. Owner and staff
// messages go first. Nothing here retries a wake, counts handoffs or silences
// Keir because someone else posted: a person posting is context, and only an
// explicit pause stops Keir.

const fs = require("node:fs");
const path = require("node:path");
const S = require("./state");
const { buildTools } = require("./tools");
const { workspaceCommand } = require("./workspace-command");

const ROLE_ORDER = { owner: 0, staff: 1, approval: 2, player: 3, participant: 4, closure_review: 5, reminder: 6, system: 7 };
const LABEL = { owner: "OWNER", staff: "STAFF", player: "PLAYER", participant: "OTHER PERSON", approval: "OWNER ANSWER", closure_review: "CLOSURE REVIEW", reminder: "REMINDER", system: "SYSTEM" };

function instructions() {
  const dir = __dirname;
  return [fs.readFileSync(path.join(dir, "BRIEF.md"), "utf8"), fs.readFileSync(path.join(dir, "STYLE.md"), "utf8")].join("\n\n");
}

function formatEvents(events) {
  return [...events]
    .sort((a, b) => (ROLE_ORDER[a.role] ?? 9) - (ROLE_ORDER[b.role] ?? 9) || Date.parse(a.at) - Date.parse(b.at))
    .map((e) => `- [${e.at}] ${LABEL[e.role] || e.role.toUpperCase()}${e.name ? ` ${e.name}` : ""}: ${String(e.text || "").trim() || "(no text)"}${e.privateInstruction ? ` [Internal developer instruction from channel ${e.sourceChannel}, message ${e.sourceMessage}. Follow the request; share only the player-facing result here. ${e.instructionImages?.length ? "Use view_instruction_image for attached developer screenshots. " : ""}Quoted evidence: ${String(e.quotedEvidence || "").slice(0,1700)}]` : ""}${e.images ? ` [${e.images} screenshot(s)]` : ""}`)
    .join("\n");
}

/** Keir's Discord bot user, for @-mentions. */
const KEIR_BOT_ID = process.env.KEIR_BOT_USER_ID || "1479984768194969663";

/** In a ticket, an owner question is for Keir unless it names another recipient. */
function addressedToKeir(text) {
  const t = String(text || "").trim();
  if (/\b(?:keir|keith)\b/i.test(t) || new RegExp(`<@!?${KEIR_BOT_ID}>`).test(t)) return true;
  return t.endsWith("?") && !/<@!?\d+>/.test(t);
}

const TEAM_KINDS = new Set(["support_post", "staff_message", "status", "resolution", "fix", "finding", "heal_request", "reopen", "merge"]);
const ROUTINE = /^(?:resolution receipt recorded|discord-ticket-|closed; earlier resolution receipt kept|ticket channel)/i;
const sameText = (a, b) => String(a || "").replace(/\s+/g, " ").trim().slice(0, 80).toLowerCase() === String(b || "").replace(/\s+/g, " ").trim().slice(0, 80).toLowerCase();

/** What the team (not this session) did on the ticket since the last sync, oldest first. */
function teamActivity(events, state) {
  const since = Date.parse(state.syncedAt || 0) || 0;
  const mine = (state.posts || []).map((p) => p.text);
  return events
    .filter((e) => TEAM_KINDS.has(e.kind) && Date.parse(e.at) > since)
    .filter((e) => !(e.kind === "support_post" && mine.some((t) => sameText(t, e.text))))
    .filter((e) => !(e.kind === "status" && (!String(e.text || "").trim() || ROUTINE.test(String(e.text).trim()))))
    .map((e) => ({ at: new Date(e.at).toISOString(), who: e.kind === "support_post" ? "support team post" : e.kind === "staff_message" ? String(e.who || "staff") : `${e.kind} by ${String(e.who || "the team")}`, text: String(e.text || "").replace(/\s+/g, " ").trim().slice(0, 500) }))
    .slice(-12);
}

function wakePrompt({ ticket, state, events, now, first, intro, teamUpdates = [] }) {
  const parts = [];
  parts.push(`Now: ${new Date(now).toISOString()}`);
  if (teamUpdates.length) parts.push("The team worked on this ticket since you last did. This wins over your own earlier notes and plans: re-plan from it, and never build or post something they already did.", teamUpdates.map((u) => `- [${u.at}] ${u.who}: ${u.text}`).join("\n"));
  if (first) parts.push(`This is ticket ${ticket}. ${intro || ""} Start by reading it with ticket_read.`.trim());
  if (state.paused) parts.push(`The ticket is PAUSED by ${state.paused.by}. Do not post or change anything; finish.`);
  parts.push("New since you last finished:", formatEvents(events) || "- (nothing new; you were woken by a reminder)");
  parts.push("Ticket state:", S.render(state));
  if (events.some(e => e.id?.startsWith("evidence-review:"))) {
    parts.push("Read the linked work item with kanban_read if there is one, and read the ticket for a staff reply. Try the best remaining independent read if the record is still missing and the report still needs it. For outstanding work, complete missing tracking or delivery with request_staff_evidence. Record the result or exact access blocker. Send a player update only for a new finding or an actionable question.");
  }
  if (events.some(e => e.id?.startsWith("evidence-result:"))) {
    parts.push("Read the updated work item and current ticket. Verify the new finding against the underlying record if available. Use it to answer the outstanding question or advance the next check. Post only what is new to the player.");
  }
  if (events.some((e) => e.id?.startsWith("discord-staff:"))) {
    parts.push("Staff requested a ticket progress check. Read the latest ticket history and verify the current blocker or next checkpoint. Continue any authorized work you can do now. If work is already underway, follow it through and avoid starting a duplicate. Post meaningful progress in this ticket. Keep replies focused on the ticket, its status and anything the player needs to know. Leave agents, work boards, branches and other developer details out of Discord.");
  }
  const ownerQuestion = [...events].reverse().find((event) => event.role === "owner" && addressedToKeir(event.text));
  if (ownerQuestion) parts.push(`Answer this owner follow-up in the ticket: ${String(ownerQuestion.text).slice(0, 500)}`);

  if (events.some((e) => ["player", "owner", "staff", "participant"].includes(e.role))) parts.push("Investigate the reported outcome before replying. If a fix did not help, check the exact outcome still broken. Share what you can verify now. If the person is following up on missing evidence, read the ticket and its linked work item and take the best remaining investigative step before replying. Leave repeated status out of answers to new questions.");
  parts.push("Check ticket_read for the current channel before relying on old conclusions. Account for each later report. For a bug, trace the shared cause and every affected caller, test another applicable case, and verify the outcome on the live game. Record remaining work and take the next available step.");
  parts.push("Do what the ticket needs now, keep the state current, and end with finish, saying what this wake produced. A wake that produced nothing does not end waiting: post a verified finding (record the fact first), ask one question, or escalate to the owner or staff.");
  return parts.join("\n\n");
}

function createHost({ cfg, store, sessions, toolServer, adaptersFor, killSwitch, checkoutFor, sandboxFor = () => "read-only", now = () => Date.now(), log = () => {}, onWake = () => {}, onEffect = () => {}, alert = async () => {} }) {
  const chains = new Map();
  const pendingDir = path.join(cfg.stateDir, "pending");
  fs.mkdirSync(pendingDir, { recursive: true, mode: 0o700 });
  const pendingFile = (n) => path.join(pendingDir, `ticket-${Number(n)}.json`);
  const loadPending = (n) => { try { return JSON.parse(fs.readFileSync(pendingFile(n), "utf8")); } catch { return []; } };
  const writeEvents = (file, list) => {
    fs.writeFileSync(file + ".tmp", JSON.stringify(list), { mode: 0o600 });
    fs.renameSync(file + ".tmp", file);
  };
  const savePending = (n, list) => writeEvents(pendingFile(n), list);
  function uniqueEvents(events) {
    const seen = new Set();
    return events.filter((event) => {
      if (!event.id) return true;
      if (seen.has(event.id)) return false;
      seen.add(event.id);
      return true;
    });
  }
  // Messages being worked when the process stopped go back to pending, so a
  // restart in the middle of a wake loses nothing.
  const inflightFile = (n) => path.join(pendingDir, `inflight-${Number(n)}.json`);
  for (const f of fs.readdirSync(pendingDir).filter((x) => /^inflight-\d+\.json$/.test(x))) {
    const n = Number(f.match(/\d+/)[0]);
    try { savePending(n, uniqueEvents([...JSON.parse(fs.readFileSync(path.join(pendingDir, f), "utf8")), ...loadPending(n)])); } catch { /* unreadable: dropped */ }
    fs.rmSync(path.join(pendingDir, f), { force: true });
  }

  function enqueue(ticket, event) {
    const n = Number(ticket);
    const state = store.load(n);
    const ids = state.staffRequests || [];
    if (ids.includes(event.id)) return;
    savePending(n, uniqueEvents([...loadPending(n), event]));
    state.staffRequests = [...ids, event.id].slice(-200);
    if (event.sourceAt && event.authorId) {
      state.staffSourceTimes = [...(state.staffSourceTimes || []), `${event.authorId}:${Date.parse(event.sourceAt)}`].slice(-200);
    }
    store.save(state);
  }

  function refreshDailyBudget(state) {
    const day = new Date(now()).toISOString().slice(0, 10);
    if (state.budget.day === day) return;
    if (state.paused?.by === "budget" && state.budget.minutes < cfg.budget.minutesPerTicket) state.paused = null;
    state.budget = { ...state.budget, day, wakes: 0, alerted: state.paused?.by === "budget" };
    store.save(state);
  }

  /** Queue events for a ticket and wake its session when allowed. */
  function deliver(ticket, events, opts = {}) {
    const n = Number(ticket);
    const prev = chains.get(n) || Promise.resolve();
    const next = prev.catch(() => {}).then(() => wakeOnce(n, events, opts));
    chains.set(n, next);
    return next;
  }

  async function wakeOnce(n, events, opts) {
    const { intro } = opts || {};
    let state = store.load(n);
    if (SKIP_CATEGORIES.has(state.category)) return { ticket: n, skipped: "staff-only" };
    let queued = uniqueEvents([...loadPending(n), ...events]);
    for (const e of queued) if (["player", "owner", "staff", "participant"].includes(e.role)) state = S.recordHuman(state, e);
    const closureReview = queued.find(e => e.role === "closure_review" && e.id === S.closureReviewEvent(state, now())?.id);
    const hadClosureReview = queued.some(e => e.role === "closure_review");
    queued = queued.filter(e => e.role !== "closure_review" || e === closureReview);
    if (hadClosureReview && !queued.length) {
      savePending(n, []);
      return { ticket: n, skipped: "stale closure review" };
    }
    if (events.some((e) => e.role === "reminder")) state.reminder = null;
    store.save(state);
    if (cfg.mode === "off") { savePending(n, queued); return { ticket: n, skipped: "off" }; }
    if (killSwitch.state().engaged) { savePending(n, queued); return { ticket: n, skipped: "kill switch" }; }
    refreshDailyBudget(state);
    if (state.paused) { savePending(n, queued); return { ticket: n, skipped: "paused" }; }
    if (state.closed && !events.some((e) => ["player", "owner", "staff"].includes(e.role))) { savePending(n, []); return { ticket: n, skipped: "closed" }; }
    // Budget: a ceiling per ticket, then pause and tell the coordinator.
    if (state.budget.wakes >= cfg.budget.wakesPerDay || state.budget.minutes >= cfg.budget.minutesPerTicket) {
      state.paused = { by: "budget", at: new Date(now()).toISOString(), reason: `budget reached (${state.budget.wakes} wakes today, ${Math.round(state.budget.minutes)} minutes in all)` };
      store.save(state); savePending(n, queued);
      if (!state.budget.alerted) { state.budget.alerted = true; store.save(state); await alert({ ticket: n, reason: state.paused.reason }).catch(() => {}); }
      return { ticket: n, skipped: "budget" };
    }
    writeEvents(inflightFile(n), queued);
    savePending(n, []);

    const operatorMessages = queued.filter(e => ["staff", "participant"].includes(e.role) && cfg.fullOperatorIds?.includes(String(e.authorId)));
    // What the ticket already held when this wake started. A wake advances it
    // only by adding to one of these counts, never by rewording a wait.
    const pre = store.load(n);
    const baseline = {
      established: (pre.established || []).length,
      receipts: (pre.receipts?.fixLive?.length || 0) + (pre.receipts?.paid?.length || 0),
      approvals: (pre.approvals || []).length,
      evidenceRequests: (pre.evidenceRequests || []).length,
      posts: (pre.posts || []).length,
    };
    const ctx = { operatorMessages, ticket: n, cfg, store, adapters: adaptersFor(n), killSwitch, now, baseline, effects: [], ruleHits: [], finished: null, playerNames: () => store.load(n).playerNames || [], ownerSpoke: queued.some((e) => e.role === "owner"), onEffect: (e) => onEffect(n, e) };
    const tools = buildTools(ctx);
    const provider = cfg.provider || "codex";
    const usesBrokerWorkspace = provider !== "codex";
    const previousProvider = state.sessionProvider || "codex";
    const sessionId = previousProvider === provider ? state.sessionId : state.providerSessions?.[provider];
    const wakeScope = new AbortController();
    const images = [];
    const instructionImages = queued.filter(e=>e.privateInstruction).flatMap(e=>e.instructionImages || []).slice(0,6);
    if (instructionImages.length) tools.push(require("./discussion-files").imageTool(instructionImages,async () => {
      if (killSwitch.state().engaged || store.load(n).paused) throw Error("Ticket is paused.");
    },"view_instruction_image"));
    if (usesBrokerWorkspace) {
      tools.push(workspaceCommand({
        checkout: () => checkoutFor(n), dependencyDir: cfg.gameRepo && path.join(cfg.gameRepo, "node_modules"),
        canWrite: () => sandboxFor(n) === "workspace-write" && !killSwitch.state().engaged && !store.load(n).paused,
        signal: wakeScope.signal,
      }));
    }
    if (usesBrokerWorkspace) {
      tools.push({
        name: "ticket_screenshot",
        description: "See one screenshot attached to this wake. Number them starting with 1.",
        input_schema: { type: "object", properties: { number: { type: "integer", minimum: 1 } }, required: ["number"] },
        handler: async ({ number }) => {
          const file = images[number - 1];
          if (!Number.isInteger(number) || !file) throw new Error("No screenshot with that number.");
          const type = path.extname(file).slice(1);
          return { number, image: { data: fs.readFileSync(file, "base64"), media_type: `image/${type === "jpg" ? "jpeg" : type}` } };
        },
      });
    }
    const calls = [];
    const endpoint = await toolServer.open({ tools, ctx, onCall: (c) => calls.push({ at: new Date(now()).toISOString(), name: c.name, ok: c.ok, ...(c.ok ? {} : { error: String(c.error).slice(0, 300) }) }) });
    // The team's activity on the ticket since the last wake (staff, owner and coordinator posts, fixes, status notes)
    // is read from the history first. It wins over the session's own notes: the next step is re-planned from it.
    let teamUpdates = [];
    try {
      const h = await require("./intake").readHistory(args => ctx.adapters.historyRead(args), n);
      if (h?.events) {
        const s1 = store.load(n);
        teamUpdates = teamActivity(h.events, s1);
        const latest = h.events.reduce((m, e) => Math.max(m, Date.parse(e.at) || 0), Date.parse(s1.syncedAt || 0) || 0);
        if (teamUpdates.length) {
          const facts = teamUpdates.map((u) => ({ fact: `${u.who} (${u.at.slice(0, 16).replace("T", " ")} UTC): ${u.text}`, source: "ticket history, team update" }));
          const synced = S.applyUpdate(s1, { established: facts, next: { step: "Re-plan from the team's latest update before acting: it wins over your own earlier notes", waits_on: "nothing" } }, now());
          synced.syncedAt = new Date(latest).toISOString();
          store.save(synced);
        } else if (latest) { s1.syncedAt = new Date(latest).toISOString(); store.save(s1); }
      }
    } catch (e) { log(`[keir-slim] ticket ${n} team sync: ${e.message}`); }

    // Screenshots: attach every image this session has not seen yet. If they cannot be loaded, the session is told once.
    if (adaptersFor && (!sessionId || queued.some((e) => ["player", "staff", "owner", "participant"].includes(e.role)))) {
      try {
        const got = (await ctx.adapters.ticketImages?.(n)) || [];
        const s0 = store.load(n);
        const seen = new Set(usesBrokerWorkspace ? s0.providerSeenImages?.[provider] || [] : s0.seenImages || []);
        const dir = path.join(cfg.stateDir, "sessions", `ticket-${n}`, "images");
        for (const img of got) {
          const hash = require("node:crypto").createHash("sha1").update(img.data).digest("hex").slice(0, 16);
          if (seen.has(hash)) continue;
          fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
          const file = path.join(dir, `${hash}.${(img.mimeType.split("/")[1] || "png").replace("jpeg", "jpg")}`);
          fs.writeFileSync(file, Buffer.from(img.data, "base64"), { mode: 0o600 });
          images.push(file); seen.add(hash);
        }
        if (images.length) {
          if (usesBrokerWorkspace) s0.providerSeenImages = { ...s0.providerSeenImages, [provider]: [...seen].slice(-50) };
          else s0.seenImages = [...seen].slice(-50);
          store.save(s0);
        }
      } catch (e) {
        const s0 = store.load(n);
        if (!s0.imageFailNoted) {
          s0.imageFailNoted = true; store.save(s0);
          queued.push({ role: "system", at: new Date(now()).toISOString(), text: "This ticket's screenshots could not be loaded for you. If it matters, say so once, then work from the text, the page link and the records. Never ask the player again to describe or resend a screenshot." });
        }
        log(`[keir-slim] ticket ${n} images: ${e.message}`);
      }
    }
    const started = now();
    let outcome;
    try {
      outcome = await sessions.wake({
        ticket: n,
        sessionId,
        cwd: checkoutFor(n),
        sandbox: sandboxFor(n),
        instructions: instructions(),
        prompt: wakePrompt({ ticket: n, state: store.load(n), events: queued, now: now(), first: !sessionId, intro, teamUpdates }) + (images.length ? `\n\n${images.length} screenshot(s) from this ticket. ${usesBrokerWorkspace ? "Use ticket_screenshot to view them." : "They are attached to this message as images. Look at them before asking anything about them."}` : ""),
        images,
        url: endpoint.url,
        completionUrl: endpoint.completionUrl,
        toolCatalog: endpoint.toolCatalog,
        timeoutMs: cfg.wakeTimeoutMs,
      });
    } catch (e) {
      outcome = { error: e.message };
      log(`[keir-slim] ticket ${n} wake failed: ${e.message}`);
    } finally {
      wakeScope.abort();
      endpoint.close();
      fs.rmSync(inflightFile(n), { force: true });
    }
    const minutes = (now() - started) / 60000;
    state = store.load(n);
    if (outcome.sessionId) {
      if (state.sessionId && previousProvider !== provider) {
        state.providerSessions = { ...state.providerSessions, [previousProvider]: state.sessionId };
      }
      state.sessionId = outcome.sessionId;
      state.sessionProvider = provider;
    }
    state.budget.wakes += 1;
    state.budget.minutes += minutes;
    if (closureReview && !state.closed) {
      const needsRetry = outcome.error || outcome.timedOut || !ctx.finished || ctx.closureRetry;
      const retryAt = needsRetry && state.closureReview?.id !== closureReview.id ? now() + 5 * 60000 : null;
      state.closureReview = { id: closureReview.id, retryAt };
      if (needsRetry && !retryAt) log(`[keir-slim] ticket ${n}: closure review did not finish after retry`);
    }
    store.save(state);
    // A wake that added nothing to the ticket is the failure mode: the ticket
    // must move (a verified fact, a question, an escalation) or the next wake
    // is told to escalate instead of waiting again.
    if (!closureReview && !outcome.error && !outcome.timedOut) {
      const s3 = store.load(n);
      const b = ctx.baseline;
      const receipts = (s3.receipts?.fixLive?.length || 0) + (s3.receipts?.paid?.length || 0);
      const produced = (s3.established || []).length > b.established || receipts > b.receipts
        || (s3.approvals || []).length > b.approvals || (s3.evidenceRequests || []).length > b.evidenceRequests
        || (s3.posts || []).length > b.posts;
      if (produced) {
        if (s3.stallWakes) { s3.stallWakes = 0; store.save(s3); }
      } else if (!s3.closed && !s3.paused) {
        s3.stallWakes = (s3.stallWakes || 0) + 1;
        store.save(s3);
        if (s3.stallWakes >= 2) {
          s3.stallWakes = 0; store.save(s3);
          log(`[keir-slim] ticket ${n}: two wakes produced nothing; finish now requires a finding, a question or an escalation`);
        }
      }
    }
    // The owner asked Keir something and the wake ended without a post: wake again at once, at most twice.
    {
      const s2 = store.load(n);
      const lastPost = Math.max(0, ...s2.posts.filter((p) => p.delivered !== false).map((p) => Date.parse(p.at)));
      const newest = [...queued].reverse().find((e) => (e.role === "owner" || operatorMessages.includes(e)) && addressedToKeir(e.text));
      if (newest && (!s2.ownerAsk || Date.parse(newest.at) > Date.parse(s2.ownerAsk.at))) s2.ownerAsk = { at: newest.at, text: String(newest.text).slice(0, 500) };
      const ask = s2.ownerAsk && Date.parse(s2.ownerAsk.at) > lastPost ? s2.ownerAsk : null;
      if (!ask && s2.ownerAsk) { s2.ownerAsk = null; store.save(s2); }
      if (ask && !s2.closed && !s2.paused && !(s2.dispute && !s2.dispute.review)) {
        const tries = s2.ownerRetryFor === ask.at ? s2.ownerRetries || 0 : 0;
        if (tries < 2) {
          s2.ownerRetryFor = ask.at; s2.ownerRetries = tries + 1; store.save(s2);
          setImmediate(() => deliver(n, [{ role: "system", at: new Date(now()).toISOString(), text: `The authorized requester asked you directly (${ask.at}): "${String(ask.text).slice(0, 500)}". You have not answered. Answer them now with post_reply in this ticket, with the answer and any specific evidence they asked for. Never record the answer only in ticket state; do not finish without posting.` }]));
        } else log(`[keir-slim] ticket ${n}: owner question still unanswered after 2 retries`);
      }
    }
    // The newest message from a person must never be left without a reply because a post was refused: retry it.
    const after = store.load(n);
    const lastPostAt = Math.max(0, ...after.posts.filter((p) => p.delivered !== false).map((p) => Date.parse(p.at)));
    const unanswered = after.lastHumanAt && Date.parse(after.lastHumanAt) > lastPostAt && !after.closed && !after.paused;
    if (unanswered && ctx.ruleHits.length && !(after.dispute && !after.dispute.review)) {
      const tries = after.retryFor === after.lastHumanAt ? after.retries || 0 : 0;
      if (tries < 2 && (!after.reminder || (after.reminder.minutes || 99) > 5)) {
        after.retryFor = after.lastHumanAt; after.retries = tries + 1;
        after.reminder = { after: "5 minutes", minutes: 5, reason: "Answer the person's newest message in one consolidated reply: your last draft was refused", setAt: new Date(now()).toISOString() };
        store.save(after);
      }
    }
    const report = { ticket: n, events: queued, startedAt: new Date(started).toISOString(), minutes: Math.round(minutes * 100) / 100, finished: Boolean(ctx.finished || outcome.completion), sessionId: state.sessionId, restarted: Boolean(outcome.restarted), timedOut: Boolean(outcome.timedOut), error: outcome.error || null, usage: outcome.usage || null, effects: ctx.effects, ruleHits: ctx.ruleHits, calls, finalText: outcome.result || null };
    onWake(report);
    return report;
  }

  function pause(ticket, { by, reason }) {
    const s = store.load(ticket);
    s.paused = { by: String(by || "staff").slice(0, 80), at: new Date(now()).toISOString(), reason: String(reason || "").slice(0, 300) };
    store.save(s);
    return s.paused;
  }

  /** Resume a paused ticket; anything that arrived meanwhile is delivered. */
  function resume(ticket) {
    const s = store.load(ticket);
    s.paused = null;
    if (s.budget) s.budget.alerted = false;
    store.save(s);
    return deliver(ticket, [{ role: "system", at: new Date(now()).toISOString(), text: "The pause is lifted." }]);
  }

  /** The player's own names (account, display, character), for the name rule. */
  function setPlayerNames(ticket, names) {
    const s = store.load(ticket);
    s.playerNames = [...new Set((names || []).filter(Boolean).map((x) => String(x).slice(0, 60)))];
    store.save(s);
    return s.playerNames;
  }

  /** The owner's answer to an approval request becomes an event in the session. */
  function answer(ticket, approvalId, { status, text, by = "owner" }) {
    const { state, approval } = S.answerApproval(store.load(ticket), approvalId, { status, text }, now());
    if (!approval) throw new Error(`no approval ${approvalId} on ticket ${ticket}`);
    store.save(state);
    return deliver(ticket, [{ role: "approval", name: by, at: new Date(now()).toISOString(), text: `${approval.kind} ${approval.id} (${approval.summary}): ${approval.status}${approval.answer ? `, ${approval.answer}` : ""}` }]);
  }

  return { enqueue, deliver, pause, resume, refreshDailyBudget, setPlayerNames, answer, wakePrompt, formatEvents };
}

module.exports = { createHost, instructions, formatEvents, wakePrompt, teamActivity, addressedToKeir };
