"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { prepareRetiredCompanyRepair, executeRetiredCompanyRepair } = require("../lib/slim/retired-company-repair");

const formerAccount = "a".repeat(24);
const retiredCharacter = "b".repeat(24);

function fixture() {
  const calls = [];
  const companies = Array.from({ length: 6 }, (_, index) => ({
    _id: String(index + 1).repeat(24), name: "Example company " + (index + 1), userId: formerAccount,
    ceoId: "c".repeat(24), ceoType: "npp", shareholders: [],
    caretakerCeo: { underlyingUserId: formerAccount, appointmentSource: "vacancy", appointedTurn: 12 },
    liquidCapital: 100,
  }));
  const ids = companies.map(row => row._id);
  const scope = { worldEpochId: "example-world", active: false, retired: true, turnLocked: false, precise: true, applyRefusal: null };
  const query = async ({ collection, projection }) => {
    const rows = {
      gameState: [{ worldEpochId: scope.worldEpochId }],
      characters: scope.active ? [{ _id: retiredCharacter }] : [],
      retiredCharacters: scope.retired ? [{ userId: formerAccount, retiredAt: "2000-01-01" }] : [],
      corporations: companies,
    }[collection];
    return { ok: true, docs: structuredClone(rows.map(row => Object.fromEntries(
      Object.entries(row).filter(([field]) => projection[field]),
    ))) };
  };
  const mcp = {
    async call(server, tool, args, write) {
      assert.equal(server, "heal-ops");
      assert.equal(args.env, "prod");
      calls.push({ tool, args, write });
      if (tool === "heal_query") return query(args);
      if (tool === "heal_adhoc_plan") return scope.turnLocked
        ? { ok: true, guards: { ok: false, refusal: "[turn-lock-free] turn in flight (phase clearing)" } }
        : { ok: true, guards: { ok: true }, token: { id: "token" },
          plan: { affected: ids.length, touched: [{ collection: "corporations", ids: scope.precise ? [...ids].reverse() : [...ids.slice(1), "d".repeat(24)] }] } };
      assert.equal(tool, "heal_adhoc_apply");
      assert.equal(write, true);
      assert.equal(args.confirmAdminApply, true);
      assert.equal(args.token, "token");
      if (scope.applyRefusal) return { ok: false, refusal: scope.applyRefusal };
      for (const row of companies) {
        for (const field of args.action.unset) delete row[field];
      }
      return { ok: true, runId: "run-id" };
    },
  };
  const prepare = () => prepareRetiredCompanyRepair(query, retiredCharacter, ids);
  const execute = (plan, overrides) => executeRetiredCompanyRepair(mcp, {
    ticket: 123, approvalId: "decision-fixture", plan, starting: async () => {},
    ...overrides,
  });
  return { calls, companies, scope, prepare, execute };
}

test("the approved six-company repair removes only old links and verifies the live records", async () => {
  const { calls, companies, prepare, execute } = fixture();
  const original = structuredClone(companies);
  const plan = await prepare();
  let started = 0;
  assert.deepEqual(await execute(plan, { starting: async () => { started++; } }), { status: "verified", runId: "run-id" });
  assert.equal(started, 1);
  assert.deepEqual(companies, original.map(({ userId, caretakerCeo, ...unchanged }) => unchanged));
  const dryRun = calls.find(call => call.tool === "heal_adhoc_plan");
  assert.equal(dryRun.write, false);
  assert.equal(dryRun.args.expectedMax, 6);
  assert.equal(dryRun.args.filter.ceoType, "npp");
  assert.equal(dryRun.args.filter["caretakerCeo.appointmentSource"], "vacancy");
  assert.equal(dryRun.args.filter.$expr.$and[2].$or.length, 6);
  assert.deepEqual(await execute(plan, { wasStarted: true }), { status: "verified" });
  assert.equal(calls.filter(call => call.tool === "heal_adhoc_apply").length, 1);
});

test("no write when the reviewed state changes, the turn is busy, or a previous apply is unresolved", async () => {
  const { calls, companies, scope, prepare, execute } = fixture();
  const plan = await prepare();
  scope.turnLocked = true;
  assert.deepEqual(await execute(plan), { status: "waiting" });
  scope.turnLocked = false;
  scope.precise = false;
  assert.equal((await execute(plan)).status, "blocked");
  scope.precise = true;
  assert.equal((await execute(plan, { wasStarted: true })).status, "blocked");
  companies[2].ceoId = "d".repeat(24);
  assert.equal((await execute(plan)).status, "blocked");
  companies[2].caretakerCeo.appointmentSource = "owner";
  await assert.rejects(prepare(), { message: "Every company must have the verified account link, a vacancy caretaker and no shareholders." });
  assert.equal(calls.some(call => call.tool === "heal_adhoc_apply"), false);
});

test("a verified pre-write turn refusal permits automatic replanning", async () => {
  const { companies, scope, prepare, execute } = fixture();
  const plan = await prepare();
  scope.applyRefusal = "[turn-lock-free] turn in flight (phase clearing)";
  assert.deepEqual(await execute(plan), { status: "waiting" });
  assert.ok(companies.every(row => row.userId === formerAccount));
  scope.applyRefusal = null;
  assert.deepEqual(await execute(plan), { status: "verified", runId: "run-id" });
});
