"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createOwnerOperations } = require("../lib/slim/owner-operations");

function fixture(t) {
  const calls = [];
  const config = { _id: "default", governmentContractsEnabled: false, contractIssuanceEnabled: true };
  const msg = { authorId: "owner", messageId: "owner-action", at: "2030-01-01T10:00:00Z", content: "<@123> do it" };
  const history = ["!!!!", "right now", "enable contracts"].map(content => ({
    content, author: { id: "player" }, timestamp: "2030-01-01T09:59:51Z",
  }));
  const plan = { ok: true, token: { id: "token" }, plan: { affected: 1, touched: [{ collection: "gameConfig", ids: ["default"] }] } };
  const ops = createOwnerOperations({
    file: ":memory:", authorized: m => m.authorId === "owner", mayAct: () => true, discord: async () => history,
    mcp: { call: async (_server, tool, args, write) => {
      calls.push(tool);
      if (tool === "heal_query") return { ok: true, docs: [args.collection === "gameState"
        ? { _id: "current", currentTurn: 10, defenceProcurementPaused: false } : config] };
      assert.equal(write, true);
      assert.deepEqual(args.filter, { _id: "default", governmentContractsEnabled: false });
      assert.deepEqual(args.action, { kind: "set", set: { governmentContractsEnabled: true } });
      if (tool === "heal_adhoc_plan") return plan;
      assert.equal(args.confirmProd, true);
      assert.equal(args.token, "token");
      config.governmentContractsEnabled = true;
      return { ok: true };
    } },
  });
  t.after(() => ops.close());
  return { ops, msg, history, config, calls, plan };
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
