"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createRollouts, rolloutRequest } = require("../lib/slim/rollout-actions");
const { createStaffReply } = require("../lib/slim/staff-mentions");

const flag = "producerDemandScaleRampStage";
const message = { access: "engineering", developmentChannel: true, authorId: "ben", messageId: "1",
  channelId: "dev", content: `What I am saying is Enable ${flag}: 1 for 3 turns\n\nAfter that\nSwitch to ${flag}: 2` };

test("Ben’s action request records Stage 1 and follows three turns across a restart", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keir-rollout-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(rolloutRequest({ ...message, content: `Don’t enable ${flag}: 1` }), null);
  const posts = [];
  let turn = 364;
  const options = {
    file: path.join(dir, "rollouts.json"), ownerIds: ["owner"], mayAct: () => true,
    post: async (_message, text) => posts.push(text),
    promotionStatus: async () => ({ live: true }),
    mcp: { call: async (_server, action, { collection }) => {
      assert.equal(action, "heal_query");
      const docs = collection === "gameState" ? [{ worldEpochId: "world", currentTurn: turn }]
        : collection === "gameConfig" ? [{ [flag]: 1 }]
          : [364, 365, 366].filter(n => n <= turn).map(n => ({
              turn: n, demandScaleRamp: { US: { tripwireReason: "tail_price_spike" } },
            }));
      return { ok: true, docs };
    } },
  };
  const initial = createRollouts(options);
  const reply = createStaffReply({ ticketForChannel: () => 0, rolloutAction: initial.request,
    reviewPullRequest: () => assert.fail("This is an action, not a status request.") });
  assert.match(await reply(message), /1 of 3 turns/);
  const restarted = createRollouts(options);
  await restarted.tick();
  assert.deepEqual(posts, []);
  turn = 366;
  await restarted.tick();
  assert.match(posts[0], /turns 364, 365, 366.*I’m keeping Stage 2 off.*Some goods were unusually expensive/);
  await restarted.tick();
  assert.equal(posts.length, 1);
});

test("an externally activated stage records the first active turn for follow-up", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keir-rollout-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let turn = 364;
  const posts = [];
  const rollouts = createRollouts({
    file: path.join(dir, "rollouts.json"), ownerIds: ["owner"], mayAct: () => true,
    post: async (_message, text) => posts.push(text), promotionStatus: async () => ({ live: true }),
    mcp: { call: async (_server, action, { collection }) => {
      assert.equal(action, "heal_query");
      const docs = collection === "gameState" ? [{ worldEpochId: "world", currentTurn: turn }]
        : collection === "gameConfig" ? [{ [flag]: 2 }]
          : turn === 364 ? [] : [{ turn, demandScaleRamp: { US: { tripwireReason: "physical_supply_wall" } } }];
      return { ok: true, docs };
    } },
  });
  assert.match(await rollouts.request(message), /already active.*turn 365/);
  await rollouts.tick();
  assert.equal(posts.length, 0);
  turn = 365;
  await rollouts.tick();
  assert.match(posts[0], /Stage 2 stayed on through turn 365.*Workers or resources limited how much producers could supply/);
});

test("a delayed rollout rechecks the approving developer after restart", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keir-rollout-"));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  let allowed = true;
  const posts = [];
  const options = {
    file: path.join(dir, "rollouts.json"), ownerIds: [], mayAct: () => true,
    productionRole: async (channel, actor) => allowed && channel === message.channelId && actor === message.authorId,
    promotionStatus: async () => ({live: true}), post: async (_, text) => posts.push(text),
    mcp: { call: async (_, action, {collection}) => {
      assert.equal(action, "heal_query");
      const docs = collection === "gameState" ? [{worldEpochId: "world", currentTurn: 366}]
        : collection === "gameConfig" ? [{[flag]: 1}]
        : [364, 365, 366].map(turn => ({turn, demandScaleRamp: {US: {}}}));
      return {ok: true, docs};
    } },
  };
  await createRollouts(options).request(message);
  allowed = false;
  await createRollouts(options).tick();
  assert.match(posts[0], /Production authority changed/);
});
