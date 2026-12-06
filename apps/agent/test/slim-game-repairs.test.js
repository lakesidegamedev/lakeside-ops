"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createGameRepairs } = require("../lib/slim/game-repairs");

const recordId = "a".repeat(24);
const task = { id: "fixture-project", origin: { channel: "dev", developer: "developer", message: "original" } };
const content = "Clear the obsolete order for Fixture Industries.";
const input = { collection: "corporations", recordId, unset: ["pendingDivestiture"], reason: "The company no longer has the affected holdings." };

function fixture() {
  const record = { _id: recordId, name: "Fixture Industries", updatedAt: "2026-12-06T00:00:00.000Z", pendingDivestiture: { dueTurn: 20 } };
  const calls = [];
  const context = { task, content, source: "https://discord.com/channels/1/2/3", verify: async () => {} };
  const broker = createGameRepairs({ file: ":memory:", mcp: { async call(server, tool, args, write) {
    calls.push({ server, tool, args, write });
    if (tool === "heal_query") return { ok: true, matched: 1, docs: [args.collection === "gameState" ? { worldEpochId: "fixture-world" } : { ...record }] };
    if (tool === "heal_adhoc_plan") return { ok: true, guards: { ok: true }, plan: { affected: 1, touched: [{ collection: "corporations", ids: [recordId] }] }, token: { id: "private-token" } };
    assert.equal(tool, "heal_adhoc_apply");
    assert.equal(write, true);
    assert.equal(args.token, "private-token");
    assert.equal(args.expectedMax, 1);
    assert.equal(args.confirmAdminApply, true);
    assert.deepEqual(args.action, { kind: "unset", unset: ["pendingDivestiture"] });
    delete record.pendingDivestiture;
    return { ok: true, runId: "audit-receipt" };
  } } });
  return { broker, record, calls, context };
}

test("the original developer can approve and execute a bounded repair once", async () => {
  const { broker, record, context, calls } = fixture();
  const pending = await broker.prepare(context, input);
  assert.match(pending.question, /Fixture Industries.*pendingDivestiture.*dueTurn.*20/s);
  assert.doesNotMatch(pending.question, /private-token/);
  assert.equal((await broker.resume({ ...context, task: { ...task, answers: [{ question: "Other proposal", answer: "Approve" }] } })).question, pending.question);
  assert.equal(calls.some(c => c.write), false);
  const approved = { ...context, task: { ...task, answers: [{ question: pending.question, answer: "Approve" }] } };
  const result = await broker.resume(approved);
  assert.match(result.summary, /audit-receipt/);
  assert.equal(record.pendingDivestiture, undefined);
  assert.deepEqual(await broker.resume(approved), result);
  assert.equal(calls.filter(c => c.tool === "heal_adhoc_apply").length, 1);
});

test("stale plans, changed origins and denied live access do not execute", async () => {
  const { broker, record, context, calls } = fixture();
  const pending = await broker.prepare(context, input);
  const approved = { ...context, task: { ...task, answers: [{ question: pending.question, answer: "Approve" }] } };
  await assert.rejects(broker.resume({ ...approved, verify: async () => { throw Error("role revoked"); } }), /role revoked/);
  assert.match((await broker.resume({ ...approved, content: "An edited instruction" })).summary, /request changed/);
  record.pendingDivestiture = { dueTurn: 42 };
  const revised = await broker.resume(approved);
  assert.match(revised.question, /dueTurn.*42/);
  assert.notEqual(revised.question, pending.question);
  assert.equal(calls.some(c => c.write), false);
  await assert.rejects(broker.prepare(context, { ...input, collection: "users" }), /gameplay collection/);
  await assert.rejects(broker.prepare(context, { ...input, unset: ["liquidCapital"] }), /balance|financial/i);
});
