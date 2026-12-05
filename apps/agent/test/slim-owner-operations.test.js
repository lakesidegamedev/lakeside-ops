"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createOwnerOperations } = require("../lib/slim/owner-operations");

function fixture(t) {
  const calls = [];
  const config = { _id: "default", governmentContractsEnabled: false, contractIssuanceEnabled: true };
  const world = { _id: "current", currentTurn: 10, defenceProcurementPaused: false };
  const msg = { authorId: "owner", messageId: "owner-action", at: "2030-01-01T10:00:00Z", content: "<@123> do it" };
  const history = ["!!!!", "right now", "enable contracts"].map(content => ({
    content, author: { id: "player" }, timestamp: "2030-01-01T09:59:51Z",
  }));
  const plan = { ok: true, token: { id: "token" }, plan: { affected: 1, touched: [{ collection: "gameConfig", ids: ["default"] }] } };
  const ops = createOwnerOperations({
    file: ":memory:", authorized: m => m.authorId === "owner", canInspect: m => ["owner", "developer"].includes(m.authorId), mayAct: () => true, discord: async () => history,
    mcp: { call: async (_server, tool, args, write) => {
      calls.push(tool);
      if (tool === "heal_query") return { ok: true, docs: [args.collection === "gameState"
        ? world : config] };
      assert.equal(write, true);
      const record = args.collection === "gameState" ? world : config;
      const keys = Object.keys(args.action.set);
      assert.equal(keys.length, 1);
      const field = keys[0];
      assert.deepEqual(args.filter, { _id: record._id, [field]: record[field] ?? { $exists: false } });
      assert.equal(args.action.kind, "set");
      assert.equal(typeof args.action.set[field], "boolean");
      if (tool === "heal_adhoc_plan") return plan;
      assert.equal(args.confirmProd, true);
      assert.equal(args.token, "token");
      record[field] = args.action.set[field];
      return { ok: true };
    } },
  });
  t.after(() => ops.close());
  return { ops, msg, history, config, world, calls, plan };
}

test("owner assent resolves the immediately preceding instruction and verifies one conditional change", async t => {
  const { ops, msg, config, calls } = fixture(t);
  const receipt = await ops.request(msg);
  assert.match(receipt, /enabled in production.*turn 10/);
  config.governmentContractsEnabled = false;
  assert.equal(await ops.request(msg), receipt);
  assert.equal(calls.filter(n => n === "heal_adhoc_apply").length, 1);
  assert.equal(config.governmentContractsEnabled, false);
});

test("discussion, non-owners, stale context, and an intervening instruction cannot authorize a change", async t => {
  const { ops, msg, history, calls } = fixture(t);
  assert.equal(await ops.request({ ...msg, authorId: "player" }), null);
  assert.equal(await ops.request({ ...msg, content: "Can contracts be enabled?" }), null);
  assert.equal(await ops.request({ ...msg, at: "2030-01-02T10:00:00Z" }), null);
  history.unshift({ content: "enable something else" });
  assert.equal(await ops.request(msg), null);
  assert.deepEqual(calls, []);
});

test("an ambiguous switch or broadened plan never applies a change", async t => {
  const { ops, msg, config, calls, plan } = fixture(t);
  config.contractIssuanceEnabled = false;
  assert.match(await ops.request(msg), /Do you want/);
  plan.plan.touched[0].ids.push("another");
  await assert.rejects(ops.request({ ...msg, content: "enable government contracts" }), /plan did not match/);
  assert.equal(calls.includes("heal_adhoc_apply"), false);
});

test("an authorized disable contracts request changes only the global flag and confirms it", async t => {
  const { ops, msg, config, calls } = fixture(t);
  config.governmentContractsEnabled = true;
  const receipt = await ops.request({ ...msg, content: "<@123> disable government contracts" });
  assert.match(receipt || "", /disabled in production/i);
  assert.equal(config.governmentContractsEnabled, false);
  assert.equal(config.contractIssuanceEnabled, true);
  assert.equal(calls.filter(n => n === "heal_adhoc_apply").length, 1);
});

test("an ambiguous read-only developer request reports the switches and exact confirmation path", async t => {
  const { ops, msg, calls } = fixture(t);
  const answer = await ops.request({ ...msg, authorId: "developer", content: "<@123> ddisable contracts" });
  assert.match(answer, /government contracts.*extraction issuance.*defence procurement/is);
  assert.match(answer, /trusted operator can confirm here/i);
  assert.match(await ops.request({ ...msg, authorId: "developer", content: "disable government contracts" }), /operator approval/);
  assert.equal(calls.some(name => name !== "heal_query"), false);
});

test("explicit defence pause and extraction resume target their own singleton", async t => {
  const { ops, msg, config, world, calls, plan } = fixture(t);
  plan.plan.touched = [{ collection: "gameState", ids: ["current"] }];
  await ops.request({ ...msg, content: "disable defence procurement" });
  assert.equal(world.defenceProcurementPaused, true);
  assert.equal(config.governmentContractsEnabled, false);
  plan.plan.touched = [{ collection: "gameConfig", ids: ["default"] }];
  delete config.contractIssuanceEnabled;
  await ops.request({ ...msg, messageId: "other", content: "enable extraction issuance" });
  assert.equal(config.contractIssuanceEnabled, true);
  assert.equal(world.defenceProcurementPaused, true);
  assert.equal(calls.filter(n => n === "heal_adhoc_apply").length, 2);
});

test("full operators inherit trusted operations, while owner identity stays separate", () => {
  const { slimConfig } = require("../lib/slim/config");
  const cfg = slimConfig({ KEIR_OWNER_ID: "owner", KEIR_SLIM_FULL_OPERATOR_IDS: "a,b", KEIR_SLIM_TRUSTED_OPERATIONS_IDS: "b,limited" });
  assert.deepEqual(cfg.ownerIds, ["owner"]);
  assert.deepEqual(cfg.fullOperatorIds, ["owner", "a", "b"]);
  assert.deepEqual(cfg.operationsIds, ["owner", "a", "b", "limited"]);
});
