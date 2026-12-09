"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { registerHealLookup } = require("./heal-lookup");

function wire() {
  let tool;
  const calls = [];
  registerHealLookup({
    tool(name, description, schema, handle) {
      tool = { name, schema, handle };
    }
  }, async (args, env) => {
    calls.push({ env, args });
    return { ok: true, matched: 1, docs: [{ status: "succeeded" }] };
  });
  return { ...tool, calls };
}

test("a receipt uses its exact ledger id and a fixed safe projection", async () => {
  const { name, handle, calls } = wire();
  const id = "run_2026-12-06222724_db6eafb3";
  const result = JSON.parse((await handle({ env: "prod", collection: "healRuns", id })).content[0].text);
  assert.equal(name, "heal_lookup");
  assert.deepEqual(result.docs, [{ status: "succeeded" }]);
  assert.equal(calls[0].env, "prod");
  assert.deepEqual(JSON.parse(calls[0].args[3]), { _id: id });
  const projection = JSON.parse(calls[0].args[5]);
  assert.equal(projection.status, 1);
  assert.equal(projection.planAffected, 1);
  assert.equal(projection.result, undefined);
  assert.equal(projection.token, undefined);
  assert.deepEqual(calls[0].args.slice(-2), ["--limit", "1"]);
});

test("corporation lookups include the current order with an exact record selector", async () => {
  const { handle, calls } = wire();
  const id = "a".repeat(24);
  await handle({ env: "prod", collection: "corporations", id });
  assert.deepEqual(JSON.parse(calls[0].args[3]), {
    $expr: { $eq: ["$_id", { $toObjectId: id }] }
  });
  assert.deepEqual(JSON.parse(calls[0].args[5]), { _id: 1, name: 1, pendingDivestiture: 1, antitrustCase: 1, antitrustDivestiture: 1, updatedAt: 1 });
});

test("unsupported collections and malformed IDs never reach the ledger CLI", async () => {
  const { handle, calls, schema } = wire();
  for (const [collection, id] of [
    ["users", "a".repeat(24)],
    ["healBackups", "a".repeat(24)],
    ["corporations", "{\"$ne\":null}"],
    ["healRuns", "run_unknown"],
    ["gameState", "some-other-world"]
  ]) {
    const result = JSON.parse((await handle({ env: "prod", collection, id })).content[0].text);
    assert.equal(result.ok, false);
  }
  assert.equal(schema.collection.safeParse("healBackups").success, false);
  assert.deepEqual(calls, []);
});
