"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createMentionRouter } = require("../lib/slim/public");
const { buildTools } = require("../lib/slim/tools");
const S = require("../lib/slim/state");

test("createMentionRouter routes player @Keir mentions only in public channels when publicMentions is enabled", () => {
  const guildId = "g1";
  const botId = "bot1";
  const roles = [{ id: "g1", name: "@everyone", permissions: "0" }, { id: "r-mem", name: "Member", permissions: "0" }];
  const channels = [
    { id: "c-gen", type: 0, name: "general", permission_overwrites: [] },
    { id: "c-priv", type: 0, name: "staff-only", permission_overwrites: [{ id: "g1", deny: String(1n << 10n), allow: "0" }] },
    { id: "c-ticket", type: 0, name: "ticket-1942", permission_overwrites: [] },
  ];
  const seen = [];
  const dispatch = createMentionRouter({
    guildId, botId, staffIds: [], ownerIds: ["owner1"], publicMentions: true,
    guild: { roles, channels },
    onMention: (m) => seen.push(m),
  });

  const makeMsg = (id, channelId, authorId = "player1") => ({
    guild_id: guildId, id, channel_id: channelId,
    author: { id: authorId, username: "alice" },
    member: { roles: ["r-mem"] },
    mentions: [{ id: botId }],
    content: `<@${botId}> how do tariffs work?`,
    timestamp: "2026-12-02T16:00:00.000Z",
  });

  dispatch("MESSAGE_CREATE", makeMsg("m1", "c-gen"));
  dispatch("MESSAGE_CREATE", makeMsg("m2", "c-priv"));
  dispatch("MESSAGE_CREATE", makeMsg("m3", "c-ticket"));

  assert.equal(seen.length, 1);
  assert.equal(seen[0].messageId, "m1");
  assert.equal(seen[0].staff, false);
  assert.equal(seen[0].access, "player");

  // When publicMentions is false, player mentions are dropped.
  const seenOff = [];
  const dispatchOff = createMentionRouter({
    guildId, botId, staffIds: [], ownerIds: ["owner1"], publicMentions: false,
    guild: { roles, channels },
    onMention: (m) => seenOff.push(m),
  });
  dispatchOff("MESSAGE_CREATE", makeMsg("m4", "c-gen"));
  assert.equal(seenOff.length, 0);
});

test("open_tickets_summary surfaces active sibling tickets and excludes current ticket", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keir-slim-outbreak-"));
  const store = S.createFileStore(dir);
  const now = Date.parse("2026-12-02T16:00:00.000Z");

  const s1 = S.applyUpdate(store.load(1940), {
    established: [{ fact: "Turn 362 clearing spike hit financial services", source: "market_history" }],
    prs: [{ url: "https://github.com/lakesidegamedev/AHDGame/pull/7940", state: "merged", what: "fix caretaker" }],
    next: { step: "Verify post-fix turn 364", waits_on: "turn" },
  }, now - 60_000);
  s1.category = "bug";
  store.save(s1);

  const sOld = store.load(1800);
  sOld.closed = true;
  sOld.updatedAt = "2026-11-01T00:00:00.000Z";
  store.save(sOld);

  const tools = buildTools({
    ticket: 1941, store, cfg: { ownerNames: [], ownerPrivateNames: [] },
    killSwitch: { state: () => ({ engaged: false }) },
    now: () => now, playerNames: () => [], effects: [], ruleHits: [], adapters: {},
  });
  const summary = tools.find((t) => t.name === "open_tickets_summary");
  const out = await summary.handler({});
  assert.equal(out.count, 1);
  assert.equal(out.tickets[0].ticket, 1940);
  assert.equal(out.tickets[0].prs[0].state, "merged");
  assert.match(out.tickets[0].established[0], /Turn 362/);
});

test("rerun_pr_checks reruns only this ticket's own PR", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keir-slim-rerun-"));
  const store = S.createFileStore(dir);
  const now = Date.parse("2026-12-02T16:00:00.000Z");
  const ownUrl = "https://github.com/lakesidegamedev/AHDGame/pull/7946";
  store.save(S.applyUpdate(store.load(1942), { prs: [{ url: ownUrl, state: "open", what: "fix cap" }] }, now));

  const calls = [];
  const tools = buildTools({
    ticket: 1942, store, cfg: { ownerNames: [], ownerPrivateNames: [] },
    killSwitch: { state: () => ({ engaged: false }) },
    now: () => now, playerNames: () => [], effects: [], ruleHits: [],
    adapters: {
      rerunPrChecks: async (a) => { calls.push(a); return { rerun: true, runId: 46921206976 }; },
    },
  });
  const rerun = tools.find((t) => t.name === "rerun_pr_checks");
  const ok = await rerun.handler({ pr: ownUrl });
  assert.equal(ok.rerun, true);
  assert.equal(calls.length, 1);
  await assert.rejects(() => rerun.handler({ pr: "https://github.com/lakesidegamedev/AHDGame/pull/9999" }), /Only this ticket's own pull requests/);
});
