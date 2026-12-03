"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createConfigHeals, parseConfigHeal } = require("../lib/slim/config-heals");
const { createStaffReply } = require("../lib/slim/staff-mentions");

const rise = "producerDemandScaleRampMaxRise";
const lead = "producerDemandScaleRampMaxLead";
const glide = "producerDemandScaleRampGlideShare";
const cap = "producerDemandScaleRampMax";
const stage = "producerDemandScaleRampStage";
const values = { [rise]: 0.1, [lead]: 0.35, [glide]: 1 };
const authorId = "845424603606417429";
const now = Date.parse("2026-12-03T15:00:00Z");
const message = {
  access: "engineering", developmentChannel: true, authorId, at: new Date(now).toISOString(),
  messageId: "1577894606127763559", channelId: "1479993850205569034",
  content: `<@1479984768194969663>\n\nOn production gameConfig (_id: "default"), please $set:\n\njson\n${JSON.stringify(values)}\n\n` +
    `Keep ${stage}: 2, ${cap}: 0.01, and producerDemandScaleRampPaused: false. Do not restart the worker. ` +
    "After the next turn settles, please report producerMarketOutcomes.demandScaleRamp for US (and how many countries had brakeHeat === 0 vs > 0).",
};

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keir-config-heal-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const config = { [stage]: 2, [cap]: 0.01 };
  const world = { worldEpochId: "world", currentTurn: 387, isProcessing: false };
  const writes = [];
  const posts = [];
  const controls = { approved: true, live: true, apply: true };
  const options = {
    file: path.join(dir, "heals.json"), operationsIds: [authorId], mayAct: () => controls.live,
    post: async (_message, text) => posts.push(text), now: () => now,
    mcp: { call: async (_server, action, args, write) => {
      if (action === "recent_turns") return [{ turn: world.currentTurn, success: true }];
      if (action === "heal_query") {
        if (args.collection === "gameState") return { ok: true, docs: [{ ...world }] };
        if (args.collection === "gameConfig") return { ok: true, docs: [{ ...config }] };
        assert.deepEqual(args.filter, { _id: "world:388" });
        return { ok: true, docs: [{ demandScaleRamp: { US: { brakeHeat: 0 }, GB: { brakeHeat: 0.3 } } }] };
      }
      assert.equal(write, true);
      writes.push({ action, args });
      if (action === "heal_adhoc_plan") return { ok: true, token: { id: "plan" },
        plan: { affected: 1, touched: [{ collection: "gameConfig", ids: [controls.approved ? "default" : "wrong"] }] } };
      assert.equal(action, "heal_adhoc_apply");
      if (controls.apply) Object.assign(config, args.action.set);
      throw new Error("connection dropped after submission");
    } },
  };
  return { options, config, world, writes, posts, controls };
}

test("Ben's exact request parses and arbitrary values, keys, quotes and duplicate keys fail closed", () => {
  assert.deepEqual(parseConfigHeal(message.content), { settings: values, cap: 0.01, follow: true });
  assert.equal(parseConfigHeal(`> ${message.content}`), null);
  for (const json of [`{"${rise}":0.251}`, `{"${lead}":"0.35"}`, `{"${stage}":2}`,
    `{"${glide}":1,"${glide}":0}`, `{"${glide}":1,"__proto__":1}`]) {
    assert.deepEqual(parseConfigHeal(`set production gameConfig: ${json}`), {});
  }
});

test("a trusted operator gets a bounded heal and a verified turn receipt after a restart", async t => {
  const { options, config, world, writes, posts } = fixture(t);
  const initial = createConfigHeals(options);
  const reply = createStaffReply({ ticketForChannel: () => 0, configHeal: initial.request,
    answerGameplay: () => assert.fail("The operator request must not reach the model") });
  assert.match(await reply(message), /verified.*after applying.*turn 388/);
  assert.deepEqual(config, { [stage]: 2, [cap]: 0.01, ...values });
  assert.equal(writes.length, 2);
  const spec = writes[0].args;
  assert.equal(spec.env, "prod");
  assert.equal(spec.collection, "gameConfig");
  assert.equal(spec.expectedMax, 1);
  assert.equal(spec.filter._id, "default");
  assert.deepEqual(spec.filter[rise], { $exists: false });
  assert.deepEqual(spec.action, { kind: "set", set: values });
  assert.deepEqual(writes[1].args, { ...spec, token: "plan", confirmAdminApply: true, confirmProd: true });
  const restarted = createConfigHeals(options);
  assert.match(await restarted.request(message), /turn 388/);
  assert.equal(writes.length, 2);
  world.currentTurn = 388;
  await restarted.tick();
  assert.match(posts[0], /Turn 388 settled.*1 of 2 countries had zero brake heat and 1 had positive brake heat/);
  await restarted.tick();
  assert.equal(posts.length, 1);
});

test("wrong baseline, channel, actor, lock, expired request and changed dry run cannot write", async t => {
  const { options, config, world, writes, controls } = fixture(t);
  const { request } = createConfigHeals(options);
  assert.match(await request({ ...message, developmentChannel: false }), /authorized operator/);
  assert.match(await request({ ...message, authorId: "1082686076491137115" }), /authorized operator/);
  assert.match(await request({ ...message, at: "2026-12-03T14:00:00Z" }), /expired/);
  config[cap] = 0.02;
  assert.match(await request(message), /differs from the requested baseline/);
  config[cap] = 0.01;
  world.isProcessing = true;
  assert.match(await request(message), /worker is active/);
  world.isProcessing = false;
  assert.equal(writes.length, 0);
  controls.approved = false;
  assert.match(await request(message), /dry run did not approve exactly one/);
  assert.deepEqual(writes.map(item => item.action), ["heal_adhoc_plan"]);
});

test("an ambiguous write with no readback confirmation is never resubmitted by the same message", async t => {
  const { options, controls, writes } = fixture(t);
  controls.apply = false;
  assert.match(await createConfigHeals(options).request(message), /could not verify/);
  assert.match(await createConfigHeals(options).request(message), /could not verify/);
  assert.equal(writes.length, 2);
});
