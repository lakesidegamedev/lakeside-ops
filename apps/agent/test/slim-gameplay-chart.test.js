"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createPublicJudge } = require("../lib/slim/public-judge");
const { createStaffReply } = require("../lib/slim/staff-mentions");
const { createMentionPoster, createPublicResponder } = require("../lib/slim/public");

test("a staff gameplay reply attaches a chart from checked evidence and retries a missing receipt", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keir-gameplay-chart-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const message = { staff: true, access: "engineering", messageId: "123", content: "Show me a chart of game demand.", channelId: "456" };
  const observations = [{ turn: 1, demand: null }, { turn: 2, demand: 100 }, { turn: 3, demand: 105 }];
  const spec = { type: "line", title: "Game demand", source: "Recorded orders", x: "turn", y: "demand" };
  let handlers;
  let wakeCount = 0;
  let posts = 0;
  let now = 0;
  const judge = createPublicJudge({
    cfg: { stateDir: dir }, analysis: true, discord: async () => [],
    adapters: { mcpCall: async () => ({ rows: observations }) },
    toolServer: { open: async ({ tools }) => {
      handlers = Object.fromEntries(tools.map((tool) => [tool.name, tool.handler]));
      return { close() {} };
    } },
    sessions: { wake: async () => {
      wakeCount++;
      await assert.rejects(handlers.render_chart({ chart: spec }), /Read the public game data/);
      const { chartReadId } = await handlers.game_read({ server: "gamestate", tool: "demand_series" });
      assert.equal((await handlers.render_chart({ chart: spec, chartReadId })).staged, true);
      assert.equal((await handlers.answer({ text: "Demand rose from 100 to 105, with no record at turn 1.", basis: "Recorded orders" })).posted, true);
    } },
  });
  const reply = createStaffReply({ ticketForChannel: () => 0, answerGameplay: judge });
  const post = createMentionPoster({ assertLive: () => {}, discord: async (method, route, body) => {
    assert.equal(method, "POST");
    assert.equal(route, "/channels/456/messages");
    const payload = JSON.parse(body.get("payload_json"));
    const bytes = Buffer.from(await body.get("files[0]").arrayBuffer());
    assert.match(payload.content, /no record at turn 1/);
    assert.equal(payload.message_reference.message_id, "123");
    assert.equal(payload.nonce, "123");
    assert.match(payload.attachments[0].description, /Game demand/);
    assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    return { attachments: ++posts === 1 ? [] : [{ filename: "gameplay-chart.png" }] };
  } });
  const options = { stateFile: path.join(dir, "pending.json"), log: () => {}, now: () => now, mayAct: () => true, staffReply: reply, post };
  const responder = createPublicResponder(options);
  assert.equal((await responder.acceptStaff(message)).decision, "pending");
  now = 31000;
  const restarted = createPublicResponder(options);
  await restarted.retryStaff();
  assert.equal((await restarted.acceptStaff(message)).decision, "skipped");
  assert.equal(wakeCount, 1);
  assert.equal(posts, 2);
});


test("Keir stages a shared map or table only after a public data read", async () => {
  const message = { staff: true, access: "engineering", messageId: "123", content: "Show me a map.", channelId: "456" };
  const map = { title: "Game data by country", values: { USA: 1721, NG: 937 } };
  const table = { title: "Game data by country", columns: ["Country", "Value"], rows: [["US", "1,721"]] };
  let handlers;
  const judge = createPublicJudge({
    cfg: {}, analysis: true, discord: async () => [],
    adapters: { mcpCall: async () => ({ rows: [{ country: "US", value: 1721 }] }) },
    toolServer: { open: async ({ tools }) => {
      handlers = Object.fromEntries(tools.map((tool) => [tool.name, tool.handler]));
      return { close() {} };
    } },
    sessions: { wake: async () => {
      await assert.rejects(handlers.render_world_map(map), /Read the public game data/);
      await assert.rejects(handlers.render_table(table), /Read the public game data/);
      await handlers.game_read({ server: "gamestate", tool: "country_stats" });
      assert.equal((await handlers.render_table(table)).staged, true);
      assert.equal((await handlers.render_world_map(map)).rows, 2);
      assert.equal((await handlers.answer({ text: "The United States leads in the recorded data.", basis: "Country stats" })).posted, true);
    } },
  });
  const result = await judge(message);
  assert.equal(result.chart.filename, "gameplay-map.png");
  assert.match(result.chart.description, /World map: Game data by country/);
  assert.equal(Buffer.from(result.chart.png, "base64").subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
});
