"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { buildTools } = require("../lib/slim/tools");
const S = require("../lib/slim/state");
const { createPublicResponder } = require("../lib/slim/public");

function makeToolCtx(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keir-slim-cap-"));
  const store = S.createFileStore(dir);
  const ticket = 9001;
  const ctx = {
    ticket,
    store,
    cfg: { ownerNames: ["Owner"], ownerPrivateNames: [] },
    killSwitch: { state: () => ({ engaged: false }) },
    now: () => Date.parse("2026-12-02T16:00:00.000Z"),
    playerNames: () => ["Tester"],
    effects: [],
    ruleHits: [],
    adapters: {
      mcpList: async () => [
        {
          name: "trace_corp",
          description: "Trace corporation operating results across turns",
          inputSchema: {
            type: "object",
            properties: {
              corp: { type: "string", description: "Corporation ticker or id" },
              turns: { type: "integer", minimum: 1, maximum: 20 },
            },
            required: ["corp"],
          },
        },
        { name: "patch_corp", description: "Write tool that must stay hidden", inputSchema: { type: "object", properties: {} } },
      ],
      mcpCall: async (server, tool, args) => {
        if (tool === "code_read") return { path: args.path, content: "const CAP_RD = 80; // specialization cap below 100" };
        return { ok: true };
      },
      siteRead: async ({ path: p }) => ({ path: p, text: "Freight by state table is collapsed below Regional breakdown" }),
      ...overrides.adapters,
    },
    ...overrides,
  };
  return { ctx, store, dir };
}

test("post_reply schema exposes optional visual_example boolean", () => {
  const { ctx } = makeToolCtx();
  const tools = buildTools(ctx);
  const postReply = tools.find((t) => t.name === "post_reply");
  assert.ok(postReply);
  assert.deepEqual(postReply.input_schema.properties.visual_example?.type, "boolean");
  assert.ok(!postReply.input_schema.required.includes("visual_example"));
});

test("game_tools returns summary list by default and full inputSchema when tool is specified", async () => {
  const { ctx } = makeToolCtx();
  const tools = buildTools(ctx);
  const gameTools = tools.find((t) => t.name === "game_tools");

  const list = await gameTools.handler({ server: "gamestate" });
  assert.equal(list.length, 1);
  assert.equal(list[0].name, "trace_corp");
  assert.deepEqual(list[0].args, ["corp", "turns"]);
  assert.equal(list[0].inputSchema, undefined);

  const detailed = await gameTools.handler({ server: "gamestate", tool: "trace_corp" });
  assert.equal(detailed.length, 1);
  assert.equal(detailed[0].name, "trace_corp");
  assert.equal(detailed[0].inputSchema.properties.turns.maximum, 20);
  assert.deepEqual(detailed[0].inputSchema.required, ["corp"]);
});

test("review_disputed_diagnosis accepts excerpts from code_read and site_read", async () => {
  const { ctx, store } = makeToolCtx();
  const state = store.load(ctx.ticket);
  state.dispute = { at: "2026-12-02T15:59:00.000Z", by: "Tester", reason: "Player challenged UI layout explanation" };
  store.save(state);

  const tools = buildTools(ctx);
  const codeRead = tools.find((t) => t.name === "code_read");
  const siteRead = tools.find((t) => t.name === "site_read");
  const review = tools.find((t) => t.name === "review_disputed_diagnosis");

  await codeRead.handler({ path: "src/lib/constants/techTree/nodes.ts" });
  await siteRead.handler({ path: "/freight" });

  const res = await review.handler({
    action: "const CAP_RD = 80; // specialization cap below 100",
    comparison: "Freight by state table is collapsed below Regional breakdown",
    finding: "Verified both the live code cap and the rendered freight page layout after the challenge.",
  });
  assert.equal(res.recorded, true);
  assert.equal(store.load(ctx.ticket).dispute.review.sources.length, 2);
});

test("non-review staff mentions run concurrently up to maxStaffConcurrency", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keir-slim-pub-"));
  const stateFile = path.join(dir, "public-state.json");
  let releaseSlow;
  const slowGate = new Promise((r) => { releaseSlow = r; });
  const finished = [];
  const typing = new Set();

  const responder = createPublicResponder({
    stateFile,
    log: () => {},
    judge: async () => ({ posted: false }),
    post: async (m, reply) => { finished.push({ id: m.messageId, reply }); },
    mayAct: () => true,
    maxStaffConcurrency: 3,
    beginTyping: ({ channelId, messageId }) => {
      assert.equal(channelId, "c1");
      typing.add(messageId);
      return () => typing.delete(messageId);
    },
    staffReply: async (m) => {
      if (m.messageId === "slow-1") {
        await slowGate;
        return "slow analysis done";
      }
      return "fast reply done";
    },
  });

  const p1 = responder.acceptStaff({ staff: true, access: "engineering", channelId: "c1", messageId: "slow-1", content: "deep analysis" });
  const p2 = responder.acceptStaff({ staff: true, access: "engineering", channelId: "c1", messageId: "fast-2", content: "quick check" });

  assert.deepEqual([...typing], ["slow-1", "fast-2"]);
  await p2;
  assert.deepEqual([...typing], ["slow-1"]);
  assert.deepEqual(finished.map((x) => x.id), ["fast-2"]);
  releaseSlow();
  await p1;
  assert.deepEqual([...typing], []);
  assert.deepEqual(finished.map((x) => x.id), ["fast-2", "slow-1"]);
});

test("a green ticket fix waits for the current staging promotion before merging", async () => {
  const { createLiveAdapters, REQUIRED_CHECKS } = require("../lib/slim/adapters");
  let promotions = [{ number: 12 }];
  let merges = 0;
  const adapters = createLiveAdapters({
    cfg: { gameRepoSlug: "studio/game" },
    gh: async (args) => {
      if (args[1] === "repos/studio/game/pulls/11") return JSON.stringify({ base: { ref: "development" }, head: { sha: "abc" } });
      if (args[1] === "repos/studio/game/commits/abc/check-runs?per_page=100") {
        return JSON.stringify({ check_runs: REQUIRED_CHECKS.map((name) => ({ name, status: "completed", conclusion: "success" })) });
      }
      if (args[1] === "repos/studio/game/pulls?state=open&base=staging&head=studio:development") return JSON.stringify(promotions);
      assert.deepEqual(args, ["api", "-X", "PUT", "repos/studio/game/pulls/11/merge", "-f", "merge_method=squash", "-f", "sha=abc"]);
      merges++;
      return "{}";
    },
  });
  const input = { pr: "https://github.com/studio/game/pull/11" };
  assert.equal((await adapters.mergeToDevelopment(input)).promotion, 12);
  assert.equal(merges, 0);
  promotions = [];
  assert.equal((await adapters.mergeToDevelopment(input)).merged, true);
  assert.equal(merges, 1);
});

test("a ticket recategorized as moderation cannot receive a live reply or closure", async () => {
  const { createLiveAdapters } = require("../lib/slim/adapters");
  const calls = [];
  const mcp = { call: async (_server, name) => {
    calls.push(name);
    return { number: 123, category: "moderation" };
  } };
  const live = createLiveAdapters({ mcp });
  await assert.rejects(live.post({ ticket: 123, text: "reply" }), /handled by staff/);
  await assert.rejects(live.resolve({ ticket: 123, message: "resolved" }), /handled by staff/);
  assert.deepEqual(calls, ["support_get", "support_get"]);
});

test("a moderation thread mention and an already queued mention both stay silent", async () => {
  const { createMentionRouter } = require("../lib/slim/public");
  const channel = { id: "ticket", name: "ticket-moderation-example-123" };
  const thread = { id: "thread", parent_id: "ticket", name: "follow-up" };
  const dispatch = createMentionRouter({ guildId: "g", botId: "bot", ownerIds: ["owner"],
    guild: { channels: [channel, thread] }, onMention: () => assert.fail("routed moderation mention") });
  for (const id of [channel.id, thread.id]) dispatch("MESSAGE_CREATE", { guild_id: "g", channel_id: id,
    author: { id: "owner" }, mentions: [{ id: "bot" }] });
  const stateFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "keir-mod-")), "public.json");
  const message = { staff: true, messageId: "msg", channelId: "thread" };
  fs.writeFileSync(stateFile, JSON.stringify({ handled: [], replies: [], staffPending: { msg: { message, reply: "queued" } } }));
  const responder = createPublicResponder({ stateFile, mayAct: () => true, skipStaffChannel: async () => true,
    beginTyping: () => assert.fail("typed"), post: () => assert.fail("posted"), log: () => {} });
  await responder.retryStaff();
  assert.deepEqual(JSON.parse(fs.readFileSync(stateFile)).staffPending, {});
});
