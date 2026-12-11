"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const rules = require("../lib/slim/rules");
const S = require("../lib/slim/state");
const { buildTools, checkPublicText } = require("../lib/slim/tools");
const { createHost, wakePrompt } = require("../lib/slim/host");
const { createSlimToolServer } = require("../lib/slim/toolserver");
const { configToml, threadIdFrom } = require("../lib/slim/codex-session");
const { createReplayAdapters } = require("../lib/slim/adapters");
const { slimConfig, mayAct } = require("../lib/slim/config");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "keir-slim-"));
const clear = { state: () => ({ engaged: false }) };
const engaged = { state: () => ({ engaged: true, reason: "test" }) };
const base = (over = {}) => ({ state: S.emptyState(1), names: ["sababa", "Moshe Greenbaum"], ownerNames: ["Egg"], ownerPrivateNames: ["Ownername"], ...over });
const rulesHit = (text, over) => rules.checkPost(text, base(over)).problems.map((p) => p.rule);

test("config is off by default and only live may act", () => {
  assert.equal(slimConfig({}).mode, "off");
  assert.equal(slimConfig({ KEIR_SLIM_MODE: "nonsense" }).mode, "off");
  assert.equal(slimConfig({}).model, "gpt-6.2-sol");
  assert.equal(mayAct({ mode: "replay" }, clear), false);
  assert.equal(mayAct({ mode: "live" }, engaged), false);
  assert.equal(mayAct({ mode: "live" }, clear), true);
});

test("hard rules: a plain, sourced answer passes", () => {
  assert.deepEqual(rulesHit("Your bank failed on turn 183. The central bank's CA$6.36B advance was spent on bills, and that sank it. That is our bug."), []);
  assert.deepEqual(rulesHit("It is not fixed yet. A fix is being built, and I'll check your numbers after the next turn."), []);
  assert.deepEqual(rulesHit("Hi Moshe, I found the cause."), []);
});

test("a post carries a recorded fact, not a wording", async () => {
  // The phrase list is gone on purpose: the tool contract is the gate now.
  const filler = "There is no estimated time for the breakdown yet. I will update you here when it is available.";
  assert.ok(!rulesHit(filler, { kind: "answer" }).includes("waiting_copy"));
  const { tools } = fakeCtx();
  const refused = await tools.post_reply.handler({ text: filler, kind: "answer", basis: "no facts" });
  assert.equal(refused.posted, false);
  assert.equal(refused.problems[0].rule, "no_new_fact");
  await tools.update_state.handler({ established: [{ fact: "the vote share fell before the merger", source: "election record turn 402" }] });
  const posted = await tools.post_reply.handler({ text: "The vote share fell before the merger.", kind: "answer", basis: "election record turn 402" });
  assert.equal(posted.posted, true);
});

test("a handoff claim needs the card it describes", () => {
  const s = S.emptyState(1);
  assert.ok(rulesHit("The change is with the team for a decision.", { state: s }).includes("handoff_claim"));
  const pending = S.addApproval(s, "decision", { question: "Cash or rebuild?", options: ["Cash", "Rebuild"] }).state;
  assert.ok(!rulesHit("The change is with the team for a decision.", { state: pending }).includes("handoff_claim"));
});

test("a wake must produce something: finish waiting is refused until it does", async () => {
  const { tools, store } = fakeCtx();
  const s = store.load(7);
  s.lastHumanAt = new Date().toISOString();
  s.stallWakes = 1;
  store.save(s);
  const idle = await tools.finish.handler({ next_step: "keep looking", waits_on: "nothing" });
  assert.equal(idle.state, "open");
  assert.match(idle.note, /produced nothing/);
  await tools.update_state.handler({ established: [{ fact: "the record is not in the public API", source: "gamestate turn 402" }] });
  assert.equal((await tools.finish.handler({ next_step: "read the ledger", waits_on: "nothing" })).state, "waiting");
});

test("one open question per ticket until a fact is recorded", async () => {
  const { tools } = fakeCtx();
  assert.equal((await tools.post_reply.handler({ text: "Which world is this on?", kind: "question", basis: "no facts" })).posted, true);
  const again = await tools.post_reply.handler({ text: "Can you send the turn number?", kind: "question", basis: "no facts" });
  assert.equal(again.posted, false);
  assert.equal(again.problems[0].rule, "one_question");
  await tools.update_state.handler({ established: [{ fact: "the ticket names world 12", source: "ticket_read" }] });
  assert.equal((await tools.post_reply.handler({ text: "Which sector is affected?", kind: "question", basis: "ticket_read" })).posted, true);
});

test("finish outcomes must match what the wake did", async () => {
  const { tools } = fakeCtx();
  assert.equal((await tools.finish.handler({ next_step: "x", waits_on: "nothing", outcome: "answered" })).state, "open");
  assert.equal((await tools.finish.handler({ next_step: "x", waits_on: "nothing", outcome: "escalated" })).state, "open");
  assert.equal((await tools.finish.handler({ next_step: "x", waits_on: "nothing", outcome: "asked" })).state, "open");
});

test("evidence watch: wakes on a new finding, skips its own notes and deduplicates after restart", async () => {
  const { checkEvidenceUpdates } = require("../lib/slim/evidence-watch");
  const state = S.emptyState(7);
  state.evidenceRequests = [
    { key: "vote totals", cardId: 81, at: "2026-12-10T18:00:00Z" },
    { key: "candidate count", cardId: 82, at: "2026-12-10T18:00:00Z" },
  ];
  const seen = [];
  const check = () => checkEvidenceUpdates({
    tickets: [7],
    store: { load: () => state },
    read: async id => ({
      id, tickets: [7],
      events: [
        { created_at: "2026-12-10T18:10:00Z", event_type: "progress", actor: id === 81 ? "codex" : "keir", summary: "Found a tally receipt" },
        { created_at: "2026-12-10T17:10:00Z", event_type: "progress", actor: "codex", summary: "Older note" },
      ],
    }),
    enqueue: (ticket, event) => {
      seen.push({ ticket, event });
      state.staffRequests = [...(state.staffRequests || []), event.id];
    },
    log: () => {},
  });
  assert.deepEqual(await check(), [7]);
  assert.deepEqual(await check(), []);
  assert.equal(seen.length, 1);
  const prompt = wakePrompt({ ticket: 7, state, events: [seen[0].event], now: Date.parse("2026-12-10T18:10:00Z") });
  assert.ok(prompt.includes("Read the updated work item"));
  assert.ok(!prompt.includes("Found a tally receipt"));
});

test("hard rules: leaks", () => {
  assert.ok(rulesHit("See /root/projects/game/src/bank.ts").includes("leak_internal"));
  assert.ok(rulesHit("PR #7468 fixes it").includes("leak_internal"));
  assert.ok(rulesHit("The support_get tool returned it").includes("leak_internal"));
  assert.ok(rulesHit("I asked the codex model").includes("leak_runtime"));
  assert.ok(rulesHit("Your id is 198551111605551129").includes("leak_private"));
  assert.ok(rulesHit("Write to someone@example.com").includes("leak_private"));
  assert.ok(rulesHit("Ownername is looking at it").includes("leak_private"));
});

test("hard rules: outcome claims need receipts", () => {
  assert.ok(rulesHit("The fix is live now.").includes("outcome_receipt"));
  assert.ok(rulesHit("CA$88M has been paid into your company.").includes("outcome_receipt"));
  assert.deepEqual(rulesHit("Once the fix is live, it will stop."), []);
  let s = S.addReceipt(S.emptyState(1), "fixLive", { what: "bank", verifiedRead: "read the bank after turn 190: open, equity CA$88M" });
  assert.deepEqual(rules.checkPost("The fix is live now.", base({ state: s })).problems, []);
  s = S.addReceipt(s, "paid", { amount: "CA$88M", ledgerRef: "turn 190 restitution" });
  assert.deepEqual(rules.checkPost("CA$88M has been paid into your company.", base({ state: s })).problems, []);
});

test("hard rules: name, promises, owner voice", () => {
  assert.ok(rulesHit("Hi Dave, I found it.").includes("player_name"));
  assert.ok(rulesHit("We will compensate you for the bank.").includes("no_promise"));
  assert.ok(rulesHit("You'll get a refund.").includes("no_promise"));
  assert.ok(rulesHit("Egg decided to pay you back.").includes("owner_voice"));
  assert.ok(rulesHit("The developers will add this next week.").includes("owner_voice"));
  assert.ok(rulesHit("Compensation is with the team now.").includes("handoff_claim"));
  const pending = S.addApproval(S.emptyState(1), "compensation", { amount: "CA$1", recipient: "sababa" }).state;
  assert.deepEqual(rulesHit("Compensation is with the team now.", { state: pending }), []);
});

test("hard rules: one spam cap, resolution exempt", () => {
  let s = S.recordHuman(S.emptyState(1), { role: "player", at: "2026-11-24T10:00:00Z" });
  s = S.recordPost(s, { text: "a", delivered: true }, Date.parse("2026-11-24T10:01:00Z"));
  assert.deepEqual(rules.checkPost("Update.", base({ state: s })).problems, []);
  s = S.recordPost(s, { text: "b", delivered: true }, Date.parse("2026-11-24T10:02:00Z"));
  assert.ok(rules.checkPost("Another update.", base({ state: s })).problems.some((p) => p.rule === "spam_cap"));
  assert.ok(!rules.checkPost("Your report is closed.", base({ state: s, kind: "resolution" })).problems.some((p) => p.rule === "spam_cap"));
  s = S.recordHuman(s, { role: "player", at: "2026-11-24T10:03:00Z" });
  assert.deepEqual(rules.checkPost("Answer.", base({ state: s })).problems, []);
});

test("hard rules: paused or killed refuses; every problem listed at once", () => {
  const s = { ...S.emptyState(1), paused: { by: "staff" } };
  assert.ok(rules.checkPost("Hi.", base({ state: s })).problems.some((p) => p.rule === "paused"));
  assert.ok(rules.checkPost("Hi.", base({ killed: true })).problems.some((p) => p.rule === "paused"));
  const many = rules.checkPost("Hi Dave, the fix is live and we will refund you. See PR #3.", base()).problems.map((p) => p.rule);
  for (const r of ["player_name", "outcome_receipt", "no_promise", "leak_internal"]) assert.ok(many.includes(r), r);
});

test("shape turns dashes into plain punctuation", () => {
  assert.equal(rules.shape("Turns 182–184 — all fine"), "Turns 182 to 184, all fine");
  assert.equal(rules.shape("Let me be clear, the check is still running."), "The check is still running.");
});

test("state: updates, approvals and rendering", () => {
  let s = S.applyUpdate(S.emptyState(5), { established: [{ fact: "bank failed turn 183", source: "bank record" }], ruled_out: [{ idea: "discount window loan", why: "too small" }], promises: [{ text: "post the cause", due: "today" }], next: { step: "trace advance", waits_on: "nothing" } });
  assert.equal(s.established.length, 1);
  s = S.applyUpdate(s, { established: [{ fact: "bank failed turn 183", source: "bank record" }] });
  assert.equal(s.established.length, 1, "no duplicate facts");
  const { state, approval } = S.addApproval(s, "decision", { question: "Cash or rebuild?", options: ["Cash", "Rebuild"] });
  assert.equal(approval.status, "pending");
  assert.match(state.next.waitsOn, /owner decision/);
  const r = S.render(S.answerApproval(state, approval.id, { status: "answered", text: "Cash" }).state);
  assert.match(r, /Established:[\s\S]*bank failed turn 183/);
  assert.match(r, /decision .* answered: Cash or rebuild\? -> Cash/);
});

function fakeCtx(over = {}) {
  const dir = tmp();
  const store = S.createFileStore(dir);
  const s = store.load(7); s.playerNames = ["sababa"]; s.lastHumanAt = new Date().toISOString(); store.save(s);
  const posted = [];
  const ctx = {
    ticket: 7, cfg: { ownerNames: ["Egg"], ownerPrivateNames: [] }, store, killSwitch: clear, now: () => Date.now(), effects: [], ruleHits: [], finished: null,
    playerNames: () => store.load(7).playerNames,
    adapters: {
      post: async (p) => { posted.push(p); return { delivered: true }; },
      resolve: async () => ({ delivered: true }),
      approval: async () => ({ sent: true, messageId: "owner-card" }),
      openPr: async () => ({ opened: true, url: "https://example.invalid/pull/1" }),
      changedFiles: async () => ["src/components/OperationsCard.tsx"],
      duplicatePrs: async () => ({ strong: [], related: [] }),
      mergeToDevelopment: async () => ({ merged: true }),
      promotionStatus: async () => ({ held: true, holds: ["development to staging #1: labelled hold"], inMain: false, autoPromote: { enabled: true, reasons: [] } }),
      mcpCall: async (server, tool) => ({ server, tool }),
      mcpList: async () => [{ name: "trace_bonds" }, { name: "lean_patch" }],
    },
    ...over,
  };
  return { ctx, store, posted, tools: Object.fromEntries(buildTools(ctx).map((t) => [t.name, t])) };
}

test("tools: a missing record reaches staff once without opening an approval or reminder", async () => {
  const { ctx, store, tools } = fakeCtx();
  const requests = [];
  ctx.adapters.requestEvidence = async (input) => {
    requests.push(input);
    return { sent: true, messageId: "evidence-1", cardId: 81 };
  };
  const evidence = { record: "Final Canada motion tally on turn 540", tried: "The public page shows current motions only." };
  const request = tools.request_staff_evidence.handler;
  assert.equal((await request(evidence)).sent, true);
  assert.equal((await request({ ...evidence, record: evidence.record.toUpperCase() })).alreadySent, true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].ticket, 7);
  assert.equal(store.load(7).approvals.length, 0);
  assert.equal(store.load(7).reminder, null);
});

test("db_query reads the game database directly and caps the rows", async () => {
  const { ctx, tools } = fakeCtx();
  const calls = [];
  ctx.adapters.dbQuery = async (a) => { calls.push({ kind: "query", ...a }); return { ok: true, docs: [] }; };
  ctx.adapters.dbCount = async (a) => { calls.push({ kind: "count", ...a }); return { ok: true, count: 0 }; };
  await tools.db_query.handler({ collection: "statePartyOrg", filter: { stateId: "CA" }, limit: 999 });
  assert.deepEqual(calls[0], { kind: "query", collection: "statePartyOrg", filter: { stateId: "CA" }, limit: 200 });
  await assert.rejects(tools.db_query.handler({ collection: "../etc/passwd" }), /exact collection name/);
  await tools.db_count.handler({ collection: "elections", filter: { countryId: "ca" } });
  assert.deepEqual(calls[1], { kind: "count", collection: "elections", filter: { countryId: "ca" } });
});

test("tools: a player-only desk does not ask staff for records", async () => {
  const { ctx, tools } = fakeCtx();
  ctx.cfg = { ...ctx.cfg, playerOnly: true };
  let called = false;
  ctx.adapters.requestEvidence = async () => { called = true; return { sent: true, messageId: "m", cardId: 1 }; };
  const r = await tools.request_staff_evidence.handler({ record: "the settlement record", tried: "checked the public reads" });
  assert.equal(r.sent, false);
  assert.equal(r.unavailable, true);
  assert.equal(called, false);
});

test("tools: a reworded evidence request cannot open a third record", async () => {
  const { ctx, tools } = fakeCtx();
  let n = 0;
  ctx.adapters.requestEvidence = async () => ({ sent: true, messageId: `m${++n}`, cardId: 100 + n });
  const ask = (record) => tools.request_staff_evidence.handler({ record, tried: "checked the public reads" });
  assert.equal((await ask("the first missing record")).alreadySent, undefined);
  assert.equal((await ask("the second missing record")).alreadySent, undefined);
  const third = await ask("the first missing record, worded differently");
  assert.equal(third.alreadySent, true);
  assert.equal(third.cardId, 102);
  assert.equal(n, 2);
});

test("tools: a delivery failure can retry the same evidence request", async () => {
  const { ctx, store, tools } = fakeCtx();
  let attempts = 0;
  ctx.adapters.requestEvidence = async () => ++attempts === 1 ? { sent: false } : { sent: true, messageId: "evidence-1" };
  const evidence = { record: "Final motion result", tried: "Game data omits closed motions." };
  assert.equal((await tools.request_staff_evidence.handler(evidence)).sent, false);
  assert.equal((await tools.request_staff_evidence.handler(evidence)).sent, true);
  assert.equal(store.load(7).evidenceRequests.length, 1);
});

test("tools: track and recheck a missing record even if the private request was already sent", async () => {
  const { ctx, store, tools } = fakeCtx();
  const calls = [];
  ctx.adapters.requestEvidence = async (input) => {
    calls.push(input);
    return { sent: true, messageId: "evidence-1", cardId: 81 };
  };
  const evidence = { record: "Before and after vote breakdown", tried: "The vote history shows totals only." };
  const state = store.load(7);
  const at = new Date(ctx.now()).toISOString();
  state.evidenceRequests = [{ key: evidence.record.toLowerCase(), record: evidence.record, messageId: "evidence-1", cardId: 80, at }];
  store.save(state);
  const [untracked] = S.evidenceReviewEvents(state, ctx.now() + 30 * 60000);
  assert.ok(untracked.text.includes("no confirmed work item"));

  assert.equal((await tools.request_staff_evidence.handler(evidence)).cardId, 81);
  assert.deepEqual(calls.map((call) => call.messageId), ["evidence-1"]);
  assert.equal(calls[0].cardId, undefined);
  const updated = store.load(7);
  assert.equal(updated.evidenceRequests.length, 1);
  assert.equal(updated.evidenceRequests[0].at, at);
  assert.equal((await tools.request_staff_evidence.handler(evidence)).alreadySent, true);
  assert.equal(calls.length, 1);

  assert.deepEqual(S.evidenceReviewEvents(updated, ctx.now() + 29 * 60000), []);
  const [event] = S.evidenceReviewEvents(updated, ctx.now() + 30 * 60000);
  assert.ok(event.text.includes("81"));
  assert.equal(event.id, untracked.id);
  const prompt = wakePrompt({ ticket: 7, state: updated, events: [event], now: ctx.now() });
  assert.ok(prompt.includes("Read the linked work item"));
  updated.staffRequests = [event.id];
  assert.deepEqual(S.evidenceReviewEvents(updated, ctx.now() + 60 * 60000), []);
});

test("live adapter tracks the evidence gap after Discord fails and can finish delivery without a second card", async () => {
  const { createLiveAdapters } = require("../lib/slim/adapters");
  const writes = [];
  let attempts = 0;
  const adapter = createLiveAdapters({
    mcp: { call: async (service, tool, args, write) => {
      if (tool === "support_get") return { number: 7, category: "other", status: "open" };
      writes.push({ service, tool, args, write });
      return args.force
        ? { id: 81, alert: { key: args.alert_key } }
        : { id: 80, duplicate: true, alert: { key: "another-record" } };
    } },
    notifyEvidence: async () => {
      if (++attempts === 1) throw new Error("Discord unavailable");
      return { sent: true, messageId: "evidence-1" };
    },
  });
  const input = { ticket: 7, key: "vote totals", record: "Vote totals", tried: "The public page." };
  const first = await adapter.requestEvidence(input);
  assert.equal(first.sent, false);
  assert.equal(first.cardId, 81);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].tool, "kanban_add");
  assert.equal(writes[0].write, true);
  assert.equal(writes[0].args.ticket, 7);
  assert.equal(writes[0].args.ticket_role, "own");
  assert.equal((await adapter.requestEvidence({ ...input, cardId: 81 })).messageId, "evidence-1");
  assert.equal(writes.length, 1);
});

test("live adapter can track a support record when an attachment is unavailable", async () => {
  const { createSlimMcp } = require("../lib/slim/mcp");
  const { createLiveAdapters } = require("../lib/slim/adapters");
  const configFile = path.join(tmp(), "mcp.json");
  fs.writeFileSync(configFile, JSON.stringify({
    mcpServers: {
      support: { url: "http://127.0.0.1:9/mcp" },
      "ops-knowledge": { url: "http://127.0.0.1:10/mcp" },
    },
  }));
  const mcp = createSlimMcp({
    configFile,
    fetchImpl: async (url, opts) => {
      const { name, arguments: args } = JSON.parse(opts.body).params;
      const content = name === "support_get"
        ? [
          { type: "text", text: JSON.stringify({ number: 7, category: "bug", status: "open" }) },
          { type: "text", text: "[image unavailable: video.mp4]" },
        ]
        : [{ type: "text", text: JSON.stringify({ id: 81, alert: { key: args.alert_key } }) }];
      return Response.json({ result: { content } });
    },
  });
  const adapter = createLiveAdapters({ mcp });
  assert.equal((await adapter.requestEvidence({
    ticket: 7, key: "build record", record: "Build record", tried: "Action receipt lookup", messageId: "evidence-1",
  })).cardId, 81);
});

test("live adapter reads co-located Ask history from SQLite in read-only mode", async () => {
  const { createLiveAdapters } = require("../lib/slim/adapters");
  const dbPath = "/var/lib/ask/ask.db";
  const turn = { question: "How do turns work?", answer: "They run hourly.", surface: "drawer" };
  const adapter = createLiveAdapters({
    cfg: { askDbHost: "local", askDbPath: dbPath },
    ssh: async () => assert.fail("A co-located database needs no SSH connection"),
    sqlite: async (args, { input }) => {
      assert.deepEqual(args, ["-readonly", "-json", dbPath]);
      assert.ok(input.includes("= 42"));
      return JSON.stringify([turn]);
    },
  });
  assert.deepEqual(await adapter.askTicketTrace(42), { status: "found", turns: [turn] });
});

test("live adapter reads final motions by country and keeps individual ballots out", async () => {
  const { createLiveAdapters } = require("../lib/slim/adapters");
  const calls = [];
  const adapter = createLiveAdapters({
    mcp: { call: async (service, tool, args, write) => {
      calls.push({ service, tool, args, write });
      return { ok: true, docs: args.collection === "noConfidenceVotes"
        ? [{ status: "failed", votesFor: 164, votesAgainst: 121, closesOnTurn: 540, votes: { private: "aye" } }]
        : [{ pmName: "Prime Minister", totalSeats: 343, majorityThreshold: 172, pmCharacterId: "private" }] };
    } },
  });
  const result = await adapter.parliamentaryMotions("ca");
  assert.equal(result.countryId, "CA");
  assert.equal(result.motions[0].votesFor, 164);
  assert.equal(result.motions[0].votesAgainst, 121);
  assert.equal(result.motions[0].status, "failed");
  assert.equal(result.currentGovernment.totalSeats, 343);
  assert.equal("votes" in result.motions[0], false);
  assert.equal("pmCharacterId" in result.currentGovernment, false);
  assert.ok(calls.every(({ service, tool, write }) => service === "heal-ops" && tool === "heal_query" && write === false));
  assert.equal(calls.find(({ args }) => args.collection === "noConfidenceVotes").args.filter.countryId, "CA");
  await assert.rejects(() => adapter.parliamentaryMotions("$ne"), /country code/);
  assert.equal(calls.length, 2);
});

test("owner DM: an evidence request goes privately without an approval card", async () => {
  const { createOwnerDm } = require("../lib/slim/owner-dm");
  const writes = [];
  let type = 0;
  const dm = createOwnerDm({
    token: "test", channel: "owner", ownerIds: ["10"], stateFile: path.join(tmp(), "dm.json"),
    fetchImpl: async (url, opts) => {
      if (opts.method === "GET") return Response.json({ type, recipients: [{ id: "10" }] });
      writes.push({ url, body: JSON.parse(opts.body) });
      return Response.json({ id: "1", channel_id: "owner" });
    },
  });
  const request = { ticket: 7, key: "vote totals", record: "Vote totals", tried: "The public page." };
  assert.equal((await dm.sendEvidenceRequest(request)).sent, false);
  assert.equal(writes.length, 0);
  type = 1;
  assert.deepEqual(await dm.sendEvidenceRequest(request), { sent: true, messageId: "1" });
  const { body } = writes[0];
  assert.equal(writes[0].url.endsWith("/channels/owner/messages"), true);
  assert.equal("components" in body, false);
  assert.deepEqual(body.allowed_mentions, { parse: [] });
  assert.equal(body.enforce_nonce, true);
});

test("tools: post_reply posts once rules pass and records it", async () => {
  const { tools, posted, store } = fakeCtx();
  const bad = await tools.post_reply.handler({ text: "The fix is live.", kind: "update", basis: "none" });
  assert.equal(bad.posted, false);
  assert.equal(bad.problems[0].rule, "no_new_fact");
  await tools.update_state.handler({ established: [{ fact: "an advance was spent on bills", source: "bank record turn 183" }] });
  const claim = await tools.post_reply.handler({ text: "The fix is live.", kind: "update", basis: "none" });
  assert.equal(claim.posted, false);
  assert.equal(claim.problems[0].rule, "outcome_receipt");
  const good = await tools.post_reply.handler({ text: "I found the cause: the advance was spent on bills.", kind: "answer", basis: "bank record turn 183" });
  assert.equal(good.posted, true);
  assert.equal(posted.length, 1);
  assert.equal(store.load(7).posts.length, 1);
  await assert.rejects(tools.post_reply.handler({ text: "x", kind: "answer", basis: "" }), /basis/);
});

test("visual replies carry the inspected page image without logging it", async () => {
  const { ctx, tools } = fakeCtx();
  const png = Buffer.from("screenshot bytes").toString("base64");
  ctx.adapters.siteView = async ({ path }) => ({
    url: `https://www.ahousedividedgame.com${path}`, text: "Freight by state",
    image: { data: png, media_type: "image/png" },
  });
  let outgoing;
  ctx.adapters.post = async (args) => {
    outgoing = args;
    return { delivered: true, visualAttached: true };
  };
  const observations = [];
  const server = createSlimToolServer();
  const endpoint = await server.open({ tools: Object.values(tools), ctx, onCall: (call) => observations.push(call) });
  const call = async (name, args) => {
    const response = await fetch(endpoint.url, {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    return (await response.json()).result;
  };
  try {
    const post = { text: "Select Freight by state to see the planning figures.", kind: "update", basis: "screenshot", visual_example: true };
    assert.equal((await call("post_reply", post)).isError, true);
    assert.equal(outgoing, undefined);
    const viewed = await call("site_view", { path: "/commodity/freight", focus_text: "Freight by state" });
    assert.deepEqual(viewed.content[1], { type: "image", data: png, mimeType: "image/png" });
    assert.equal(observations.find((entry) => entry.name === "site_view").result.image, undefined);
    await call("update_state", { established: [{ fact: "the freight page has a Freight by state selector", source: "site_view" }] });
    const reply = await call("post_reply", post);
    assert.equal(JSON.parse(reply.content[0].text).delivery.visualAttached, true);
    assert.equal(outgoing.ticket, 7);
    assert.equal(outgoing.visual.image.data, png);
    assert.match(outgoing.visual.id, /^[a-f0-9]{32}$/);
    assert.equal((await call("post_reply", post)).isError, true);
  } finally { endpoint.close(); server.close(); }
});

test("a requested design is staged as a PNG and delivered only to the originating ticket", async t => {
  const { ctx, tools } = fakeCtx();
  const png = Buffer.from("preview PNG");
  t.mock.method(require("../lib/operator/preview"), "render", async ({ html }) => {
    assert.match(html, /Preview fixture/);
    return { png };
  });
  const result = await tools.render_preview.handler({ html: "<h1>Preview fixture</h1>" });
  assert.equal(result.image.data, png.toString("base64"));
  let outgoing;
  ctx.adapters.post = async args => { outgoing = args; return { delivered: true, visualAttached: true }; };
  const msg = { text: "Here is the proposed layout with example prices.", kind: "answer", basis: "design preview", visual_example: true };
  await tools.update_state.handler({ established: [{ fact: "the proposed layout has example prices", source: "render_preview" }] });
  const reply = await tools.post_reply.handler(msg);
  assert.equal(reply.delivery.visualAttached, true);
  assert.equal(outgoing.ticket, ctx.ticket);
  assert.equal(outgoing.visual.preview, true);
  assert.deepEqual(outgoing.visual.image, result.image);
  await assert.rejects(tools.post_reply.handler(msg), /render_preview/);
});

test("the verified owner panel is available to attach only through its ticket context", async () => {
  const { tools, ctx } = fakeCtx();
  ctx.adapters.siteView = async () => ({ privateSupportView: true, image: { data: "AA==", media_type: "image/png" } });
  let outgoing;
  ctx.adapters.post = async (args) => { outgoing = args; return { delivered: true, visualAttached: true }; };
  await tools.site_view.handler({ path: "/corporation/123/sector/0123456789abcdef01234567", panel: "build" });
  await tools.update_state.handler({ established: [{ fact: "the build panel shows when orders went unfilled", source: "site_view" }] });
  await tools.post_reply.handler({ kind: "update", text: "The build panel now shows when orders went unfilled.", basis: "site_view", visual_example: true });
  assert.equal(outgoing.visual.privateTicket, outgoing.ticket);
  assert.equal(outgoing.visual.privateTicket, 7);
});

test("tools: edit_reply and delete_reply change Keir's own posts in place", async () => {
  const edits = [], deletes = [];
  const { tools, store, ctx } = fakeCtx();
  ctx.adapters.post = async () => ({ delivered: true, channelId: "c7", messageIds: ["m1", "m2"] });
  ctx.adapters.editPost = async (a) => { edits.push(a); return { edited: true }; };
  ctx.adapters.deletePost = async (a) => { deletes.push(a); return { deleted: true }; };
  await tools.update_state.handler({ established: [{ fact: "the bank holds CA$880M", source: "bank record" }] });
  await tools.post_reply.handler({ text: "Your bank holds CA$880M.", kind: "answer", basis: "bank record" });
  assert.deepEqual(store.load(7).posts[0].messageIds, ["m1", "m2"]);
  const e = await tools.edit_reply.handler({ which: 1, text: "Your bank holds CA$860M on turn 229.", reason: "wrong figure" });
  assert.equal(e.edited, true);
  assert.deepEqual(edits[0], { channelId: "c7", messageIds: ["m1", "m2"], text: "Your bank holds CA$860M on turn 229." });
  assert.equal(store.load(7).posts[0].text, "Your bank holds CA$860M on turn 229.");
  const d = await tools.delete_reply.handler({ which: 1, reason: "not for the player" });
  assert.equal(d.deleted, true);
  assert.equal(deletes[0].channelId, "c7");
  assert.equal(store.load(7).posts[0].delivered, false);
  await assert.rejects(tools.delete_reply.handler({ which: 3, reason: "x" }), /posts on this ticket/);
});

test("tools: approvals record and the ticket waits on the owner", async () => {
  const { tools, store } = fakeCtx();
  await assert.rejects(tools.request_decision.handler({ question: "Cash?", options: ["Cash"], why: "x" }), /two to four/);
  const r = await tools.request_decision.handler({ question: "Cash or rebuild?", options: ["Cash (recommended)", "Rebuild"], why: "cash is faster" });
  assert.equal(r.requested, true);
  assert.equal(store.load(7).approvals[0].messageId, "owner-card");
  await tools.request_compensation.handler({ amount: "CA$88M", recipient: "Greenbaum Group", basis: "equity before failure", evidence: "bank record" });
  await tools.request_promote.handler({ pr: "https://example.invalid/pull/1", what: "bank fix", why: "ticket", risk: "banks only", evidence: "tests" });
  assert.deepEqual(store.load(7).approvals.map((a) => a.kind), ["decision", "compensation", "promote"]);
});

test("tools: a failed approval delivery leaves the ticket available for a retry", async () => {
  const { ctx, tools, store } = fakeCtx();
  const ask = { question: "Cash or rebuild?", options: ["Cash", "Rebuild"], why: "Cash is faster." };
  ctx.adapters.approval = async () => ({ sent: false, reason: "Discord unavailable." });
  const first = await tools.request_decision.handler(ask);
  assert.equal(first.requested, false);
  assert.equal(store.load(7).approvals.length, 0);
  assert.equal(store.load(7).next, null);
  ctx.adapters.approval = async () => ({ sent: true, messageId: "delivered-card" });
  const retry = await tools.request_decision.handler(ask);
  assert.equal(retry.requested, true);
  assert.equal(store.load(7).approvals[0].messageId, "delivered-card");
});

test("tools: writes stop when paused; reads still work; game reads refuse writes", async () => {
  const { tools, store } = fakeCtx();
  const s = store.load(7); s.paused = { by: "staff" }; store.save(s);
  await assert.rejects(tools.update_state.handler({ next: { step: "x" } }), /paused/);
  await assert.rejects(tools.request_decision.handler({ question: "q", options: ["a", "b"], why: "w" }), /paused/);
  assert.equal((await tools.post_reply.handler({ text: "hello", kind: "answer", basis: "no facts" })).posted, false);
  assert.deepEqual(await tools.game_read.handler({ server: "gamestate", tool: "trace_bonds", args: {} }), { server: "gamestate", tool: "trace_bonds" });
  await assert.rejects(tools.game_read.handler({ server: "gamestate", tool: "lean_patch" }), /not a read/);
  assert.deepEqual((await tools.game_tools.handler({ server: "gamestate" })).map((t) => t.name), ["trace_bonds"]);
});

test("tools: receipts need the player's own read; PR text is public", async () => {
  const { tools, store } = fakeCtx();
  await assert.rejects(tools.record_receipt.handler({ kind: "fix_live", what: "bank" }), /verified_read/);
  await tools.record_receipt.handler({ kind: "fix_live", what: "bank", verified_read: "bank open after turn 190" });
  assert.equal((await tools.post_reply.handler({ text: "The fix is live now.", kind: "update", basis: "receipt" })).posted, true);
  const pr = await tools.open_pr.handler({ title: "fix(bank): advance", body: "Reported by sababa in ticket", tests: "ok" });
  assert.equal(pr.opened, false);
  assert.ok(checkPublicText("see /root/projects/x").length);
  const ok = await tools.open_pr.handler({ title: "fix(bank): central bank advance cannot be spent on bills", body: "Adds a guard.", scope_checked: "Checked both bill payment paths.", tests: "bank tests pass" });
  assert.equal(ok.opened, true);
  assert.equal(store.load(7).prs.length, 1);
  await assert.rejects(tools.merge_to_development.handler({ pr: "https://example.invalid/pull/99" }), /own pull requests/);
});

test("codex session config keeps instructions as standing developer instructions", () => {
  const t = configToml({ model: "gpt-6.2-sol", effort: "low", sandbox: "read-only", compactTokens: 150000, instructions: 'Line "one"\nline two', url: "http://127.0.0.1:1/mcp/x" });
  assert.match(t, /developer_instructions = "Line \\"one\\"\\nline two"/);
  assert.match(t, /model_auto_compact_token_limit = 150000/);
  assert.match(t, /\[mcp_servers\.keir\]\nurl = "http:\/\/127\.0\.0\.1:1\/mcp\/x"/);
  assert.equal(threadIdFrom('{"type":"x"}\n{"type":"thread.started","thread_id":"abc"}\n'), "abc");
});

// A fake model: speaks MCP to the real tool endpoint, like Codex does.
function fakeSessions(script) {
  const calls = [];
  return {
    calls,
    async wake(req) {
      calls.push(req);
      const rpc = async (method, params) => (await (await fetch(req.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json()).result;
      await rpc("initialize", {});
      const tools = (await rpc("tools/list", {})).tools.map((t) => t.name);
      for (const [name, args] of script(req, tools)) await rpc("tools/call", { name, arguments: args });
      // A refused finish leaves the completion route open until the wake ends;
      // do not block the fake model on it.
      const completion = await fetch(req.completionUrl, { signal: AbortSignal.timeout(500) }).then((r) => r.json()).catch(() => null);
      return { sessionId: req.sessionId || "thread-1", completion, result: "done" };
    },
  };
}

function hostFixture({ mode = "replay", killSwitch = clear, script, now, adapters } = {}) {
  const dir = tmp();
  const store = S.createFileStore(path.join(dir, "tickets"));
  const sessions = fakeSessions(script || (() => [["update_state", { established: [{ fact: "the advance was spent on bills", source: "bank record turn 183" }] }], ["post_reply", { text: "Your bank failed on turn 183 when the advance was spent on bills.", kind: "update", basis: "bank record turn 183" }], ["finish", { next_step: "read the bank", waits_on: "nothing" }]]));
  const toolServer = createSlimToolServer();
  const posted = [];
  const reports = [];
  const host = createHost({
    cfg: { mode, stateDir: dir, ownerNames: [], ownerPrivateNames: [], wakeTimeoutMs: 60000, budget: { wakesPerDay: 3, minutesPerTicket: 300 } },
    store, sessions, toolServer, killSwitch, now, checkoutFor: () => dir,
    adaptersFor: () => ({ post: async (p) => { posted.push(p); return { delivered: true }; }, mcpCall: async () => ({}), mcpList: async () => [], ...adapters }),
    onWake: (r) => reports.push(r),
  });
  return { host, store, sessions, posted, reports, toolServer, dir };
}

test("host: a wake runs one session turn through the real tool endpoint", async () => {
  const f = hostFixture();
  f.host.setPlayerNames(9, ["sababa"]);
  const r = await f.host.deliver(9, [{ role: "player", name: "sababa", at: "2026-11-24T16:38:22Z", text: "my bank was closed" }]);
  assert.equal(r.finished, true);
  assert.equal(f.posted.length, 1);
  assert.equal(r.effects[0].kind, "post");
  assert.equal(f.store.load(9).sessionId, "thread-1");
  assert.match(f.sessions.calls[0].prompt, /Start by reading it with ticket_read/);
  assert.match(f.sessions.calls[0].instructions, /one support ticket for its whole life/);
  // The second wake resumes the same session and has no first-wake intro.
  await f.host.deliver(9, [{ role: "owner", name: "egg", at: "2026-11-24T19:06:30Z", text: "lol wtf" }, { role: "player", name: "sababa", at: "2026-11-24T19:06:00Z", text: "any news?" }]);
  assert.equal(f.sessions.calls[1].sessionId, "thread-1");
  assert.doesNotMatch(f.sessions.calls[1].prompt, /Start by reading/);
  assert.ok(f.sessions.calls[1].prompt.indexOf("OWNER egg") < f.sessions.calls[1].prompt.indexOf("PLAYER sababa"), "owner first");
  f.toolServer.close();
});

test("host: off, kill switch and pause hold events for later; budget pauses and alerts", async () => {
  const off = hostFixture({ mode: "off" });
  assert.equal((await off.host.deliver(1, [{ role: "player", at: "2026-11-24T10:00:00Z", text: "hi" }])).skipped, "off");
  assert.equal(off.sessions.calls.length, 0);
  const killed = hostFixture({ killSwitch: engaged });
  assert.equal((await killed.host.deliver(1, [{ role: "player", at: "2026-11-24T10:00:00Z", text: "hi" }])).skipped, "kill switch");
  const p = hostFixture();
  p.host.pause(1, { by: "staff", reason: "handling it" });
  assert.equal((await p.host.deliver(1, [{ role: "player", at: "2026-11-24T10:00:00Z", text: "first" }])).skipped, "paused");
  await p.host.resume(1);
  assert.match(p.sessions.calls[0].prompt, /first/, "held message delivered after resume");
  const b = hostFixture();
  for (let i = 0; i < 4; i++) await b.host.deliver(2, [{ role: "player", at: new Date(Date.UTC(2026, 10, 24, 10, i)).toISOString(), text: `m${i}` }]);
  assert.equal(b.sessions.calls.length, 3);
  assert.equal(b.store.load(2).paused.by, "budget");
  for (const f of [off, killed, p, b]) f.toolServer.close();
});

test("host: the spam cap holds across wakes until a person writes", async () => {
  const f = hostFixture({ script: () => [["update_state", { established: [{ fact: "first fact", source: "read one" }] }], ["post_reply", { text: "Update one.", kind: "update", basis: "read one" }], ["update_state", { established: [{ fact: "second fact", source: "read two" }] }], ["post_reply", { text: "Update two.", kind: "update", basis: "read two" }], ["update_state", { established: [{ fact: "third fact", source: "read three" }] }], ["post_reply", { text: "Update three.", kind: "update", basis: "read three" }], ["finish", { next_step: "x", waits_on: "player" }]] });
  const r = await f.host.deliver(3, [{ role: "player", at: "2026-11-24T10:00:00Z", text: "hi" }]);
  assert.equal(f.posted.length, 2);
  assert.equal(r.ruleHits[0].rule, "spam_cap");
  f.toolServer.close();
});

test("wake prompt lists new events and the state", () => {
  const p = wakePrompt({ ticket: 4, state: S.emptyState(4), events: [{ role: "player", name: "a", at: "2026-11-24T10:00:00Z", text: "hello" }], now: Date.parse("2026-11-24T10:00:05Z"), first: true });
  assert.match(p, /Now: 2026-11-24T10:00:05/);
  assert.match(p, /PLAYER a: hello/);
  assert.match(p, /Ticket state:\n\nTicket 4/);
});

test("replay adapters hide everything after the replay point and capture writes", async () => {
  let cursor = "2026-11-24T17:00:00.000Z";
  const history = { title: "Bank closed", events: [
    { at: "2026-11-24T16:38:22.000Z", kind: "player_message", who: "player sababa", text: "my bank was closed" },
    { at: "2026-11-24T19:51:36.000Z", kind: "player_message", who: "player sababa", text: "later message" },
  ] };
  const seen = [];
  const mcp = { call: async (server, tool, args) => {
    seen.push({ tool, args });
    if (tool === "support_history_get") return { opened: "2026-11-20T00:00:00Z", closed: "2026-11-25T00:00:00Z", status: "resolved", events: [{ at: "2026-11-21T00:00:00Z" }, { at: "2026-11-24T18:00:00Z" }] };
    if (tool === "support_history_search") return { results: [{ ticket: 5, closed: "2026-11-25T00:00:00Z", status: "resolved" }] };
    return {};
  } };
  const a = createReplayAdapters({ mcp, ticket: 1896, getCursor: () => cursor, history });
  assert.deepEqual((await a.readTicket(1896)).conversation.map((m) => m.text), ["my bank was closed"]);
  const other = await a.historyRead({ number: 5 });
  assert.equal(other.events.length, 1);
  assert.equal(other.status, "open");
  const found = await a.historySearch({ query: "bank" });
  assert.equal(found.results[0].status, "open");
  assert.equal(seen.find((s) => s.tool === "support_history_search").args.until, "2026-11-24");
  await assert.rejects(a.githubGet("repos/x/y/pulls"), /not available/);
  await assert.rejects(a.mcpCall("ops-knowledge", "code_search", {}), /checkout/);
  assert.equal((await a.post({ text: "x" })).status, "captured");
  cursor = "2026-11-24T20:00:00.000Z";
  assert.equal((await a.readTicket(1896)).conversation.length, 2);
});

test("slim MCP client: SSE responses parse, writes pass the gate, reads retry on connect failure", async () => {
  const { parseRpc, createSlimMcp } = require("../lib/slim/mcp");
  assert.deepEqual(parseRpc('event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"ok":1}}\n\n'), { jsonrpc: "2.0", id: 1, result: { ok: 1 } });
  const dir = tmp(); const cfgFile = path.join(dir, "c.json");
  fs.writeFileSync(cfgFile, JSON.stringify({ mcpServers: { s: { url: "http://127.0.0.1:9/mcp", headers: { Authorization: "Bearer w" } }, remote: { url: "https://example.com/mcp" } } }));
  let tries = 0;
  const fetchImpl = async () => { tries++; if (tries < 2) throw new TypeError("fetch failed"); return { ok: true, text: async () => '{"result":{"content":[{"type":"text","text":"{\\"a\\":1}"}]}}' }; };
  const m = createSlimMcp({ configFile: cfgFile, readToken: "r", fetchImpl, retryMs: [1], gate: (w) => { throw new Error(`${w} refused`); } });
  assert.deepEqual(await m.call("s", "t", {}), { a: 1 });
  await assert.rejects(m.call("s", "t", {}, true), /refused/);
  await assert.rejects(m.call("remote", "t", {}), /no local MCP server/);
});

test("intake: takeover on first poll, new messages after; investigation tickets never", async () => {
  const intake = require("../lib/slim/intake");
  const cfg = { ownerIds: ["100"], ownerHandles: ["egg3901"] };
  let events = { 1902: [{ id: "1902:opened", kind: "opened", who: "player v", at: "2026-11-25T14:38:20Z", text: "t" }, { id: "1902:m1", kind: "player_message", who: "player v", at: "2026-11-25T14:38:21Z", text: "hi" }] };
  const mcp = { call: async (s, tool, a) => {
    if (tool === "support_list") return { items: [{ kind: "ticket", number: 1902, category: "bug" }, { kind: "ticket", number: 1901, category: "investigation" }, ...(events[1903] ? [{ kind: "ticket", number: 1903, category: "bug" }] : [])] };
    return { title: "x", reporter: "v", character: "Vincent", events: events[a.number] || [] };
  } };
  const state = intake.createIntakeState(path.join(tmp(), "intake.json"));
  const one = await intake.poll({ mcp, cfg, state, first: true, now: Date.parse("2026-11-25T14:40:00Z") });
  assert.equal(one.length, 1);
  assert.equal(one[0].ticket, 1902);
  assert.equal(one[0].takeover, true);
  assert.equal(one[0].lastHumanAt, "2026-11-25T14:38:21.000Z");
  assert.equal((await intake.poll({ mcp, cfg, state, first: false, now: Date.parse("2026-11-25T14:41:00Z") })).length, 0, "nothing new");
  events[1902].push({ id: "1902:m2", kind: "staff_message", who: "staff egg3901", authorId: "100", at: "2026-11-25T15:00:00Z", text: "owner here" });
  events[1903] = [{ id: "1903:opened", kind: "opened", who: "player a", at: "2026-11-25T16:00:00Z", text: "t" }, { id: "1903:m1", kind: "player_message", who: "player a", at: "2026-11-25T16:00:01Z", text: "help" }];
  const two = await intake.poll({ mcp, cfg, state, first: false, now: Date.parse("2026-11-25T14:41:00Z") });
  assert.deepEqual(two.map((x) => [x.ticket, x.events.map((e) => e.role)]), [[1902, ["owner"]], [1903, ["player"]]]);
  assert.equal(intake.roleFor({ kind: "staff_message", who: "staff egg3901" }, cfg), "owner", "owner by handle when no id");
  assert.equal(intake.roleFor({ kind: "staff_message", who: "staff other", authorId: "5" }, cfg), "staff");
  assert.equal(intake.roleFor({ kind: "system_message" }, cfg), null);
});

test("owner answers: letters pick decision options; yes and no", () => {
  const { parseAnswer } = require("../lib/slim/owner-dm");
  const dec = { kind: "decision", payload: { options: ["Cash", "Rebuild"] } };
  assert.deepEqual(parseAnswer("B", dec), { status: "answered", text: "B) Rebuild" });
  assert.deepEqual(parseAnswer("decision-1a2b3c4d5e a, but quick", dec).text, "A) Cash (, but quick)");
  assert.equal(parseAnswer("yes do it", { kind: "promote" }).status, "approved");
  assert.equal(parseAnswer("no, wait for the reset", { kind: "compensation" }).status, "declined");
  assert.equal(parseAnswer("pay half", { kind: "compensation" }).status, "answered");
});

test("record_owner_answer only when the owner wrote this wake", async () => {
  const f = fakeCtx();
  const r = await f.tools.request_compensation.handler({ amount: "CA$1", recipient: "x", basis: "b", evidence: "e" });
  await assert.rejects(f.tools.record_owner_answer.handler({ approval_id: r.id, status: "approved", answer: "yes" }), /Only when the owner/);
  f.ctx.ownerSpoke = true;
  await f.tools.record_owner_answer.handler({ approval_id: r.id, status: "approved", answer: "yes" });
  assert.equal(f.store.load(7).approvals[0].status, "approved");
});

test("full operator ticket answers require the original decision and retain the actor", async () => {
  const f = fakeCtx();
  const r = await f.tools.request_compensation.handler({ amount: "CA$1", recipient: "x", basis: "b", evidence: "e" });
  const a = { approval_id: r.id, status: "approved", answer: "approved" };
  const msg = { authorId: "operator", at: f.store.load(7).approvals[0].at, text: "declined" };
  f.ctx.operatorMessages = [msg];
  await assert.rejects(f.tools.record_owner_answer.handler(a), /verified full operator/);
  msg.text = "approved";
  await f.tools.record_owner_answer.handler(a);
  assert.equal(f.store.load(7).approvals[0].answeredBy, "operator");
  await assert.rejects(f.tools.record_owner_answer.handler(a), /no longer pending/);
});

test("request_decision: an owner or staff decision already on the ticket is used, not asked again", async () => {
  const f = fakeCtx();
  f.ctx.adapters.historyRead = async () => ({ events: [{ at: "2026-11-25T15:00:00Z", kind: "staff_message", who: "staff egg3901", text: "we can remove that arbitrary restriction, if it's been researched it should be added" }] });
  const ask = { question: "Should researched production methods work before they reach the plant's country?", options: [{ label: "Allow once researched", detail: "Player companies can switch as soon as they research it." }, { label: "Keep the wait", detail: "Show the opening year instead." }], why: "A player researched a method but could not use it." };
  const first = await f.tools.request_decision.handler(ask);
  assert.equal(first.requested, false);
  assert.match(first.ownerAndStaffMessages[0].text, /remove that arbitrary restriction/);
  assert.equal(f.store.load(7).approvals.length, 0, "nothing sent to the owner");
  const second = await f.tools.request_decision.handler({ ...ask, owner_messages_checked: "the staff message is about a different screen" });
  assert.equal(second.requested, true);
  // Answered (here by the owner) means decided: the same question is not asked again.
  const { state } = S.answerApproval(f.store.load(7), second.id, { status: "answered", text: "A) Allow once researched" });
  f.store.save(state);
  const third = await f.tools.request_decision.handler({ ...ask, question: "Should researched production methods be usable before they reach the plant's country?", owner_messages_checked: "x" });
  assert.equal(third.requested, false);
  assert.match(third.alreadyDecided.answer, /Allow once researched/);
});

test("owner cards: plain copy, recommended first, the id only in button ids, clicks read back", () => {
  const oc = require("../lib/slim/ownercopy");
  const bad = oc.checkOwnerCopy({ question: "Remove the country diffusion check?", why: "decision-d3f787d6b5 covers it. The switch_command path runs it. See PR #7557.", options: [{ label: "A", detail: "x" }] });
  for (const m of [/diffusion/, /decision-d3f787d6b5/, /PR #7557/]) assert.ok(bad.some((p) => m.test(p)), String(m));
  assert.ok(oc.checkOwnerCopy({ question: "q", why: "One. Two. Three. Four.", options: [] }).some((p) => /three short sentences/.test(p)));
  const payload = { question: "Should researched methods be usable right away?", why: "A player researched a method but the game made them wait until 2036.", options: [{ label: "Allow once researched", detail: "Players can switch as soon as they research it." }, { label: "Keep the wait", detail: "Show the opening year on the screen instead." }] };
  assert.deepEqual(oc.checkOwnerCopy(payload), []);
  const card = oc.renderCard({ ticket: 1902, kind: "decision", id: "decision-d3f787d6b5", payload });
  const visible = JSON.stringify({ c: card.content, e: card.embeds, labels: card.components.flatMap((r) => r.components.map((b) => b.label)) });
  assert.doesNotMatch(visible, /decision-d3f787d6b5/);
  assert.equal(card.embeds[0].title, payload.question);
  assert.match(card.embeds[0].fields[0].name, /^A\. Allow once researched \(recommended\)$/);
  // The game bot (adhd-bot src/utils/keirDecision.ts) accepts only this shape; anything else times out in Discord.
  const BOT_ID = /^keir_decision:(approve|reject|explain|choose[1-6]):([a-f0-9]{12})$/;
  const bid = require("../lib/slim/ownercopy").buttonId("decision-d3f787d6b5");
  assert.deepEqual(card.components[0].components.map((b) => b.custom_id), [`keir_decision:choose1:${bid}`, `keir_decision:choose2:${bid}`]);
  for (const row of card.components) for (const btn of row.components) assert.match(btn.custom_id, BOT_ID);
  const approval = { kind: "decision", payload };
  assert.deepEqual(oc.verdictFrom(`${card.content}\n\n**Decision:** 🔹 Selected 1 by <@333052320252297216> <t:1795571366:R>`, card.content, approval), { actor: "333052320252297216", status: "answered", text: "A) Allow once researched" });
  const pbid = oc.buttonId("promote-0123456789");
  const promote = oc.renderCard({ ticket: 1, kind: "promote", id: "promote-0123456789", payload: { what: "Researched methods work right away", why: "Fix tested.", risk: "Only player companies.", pr: "https://github.com/o/r/pull/1" } });
  assert.deepEqual(promote.components[0].components.map((b) => b.custom_id || b.url), [`keir_decision:approve:${pbid}`, `keir_decision:reject:${pbid}`, `keir_decision:explain:${pbid}`, "https://github.com/o/r/pull/1"]);
  for (const btn of promote.components[0].components) if (btn.custom_id) assert.match(btn.custom_id, BOT_ID);
  assert.equal(oc.verdictFrom(`${promote.content}\n\n**Decision:** ✅ Approved by <@333052320252297216>`, promote.content, null).status, "approved");
  assert.equal(oc.verdictFrom(`${promote.content}\n\n**Decision:** ❌ Rejected by <@333052320252297216>: not yet`, promote.content, null).text, "not yet");
  assert.equal(oc.verdictFrom("someone else's text", promote.content, null), null);
});

test("owner DM: a clicked card is read back once; typed letters still work", async () => {
  const { createOwnerDm } = require("../lib/slim/owner-dm");
  const oc = require("../lib/slim/ownercopy");
  const payload = { question: "Cash or rebuild?", why: "w", options: [{ label: "Cash", detail: "d" }, { label: "Rebuild", detail: "d" }] };
  const card = oc.renderCard({ ticket: 9, kind: "decision", id: "decision-aaaaaaaaaa", payload });
  let content = card.content;
  const fetchImpl = async (url, opts = {}) => {
    const ok = (b) => ({ ok: true, status: 200, json: async () => b });
    if (opts.method === "POST") return ok({ id: "500", content: JSON.parse(opts.body).content });
    if (/messages\/500$/.test(url)) return ok({ id: "500", content });
    if (/limit=1$/.test(url)) return ok([{ id: "400" }]);
    return ok([]);
  };
  const dm = createOwnerDm({ token: "t", channel: "c", ownerIds: ["333052320252297216"], stateFile: path.join(tmp(), "dm.json"), fetchImpl });
  await dm.sendCard({ ticket: 9, kind: "decision", id: "decision-aaaaaaaaaa", card });
  const approvalOf = () => ({ kind: "decision", payload });
  assert.deepEqual(await dm.answers(approvalOf), []);
  content = `${card.content}\n\n**Decision:** 🔹 Selected 2 by <@333052320252297216>`;
  const got = await dm.answers(approvalOf);
  assert.equal(got.length, 1);
  assert.deepEqual(got[0].answer, { status: "answered", text: "B) Rebuild" });
  dm.closeCard(got[0].approvalId);
  assert.deepEqual(await dm.answers(approvalOf), [], "read once");
});

test("owner DM: a card button in the DM records the decision", async () => {
  const { createOwnerDm } = require("../lib/slim/owner-dm");
  const oc = require("../lib/slim/ownercopy");
  const callbacks = [];
  const messages = new Map();
  let next = 100;
  const fetchImpl = async (url, opts = {}) => {
    const route = new URL(url).pathname.replace("/api/v10", "");
    const ok = (b) => ({ ok: true, status: 200, json: async () => b });
    if (route.startsWith("/interactions/")) { callbacks.push(JSON.parse(opts.body)); return ok({}); }
    if (opts.method === "POST") {
      const msg = { ...JSON.parse(opts.body), id: String(next++), channel_id: route.split("/")[2] };
      messages.set(msg.id, msg);
      return ok(msg);
    }
    const mid = route.split("/").at(-1);
    if (opts.method === "PATCH") Object.assign(messages.get(mid), JSON.parse(opts.body));
    return ok(messages.get(mid) || []);
  };
  const dm = createOwnerDm({ token: "t", channel: "owner", ownerIds: ["owner"], stateFile: path.join(tmp(), "dm.json"), fetchImpl });
  const options = [{ label: "Cash", detail: "d" }, { label: "Rebuild", detail: "d" }];
  const approval = { status: "pending", kind: "decision", payload: { question: "Cash or rebuild?", why: "w", options } };
  const card = oc.renderCard({ ticket: 9, kind: "decision", id: "decision-aaaaaaaaaa", payload: approval.payload });
  await dm.sendCard({ ticket: 9, kind: "decision", id: "decision-aaaaaaaaaa", card });
  const sent = messages.get(String(next - 1));
  assert.ok(sent.components.flatMap((r) => r.components).every((b) => String(b.custom_id).startsWith("keir_slim_approval:")));
  const event = { type: 3, channel_id: "owner", id: "i", token: "tok",
    data: { custom_id: `keir_slim_approval:choose2:${oc.buttonId("decision-aaaaaaaaaa")}` }, message: { id: sent.id }, user: { id: "owner" } };
  await dm.voteFromInteraction(event, () => approval, () => true, () => true);
  assert.match(callbacks.at(-1).data.content, /recorded/);
  const [vote] = await dm.answers(() => approval);
  assert.deepEqual(vote.answer, { status: "answered", text: "B) Rebuild" });
  dm.closeCard("decision-aaaaaaaaaa");
  await dm.closeMirrors();
  assert.deepEqual(sent.components, []);
  assert.ok(sent.content.includes("Answered") && sent.content.includes("B. Rebuild"));
});

test("owner DM: only open unanswered decisions reach the delegate after two hours", async () => {
  const { createOwnerDm } = require("../lib/slim/owner-dm");
  const inbox = new Map();
  const delegateMessages = [];
  let nextId = 500;
  let now = Date.parse("2026-12-01T10:00:00Z");
  let ownerMessages = [];
  const fetchImpl = async (url, opts) => {
    const route = new URL(url).pathname.replace("/api/v10", "");
    const body = opts.body ? JSON.parse(opts.body) : null;
    const ok = (value) => ({ ok: true, status: 200, json: async () => value });
    if (opts.method === "GET" && route === "/channels/owner/messages") return ok(ownerMessages);
    if (opts.method === "GET") return ok(inbox.get(route.split("/").at(-1)));
    if (route === "/users/@me/channels") {
      assert.deepEqual(body, { recipient_id: "20" });
      return ok({ id: "30", type: 1, recipients: [{ id: "20" }] });
    }
    if (route === "/channels/30/messages") {
      delegateMessages.push(body);
      return ok({ id: "40", channel_id: "30" });
    }
    const message = { id: String(nextId++), content: body.content };
    inbox.set(message.id, message);
    return ok(message);
  };
  const dm = createOwnerDm({ token: "t", channel: "owner", ownerIds: ["10"], delegateId: "20", stateFile: path.join(tmp(), "dm.json"), fetchImpl, now: () => now });
  for (const [ticket, kind] of [[7, "decision"], [8, "decision"], [9, "promote"], [10, "decision"]]) {
    await dm.sendCard({ ticket, kind, id: `card-${ticket}`, card: { content: `Card for ${ticket}` } });
  }
  const opts = {
    approvalOf: () => ({ status: "pending", summary: "Which rule should apply?" }),
    activeTicket: (ticket) => ticket === 10 ? null : `https://example.invalid/tickets/${ticket}`,
    canSend: () => true,
  };
  await dm.answers(opts.approvalOf);
  now += 2 * 60 * 60 * 1000 - 1;
  ownerMessages = [{ id: "800", author: { id: "10" }, content: "B", message_reference: { message_id: "501" } }];
  assert.equal((await dm.answers(opts.approvalOf))[0].ticket, 8);
  await dm.escalatePendingDecisions(opts);
  assert.equal(delegateMessages.length, 0);
  now++;
  await dm.escalatePendingDecisions(opts);
  await dm.escalatePendingDecisions(opts);
  assert.equal(delegateMessages.length, 1);
  assert.match(delegateMessages[0].content, /Pending decision for ticket #7/);
  assert.match(delegateMessages[0].content, /Which rule should apply/);
  assert.equal(delegateMessages[0].components, undefined);
});

test("host: messages in flight when the process stopped are delivered after a restart", async () => {
  const f = hostFixture();
  fs.writeFileSync(path.join(f.dir, "pending", "inflight-5.json"), JSON.stringify([{ role: "player", at: "2026-11-25T10:00:00Z", text: "lost in a restart" }]));
  const again = createHost({ cfg: { mode: "replay", stateDir: f.dir, ownerNames: [], ownerPrivateNames: [], wakeTimeoutMs: 60000, budget: { wakesPerDay: 9, minutesPerTicket: 300 } }, store: f.store, sessions: f.sessions, toolServer: f.toolServer, killSwitch: clear, checkoutFor: () => f.dir, adaptersFor: () => ({ post: async () => ({ delivered: true }), mcpCall: async () => ({}), mcpList: async () => [] }) });
  assert.ok(!fs.existsSync(path.join(f.dir, "pending", "inflight-5.json")));
  await again.deliver(5, []);
  assert.match(f.sessions.calls.at(-1).prompt, /lost in a restart/);
  f.toolServer.close();
});

test("request_promote: the auto-promoter ships it unless the promotion is held or a hotfix", async () => {
  const ask = { pr: "https://github.com/o/r/pull/7557", what: "Researched methods work right away", why: "The fix is merged.", risk: "Only player companies.", evidence: "tests pass" };
  const status = (over) => async () => ({ held: false, holds: [], inMain: false, inStaging: false, autoPromote: { enabled: true, reasons: [] }, promotePrs: [{ number: 7582 }], ...over });
  let f = fakeCtx(); f.ctx.adapters.promotionStatus = status();
  let r = await f.tools.request_promote.handler(ask);
  assert.equal(r.requested, false);
  assert.match(r.note, /Do not ask the owner/);
  assert.equal(f.store.load(7).approvals.length, 0, "no owner ping");
  r = await f.tools.request_promote.handler({ ...ask, hotfix_reason: "players are losing money every turn" });
  assert.equal(r.requested, true, "a hotfix may ask");
  f = fakeCtx(); f.ctx.adapters.promotionStatus = status({ held: true, holds: ["the auto-promote off switch is set"] });
  assert.equal((await f.tools.request_promote.handler(ask)).requested, true, "held: ask");
  f = fakeCtx(); f.ctx.adapters.promotionStatus = status({ inMain: true });
  assert.match((await f.tools.request_promote.handler(ask)).note, /already on main/);
  f = fakeCtx(); f.ctx.adapters.promotionStatus = async () => { throw new Error("gh down"); };
  const err = await f.tools.request_promote.handler(ask);
  assert.equal(err.requested, false);
  assert.equal(f.store.load(7).approvals.length, 0, "never ask on a guess");
});

test("cutover: nothing from before Keir went live is delivered, and a resolved ticket is never resolved again", async () => {
  const intake = require("../lib/slim/intake");
  const cfg = { ownerIds: [], ownerHandles: [] };
  const events = { 5: [{ id: "5:opened", kind: "opened", who: "player a", at: "2026-11-25T10:00:00Z", text: "t" }, { id: "5:m1", kind: "player_message", who: "player a", at: "2026-11-25T10:00:01Z", text: "old" }] };
  const items = [{ kind: "ticket", number: 5, category: "bug" }];
  const mcp = { call: async (s, tool, a) => (tool === "support_list" ? { items } : { title: "x", opened: events[a.number][0].at, events: events[a.number] }) };
  const state = intake.createIntakeState(path.join(tmp(), "intake.json"));
  const now = Date.parse("2026-11-25T18:00:00Z");
  assert.equal((await intake.poll({ mcp, cfg, state, first: true, now })).length, 1);
  // A later poll that finds an old event for the first time (a backfilled or late record) does not deliver it.
  events[5].push({ id: "5:m0", kind: "player_message", who: "player a", at: "2026-11-25T09:00:00Z", text: "backfilled earlier message" });
  assert.equal((await intake.poll({ mcp, cfg, state, first: false, now })).length, 0);
  // A ticket Keir sees for the first time after start that opened before go-live is a takeover, not a replay.
  items.push({ kind: "ticket", number: 6, category: "bug" });
  events[6] = [{ id: "6:opened", kind: "opened", who: "player b", at: "2026-10-20T00:00:00Z", text: "t" }, { id: "6:m1", kind: "player_message", who: "player b", at: "2026-10-20T00:00:01Z", text: "from october" }];
  const late = await intake.poll({ mcp, cfg, state, first: false, now });
  assert.equal(late[0].ticket, 6);
  assert.equal(late[0].takeover, true);
  assert.ok(!late[0].events.some((e) => /from october/.test(e.text)));
  // resolve_ticket on an already resolved ticket sends nothing.
  const f = fakeCtx();
  let resolved = 0;
  f.ctx.adapters.readTicket = async () => ({ status: "resolved" });
  f.ctx.adapters.resolve = async () => { resolved++; return { delivered: true }; };
  const r = await f.tools.resolve_ticket.handler({ message: "Your report is closed.", basis: "x" });
  assert.equal(r.resolved, false);
  assert.equal(resolved, 0);
});

test("resolve_ticket: only after confirmation, a request to close, or 2 quiet hours after the last post", async () => {
  const f = fakeCtx();
  let sent = 0;
  let clock = Date.parse("2026-11-25T19:00:00Z");
  f.ctx.now = () => clock;
  f.ctx.adapters.readTicket = async () => ({ status: "open" });
  f.ctx.adapters.resolve = async () => { sent++; return { delivered: true }; };
  let player = [{ kind: "player_message", at: "2026-11-25T14:00:00Z", text: "tech says 2036" }];
  f.ctx.adapters.historyRead = async () => ({ events: player });
  const s = f.store.load(7); s.lastPlayerAt = "2026-11-25T14:00:00Z"; f.store.save(s);
  const close = { message: "Your report is closed.", basis: "fix live receipt" };
  assert.match((await f.tools.resolve_ticket.handler(close)).note, /Post the answer/);
  f.store.save(S.recordPost(f.store.load(7), { text: "It's live now.", kind: "answer", delivered: true }, Date.parse("2026-11-25T18:58:00Z")));
  // Two minutes after "it's live": refused (ticket 1902).
  const early = await f.tools.resolve_ticket.handler(close);
  assert.equal(early.resolved, false);
  assert.match(early.note, /two quiet hours/);
  // A made-up confirmation is refused.
  assert.equal((await f.tools.resolve_ticket.handler({ ...close, player_confirmed: "works now, thanks" })).resolved, false);
  // The player writes something else after the post: answer first.
  player = [...player, { kind: "player_message", at: "2026-11-25T19:30:00Z", text: "still shows 2036 on one plant" }];
  clock = Date.parse("2026-11-26T20:00:00Z");
  assert.match((await f.tools.resolve_ticket.handler(close)).note, /wrote after your last post/);
  // They confirm after a new post: allowed.
  f.store.save(S.recordPost(f.store.load(7), { text: "That plant is fixed too.", kind: "answer", delivered: true }, Date.parse("2026-11-26T20:05:00Z")));
  player = [...player, { kind: "player_message", at: "2026-11-26T20:10:00Z", text: "Works now, thanks!" }];
  clock = Date.parse("2026-11-26T20:11:00Z");
  assert.equal((await f.tools.resolve_ticket.handler({ ...close, player_confirmed: "works now, thanks" })).resolved, true);
  assert.equal(sent, 1);
});

test("resolve_ticket: 2 quiet hours, or the player asking to close", async () => {
  const f = fakeCtx();
  let clock = Date.parse("2026-11-25T21:01:00Z");
  f.ctx.now = () => clock;
  f.ctx.adapters.readTicket = async () => ({ status: "open" });
  f.ctx.adapters.resolve = async () => ({ delivered: true });
  f.ctx.adapters.historyRead = async () => ({ events: [{ kind: "player_message", at: "2026-11-25T14:00:00Z", text: "you can close this" }] });
  f.store.save(S.recordPost(f.store.load(7), { text: "It's live now.", kind: "answer", delivered: true }, Date.parse("2026-11-25T19:00:00Z")));
  assert.equal((await f.tools.resolve_ticket.handler({ message: "Closed.", basis: "x" })).resolved, true, "2 quiet hours passed");
  clock = Date.parse("2026-11-25T20:30:00Z");
  f.store.save(S.recordPost(f.store.load(7), { text: "One more note.", kind: "answer", delivered: true }, Date.parse("2026-11-25T20:00:00Z")));
  assert.equal((await f.tools.resolve_ticket.handler({ message: "Closed.", basis: "x" })).resolved, false, "only 30 minutes after the last post");
  const g = fakeCtx();
  g.ctx.now = () => Date.parse("2026-11-25T19:05:00Z");
  g.ctx.adapters.readTicket = async () => ({ status: "open" });
  g.ctx.adapters.resolve = async () => ({ delivered: true });
  g.ctx.adapters.historyRead = async () => ({ events: [{ kind: "player_message", at: "2026-11-25T19:03:00Z", text: "All good, you can close this ticket" }] });
  g.store.save(S.recordPost(g.store.load(7), { text: "It's live now.", kind: "answer", delivered: true }, Date.parse("2026-11-25T19:00:00Z")));
  assert.equal((await g.tools.resolve_ticket.handler({ message: "Closed.", basis: "x", player_asked_to_close: "All good, you can close this ticket" })).resolved, true);
});

test("spam cap on ticket 1904's timeline: the fourth post and the repeated screenshot ask are stopped", () => {
  let s = S.emptyState(1904);
  const human = (at) => { s = S.recordHuman(s, { role: "player", at }); };
  const post = (at, text) => { s = S.recordPost(s, { text, kind: "question", delivered: true }, Date.parse(at)); };
  const check = (at, text) => rules.checkPost(text, { state: s, now: Date.parse(at), names: ["Ben Harrison"] }).problems.filter((p) => p.rule === "spam_cap");
  human("2026-11-26T02:59:42Z");
  const first = "What looks wrong on the corporation page, and which section is it in? I couldn't open the screenshot.";
  assert.deepEqual(check("2026-11-26T03:00:55Z", first), []);
  post("2026-11-26T03:00:55Z", first);
  human("2026-11-26T03:06:21Z");
  assert.deepEqual(check("2026-11-26T03:07:27Z", "Which word or label is showing vertically? One example is enough."), []);
  post("2026-11-26T03:07:27Z", "Which word or label is showing vertically? One example is enough.");
  human("2026-11-26T03:07:57Z");
  const third = check("2026-11-26T03:08:17Z", "I see the screenshot attached. It still won't open on my side. If you can type one of the words, I can find it.");
  assert.ok(third.some((p) => /screenshot trouble said again/.test(p.match)), "the repeated screenshot ask is stopped");
  post("2026-11-26T03:08:17Z", "I see the screenshot attached. It still won't open on my side.");
  human("2026-11-26T03:10:19Z");
  const fourth = check("2026-11-26T03:11:19Z", "The screenshot is attached, and you don't need to repeat the report. I have the page link and I'm checking.");
  // The player wrote again, so a reply is owed: the count limits never block it (repeat rules still apply).
  assert.ok(!fourth.some((p) => /posts in the last 30 minutes/.test(p.match)), "a reply to the newest message is never blocked by the count");
  // Later, after a quiet half hour, a new reply is fine again.
  assert.deepEqual(check("2026-11-26T03:45:00Z", "Found it: the Operations card wraps each word onto its own line. A fix is being built."), []);
  // The two-in-a-row rule still holds on its own.
  assert.ok(rules.checkPost("x", { state: { ...s, lastHumanAt: "2026-11-26T03:00:00Z" }, now: Date.parse("2026-11-26T05:00:00Z") }).problems.some((p) => /posts since anyone wrote/.test(p.match)));
});

test("host: ticket screenshots are attached to the session once; a load failure is said once", async () => {
  const dir = tmp();
  const store = S.createFileStore(path.join(dir, "tickets"));
  const calls = [];
  const sessions = { wake: async (req) => { calls.push(req); return { sessionId: "t", completion: { state: "waiting" } }; } };
  const toolServer = createSlimToolServer();
  let fail = false;
  const png = Buffer.from("89504e470d0a1a0a", "hex").toString("base64");
  const host = createHost({ cfg: { mode: "replay", stateDir: dir, ownerNames: [], ownerPrivateNames: [], wakeTimeoutMs: 60000, budget: { wakesPerDay: 9, minutesPerTicket: 300 } }, store, sessions, toolServer, killSwitch: clear, checkoutFor: () => dir,
    adaptersFor: () => ({ ticketImages: async () => { if (fail) throw new Error("support down"); return [{ data: png, mimeType: "image/png" }]; }, post: async () => ({ delivered: true }), mcpCall: async () => ({}), mcpList: async () => [] }) });
  await host.deliver(1904, [{ role: "player", at: "2026-11-26T02:59:42Z", text: "Visual broken" }]);
  assert.equal(calls[0].images.length, 1);
  assert.ok(fs.existsSync(calls[0].images[0]));
  assert.match(calls[0].prompt, /attached to this message as images/);
  await host.deliver(1904, [{ role: "player", at: "2026-11-26T03:06:21Z", text: "words going vertical" }]);
  assert.equal(calls[1].images.length, 0, "the same screenshot is not attached twice");
  fail = true;
  await host.deliver(1905, [{ role: "player", at: "2026-11-26T04:00:00Z", text: "see image" }]);
  assert.match(calls[2].prompt, /could not be loaded for you/);
  await host.deliver(1905, [{ role: "player", at: "2026-11-26T04:05:00Z", text: "did you see it?" }]);
  assert.doesNotMatch(calls[3].prompt, /could not be loaded/, "said once");
  toolServer.close();
});

test("PR duplicate checks ignore changes made only on the newer development base", async (t) => {
  const { execFileSync } = require("node:child_process");
  const { createLiveAdapters } = require("../lib/slim/adapters");
  const cwd = tmp();
  t.after(() => fs.rmSync(cwd, { force: true, recursive: true }));
  const git = (...args) => execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
  const put = (file, value) => fs.writeFileSync(path.join(cwd, file), value);
  const commit = (title) => {
    git("add", ".");
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", title);
  };
  git("init", "-b", "ticket");
  put("funding.ts", "old funding");
  put("already-shipped.ts", "old fix");
  put("crises.ts", "old crises");
  commit("baseline");
  git("switch", "-c", "development");
  put("funding.ts", "new development-only funding");
  put("already-shipped.ts", "shipped fix");
  commit("development changes");
  git("update-ref", "refs/remotes/origin/development", "HEAD");
  git("switch", "ticket");
  put("already-shipped.ts", "shipped fix");
  commit("equivalent ticket commit");
  put("crises.ts", "current ticket patch");
  put("new-test.ts", "untracked ticket test");

  const a = createLiveAdapters({ ticketCheckout: () => cwd });
  assert.deepEqual((await a.changedFiles(7)).sort(), ["crises.ts", "new-test.ts"]);
});

test("open_pr stops when an open or merged fix from the last 48 hours exists", async () => {
  const f = fakeCtx();
  let opened = 0;
  f.ctx.adapters.openPr = async () => { opened++; return { opened: true, url: "https://example.invalid/pull/7611" }; };
  let seen;
  f.ctx.adapters.duplicatePrs = async (q) => { seen = q; return { strong: [{ number: 7608, state: "merged", url: "https://example.invalid/pull/7608", why: ["changes the same code: src/components/OperationsCard.tsx"] }], related: [] }; };
  const r = await f.tools.open_pr.handler({ title: "fix(corporations): give operations notes room", body: "Moves long notes below the figures.", tests: "card tests pass" });
  assert.equal(r.opened, false);
  assert.equal(r.duplicates[0].number, 7608);
  assert.deepEqual(seen.files, ["src/components/OperationsCard.tsx"]);
  assert.equal(seen.ticket, 7);
  assert.equal(opened, 0);
  f.ctx.adapters.duplicatePrs = async () => { throw new Error("github down"); };
  assert.equal((await f.tools.open_pr.handler({ title: "fix: x", body: "y", tests: "z" })).opened, false, "never on a guess");
  assert.equal(opened, 0);
  // A weaker overlap needs the session to say why its fix is different.
  f.ctx.adapters.duplicatePrs = async () => ({ strong: [], related: [{ number: 7572, state: "merged", why: ["changes the same code: src/components/OperationsCard.tsx"] }] });
  const soft = await f.tools.open_pr.handler({ title: "fix: x", body: "y", tests: "z" });
  assert.equal(soft.opened, false);
  assert.equal(soft.related[0].number, 7572);
  assert.equal((await f.tools.open_pr.handler({ title: "fix: x", body: "y", tests: "z", scope_checked: "Checked all shared label callers.", related_checked: "7572 changes the pill colours, not the label width" })).opened, true);
  assert.equal(opened, 1);
});

test("host: the team's posts since the last wake win over the session's stale notes", async () => {
  const { teamActivity } = require("../lib/slim/host");
  const f = hostFixture();
  let s = f.store.load(1904);
  s = S.applyUpdate(s, { established: [{ fact: "Cannot reproduce yet", source: "keir" }], next: { step: "Wait for the player to describe the screenshot", waits_on: "player" } });
  s = S.recordPost(s, { text: "I couldn't open the screenshot. What looks wrong?", kind: "question", delivered: true }, Date.parse("2026-11-26T03:00:55Z"));
  f.store.save(s);
  const history = [
    { at: "2026-11-26T03:00:55Z", kind: "support_post", who: "support", text: "I couldn't open the screenshot. What looks wrong?" },
    { at: "2026-11-26T03:24:05Z", kind: "support_post", who: "support", text: "Your screenshot came through fine. A fix for the Operations card is being built now." },
    { at: "2026-11-26T03:30:00Z", kind: "status", who: "support", text: "resolution receipt recorded" },
    { at: "2026-11-26T03:40:00Z", kind: "fix", who: "support", text: "https://example.invalid/pull/7608" },
  ];
  // Only the team's own activity counts: Keir's post and routine notes are left out.
  assert.deepEqual(teamActivity(history, f.store.load(1904)).map((u) => u.text.slice(0, 20)), ["Your screenshot came", "https://example.inva"]);
  const host = createHost({ cfg: { mode: "replay", stateDir: f.dir, ownerNames: [], ownerPrivateNames: [], wakeTimeoutMs: 60000, budget: { wakesPerDay: 9, minutesPerTicket: 300 } }, store: f.store, sessions: f.sessions, toolServer: f.toolServer, killSwitch: clear, checkoutFor: () => f.dir,
    adaptersFor: () => ({ historyRead: async () => ({ events: history }), post: async () => ({ delivered: true }), mcpCall: async () => ({}), mcpList: async () => [] }) });
  await host.deliver(1904, [{ role: "system", at: "2026-11-26T03:50:00Z", text: "The pause is lifted." }]);
  const prompt = f.sessions.calls.at(-1).prompt;
  assert.match(prompt, /The team worked on this ticket since you last did/);
  assert.match(prompt, /A fix for the Operations card is being built now/);
  assert.match(prompt, /pull\/7608/);
  // The state the session saw: next step reset, the team's update established.
  assert.match(prompt, /Next: Re-plan from the team's latest update/);
  assert.ok(f.store.load(1904).established.some((e) => /being built now/.test(e.fact) && /team update/.test(e.source)));
  // The next wake does not show the same updates again.
  await host.deliver(1904, [{ role: "player", at: "2026-11-26T04:00:00Z", text: "thanks" }]);
  assert.doesNotMatch(f.sessions.calls.at(-1).prompt, /The team worked on this ticket/);
  f.toolServer.close();
});

test("fast watch: a person's new message is seen on the next tick; bots and the first look are not", async () => {
  const { createFastWatch } = require("../lib/slim/fastwatch");
  let msgs = { c1: [{ id: "100", author: { id: "9" } }] };
  const seen = [];
  const discord = async (method, route) => {
    const [, ch, q] = /^\/channels\/(\w+)\/messages\?(.*)$/.exec(route);
    if (q === "limit=1") return msgs[ch].slice(-1);
    const after = BigInt(/after=(\d+)/.exec(q)[1]);
    return msgs[ch].filter((m) => BigInt(m.id) > after).reverse();
  };
  const w = createFastWatch({ discord, botId: "1", onHuman: async (h) => seen.push(h) });
  w.watch("c1", { ticket: 1904 });
  await w.tick();
  assert.equal(seen.length, 0, "the first look only sets the starting point");
  msgs.c1.push({ id: "101", author: { id: "1", bot: true }, timestamp: "2026-11-26T05:00:00Z" }, { id: "102", author: { id: "7" }, timestamp: "2026-11-26T05:00:01Z" });
  await w.tick();
  assert.deepEqual(seen.map((h) => [h.ticket, h.messageId, h.authorId]), [[1904, "102", "7"]]);
  await w.tick();
  assert.equal(seen.length, 1, "each message once");
});

test("fast watch: healthy channels deliver on each tick while another channel times out", async () => {
  const { createFastWatch } = require("../lib/slim/fastwatch");
  const seen = [];
  const logs = [];
  let releaseSlow;
  const stalled = new Promise((resolve) => { releaseSlow = resolve; });
  let slowPolls = 0;
  let healthyMessage = "101";
  const discord = async (method, route) => {
    if (route.endsWith("?limit=1")) return [{ id: "100" }];
    if (route.startsWith("/channels/slow/")) {
      slowPolls++;
      await stalled;
      throw new Error("request timed out");
    }
    assert.equal(route, `/channels/healthy/messages?after=${BigInt(healthyMessage) - 1n}&limit=20`);
    return [{ id: healthyMessage, author: { id: "7" } }];
  };
  const w = createFastWatch({ discord, onHuman: async (hit) => seen.push(hit.messageId), log: (msg) => logs.push(msg) });
  w.watch("slow", { ticket: 1904 });
  w.watch("healthy", { ticket: 1905 });
  await w.tick();

  const first = w.tick();
  let second;
  try {
    await new Promise(setImmediate);
    assert.deepEqual([...seen], ["101"], "delivery happens before the slow request finishes");
    healthyMessage = "102";
    second = w.tick();
    await new Promise(setImmediate);
    assert.deepEqual([...seen], ["101", "102"], "the next tick can still poll the healthy channel");
    assert.equal(slowPolls, 1, "the stalled channel does not get a duplicate request");
  } finally {
    releaseSlow();
    await Promise.all([first, second]);
  }
  assert.deepEqual(logs, ["[keir-slim] fast watch slow: request timed out"]);
});

test("limiter: owner and staff wakes jump the queue when every slot is busy", async () => {
  const { createLimiter } = require("../lib/slim/fastwatch");
  const l = createLimiter(1);
  const order = [];
  let release;
  const block = new Promise((r) => { release = r; });
  const p1 = l.run(async () => { await block; order.push("running"); });
  const p2 = l.run(async () => order.push("player"));
  const p3 = l.run(async () => order.push("owner"), { urgent: true });
  release();
  await Promise.all([p1, p2, p3]);
  assert.deepEqual(order, ["running", "owner", "player"]);
});

test("response clock: time to typing and to the first post, per message", () => {
  const { createResponseClock } = require("../lib/slim/fastwatch");
  const lines = [];
  const c = createResponseClock({ append: (l) => lines.push(l) });
  c.message(1904, { messageId: "m1", at: "2026-11-26T05:00:00.000Z", typingAt: "2026-11-26T05:00:03.500Z" });
  c.posted(1904, "2026-11-26T05:00:41.000Z");
  assert.deepEqual(lines[0], { ticket: 1904, messageId: "m1", messageAt: "2026-11-26T05:00:00.000Z", typingMs: 3500, firstPostMs: 41000 });
  c.message(1904, { messageId: "m2", at: "2026-11-26T05:10:00.000Z", typingAt: "2026-11-26T05:10:02.000Z" });
  c.wakeEnded(1904);
  assert.equal(lines[1].firstPostMs, null);
  assert.equal(c.pending(1904).length, 0);
});

test("a post is reported the moment it happens (typing stops, clock stops)", async () => {
  const f = fakeCtx();
  const seen = [];
  f.ctx.onEffect = (e) => seen.push(e.kind);
  await f.tools.update_state.handler({ established: [{ fact: "the label column wraps each word", source: "screenshot" }] });
  await f.tools.post_reply.handler({ text: "The label column is too narrow, so each word wraps. A fix is being built.", kind: "answer", basis: "screenshot" });
  assert.deepEqual(seen, ["post"]);
});

test("deploy: live means the deployed web and worker both contain the fix", async () => {
  const d = require("../lib/slim/deploy");
  const jsonl = [
    { row: "ahd-us-web", sha: "aaa111", result: "deployed", finished_at: "2026-11-26T04:17:55Z" },
    { row: "ahd-us-worker", sha: "fff999", result: "deployed", finished_at: "2026-11-26T05:08:00Z" },
    { row: "ahd-us-web", sha: "bbb222", result: "failed" },
    { row: "ahd-us-web", sha: "fff999", result: "deployed", finished_at: "2026-11-26T05:15:11Z" },
  ].map((r) => JSON.stringify(r)).join("\n");
  assert.deepEqual(d.latestDeployed("x", () => jsonl), { web: { sha: "fff999", at: "2026-11-26T05:15:11Z" }, worker: { sha: "fff999", at: "2026-11-26T05:08:00Z" } });
  const calls = [];
  const ancestry = { "fix1:fff999": 0, "fix2:fff999": 1 };
  const run = async (repo, args) => { calls.push(args.join(" ")); if (args[0] === "cat-file") return { code: args[2].startsWith("fix3") ? 1 : 0 }; if (args[0] === "fetch") return { code: 0 }; return { code: ancestry[`${args[2]}:${args[3]}`] ?? 1 }; };
  const live = await d.liveStatus({ repo: "/r", releasesFile: "x", mergeSha: "fix1", run, read: () => jsonl });
  assert.equal(live.live, true);
  assert.equal(live.web.at, "2026-11-26T05:15:11Z");
  assert.equal((await d.liveStatus({ repo: "/r", releasesFile: "x", mergeSha: "fix2", run, read: () => jsonl })).live, false);
  await d.liveStatus({ repo: "/r", releasesFile: "x", mergeSha: "fix3", run, read: () => jsonl });
  assert.ok(calls.some((c) => c.startsWith("fetch")), "an unknown commit is fetched before comparing");
});

test("a fix that is not live is watched, and the ticket is woken the moment it is", async () => {
  const f = fakeCtx();
  f.ctx.adapters.deployStatus = async () => ({ pr: 7612, merged: true, mergeSha: "abc", live: false, note: "Waits for the next deploy." });
  const r = await f.tools.deploy_status.handler({ pr: "7612" });
  assert.equal(r.watching, true);
  assert.deepEqual(f.store.load(7).liveWatch.map((w) => [w.pr, w.mergeSha]), [[7612, "abc"]]);
  const d = require("../lib/slim/deploy");
  const woke = [];
  let live = false;
  const status = async () => ({ live, web: { sha: "f75ea4d9147e", at: "2026-11-26T05:15:11Z" }, worker: { sha: "f75ea4d9147e", at: "2026-11-26T05:08:00Z" } });
  await d.checkLiveWatches({ store: f.store, repo: "/r", releasesFile: "x", status, deliver: (n, ev) => woke.push([n, ev[0].text]) });
  assert.equal(woke.length, 0);
  live = true;
  await d.checkLiveWatches({ store: f.store, repo: "/r", releasesFile: "x", status, deliver: (n, ev) => woke.push([n, ev[0].text]) });
  assert.equal(woke.length, 1);
  assert.match(woke[0][1], /Fix #7612 is live on the game now/);
  assert.equal(f.store.load(7).liveWatch.length, 0, "woken once");
  // Already live: nothing to watch.
  f.ctx.adapters.deployStatus = async () => ({ pr: 7613, merged: true, mergeSha: "def", live: true });
  assert.equal((await f.tools.deploy_status.handler({ pr: "7613" })).watching, undefined);
});

test("spam cap: a reply to a new message always goes; an extra post is held and woken when the window clears", async () => {
  // Ticket 1905: three answers to three questions, then a fourth question.
  let s = S.emptyState(1905);
  for (const [q, a] of [["04:39:00", "04:40:07"], ["04:42:00", "04:42:55"], ["04:46:00", "04:46:52"]]) {
    s = S.recordHuman(s, { role: "player", at: `2026-11-26T${q}Z` });
    s = S.recordPost(s, { text: `Answer at ${a} about districts ${a}`, kind: "answer", delivered: true }, Date.parse(`2026-11-26T${a}Z`));
  }
  s = S.recordHuman(s, { role: "player", at: "2026-11-26T04:58:01Z" });
  const ok = rules.checkPost("California's 2030 House race has 48 seats, and the same label fix covers it.", { state: s, kind: "answer", now: Date.parse("2026-11-26T04:58:40Z") }).problems;
  assert.deepEqual(ok, [], "answering a new question is allowed");
  // Without a new message, three in 30 minutes is still the limit, and the held answer gets a reminder.
  const f = fakeCtx();
  f.ctx.now = () => Date.parse("2026-11-26T04:50:00Z");
  let t = f.store.load(7); t.lastHumanAt = "2026-11-26T04:46:00Z"; t.posts = s.posts; f.store.save(t);
  await f.tools.update_state.handler({ established: [{ fact: "the map labels wrap on the district page", source: "screenshot" }] });
  const r = await f.tools.post_reply.handler({ text: "One more detail about the map labels for you.", kind: "update", basis: "screenshot" });
  assert.equal(r.posted, false);
  assert.match(r.note, /woken in \d+ minutes/);
  const rem = f.store.load(7).reminder;
  assert.ok(rem.minutes >= 5 && rem.minutes <= 22, `reminder ${rem.minutes}`);
});

test("no placeholder posts: an acknowledgement or a promise to look is refused until a fact is recorded", async () => {
  const { tools, store } = fakeCtx();
  for (const text of [
    "I have the bill you linked. I'll check whether voting is open and whether your seat is eligible.",
    "I haven't confirmed what closed your bank. I'll check the closure record and look for any notice.",
    "I'll check and post here.",
  ]) {
    const r = await tools.post_reply.handler({ text, kind: "answer", basis: "no facts" });
    assert.equal(r.posted, false, text);
    assert.equal(r.problems[0].rule, "no_new_fact", text);
  }
  await tools.update_state.handler({ established: [{ fact: "the bill is still open in the House of Commons", source: "parliamentary motions turn 540" }] });
  assert.equal((await tools.post_reply.handler({ text: "The Canadians First Act is still open in the House of Commons. Your seat can vote once the second reading starts.", kind: "answer", basis: "parliamentary motions turn 540" })).posted, true);
  assert.equal(store.load(7).posts.length, 1);
});

test("intake: a brand-new ticket carries its channel and opening time, and the cheap check spots it", async () => {
  const intake = require("../lib/slim/intake");
  const events = { 1906: [{ id: "1906:opened", kind: "opened", who: "player m", at: "2026-11-26T06:49:14.767Z", text: "t" }, { id: "1906:m1", kind: "player_message", who: "player m", at: "2026-11-26T06:49:14.767Z", text: "will not let me vote" }] };
  const items = [];
  const mcp = { call: async (s, tool, a) => {
    if (tool === "support_list") return { items };
    if (tool === "support_get") return { conversation: { channelId: "1575403035826458677" } };
    return { title: "x", opened: "2026-11-26T06:49:14.767Z", events: events[a.number] || [] };
  } };
  const state = intake.createIntakeState(path.join(tmp(), "intake.json"));
  await intake.poll({ mcp, cfg: { ownerIds: [] }, state, first: true, now: Date.parse("2026-11-26T06:00:00Z") });
  items.push({ kind: "ticket", number: 1906, category: "bug" }, { kind: "ticket", number: 1907, category: "moderation" });
  assert.deepEqual((await intake.newTickets({ mcp, state })).map((t) => t.number), [1906], "moderator tickets stay out of fast pickup");
  const got = await intake.poll({ mcp, cfg: { ownerIds: [] }, state, first: false, now: Date.parse("2026-11-26T06:49:20Z") });
  assert.equal(got[0].isNew, true);
  assert.equal(got[0].channelId, "1575403035826458677");
  assert.equal(got[0].openedAt, "2026-11-26T06:49:14.767Z");
  assert.deepEqual(await intake.newTickets({ mcp, state }), [], "seen now");
});

test("moderation: new and existing tickets stay with staff after further messages", async () => {
  const intake = require("../lib/slim/intake");
  const items = [];
  const events = {
    1907: [{ id: "1907:opened", kind: "opened", who: "player jbm", at: "2026-11-26T16:33:00Z", text: "Potential alting" }, { id: "1907:m1", kind: "player_message", who: "player jbm", at: "2026-11-26T16:33:34Z", text: "Both went offline at the same time" }, { id: "1907:p1", kind: "support_post", who: "support", at: "2026-11-26T16:54:43Z", text: "I checked both accounts." }],
    1909: [{ id: "1909:opened", kind: "opened", who: "player k", at: "2026-11-26T17:10:00Z", text: "alts" }, { id: "1909:m1", kind: "player_message", who: "player k", at: "2026-11-26T17:10:01Z", text: "these two look like alts" }],
  };
  const mcp = { call: async (s, tool, a) => (tool === "support_list" ? { items } : tool === "support_get" ? { conversation: { channelId: "c" } } : { title: "t", category: "moderation", opened: events[a.number][0].at, events: events[a.number] }) };
  const state = intake.createIntakeState(path.join(tmp(), "intake.json"));
  await intake.poll({ mcp, cfg: { ownerIds: [] }, state, first: true, now: Date.parse("2026-11-26T16:00:00Z") });
  items.push({ kind: "ticket", number: 1907, category: "moderation" }, { kind: "ticket", number: 1909, category: "moderation" });
  const got = await intake.poll({ mcp, cfg: { ownerIds: [] }, state, first: false, now: Date.parse("2026-11-26T17:10:05Z") });
  assert.deepEqual(got, []);
  events[1907].push({ id: "1907:m2", kind: "player_message", who: "player jbm", at: "2026-11-26T17:20:00Z", text: "thanks, anything else?" });
  const later = await intake.poll({ mcp, cfg: { ownerIds: [] }, state, first: false, now: Date.parse("2026-11-26T17:20:05Z") });
  assert.deepEqual(later, []);
});

test("moderation: neutral moderator summary without personal data; never accuse the reported player", async () => {
  const f = fakeCtx();
  const posted = [];
  f.ctx.adapters.modPost = async (p) => { posted.push(p.text); return { posted: true }; };
  await assert.rejects(f.tools.mod_summary.handler({ text: "Checked two characters." }), /only for moderation/);
  const s = f.store.load(7); s.category = "moderation"; f.store.save(s);
  let r = await f.tools.mod_summary.handler({ text: "Report: characters 131 and 143. alt_ring_audit found a shared IP 203.0.113.9 and email a@b.co." });
  assert.equal(r.posted, false);
  assert.ok(r.problems.some((p) => /203\.0\.113\.9/.test(p)) && r.problems.some((p) => /a@b\.co/.test(p)));
  r = await f.tools.mod_summary.handler({ text: "These two are clearly alts and should be banned." });
  assert.equal(r.posted, false);
  r = await f.tools.mod_summary.handler({ text: "Alt report on Chris Hansen and Dan Rourke (ticket 1907). alt_ring_audit: no shared device or other technical signal; same offline time only. For moderators to review." });
  assert.equal(r.posted, true);
  await f.tools.mod_summary.handler({ text: "Follow up: the reporter added nothing new. Still for moderators to review." });
  assert.equal((await f.tools.mod_summary.handler({ text: "A third note for moderators." })).posted, false, "two summaries per ticket at most");
  assert.equal(posted.length, 2);
  // Player-facing replies stay silent, including neutral acknowledgements.
  const reply = await f.tools.post_reply.handler({ text: "Those two are clearly alts and will be banned.", kind: "answer", basis: "alt_ring_audit" });
  assert.equal(reply.posted, false);
  assert.equal((await f.tools.post_reply.handler({ text: "I checked both accounts with our alt-account check and sent what it showed to the moderators. They review every report.", kind: "answer", basis: "alt_ring_audit" })).posted, false);
});

test("one slot per ticket: a burst of messages joins the queued wake or one follow-up, never fills every slot", async () => {
  const { createLimiter, createTicketQueue } = require("../lib/slim/fastwatch");
  const limiter = createLimiter(2);
  const runs = [];
  const gates = [];
  const run = (n, events) => { runs.push([n, events.map((e) => e.text)]); return new Promise((r) => gates.push(r)); };
  const q = createTicketQueue({ limiter, run });
  // Ticket 1909: opened, then three messages while its first wake runs.
  q.deliver(1909, [{ text: "opened" }]);
  await new Promise((r) => setImmediate(r));
  q.deliver(1909, [{ text: "link" }]);
  q.deliver(1909, [{ text: "actual link:" }]);
  q.deliver(1909, [{ text: "the url" }]);
  // Another ticket still gets a slot straight away.
  q.deliver(1905, [{ text: "other ticket" }]);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(runs, [[1909, ["opened"]], [1905, ["other ticket"]]]);
  assert.equal(limiter.stats().waiting, 0, "1909's later messages hold no slot");
  gates[0]();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(runs[2], [1909, ["link", "actual link:", "the url"]], "one follow-up wake with all three");
  gates.slice(1).forEach((g) => g());
});

test("public: which channels count as public, and what counts as a mention", () => {
  const pub = require("../lib/slim/public");
  const VIEW = String(1 << 10);
  const gid = "g", roles = [{ id: "g", name: "@everyone" }, { id: "m", name: "Member" }];
  const chans = [
    { id: "cat1", type: 4, name: "Global Channels", permission_overwrites: [{ id: "m", allow: VIEW, deny: "0" }, { id: "g", allow: "0", deny: VIEW }] },
    { id: "cat2", type: 4, name: "Dev Channels", permission_overwrites: [] },
    { id: "ws", type: 0, name: "wall-street", parent_id: "cat1", last_message_id: "5", permission_overwrites: [{ id: "m", allow: VIEW, deny: "0" }, { id: "g", allow: "0", deny: VIEW }] },
    { id: "gen", type: 0, name: "general", parent_id: "cat1", last_message_id: "6", permission_overwrites: [] },
    { id: "dev", type: 0, name: "dev-chat", parent_id: "cat2", permission_overwrites: [] },
    { id: "modc", type: 0, name: "mod-chat", parent_id: "cat1", permission_overwrites: [] },
    { id: "hidden", type: 0, name: "secret", parent_id: "cat1", permission_overwrites: [{ id: "m", allow: "0", deny: VIEW }] },
  ];
  assert.deepEqual(pub.publicChannels(chans, roles, { guildId: gid }).map((c) => c.name), ["wall-street", "general"]);
  assert.equal(pub.mentionsKeir({ content: "Why can't I build Retail Keith" }, { botId: "b" }), true);
  assert.equal(pub.mentionsKeir({ content: "keirsten is here" }, { botId: "b" }), false);
  assert.equal(pub.mentionsKeir({ content: "<@b> help" }, { botId: "b" }), true);
  assert.equal(pub.mentionsKeir({ content: "ok thanks", referenced_message: { author: { id: "b" } } }, { botId: "b" }), true);
  const act = (t) => pub.prefilter(t).action;
  assert.equal(act("Why can't I build Retail Keith"), "judge");
  assert.equal(act("Keith ur so dumb lol"), "silent");
  assert.equal(act("Keir I lost all my money, refund?"), "ticket");
  assert.equal(act("keir is X an alt?"), "silent");
  assert.equal(act("what do you think Keir, is the economy broken?"), "silent");
  assert.equal(act("Keir what does Egg think about tariffs"), "silent");
  assert.equal(act("keith check my ticket 1905"), "silent");
});

test("public: each message once, one reply per channel per 10 minutes, account matters pointed once, every call logged", async () => {
  const pub = require("../lib/slim/public");
  const dir = tmp();
  const logs = [], posts = [];
  let clock = Date.parse("2026-11-27T10:00:00Z");
  let judged = 0;
  const r = pub.createPublicResponder({ stateFile: path.join(dir, "s.json"), log: (e) => logs.push(e), now: () => clock, mayAct: () => true,
    post: async (m, t) => posts.push([m.channelId, t]),
    judge: async () => { judged++; return { posted: true, text: "Retail needs a store site first.", reason: "answered: code" }; } });
  const m = (id, ch, content) => ({ messageId: id, channelId: ch, channelName: ch, authorName: "p", content });
  await r.handle(m("1", "ws", "Why can't I build Retail Keith"));
  await r.handle(m("1", "ws", "Why can't I build Retail Keith"));
  assert.equal(judged, 1, "never the same message twice");
  await r.handle(m("2", "ws", "Keith how do I open a store?"));
  assert.match(logs.at(-1).reason, /channel rate limit/);
  await r.handle(m("3", "gen", "Keir I lost all my money, refund?"));
  assert.match(posts.at(-1)[1], /open one with \/ticket/);
  await r.handle(m("4", "gen2", "keith lol"));
  assert.deepEqual(logs.map((l) => l.decision), ["answered", "skipped", "pointed to a ticket", "skipped"]);
  assert.ok(logs.every((l) => l.reason), "every decision has a reason");
  clock += 11 * 60000;
  await r.handle(m("5", "ws", "Keith how do I open a store?"));
  assert.equal(judged, 2, "after 10 minutes the channel may get another answer");
  const off = pub.createPublicResponder({ stateFile: path.join(dir, "o.json"), log: (e) => logs.push(e), mayAct: () => false, post: async () => { throw new Error("must not post"); }, judge: async () => { throw new Error("must not judge"); } });
  await off.handle(m("9", "ws", "Why can't I build Retail Keith"));
  assert.match(logs.at(-1).reason, /not live or kill switch/);
});

test("public judge: the reply passes the ticket rules and never names the owner; skip records its reason", async () => {
  const { createPublicJudge } = require("../lib/slim/public-judge");
  const toolServer = createSlimToolServer();
  const posted = [];
  let script;
  const sessions = { wake: async (req) => {
    assert.equal(req.timeoutMs, 123456);
    const rpc = async (method, params) => (await (await fetch(req.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json()).result;
    for (const [name, args] of script) await rpc("tools/call", { name, arguments: args });
    return { completion: { state: "done" } };
  } };
  const judge = createPublicJudge({ cfg: { stateDir: tmp(), wakeTimeoutMs: 123456, ownerNames: ["Egg", "the owner"], ownerPrivateNames: ["Ownername"] }, sessions, toolServer, adapters: {}, post: async (m, t) => posted.push(t), discord: async () => [] });
  const m = { channelId: "ws", channelName: "wall-street", messageId: "1", authorName: "Sam", content: "Why can't I build Retail Keith" };
  script = [["answer", { text: "Egg says retail needs a store site first.", basis: "code" }], ["answer", { text: "Retail needs a store site in the state first. Build one from the sector page, then Retail unlocks.", basis: "code_search retail prerequisites" }]];
  const r = await judge(m);
  assert.equal(r.posted, true);
  assert.deepEqual(posted, ["Retail needs a store site in the state first. Build one from the sector page, then Retail unlocks."], "the owner-name draft was refused");
  script = [["skip", { reason: "banter" }]];
  const s = await judge({ ...m, messageId: "2", content: "Keith lol" });
  assert.deepEqual([s.posted, s.reason], [false, "banter"]);
  toolServer.close();
});

test("ticket 1913: a follow-up wake never crashes or drops messages, and an unanswered newest message is retried", async () => {
  const { createLimiter, createTicketQueue } = require("../lib/slim/fastwatch");
  const seen = [];
  let fail = true;
  const q = createTicketQueue({ limiter: createLimiter(1), run: async (n, events, opts) => {
    const { intro } = opts; // the real host destructures its options: null must never reach it
    seen.push(events.map((e) => e.text));
    if (fail) { fail = false; throw new Error("boom"); }
  } });
  q.deliver(1913, [{ text: "I'm also state chair" }]);
  q.deliver(1913, [{ text: "and I have been the whole iter" }]);
  await new Promise((r) => setTimeout(r, 20));
  q.deliver(1913, [{ text: "they're not stacking for me" }]);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(seen[0], ["I'm also state chair"]);
  assert.ok(seen.slice(1).flat().includes("and I have been the whole iter"), "the follow-up wake ran");
  assert.ok(seen.slice(1).flat().includes("they're not stacking for me"), "the newest message was delivered");
  assert.ok(seen.slice(1).flat().includes("I'm also state chair"), "a failed delivery is queued again, not dropped");
  // A wake that ends with the newest message unanswered after a refusal is retried in 5 minutes.
  const f = hostFixture({ script: () => [["post_reply", { text: "I'll check.", kind: "answer", basis: "no facts" }], ["finish", { next_step: "x", waits_on: "player" }]] });
  await f.host.deliver(1913, [{ role: "player", at: new Date().toISOString(), text: "they're not stacking for me" }]);
  const st = f.store.load(1913);
  assert.equal(st.reminder.minutes, 5);
  assert.match(st.reminder.reason, /newest message/);
  assert.ok(rules.checkPost("Both bonuses count: 2 for National Vice Chair and 2 for State Chair.", { state: { ...S.emptyState(1), posts: [1, 2, 3, 4].map((i) => ({ at: new Date(Date.now() - i * 60000).toISOString(), kind: "answer", delivered: true, text: `post ${i}` })), lastHumanAt: new Date().toISOString() }, kind: "answer" }).problems.every((p) => p.rule !== "spam_cap"), "never blocked by the count when a person is owed a reply");
  f.toolServer.close();
});

test("party_roles: fixed read-only queries on four collections through Keir's read token", async () => {
  const { createLiveAdapters } = require("../lib/slim/adapters");
  const calls = [];
  const aegon = "6afb7b51f2d559ce85b3b99c";
  const docs = {
    characters: [{ _id: aegon, name: "Aegon Roosevelt", party: "1" }],
    politicalParties: [{ name: "Democratic Party", countryId: "us", chairId: "x", viceChairId: aegon, committeeIds: [] }],
    statePartyOrg: [{ stateId: "CA", partyId: "1", chairId: aegon }],
    caucuses: [{ name: "Progressive Caucus", partyId: "1", chairId: aegon, disbandedAt: null }, { name: "Old Caucus", partyId: "1", viceChairId: aegon, disbandedAt: "2026-11-01" }],
  };
  const mcp = { call: async (server, tool, args, write) => { calls.push({ server, tool, write, collection: args.collection, env: args.env }); return { docs: docs[args.collection] }; } };
  const a = createLiveAdapters({ mcp, cfg: {}, ticketCheckout: () => "/tmp" });
  const r = await a.partyRoles({ character: "Aegon Roosevelt" });
  assert.deepEqual(r.roles.map((x) => `${x.level}: ${x.role}`), ["national party: vice chair", "state party: chair", "caucus: chair"], "a disbanded caucus does not count");
  assert.ok(calls.every((c) => c.server === "heal-ops" && c.tool === "heal_query" && c.write === false && c.env === "prod"));
  assert.deepEqual([...new Set(calls.map((c) => c.collection))].sort(), ["caucuses", "characters", "politicalParties", "statePartyOrg"]);
  const none = await createLiveAdapters({ mcp: { call: async () => ({ docs: [] }) }, cfg: {}, ticketCheckout: () => "/tmp" }).partyRoles({ character: "Nobody" });
  assert.equal(none.found, false);
});

test("an owner question is always answered: up to two re-wakes, never for an aside", async () => {
  const { addressedToKeir } = require("../lib/slim/host");
  assert.equal(addressedToKeir("<@1479984768194969663> just run the exact totals. Is it just because of positions?"), true);
  assert.equal(addressedToKeir("yeah"), false);
  assert.equal(addressedToKeir("nope"), false);
  assert.equal(addressedToKeir("Does Canada have no industry laws?"), true);
  assert.equal(addressedToKeir("<@123456789012345678> what do you think?"), false);
  assert.equal(addressedToKeir("keith what are the totals"), true);
  // A wake that only records state and never posts (ticket 1913 at 05:48).
  const f = hostFixture({ script: () => [["update_state", { established: [{ fact: "totals worked out", source: "calc" }] }], ["finish", { next_step: "x", waits_on: "nothing" }]] });
  await f.host.deliver(1913, [{ role: "owner", name: "egg3901", at: "2026-11-27T05:48:00Z", text: "Does Canada have no industry laws?" }]);
  for (let i = 0; i < 20 && f.sessions.calls.length < 3; i++) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(f.sessions.calls.length, 3, "the first wake plus two re-wakes, no more");
  assert.match(f.sessions.calls[1].prompt, /The authorized requester asked you directly.*Does Canada have no industry laws/);
  assert.match(f.sessions.calls[1].prompt, /Never record the answer only in ticket state/);
  const g = hostFixture({ script: () => [["finish", { next_step: "x", waits_on: "nothing" }]] });
  await g.host.deliver(1914, [{ role: "owner", name: "egg3901", at: "2026-11-27T06:00:00Z", text: "yeah" }]);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(g.sessions.calls.length, 1, "an owner aside needs no answer");
  f.toolServer.close(); g.toolServer.close();
});

test("openPr republishes a committed follow-up after the previous branch was deleted", async () => {
  const { execFileSync } = require("node:child_process");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "slim-follow-up-"));
  try {
    const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
    git("init", "-b", "development");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.invalid");
    git("commit", "--allow-empty", "-m", "base");
    git("init", "--bare", "remote.git");
    fs.appendFileSync(path.join(dir, ".git", "info", "exclude"), "\nremote.git/\n");
    git("remote", "add", "origin", path.join(dir, "remote.git"));
    git("push", "origin", "development");
    git("switch", "-c", "keir/ticket-1927");
    git("commit", "--allow-empty", "-m", "previous PR");
    git("push", "-u", "origin", "keir/ticket-1927");
    git("--git-dir=remote.git", "update-ref", "-d", "refs/heads/keir/ticket-1927");
    fs.writeFileSync(path.join(dir, "follow-up.txt"), "approved follow-up\n");

    const { createLiveAdapters } = require("../lib/slim/adapters");
    let published = false;
    const url = "https://example.invalid/pull/2";
    const adapters = createLiveAdapters({
      mcp: {}, cfg: { gameRepoSlug: "example/game" }, ticketCheckout: () => dir,
      gh: async ([, action]) => {
        if (action === "list") return JSON.stringify(published ? [{ url }] : []);
        assert.equal(action, "create");
        published = true;
        return url;
      },
    });
    const args = { ticket: 1927, title: "fix: follow up", body: "Implement the approved follow-up.", tests: "passed" };
    assert.equal((await adapters.openPr(args)).url, url);
    const head = git("rev-parse", "HEAD").toString();
    assert.equal(git("--git-dir=remote.git", "rev-parse", "keir/ticket-1927").toString(), head);
    assert.equal((await adapters.openPr(args)).url, url);
    assert.equal(git("rev-parse", "HEAD").toString(), head);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Ask trace reads only the conversation that produced this ticket", async () => {
  const { execFileSync } = require("node:child_process");
  const { createLiveAdapters } = require("../lib/slim/adapters");
  const dir = tmp();
  const tracePath = path.join(dir, "ask.db");
  try {
    const sqlite = (args, input) => execFileSync("sqlite3", [...args, tracePath], { input, encoding: "utf8" });
    sqlite([], `
      CREATE TABLE pending_actions(user_key TEXT, payload TEXT, receipt TEXT, state TEXT, created INTEGER);
      CREATE TABLE asks(user_key TEXT, conv_id TEXT, question TEXT, answer TEXT, ts INTEGER,
        used_mcp INTEGER, cached INTEGER, model TEXT, validation TEXT, evidence TEXT);
      INSERT INTO pending_actions VALUES
        ('a','{"convId":"thread","surface":"drawer"}','{"kind":"ticket","number":7}','done',10),
        ('b','{"convId":"thread"}','{"kind":"ticket","number":8}','done',10),
        ('b','{"convId":"thread"}','{"kind":"suggestion","number":7}','done',11);
      INSERT INTO asks VALUES
        ('a','thread','Where is it?','Look under the old menu.',8,1,0,'ask','{"issues":["stale"]}','{"tools":["read_file"]}'),
        ('b','thread','Private question','Unrelated answer',9,1,0,'ask',NULL,NULL),
        ('a','thread','Draft ticket','Action response',9,0,0,'ask-action',NULL,NULL),
        ('a','thread','Later question','Later answer',12,1,0,'ask',NULL,NULL);
    `);
    const { ctx } = fakeCtx();
    ctx.adapters = createLiveAdapters({
      mcp: {}, cfg: { askDbHost: "ask-host", askDbPath: tracePath },
      ssh: async (args, { input }) => {
        assert.equal(args.at(-1), `sudo -n sqlite3 -readonly -json ${tracePath}`);
        return sqlite(["-readonly", "-json"], input);
      },
    });
    const trace = buildTools(ctx).find(tool => tool.name === "ask_ticket_trace");
    const result = await trace.handler({ number: 8 });
    assert.equal(result.status, "found");
    assert.equal(result.turns.length, 1);
    assert.equal(result.turns[0].question, "Where is it?");
    assert.equal(result.turns[0].surface, "drawer");
    assert.equal(result.turns[0].issues, '["stale"]');
    assert.deepEqual(await ctx.adapters.askTicketTrace(9), { status: "no_linked_turns", turns: [] });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("contested ad fill needs a receipt and market evidence before another public answer", async () => {
  const { ctx, store, tools, posted } = fakeCtx();
  let s = S.recordPost(store.load(7), { text: "The airtime ran out.", kind: "answer", delivered: true }, Date.now()-20000);
  s = S.recordHuman(s, { role: "player", at: Date.now()-10000, text: "wait advertising is in surplus" });
  store.save(s);
  const post = () => tools.post_reply.handler({ kind: "answer", text: "Your national order missed available airtime.", basis: "prior notes" });
  assert.equal((await post()).posted, false);
  const proof = { action: "turn 330 national order filled zero", comparison: "turn 330 eligible outlets had unsold airtime", finding: "Same nationwide market and turn. The earlier opportunity was lost." };
  assert.equal((await tools.review_disputed_diagnosis.handler(proof)).recorded, false);
  ctx.adapters.mcpCall = async () => [proof.action, proof.comparison];
  await tools.game_read.handler({ server: "gamestate", tool: "trace_order" });
  assert.equal((await tools.review_disputed_diagnosis.handler(proof)).recorded, true);
  await tools.update_state.handler({ established: [{ fact: "the turn 330 national order filled zero while eligible outlets had unsold airtime", source: "review_disputed_diagnosis" }] });
  assert.equal((await post()).posted, true);
  assert.equal((await post()).posted, false);
  assert.equal(posted.length, 1);
});

test("staff: a direct ping gets a reply even when public rules would skip it", async () => {
  const { createPublicResponder } = require("../lib/slim/public");
  const posts = [];
  const r = createPublicResponder({
    stateFile: path.join(tmp(), "staff.json"),
    log: () => {},
    mayAct: () => true,
    post: async (_message, text) => posts.push(text),
    judge: async () => { throw new Error("public judge must be bypassed"); },
    staffReply: async () => "I queued ticket #1938 for review.",
  });
  const ping = { staff: true, messageId: "123", channelId: "dev", content: "<@1234> pickup #1938" };
  await r.handle(ping);
  await r.handle(ping);
  assert.deepEqual(posts, ["I queued ticket #1938 for review."]);
});

test("staff: Discord role pings route from private channels and threads", () => {
  const { createMentionRouter } = require("../lib/slim/public");
  const hits = [];
  const route = createMentionRouter({ guildId: "guild", botId: "keir", staffIds: [], publicEnabled: false, onMention: (m) => hits.push(m) });
  route("GUILD_CREATE", { id: "guild", roles: [
    { id: "dev", name: "Developer" }, { id: "junior", name: "Junior Developer" },
    { id: "mod", name: "Server Moderator" }, { id: "head", name: "Head Moderator" },
    { id: "admin", name: "Operations lead", permissions: "8" },
  ], channels: [{ id: "staff", name: "staff", type: 0 }] });
  for (const role of ["dev", "junior", "mod", "head", "admin", "player"]) {
    route("MESSAGE_CREATE", { id: role, guild_id: "guild", channel_id: "private-thread", author: { id: role },
      member: { roles: [role] }, mentions: [{ id: "keir" }], content: "take a look" });
  }
  route("MESSAGE_CREATE", { id: "chat", guild_id: "guild", channel_id: "staff", author: { id: "alice" },
    member: { roles: ["dev"] }, content: "I wonder what Keith thinks" });
  route("MESSAGE_CREATE", { id: "outside", guild_id: "other", channel_id: "staff", author: { id: "alice" },
    member: { roles: ["dev"] }, mentions: [{ id: "keir" }] });
  assert.deepEqual(hits.map((m) => [m.messageId, m.access]), [
    ["dev", "engineering"], ["junior", "engineering"], ["mod", "moderation"], ["head", "moderation"], ["admin", "engineering"],
  ]);
});

test("player-only mode investigates consecutive public requests and leaves staff channels alone", async () => {
  const { createMentionRouter, createPublicResponder } = require("../lib/slim/public");
  const answers = [];
  const responder = createPublicResponder({
    stateFile: path.join(tmp(), "public.json"),
    log: () => {},
    mayAct: () => true,
    staffReply: () => { throw new Error("Player-only requests cannot access staff tools"); },
    judge: async message => {
      assert.equal(message.access, "player");
      assert.equal(message.staff, false);
      answers.push(message.replyContext);
      return { posted: true };
    }
  });
  const route = createMentionRouter({
    guildId: "guild", botId: "keir", allowsPublicChannel: id => id === "general" || id === "dev-bot",
    guild: {
      roles: [{ id: "dev", name: "Developer" }],
      channels: [{ id: "general", name: "general", type: 0 }, { id: "dev-bot", name: "dev-bot", type: 0 },
        { id: "thread", parent_id: "dev-bot", type: 11 }, { id: "private", parent_id: "general", type: 12 }]
    },
    onMention: responder.handle
  });
  const report = "I merged a company into mine, but the plant vanished";
  const event = {
    guild_id: "guild", channel_id: "general", id: "first", author: { id: "ben" },
    member: { roles: ["dev"] }, mentions: [{ id: "keir" }], content: "<@keir> look into this please",
    referenced_message: { content: report, author: { id: "reporter" } }
  };
  await route("MESSAGE_CREATE", event);
  await route("MESSAGE_CREATE", { ...event, id: "second", member: { roles: [] } });
  await route("MESSAGE_CREATE", event);
  for (const id of ["dev-bot", "thread", "private"]) {
    route("MESSAGE_CREATE", { ...event, id, channel_id: id });
  }
  assert.deepEqual(answers, [report, report]);
});

test("staff: a failed Discord send retries after restart without redoing the work", async () => {
  const { createPublicResponder } = require("../lib/slim/public");
  const file = path.join(tmp(), "staff.json");
  let time = 0, queued = 0;
  const posts = [];
  const opts = { stateFile: file, log: () => {}, mayAct: () => true, now: () => time,
    staffReply: async () => { queued++; return "I queued ticket #1938 for review."; } };
  const msg = { staff: true, messageId: "30", channelId: "a" };
  const first = createPublicResponder({ ...opts, post: async () => { throw new Error("Discord 429"); } });
  assert.equal((await first.handle(msg)).decision, "pending");
  time = 31000;
  const second = createPublicResponder({ ...opts, post: async (_message, content) => posts.push(content) });
  await second.retryStaff();
  await second.handle(msg);
  assert.equal(queued, 1);
  assert.deepEqual(posts, ["I queued ticket #1938 for review."]);
});

test("staff: checks progress for the ticket and keeps internal work references out of Discord", async () => {
  const { createStaffReply } = require("../lib/slim/staff-mentions");
  const queued = [];
  const reply = createStaffReply({
    ticketForChannel: (id) => id === "ticket" ? 1938 : 0,
    readTicket: async (number) => ({ number, conversation: { channelId: "ticket" } }),
    readCard: async () => { throw new Error("must not read the work board"); },
    findCards: async () => { throw new Error("must not read the work board"); },
    enqueue: async (ticket, event) => { queued.push({ ticket, event }); return "queued"; },
  });
  const base = { messageId: "1", authorId: "staff", authorName: "Staff", at: "2026-12-02T00:00:00Z" };
  assert.match(await reply({ ...base, channelId: "private", content: "who owns card #255001?" }), /Which ticket/);
  assert.match(await reply({ ...base, channelId: "private", content: "check PR #1938" }), /Which ticket/);
  assert.match(await reply({ ...base, channelId: "ticket", content: "check the button" }), /ticket #1938/i);
  assert.match(await reply({ ...base, messageId: "2", channelId: "private", content: "private discussion, take #1938" }), /ticket #1938/i);
  assert.equal(queued[0].event.text, "check the button");
  assert.doesNotMatch(queued[1].event.text, /private discussion/);
  assert.equal(queued.length, 2);
  assert.ok(rulesHit("The work board shows an active review.").includes("leak_internal"));
  assert.match(wakePrompt({ ticket: 1938, state: S.emptyState(1938), events: [queued[1].event],
    now: Date.parse(base.at), first: false }), /If work is already underway, follow it through/);
});

test("ticket queue: a persistent launch error retries just once and releases the slot", async () => {
  const { createLimiter, createTicketQueue } = require("../lib/slim/fastwatch");
  const calls = [];
  const queue = createTicketQueue({ limiter: createLimiter(1), run: async (n) => { calls.push(n); throw new Error("launch unavailable"); } });
  await queue.deliver(1938, [{ id: "staff" }]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, [1938, 1938]);
  assert.deepEqual(queue.busy(), []);
});

test("Discord events: resumes with the last admitted message after restart", () => {
  const { startDiscordEvents } = require("../lib/slim/discord-events");
  const file = path.join(tmp(), "gateway.json");
  let socket;
  class FakeSocket extends EventTarget {
    constructor() { super(); this.readyState = 1; this.sent = []; socket = this; }
    send(s) { this.sent.push(JSON.parse(s)); }
    close() { this.dispatchEvent(new Event("close")); }
    deliver(payload) { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(payload) })); }
  }
  const opts = { token: "fake", stateFile: file, messageContent: true, log: () => {}, Socket: FakeSocket,
    onEvent: (t) => events.push(t) };
  const events = [];
  const stream = startDiscordEvents(opts);
  socket.deliver({ op: 10, d: { heartbeat_interval: 30000 } });
  assert.equal(socket.sent[0].op, 2);
  socket.deliver({ op: 0, t: "READY", s: 8, d: { session_id: "session", resume_gateway_url: "wss://gateway.discord.gg" } });
  socket.deliver({ op: 0, t: "MESSAGE_CREATE", s: 9, d: {} });
  stream.close();
  const resumed = startDiscordEvents(opts);
  socket.deliver({ op: 10, d: { heartbeat_interval: 30000 } });
  assert.deepEqual(socket.sent[0], { op: 6, d: { token: "fake", session_id: "session", seq: 9 } });
  resumed.close();
  assert.deepEqual(events, ["READY", "MESSAGE_CREATE"]);
});

test("staff: regenerates an unsent old reply under the ticket-only policy", async () => {
  const { createPublicResponder } = require("../lib/slim/public");
  const file = path.join(tmp(), "staff.json");
  const message = { staff: true, messageId: "30", channelId: "a" };
  fs.writeFileSync(file, JSON.stringify({
    handled: [], replies: [],
    staffPending: { 30: { message, reply: "The work board lists Codex on card #1938." } },
  }));
  const posted = [];
  const responder = createPublicResponder({
    stateFile: file, log: () => {}, mayAct: () => true,
    staffReply: async () => "I queued a progress check on ticket #1938.",
    post: async (_message, text) => posted.push(text),
  });
  await responder.retryStaff();
  assert.deepEqual(posted, ["I queued a progress check on ticket #1938."]);
});

test("advisors: a junior developer gets analysis and an ordinary player uses help or a ticket", async () => {
  const { createMentionRouter } = require("../lib/slim/public");
  const { createStaffReply } = require("../lib/slim/staff-mentions");
  const seen = [];
  const dispatch = createMentionRouter({ guildId: "guild", botId: "keir", staffIds: [],
    guild: { roles: [{ id: "junior", name: "Junior Developer" }] }, onMention: (m) => seen.push(m) });
  const question = "Are higher US taxes reducing household spending? What do you predict at turn 383?";
  const event = { guild_id: "guild", channel_id: "advisors", id: "123", content: question,
    author: { id: "ben" }, member: { roles: ["member"] },
    referenced_message: { author: { id: "keir" }, content: "Household spending fell to ₳201M." } };
  dispatch("MESSAGE_CREATE", event);
  assert.equal(seen.length, 0);
  dispatch("MESSAGE_CREATE", { ...event, member: { roles: ["junior"] } });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].access, "engineering");
  assert.equal(seen[0].replyContext, "Household spending fell to ₳201M.");
  const answer = createStaffReply({ ticketForChannel: () => 0,
    readTicket: () => { throw new Error("not a ticket request"); },
    enqueue: () => { throw new Error("not a ticket request"); },
    answerGameplay: async ({ content }) => ({ text: content === question ? "A grounded answer on taxes and the ramp." : null }) });
  assert.equal(await answer(seen[0]), "A grounded answer on taxes and the ramp.");
  await assert.rejects(answer({ ...seen[0], content: "Check ticket #1938" }), /not a ticket request/);
});

test("developer follow-ups carry the report context, including another agent's update", async () => {
  const { createMentionRouter } = require("../lib/slim/public");
  const { createStaffReply } = require("../lib/slim/staff-mentions");
  const report = "The safeguards reported tail price spike, physical supply wall.";
  const answer = createStaffReply({
    ticketForChannel: () => 0,
    answerGameplay: async ({ replyContext, content }) => ({
      text: replyContext === report || content === "<@123456789>" ? "Extra demand was limited because supply was tight." : null,
    }),
  });
  const dispatch = createMentionRouter({
    guildId: "guild", botId: "keir", staffIds: [], developmentChannel: "dev",
    guild: { roles: [{ id: "junior", name: "Junior Developer" }] },
    onMention: answer,
  });
  const event = {
    guild_id: "guild", channel_id: "dev", id: "123", content: "In English?",
    author: { id: "ben" }, member: { roles: ["junior"] },
  };
  const expected = "Extra demand was limited because supply was tight.";
  assert.equal(await dispatch("MESSAGE_CREATE", {
    ...event, referenced_message: { author: { id: "keir" }, content: report },
  }), expected);
  assert.equal(await dispatch("MESSAGE_CREATE", {
    ...event, mentions: [{ id: "keir" }], referenced_message: { author: { id: "other-agent" }, content: report },
  }), expected);
  assert.equal(await dispatch("MESSAGE_CREATE", {
    ...event, content: "<@123456789>", mentions: [{ id: "keir" }],
  }), expected);
});

test("config selects Slim Keir provider defaults and validates the provider", () => {
  const neon = slimConfig({ KEIR_SLIM_PROVIDER: "agy" });
  assert.equal(neon.model, "gemini-4-neon");
  assert.equal(neon.effort, "medium");
  const flash = slimConfig({ KEIR_SLIM_PROVIDER: "opencode" });
  assert.equal(flash.model, "opencode-go/deepseek-v4.1-flash");
  assert.equal(flash.effort, "");
  assert.throws(() => slimConfig({ KEIR_SLIM_PROVIDER: "typo" }), /Unknown KEIR_SLIM_PROVIDER/);
});

test("host preserves ticket state and each provider's session when changing routes", async (t) => {
  const dir = tmp();
  const store = S.createFileStore(path.join(dir, "tickets"));
  const toolServer = createSlimToolServer();
  t.after(() => { toolServer.close(); fs.rmSync(dir, { force: true, recursive: true }); });
  const ticket = 1904;
  store.save({ ...S.emptyState(ticket), sessionId: "old-codex", next: { step: "check the ledger" } });
  const cfg = slimConfig({ KEIR_SLIM_MODE: "replay", KEIR_SLIM_STATE_DIR: dir, KEIR_SLIM_PROVIDER: "agy" });
  const calls = [];
  const host = createHost({ cfg, store, toolServer, killSwitch: clear, checkoutFor: () => dir, adaptersFor: () => ({}),
    sessions: { wake: async (req) => { calls.push(req); return { sessionId: cfg.provider === "codex" ? "old-codex" : "agy:new", completion: { state: "waiting" } }; } } });
  for (const [provider, text] of [["agy", "First"], ["agy", "Follow-up"], ["codex", "Back to Codex"]]) {
    cfg.provider = provider;
    await host.deliver(ticket, [{ role: "player", at: new Date().toISOString(), text }]);
  }
  assert.deepEqual(calls.map(call => call.sessionId), [undefined, "agy:new", "old-codex"]);
  assert.match(calls[0].prompt, /Start by reading it with ticket_read/);
  assert.match(calls[0].prompt, /check the ledger/);
  assert.equal(store.load(ticket).providerSessions.agy, "agy:new");
});

test("provider events preserve session identity and surface structured errors", () => {
  const { parseOutput } = require("../lib/slim/provider-session");
  const jsonLines = (...events) => events.map(event => JSON.stringify(event)).join("\n");
  assert.equal(parseOutput("agy", jsonLines({ event: "init", conversation_id: "abc" })).id, "abc");
  const open = parseOutput("opencode", jsonLines(
    { type: "step_start", sessionID: "ses_1" },
    { type: "step_finish", sessionID: "ses_1", part: { tokens: { input: 5, output: 1 } } },
    { type: "error", sessionID: "ses_1", error: { message: "API key expired" } },
  ));
  assert.equal(open.id, "ses_1");
  assert.equal(open.usage.input_tokens, 5);
  assert.equal(open.error, "API key expired");
});

test("agy can read an offloaded ticket screenshot from its sandboxed profile", async (t) => {
  const { EventEmitter } = require("node:events");
  const runtime = require("../lib/operator/cli-runtime");
  const { createProviderSessions } = require("../lib/slim/provider-session");
  const dir = tmp();
  const toolServer = createSlimToolServer();
  t.after(() => { toolServer.close(); fs.rmSync(dir, { force: true, recursive: true }); });
  const credential = path.join(dir, "fake-credential");
  fs.writeFileSync(credential, "fixture");
  t.mock.method(runtime("host"), "credential", () => credential);
  t.mock.method(runtime("host"), "bin", () => process.execPath);
  const screenshot = Buffer.alloc(20_000, 42).toString("base64");
  const sessions = createProviderSessions({ stateDir: dir, provider: "agy", model: "fixture", effort: "low",
    spawnImpl(_command, args) {
      const profile = args[args.indexOf("/profile") - 1];
      const verifyImage = async () => {
        const readProfile = file => JSON.parse(fs.readFileSync(path.join(profile, ".gemini", file), "utf8"));
        const url = readProfile("config/mcp_config.json").mcpServers.keir.serverUrl;
        const response = await fetch(url, {
          method: "POST",
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ticket_screenshot", arguments: { number: 1 } } }),
        });
        const { result } = await response.json();
        const image = result.content.find(item => item.type === "image");
        assert.deepEqual(image, { type: "image", data: screenshot, mimeType: "image/jpeg" });

        const settings = readProfile("antigravity-cli/settings.json");
        const { allow, deny } = settings.permissions;
        const matchesRead = (rule, file) => {
          const target = /^read_file\((.*)\)$/.exec(rule)?.[1];
          return target === "*" || file === target || file.startsWith(`${target}/`);
        };
        const offload = "/profile/.gemini/antigravity-cli/brain/conversation/.system_generated/steps/4/media_0.jpg";
        assert.equal(deny.some(rule => matchesRead(rule, offload)), false, "offloaded media path blocked by read permission");
        assert.equal(allow.some(rule => matchesRead(rule, offload)), true, "offloaded media is outside the workspace and needs a read grant");
        assert.equal(settings.allowNonWorkspaceAccess, false);
        for (const file of ["/profile/.gemini/antigravity-cli/antigravity-oauth-token", "/profile/.gemini/config/mcp_config.json", "/profile/work/example.txt"]) {
          assert.equal(deny.some(rule => matchesRead(rule, file)), true);
        }
      };
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.stdin = { end: () => verifyImage().then(() => child.emit("close", 0), error => child.emit("error", error)) };
      return child;
    },
  });
  const cfg = slimConfig({ KEIR_SLIM_MODE: "replay", KEIR_SLIM_STATE_DIR: dir, KEIR_SLIM_PROVIDER: "agy" });
  const host = createHost({ cfg, store: S.createFileStore(path.join(dir, "tickets")), sessions, toolServer, killSwitch: clear,
    checkoutFor: () => dir, adaptersFor: () => ({ ticketImages: async () => [{ data: screenshot, mimeType: "image/jpeg" }] }),
  });
  const report = await host.deliver(1, [{ role: "player", at: new Date().toISOString(), text: "See screenshot" }]);
  assert.equal(report.error, null);
  assert.ok(report.calls.some(call => call.name === "ticket_screenshot" && call.ok));
});

test("provider workspace has no network and only writes when live writes are allowed", {
  skip: !fs.existsSync("/usr/bin/bwrap"),
}, async (t) => {
  const { workspaceCommand } = require("../lib/slim/workspace-command");
  const dir = tmp();
  const privateDir = tmp();
  t.after(() => { for (const d of [dir, privateDir]) fs.rmSync(d, { recursive: true, force: true }); });
  const privateFile = path.join(privateDir, "private.txt");
  fs.writeFileSync(privateFile, "private");
  fs.symlinkSync(privateFile, path.join(dir, "outside"));
  let writable = false;
  const tool = workspaceCommand({ checkout: () => dir, canWrite: () => writable });
  const blocked = await tool.handler({ command: "touch probe" });
  assert.notEqual(blocked.exitCode, 0);
  assert.equal(fs.existsSync(path.join(dir, "probe")), false);
  writable = true;
  const result = await tool.handler({ command: "test ! -e outside && test \"$(grep -c : /proc/net/dev)\" -eq 1 && printf hello > probe" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(fs.readFileSync(path.join(dir, "probe"), "utf8"), "hello");
});

test("staff approval mirror authorizes juniors and closes both copies of a test", async () => {
  const { createOwnerDm } = require("../lib/slim/owner-dm");
  const { renderCard, buttonId } = require("../lib/slim/ownercopy");
  const id = "promote-1234567890";
  const card = renderCard({ ticket: 0, id, kind: "promote", payload: { what: "Test only" } });
  const messages = new Map();
  const callbacks = [];
  let next = 100;
  const fetchImpl = async (url, opts) => {
    const route = new URL(url).pathname.replace("/api/v10", "");
    const body = opts.body ? JSON.parse(opts.body) : null;
    const ok = (value) => ({ ok: true, status: 200, json: async () => value });
    if (route === "/channels/staff") return ok({ guild_id: "guild", name: "dev-bot", type: 0,
      permission_overwrites: [{ id: "guild", type: 0, deny: "1024" }] });
    if (route.startsWith("/interactions/")) { callbacks.push(body); return ok({}); }
    if (opts.method === "POST") {
      const msg = { ...body, id: String(next++), channel_id: route.split("/")[2] };
      messages.set(msg.id, msg);
      return ok(msg);
    }
    const mid = route.split("/").at(-1);
    if (opts.method === "PATCH") Object.assign(messages.get(mid), body);
    return ok(messages.get(mid) || []);
  };
  const stateFile = path.join(tmp(), "approval-mirror.json");
  const options = { token: "t", channel: "owner", ownerIds: ["owner"], stateFile, fetchImpl, now: () => time };
  let time = Date.parse("2026-12-02T15:25:00Z");
  const dm = createOwnerDm(options);
  const mirror = { guildId: "guild", channelId: "staff", applicationId: "app",
    roles: [{ id: "junior", name: "Junior Developer" }, { id: "mod", name: "Moderator" }] };
  await dm.configureMirror(mirror);
  await dm.sendCard({ ticket: 0, kind: "promote", id, card, test: true });
  await dm.flushMirrors(() => null, () => true);
  assert.equal(messages.size, 2);
  assert.match(messages.get("101").components[0].components[0].custom_id, /^keir_slim_approval:/);
  const event = { type: 3, application_id: "app", guild_id: "guild", channel_id: "staff", id: "i", token: "tok",
    data: { custom_id: `keir_slim_approval:approve:${buttonId(id)}` }, message: { id: "101" },
    member: { user: { id: "111" }, roles: ["mod"] } };
  await dm.voteFromInteraction(event, () => null, () => true);
  assert.match(callbacks.at(-1).data.content, /Developer access is required/);
  event.member.roles = ["junior"];
  time += 63_000;
  await dm.voteFromInteraction(event, () => null, () => true);
  assert.match(callbacks.at(-1).data.content, /No game action/);
  const restarted = createOwnerDm(options);
  const [vote] = await restarted.answers(() => null);
  assert.equal(vote.actor, "111");
  assert.equal(vote.test, true);
  assert.equal(vote.answer.status, "approved");
  restarted.closeCard(id);
  await restarted.closeMirrors();
  for (const mid of ["100", "101"]) {
    assert.match(messages.get(mid).content, /Test response recorded.*<@111>.*Approve test.*<t:\d+:f>.*1m 3s/);
    assert.deepEqual(messages.get(mid).components, []);
  }
  assert.deepEqual(await restarted.answers(() => null), []);
  await restarted.configureMirror(mirror);
  const closed = "decision-1111111111";
  await restarted.sendCard({ ticket: 1918, kind: "decision", id: closed, card });
  await restarted.flushMirrors(() => ({ status: "pending" }), () => true, async () => "inactive");
  assert.equal(messages.size, 3, "Closed ticket does not get a mirror");
  await restarted.closeMirrors();
  assert.match(messages.get("102").content, /Void.*ticket is closed/);
  assert.deepEqual(messages.get("102").components, []);
  const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  state.cards["103"] = { id: "decision-2222222222", ticket: 1917, open: true, content: "Legacy owner card" };
  fs.writeFileSync(stateFile, JSON.stringify(state));
  const legacy = createOwnerDm(options);
  await legacy.configureMirror(mirror);
  await legacy.flushMirrors(() => ({ status: "pending" }), () => true, async () => "active");
  assert.equal(messages.size, 3, "Legacy cards are not backfilled");
});

test("resolution rereads every page and the live channel before using an old confirmation", async () => {
  const f = fakeCtx();
  const at = "2026-12-01T10:00:00Z";
  const later = "2026-12-02T10:00:00Z";
  const confirmed = { kind: "player_message", at, text: "works now", authorId: "123" };
  const problem = { kind: "player_message", at: later, text: "another issue", authorId: "123" };
  f.ctx.adapters.readTicket = async () => ({ status: "open" });
  f.ctx.adapters.historyRead = async ({ offset }) => offset
    ? { events: [problem] } : { events: [confirmed], nextOffset: 1 };
  const close = { message: "Closed.", basis: "checked", player_asked_to_close: "works now" };
  assert.equal((await f.tools.resolve_ticket.handler(close)).resolved, false);
  f.ctx.adapters.historyRead = async () => ({ events: [confirmed] });
  f.ctx.adapters.readTicket = async () => ({ status: "open", recentChannelMessages: [{ ...problem, bot: false }] });
  assert.equal((await f.tools.resolve_ticket.handler(close)).resolved, false);
  f.ctx.adapters.historyRead = async () => { throw Error("offline"); };
  assert.equal((await f.tools.resolve_ticket.handler(close)).resolved, false);
});

test("quiet after a progress report leaves a ticket open", async () => {
  const f = fakeCtx();
  f.ctx.adapters.readTicket = async () => ({ status: "open" });
  f.ctx.adapters.historyRead = async () => ({ events: [] });
  f.store.save(S.recordPost(f.store.load(7), { text: "Still tracing the order.", kind: "update", delivered: true }, Date.now() - 3 * 3600000));
  assert.equal((await f.tools.resolve_ticket.handler({ message: "Closed.", basis: "quiet" })).resolved, false);
});

test("a repair PR carries the scope comparison through the actual publication adapter", async () => {
  const f = fakeCtx();
  const change = { title: "fix: use paid orders", body: "Share the calculation.", tests: "Market tests pass." };
  assert.equal((await f.tools.open_pr.handler(change)).opened, false);
  let body;
  f.ctx.adapters.openPr = async args => { body = args.body; return { opened: true }; };
  const scope = "Both views read the shared market input. Tested a partially filled region and an empty region.";
  assert.equal((await f.tools.open_pr.handler({ ...change, scope_checked: scope })).opened, true);
  assert.ok(body.includes(scope));
});

test("visible ticket channels missing from support are flagged once after a second census", async () => {
  const calls = [];
  const check = require("../lib/slim/channel-coverage").createChannelCoverage({
    mcp: { call: async (...args) => { calls.push(args); return { id: 8 }; } },
    listChannels: async () => [{ id: "c", name: "ticket-bug-player-42" }, { id: "d", name: "general" }],
    getTicket: async () => ({ missing: true }), isStopped: () => false,
  });
  assert.deepEqual(await check({}), ["c"]);
  assert.equal(calls.length, 0);
  await check({});
  await check({});
  assert.equal(calls.length, 1);
  assert.deepEqual(await check({ 42: { open: true, channelId: "c" } }), []);
});

test("merged repair needs a matching live result and player verification before a quiet close", async () => {
  const f = fakeCtx();
  f.ctx.adapters.readTicket = async () => ({ status: "open" });
  f.ctx.adapters.historyRead = async () => ({ events: [] });
  const pr = "https://example.invalid/pull/42";
  let s = S.applyUpdate(f.store.load(7), { prs: [{ url: pr, state: "merged" }] });
  const postedAt = Date.now() - 3 * 3600000;
  s = S.recordPost(s, { text: "The result is correct.", kind: "answer", delivered: true }, postedAt);
  f.store.save(s);
  const close = { message: "Closed.", basis: "verified" };
  f.ctx.adapters.deployStatus = async () => ({ live: true });
  assert.equal((await f.tools.resolve_ticket.handler(close)).resolved, false);
  f.store.save(S.addReceipt(s, "fixLive", { pr, verifiedRead: "Checked the live view." }, postedAt - 1000));
  f.ctx.adapters.deployStatus = async () => ({ live: false });
  assert.equal((await f.tools.resolve_ticket.handler(close)).resolved, false);
  f.ctx.adapters.deployStatus = async () => ({ live: true });
  assert.equal((await f.tools.resolve_ticket.handler(close)).resolved, true);
});

test("reopening an existing ticket refreshes the watched channel and wakes it without replaying old messages", async () => {
  const intake = require("../lib/slim/intake");
  const state = intake.createIntakeState(path.join(tmp(), "intake.json"));
  state.data.tickets[9] = { open: false, seen: ["old"], channelId: "previous" };
  const mcp = { call: async (_, name) => {
    if (name === "support_list") return { items: [{ kind: "ticket", number: 9, category: "bug" }] };
    if (name === "support_get") return { conversation: { channelId: "replacement" } };
    return { events: [{ id: "old", kind: "player_message", at: "2026-10-01", text: "old" }] };
  } };
  const [wake] = await intake.poll({ mcp, state, cfg: { ownerIds: [] } });
  assert.equal(wake.reopened, true);
  assert.equal(state.data.tickets[9].channelId, "replacement");
  assert.deepEqual(wake.events.map(e => e.role), ["system"]);
});

test("dispute review can use a fresh staff read from this ticket and excludes unrelated or self-authored notes", async () => {
  const { ctx, store, tools } = fakeCtx();
  const s = store.load(7);
  s.dispute = { at: "2026-12-01T10:00:00Z", text: "The market showed a surplus." };
  store.save(s);
  const proof = { action: "Order receipt showed no delivery.", comparison: "The outlet receipt still had unsold units.", finding: "Same market and same settlement turn." };
  ctx.adapters.mcpCall = async () => ({ value: proof.action });
  await tools.game_read.handler({ server: "gamestate", tool: "trace_order" });
  const event = { event_type: "progress", actor: "codex:operator", created_at: "2026-12-01T11:00:00Z", summary: proof.comparison };
  async function read(tickets, changes) {
    ctx.adapters.mcpCall = async () => ({ id: 8, tickets, events: [{ ...event, ...changes }] });
    await tools.kanban_read.handler({ tool: "kanban_get", args: { id: 8 } });
    return (await tools.review_disputed_diagnosis.handler(proof)).recorded;
  }
  assert.equal(await read([99]), false);
  assert.equal(await read([7], { created_at: "2026-11-30T12:00:00Z" }), false);
  assert.equal(await read([7], { actor: "keir" }), false);
  assert.equal(await read([7]), true);
});

test("owner unban and exemption request in #dev-bot runs via heal-ops even for a moderation ticket", async () => {
  const { createModerationActions, parseModerationAction } = require("../lib/slim/moderation-actions");
  const { createStaffReply } = require("../lib/slim/staff-mentions");
  assert.deepEqual(
    parseModerationAction("<@1479984768194969663> can you add an exemption to the user and unban them for ticket #1953?"),
    { unban: true, exempt: true, ticket: 1953, username: null }
  );
  assert.equal(parseModerationAction("check ticket #1953 status"), null);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keir-mod-action-"));
  const stateFile = path.join(dir, "moderation-actions.json");
  const applied = [];
  let userBanned = true;
  const mcp = {
    async call(server, tool, args) {
      if (server === "support" && tool === "support_history_get") {
        return { reporter: "osahuo", character: "Osahuo C. Osahon" };
      }
      if (server === "heal-ops" && tool === "heal_query") {
        if (args.collection === "users" && args.filter?.isAdmin) {
          return { ok: true, docs: [{ _id: "6a1082556b36a0ff66ae250c", username: "egg3901" }] };
        }
        if (args.collection === "users") {
          return {
            ok: true,
            docs: [{
              _id: "6b07a0a23d1239ec5b0da803",
              username: "osahuo",
              isBanned: userBanned,
              bannedAt: "2026-12-04T00:51:10.477Z",
              deviceKey: "dev-1",
              trackingId: "trk-1",
            }],
          };
        }
        if (args.collection === "bannedDevices") {
          return { ok: true, docs: [{ _id: "bd1", kind: "deviceKey", value: "dev-1" }] };
        }
        if (args.collection === "altClusters") {
          return { ok: true, docs: [{ _id: "6b11726c900cc3e239d9cc41", size: 2, confidence: 0.857, topEvidence: ["ev-1"], status: "open" }] };
        }
        return { ok: true, docs: [] };
      }
      if (server === "heal-ops" && tool === "heal_adhoc_plan") {
        const id = args.collection === "altClusters" ? "6b11726c900cc3e239d9cc41" : "6b07a0a23d1239ec5b0da803";
        return { ok: true, token: { id: `tok-${applied.length + 1}` }, plan: { affected: 1, touched: [{ collection: args.collection, ids: [id] }] } };
      }
      if (server === "heal-ops" && tool === "heal_adhoc_apply") {
        applied.push({ collection: args.collection, kind: args.action.kind, requestedBy: args.requestedBy });
        if (args.collection === "users" && args.action.kind === "set") userBanned = false;
        return { ok: true, runId: `run-${applied.length}` };
      }
      throw new Error(`unexpected mcp call ${server}.${tool}`);
    },
  };

  const nowMs = Date.parse("2026-12-04T16:55:00Z");
  const modActions = createModerationActions({
    file: stateFile,
    mcp,
    ownerIds: ["333052320252297216"],
    ownerNames: ["egg3901"],
    mayAct: () => true,
    now: () => nowMs,
  });
  const reply = createStaffReply({
    ownerIds: ["333052320252297216"],
    moderationAction: modActions.request,
    ticketForChannel: () => 0,
    readTicket: async () => ({ number: 1953, category: "moderation" }),
    enqueue: async () => "staff-only",
  });

  // Non-owner is refused.
  const denied = await reply({
    channelId: "1479993850205569034",
    developmentChannel: true,
    access: "engineering",
    authorId: "999999999999999999",
    authorName: "someone",
    messageId: "1578454549675376790",
    at: "2026-12-04T16:54:50Z",
    content: "<@1479984768194969663> unban user for ticket #1953",
  });
  assert.match(denied, /only be requested by the owner/i);
  assert.equal(applied.length, 0);

  // Owner in #dev-bot succeeds and does not fall through to "handled by staff".
  const msg = {
    channelId: "1479993850205569034",
    developmentChannel: true,
    access: "engineering",
    authorId: "333052320252297216",
    authorName: "egg3901",
    messageId: "1578454549675376795",
    at: "2026-12-04T16:54:50Z",
    content: "<@1479984768194969663> can you add an exemption to the user and unban them for ticket #1953?",
  };
  const okReply = await reply(msg);
  assert.match(okReply, /unbanned `osahuo`/);
  assert.match(okReply, /dismissed 1 open alt cluster/);
  assert.match(okReply, /isBanned: false/);
  assert.deepEqual(applied.map((a) => `${a.collection}:${a.kind}`), [
    "users:set",
    "users:unset",
    "bannedDevices:delete",
    "altClusters:set",
  ]);
  assert.ok(applied.every((a) => a.requestedBy === "6a1082556b36a0ff66ae250c"));

  // Duplicate Discord messageId is idempotent and does not re-apply.
  const retryReply = await reply(msg);
  assert.equal(retryReply, okReply);
  assert.equal(applied.length, 4);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a new UTC day releases held daily-budget work and preserves cumulative and staff pauses", async () => {
  const f = hostFixture();
  try {
    for (const [ticket, by, minutes] of [[11, "budget", 1], [12, "budget", 99999], [13, "staff", 1]]) {
      const state = f.store.load(ticket);
      state.paused = { by };
      state.budget = { day: "2001-01-01", wakes: 50, minutes, alerted: true };
      f.store.save(state);
      f.host.refreshDailyBudget(state);
      assert.equal(f.store.load(ticket).paused?.by, ticket === 11 ? undefined : by);
      assert.equal(state.budget.wakes, 0);
      assert.equal(state.budget.minutes, minutes);
    }
  } finally { f.toolServer.close(); }
});

test("an unconfirmed resolution keeps the open ticket scheduled and lets the session continue", async () => {
  const f = fakeCtx();
  const finish = { next_step: "Ticket resolved.", waits_on: "nothing" };
  assert.equal((await f.tools.finish.handler(finish)).state, "open");
  assert.equal(f.ctx.finished, null);
  const state = f.store.load(7);
  assert.match(state.reminder.reason, /latest messages/);
  assert.equal(S.reconcileCompletion(state), false);
  state.closed = true;
  f.store.save(state);
  assert.equal((await f.tools.finish.handler(finish)).state, "waiting");
});

test("quiet closure can use verified repair receipts recorded before a later answer or after its delivery", async () => {
  const f = fakeCtx();
  const postedAt = Date.parse("2026-12-07T14:17:24Z");
  const questionAt = new Date(postedAt - 60_000).toISOString();
  f.ctx.now = () => postedAt + 2 * 3600000;
  f.ctx.adapters.readTicket = async () => ({ status: "open" });
  f.ctx.adapters.historyRead = async () => ({ events: [{ kind: "player_message", at: questionAt, text: "Why did the price change?" }] });
  f.ctx.adapters.deployStatus = async () => ({ live: true });
  const prs = ["https://example.invalid/pull/41", "https://example.invalid/pull/42"];
  let s = S.applyUpdate(f.store.load(7), { prs: prs.map(url => ({ url, state: "merged" })) });
  s = S.recordPost(s, { text: "Earlier repairs are verified. The price follows last turn's costs.", kind: "answer", delivered: true }, postedAt);
  s = S.addReceipt(s, "fixLive", { pr: prs[0], verifiedRead: "Checked the corrected value." }, postedAt - 120_000);
  f.store.save(s);
  const close = { message: "The price and the earlier repairs were checked.", basis: "Verified player records and answered the price question." };
  assert.match((await f.tools.resolve_ticket.handler(close)).note, /Verify the deployed repair/);
  f.store.save(S.addReceipt(s, "fixLive", { pr: prs[1], verifiedRead: "Checked the live result after posting." }, postedAt + 60_000));
  assert.equal((await f.tools.resolve_ticket.handler(close)).resolved, true);
});

test("quiet closure can account for staff clarifications while guarding new player messages and unseen Discord edits", async () => {
  const f = fakeCtx();
  const postedAt = Date.parse("2026-12-07T15:26:15Z");
  const staff = { kind: "staff_message", authorId: "123", at: new Date(postedAt + 60_000).toISOString(), text: "Wait until construction finishes." };
  f.ctx.now = () => postedAt + 3 * 3600000;
  let channel = [staff];
  let history = [staff];
  f.ctx.adapters.readTicket = async () => ({ status: "open", recentChannelMessages: channel });
  f.ctx.adapters.historyRead = async () => ({ events: history });
  f.store.save(S.recordPost(f.store.load(7), { text: "Production starts after construction and settlement.", kind: "answer", delivered: true }, postedAt));
  const close = { message: "Production starts after construction and settlement.", basis: "Staff repeated the same construction requirement." };
  assert.equal((await f.tools.resolve_ticket.handler(close)).resolved, false);
  const reviewed = { ...close, staff_messages_checked: [staff.text] };
  channel = [{ ...staff, editedAt: new Date(postedAt + 120_000).toISOString(), text: "Construction finished and it is still broken." }];
  assert.equal((await f.tools.resolve_ticket.handler(reviewed)).resolved, false);
  channel = [staff];
  history = [{ ...staff, kind: "player_message" }];
  assert.equal((await f.tools.resolve_ticket.handler(reviewed)).resolved, false);
  history = [staff];
  f.ctx.now = () => postedAt + 2 * 3600000;
  assert.equal((await f.tools.resolve_ticket.handler(reviewed)).resolved, false, "full quiet period after the clarification");
  f.ctx.now = () => postedAt + 3 * 3600000;
  assert.equal((await f.tools.resolve_ticket.handler(reviewed)).resolved, true);
});

test("a delivered answer gets a closure review even when the wake finishes waiting for confirmation", async () => {
  const f = hostFixture({ script: () => [
    ["update_state", { established: [{ fact: "production starts after construction and settlement", source: "construction rules" }] }],
    ["post_reply", { text: "Production starts after construction and settlement.", kind: "answer", basis: "Construction rules" }],
    ["finish", { next_step: "Wait for the player to confirm.", waits_on: "the player" }],
  ] });
  try {
    await f.host.deliver(7, [{ role: "player", at: "2026-12-07T10:00:00Z", text: "When does production start?" }]);
    const state = f.store.load(7);
    const answered = Date.parse(state.posts.at(-1).at);
    assert.equal(S.closureReviewEvent(state, answered + 2 * 3600000 - 1), null);
    const event = S.closureReviewEvent(state, answered + 2 * 3600000);
    assert.match(event.text, /resolve_ticket/);
  } finally { f.toolServer.close(); }
});

test("finish cannot report a refused resolution as complete", async () => {
  const f = fakeCtx();
  assert.equal((await f.tools.finish.handler({ next_step: "None; ticket 7 is resolved.", waits_on: "nothing" })).state, "open");
  assert.equal(f.ctx.finished, null);
  assert.ok(f.store.load(7).reminder);
});

test("the host retries a failed closure read and keeps the separate investigation reminder", async () => {
  const answered = Date.parse("2026-12-07T10:00:00Z");
  let now = answered + S.CLOSE_QUIET_MS;
  let available = false;
  let resolutions = 0;
  const f = hostFixture({
    now: () => now,
    script: () => [
      ["resolve_ticket", { message: "Production starts after settlement.", basis: "Verified construction rules." }],
      ["finish", { next_step: "no further work", waits_on: "nothing" }],
    ],
    adapters: {
      readTicket: async () => ({ status: "open" }),
      historyRead: async () => { if (!available) throw new Error("offline"); return { events: [] }; },
      resolve: async () => { resolutions++; return { delivered: true }; },
    },
  });
  try {
    const state = S.recordPost(f.store.load(7), { text: "Production starts after settlement.", kind: "answer", delivered: true }, answered);
    state.reminder = { after: "next turn", setAt: new Date(answered).toISOString(), reason: "Check next turn's data." };
    f.store.save(state);
    const first = S.closureReviewEvent(state, now);
    await f.host.deliver(7, [first]);
    assert.equal(resolutions, 0);
    assert.equal(f.store.load(7).closed, false);
    assert.deepEqual(f.store.load(7).reminder, state.reminder);
    assert.equal(S.closureReviewEvent(f.store.load(7), now), null);
    assert.equal((await f.host.deliver(7, [first])).skipped, "stale closure review");
    now += 5 * 60000;
    available = true;
    await f.host.deliver(7, [S.closureReviewEvent(f.store.load(7), now)]);
    assert.equal(resolutions, 1);
    assert.equal(f.store.load(7).closed, true);
    assert.equal(S.closureReviewEvent(f.store.load(7), now), null);
  } finally { f.toolServer.close(); }
});

test("closure review waits for a verified delivery and never replaces open work or a new player message", () => {
  const answered = Date.parse("2026-12-07T10:00:00Z");
  const now = answered + 3 * 3600000;
  const state = S.recordPost(S.emptyState(7), { text: "Production starts after settlement.", kind: "answer", delivered: true }, answered);
  assert.ok(S.closureReviewEvent(state, now));
  assert.equal(S.closureReviewEvent({ ...state, approvals: [{ status: "pending" }] }, now), null);
  assert.equal(S.closureReviewEvent({ ...state, promises: [{ status: "open" }] }, now), null);
  assert.equal(S.closureReviewEvent({ ...state, paused: { by: "staff" } }, now), null);
  const player = S.recordHuman(state, { role: "player", at: new Date(answered + 10_000).toISOString(), text: "It still fails." });
  assert.equal(S.closureReviewEvent(player, now), null);
  for (const post of [{ ...state.posts[0], kind: "update" }, { ...state.posts[0], delivered: false }]) {
    assert.equal(S.closureReviewEvent({ ...state, posts: [post] }, now), null);
  }
});

test("reopened tickets need an answer after reopening before quiet closure", async () => {
  const f = fakeCtx();
  const answered = Date.parse("2026-12-07T10:00:00Z");
  const reopened = answered + 60_000;
  f.ctx.now = () => answered + 3 * 3600000;
  f.ctx.adapters.readTicket = async () => ({ status: "open" });
  f.ctx.adapters.historyRead = async () => ({ events: [] });
  const state = S.recordPost(f.store.load(7), { text: "Earlier answer.", kind: "answer", delivered: true }, answered);
  state.lastHumanAt = null;
  const previous = S.recordPost(state, { text: "Earlier resolution.", kind: "resolution", delivered: false }, answered + 30_000);
  assert.equal(S.closureReviewEvent(previous, f.ctx.now()), null);
  state.reopenedAt = new Date(reopened).toISOString();
  assert.equal(S.closureReviewEvent(state, f.ctx.now()), null);
  f.store.save(state);
  const close = { message: "Earlier answer.", basis: "Verified production rules." };
  assert.equal((await f.tools.resolve_ticket.handler(close)).resolved, false);
  f.ctx.adapters.readTicket = async () => ({ status: "open", conversation: { reopenedAt: state.reopenedAt } });
  f.store.save({ ...state, reopenedAt: null });
  assert.equal((await f.tools.resolve_ticket.handler(close)).resolved, false);
  f.store.save(S.recordPost(state, { text: "New answer after reopening.", kind: "answer", delivered: true }, reopened + 60_000));
  assert.equal((await f.tools.resolve_ticket.handler(close)).resolved, true);
});
