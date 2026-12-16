"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createStaffHealOps } = require("./staff-heal-ops");

const TIME = Date.parse("2026-12-07T01:00:00Z");
const messageId = ((BigInt(TIME - 1_000) - 1420070400000n) << 22n).toString();
const channel = "222222222222222222";
const botId = "333333333333333333";
const developer = "444444444444444444";
const token = "fixture-native-confirm-token";
const rowId = "123456789012345678901234";

function setup(t, { fail = false, sandbox = false, moneyDelta = 0, affected = 1, touched, postPlanCard, onCall, soloApprovers } = {}) {
  const calls = [];
  let now = TIME;
  let message = { content: "Investigate the game record" };
  let validDeveloper = true;
  let currentDeveloper = developer;
  const ops = createStaffHealOps({
    file: ":memory:", channel, botId, postPlanCard, soloApprovers, now: () => now,
    async verifyDeveloper() {
      if (!validDeveloper) throw new Error("Developer role required");
      return { origin: { channel, developer: currentDeveloper }, message };
    },
    upstream: {
      async listTools() {
        return { tools: ["heal_lookup", "heal_query", "heal_adhoc_plan", "heal_adhoc_apply", "heal_indexes", "heal_future_writer"]
          .map(name => ({ name, inputSchema: { type: "object", properties: {} } })) };
      },
      async callTool(call) {
        calls.push(call);
        if (onCall) return onCall(call, now);
        if (call.name === "heal_adhoc_plan") return { content: [{ text: JSON.stringify({
          plan: { summary: "Clear stale order", affected, moneyDelta, ...(touched && { touched }) },
          token: { id: token, expiresAt: new Date(now + 60_000).toISOString() }
        }) }] };
        if (fail) throw new Error("Lost response");
        return { content: [{ text: '{"ok":true,"runId":"fixture"}' }] };
      }
    }
  });
  t.after(() => ops.close());
  const call = (name, args = {}) => ops.callTool({ name, arguments: { message_id: messageId, ...args } });
  return { ...ops, calls, call, authorize(text, replyOptions = {}, actor = developer) {
    currentDeveloper = actor;
    message = { content: "Approve", referenced_message: { content: text, channel_id: channel, author: { id: botId }, ...replyOptions } };
  }, advance(ms = 65_000) { now = TIME + ms; }, removeRole() { validDeveloper = false; }, async prepare(extra = {}) {
    const data = await call("heal_adhoc_plan", { env: sandbox ? "sandbox" : "prod", collection: "corporations",
      filter: { _id: rowId }, expectedMax: 1, action: { kind: "unset", unset: ["pendingDivestiture"] }, ...extra });
    return JSON.parse(data.content[0].text);
  } };
}

test("runs the same Heal Ops plan and applies the exact stored change only once", async t => {
  const ops = setup(t);
  const preview = await ops.prepare();
  assert.match(preview.approval_message, /Clear stale order/);
  assert(!JSON.stringify(preview).includes(token));
  ops.authorize(preview.approval_message);
  const approved = { approval_id: preview.approval_id, filter: {}, confirmProd: false };
  assert.match((await ops.call("heal_adhoc_apply", approved)).content[0].text, /fixture/);
  await ops.call("heal_adhoc_apply", approved);
  assert.equal(ops.calls.length, 2);
  assert.deepEqual(ops.calls[1].arguments, {
    env: "prod", collection: "corporations", filter: { _id: rowId }, expectedMax: 1,
    action: { kind: "unset", unset: ["pendingDivestiture"] }, token,
    operator: `Andy for Developer ${developer}`, confirmAdminApply: true, confirmProd: true
  });
});

test("rejects forged, changed, expired or unapproved repairs before calling the writer", async t => {
  const ops = setup(t);
  const preview = await ops.prepare();
  const args = { approval_id: preview.approval_id };
  await assert.rejects(ops.call("heal_adhoc_apply", args), /verified Developer reply/);
  ops.authorize(preview.approval_message + " changed");
  await assert.rejects(ops.call("heal_adhoc_apply", args), /verified Developer reply/);
  ops.authorize(preview.approval_message);
  await assert.rejects(ops.call("heal_apply", args), /differs/);
  ops.advance();
  await assert.rejects(ops.call("heal_adhoc_apply", args), /expired/);
  assert.equal(ops.calls.length, 1);
});

test("an interrupted write cannot be repeated without checking the receipt", async t => {
  const ops = setup(t, { fail: true, sandbox: true });
  const preview = await ops.prepare();
  ops.authorize(preview.approval_message);
  await assert.rejects(ops.call("heal_adhoc_apply", { approval_id: preview.approval_id }), /Lost response/);
  await assert.rejects(ops.call("heal_adhoc_apply", { approval_id: preview.approval_id }), /already started/);
  assert.equal(ops.calls.length, 2);
  assert(!ops.calls[1].arguments.confirmProd);
});

test("preserves the lookup and rejects unknown tool names and unverified database reads", async t => {
  const ops = setup(t);
  const { tools } = await ops.listTools();
  assert.deepEqual(tools.map(tool => tool.name), ["heal_lookup", "heal_query", "heal_adhoc_plan", "heal_adhoc_apply", "heal_batch_plan"]);
  ops.removeRole();
  await assert.rejects(ops.call("heal_query"), /Developer role required/);
  await assert.rejects(ops.call("heal_future_writer"), /Unknown/);
  assert.equal(ops.calls.length, 0);
});

test("can continue verified reads after the original request is more than 30 minutes old", async t => {
  const ops = setup(t);
  ops.advance(31 * 60_000);
  await ops.call("heal_query");
  await assert.rejects(ops.call("heal_adhoc_apply", { approval_id: "fixture" }), /exact Heal Ops plan/);
  await assert.rejects(ops.call("heal_rollback"), /recent Developer approval/);
  ops.removeRole();
  await assert.rejects(ops.call("heal_query"), /Developer role required/);
  assert.equal(ops.calls.length, 1);
});

test("requires a second Developer when money delta exceeds $100M", async t => {
  const ops = setup(t, { moneyDelta: 150_000_000 });
  const preview = await ops.prepare();
  assert.match(preview.approval_message, /"requiresSecondApprover":true/);
  ops.authorize(preview.approval_message, {}, developer);
  await assert.rejects(ops.call("heal_adhoc_apply", { approval_id: preview.approval_id }), /second Developer/);

  ops.authorize(preview.approval_message, {}, "555555555555555555");
  assert.match((await ops.call("heal_adhoc_apply", { approval_id: preview.approval_id })).content[0].text, /fixture/);
});

test("summarizes oversized touched records so large documents still produce an approval", async t => {
  const ops = setup(t, { touched: [{ _id: rowId, history: "x".repeat(3000) }] });
  const preview = await ops.prepare();
  assert(!preview.approval_error);
  assert(preview.approval_message.length <= 1800);
  ops.authorize(`Staged repair:\n${preview.approval_message}\nReply yes to confirm.`);
  assert.match((await ops.call("heal_adhoc_apply", { approval_id: preview.approval_id })).content[0].text, /fixture/);
});

test("posts plan card on prepare and applies cleanly via applyByRef with second-approver check", async t => {
  const cards = [];
  const ops = setup(t, {
    moneyDelta: 150_000_000,
    async postPlanCard(card) { cards.push(card); return { id: "999999999999999999" }; }
  });
  const preview = await ops.prepare({ ticket_number: 1979 });
  assert.equal(preview.plan_card_posted, true);
  assert.equal(preview.plan_card_message_id, "999999999999999999");
  assert.equal(preview.approval_message, undefined);
  assert.equal(typeof preview.next_step, "string");
  assert.equal(ops.calls[0].arguments.ticket_number, undefined);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].requiresSecondApprover, true);
  await assert.rejects(
    ops.applyByRef(preview.approval_id, developer),
    err => err.code === "second_approver_required"
  );
  const applied = await ops.applyByRef(preview.approval_id, "555555555555555555");
  assert(applied.content[0].text.includes("fixture"));
  assert.equal(applied.ticketNumber, 1979);
  assert.equal(applied.requester, developer);
  const cached = await ops.applyByRef(preview.approval_id, "555555555555555555");
  assert.equal(cached.alreadyApplied, true);
  assert.equal(cached.ticketNumber, 1979);
  assert.equal(cached.requester, developer);
  assert.deepEqual(cached.content, applied.content);
  assert.equal(ops.calls.length, 2);
  const opsExpired = setup(t);
  const expiredPlan = await opsExpired.prepare();
  opsExpired.advance();
  await assert.rejects(opsExpired.applyByRef(expiredPlan.approval_id, developer), err => err.message.includes("expired"));
});

test("card keeps 4-hour TTL and safely refreshes expired upstream token on Apply", async t => {
  let planCount = 0;
  let affected = 1;
  const cards = [];
  const ops = setup(t, {
    async postPlanCard(card) { cards.push(card); return { id: "888888888888888888" }; },
    async onCall(call, currentNow) {
      if (call.name === "heal_adhoc_plan") {
        planCount += 1;
        return { content: [{ text: JSON.stringify({
          plan: { summary: "Clear stale order", affected, moneyDelta: 0 },
          token: { id: `tok-${planCount}`, expiresAt: new Date(currentNow + 60_000).toISOString() }
        }) }] };
      }
      return { content: [{ text: JSON.stringify({ ok: true, usedToken: call.arguments.token }) }] };
    }
  });
  const preview = await ops.prepare({ ticket_number: 1979 });
  assert.equal(Date.parse(cards[0].expiresAt), TIME + 4 * 60 * 60_000);
  // Advance past the 10m/60s upstream token expiry, well inside the 4h card window
  ops.advance(20 * 60_000);
  const applied = await ops.applyByRef(preview.approval_id, developer);
  assert.equal(planCount, 2);
  assert.equal(JSON.parse(applied.content[0].text).usedToken, "tok-2");

  // If live affected count changed on refresh, applyByRef must refuse and stay pending (recoverable)
  const preview2 = await ops.prepare();
  ops.advance(40 * 60_000);
  affected = 3;
  await assert.rejects(
    ops.applyByRef(preview2.approval_id, developer),
    err => err.message.includes("affected record count changed")
  );
  affected = 1;
  const recovered = await ops.applyByRef(preview2.approval_id, developer);
  assert.equal(JSON.parse(recovered.content[0].text).ok, true);
});

test("heal_batch_plan stages one card, sums $100M check, refreshes tokens, and applies all steps", async t => {
  let seq = 0;
  const cards = [];
  const ops = setup(t, {
    async postPlanCard(card) { cards.push(card); return { id: "777777777777777777" }; },
    async onCall(call, currentNow) {
      if (call.name === "heal_adhoc_plan") {
        seq += 1;
        return { content: [{ text: JSON.stringify({
          plan: { summary: `Fix ${call.arguments.filter?.name}`, affected: 1, moneyDelta: call.arguments.amount || 0 },
          token: { id: `btok-${seq}`, expiresAt: new Date(currentNow + 60_000).toISOString() }
        }) }] };
      }
      return { content: [{ text: JSON.stringify({ ok: true, runId: `run-${call.arguments.token}`, affected: 1 }) }] };
    }
  });
  const res = await ops.call("heal_batch_plan", {
    ticket_number: 1979,
    summary: "Fix three corps at once",
    steps: [
      { tool: "heal_adhoc_plan", label: "Corp A ($60M)", args: { env: "prod", collection: "corporations", filter: { name: "A" }, expectedMax: 1, amount: 60_000_000, action: { kind: "unset", unset: ["x"] } } },
      { tool: "heal_adhoc_plan", label: "Corp B ($60M)", args: { env: "prod", collection: "corporations", filter: { name: "B" }, expectedMax: 1, amount: 60_000_000, action: { kind: "unset", unset: ["x"] } } },
      { tool: "heal_adhoc_plan", label: "Corp C ($0)", args: { env: "prod", collection: "corporations", filter: { name: "C" }, expectedMax: 1, action: { kind: "unset", unset: ["x"] } } }
    ]
  });
  const preview = JSON.parse(res.content[0].text);
  assert.equal(preview.batch, true);
  assert.equal(preview.step_count, 3);
  assert.equal(preview.total_affected, 3);
  assert.equal(preview.total_money_delta, 120_000_000);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].stepCount, 3);
  assert.equal(cards[0].requiresSecondApprover, true);

  await assert.rejects(
    ops.applyByRef(preview.approval_id, developer),
    err => err.code === "second_approver_required"
  );
  ops.advance(25 * 60_000);
  const applied = await ops.applyByRef(preview.approval_id, "555555555555555555");
  const parsed = JSON.parse(applied.content[0].text);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.appliedCount, 3);
  assert.equal(parsed.totalSteps, 3);
  assert.equal(parsed.runIds.length, 3);
  assert.equal(applied.ticketNumber, 1979);
});

test("heal_batch_plan marks partial failure and refuses blind replay", async t => {
  let stepNum = 0;
  const ops = setup(t, {
    async postPlanCard() { return { id: "666666666666666666" }; },
    async onCall(call, currentNow) {
      if (call.name === "heal_adhoc_plan") {
        stepNum += 1;
        return { content: [{ text: JSON.stringify({
          plan: { summary: "Step", affected: 1, moneyDelta: 0 },
          token: { id: `ptok-${stepNum}`, expiresAt: new Date(currentNow + 60_000).toISOString() }
        }) }] };
      }
      if (call.arguments.token === "ptok-2") {
        return { isError: true, content: [{ text: '{"ok":false,"error":"Document vanished"}' }] };
      }
      return { content: [{ text: '{"ok":true,"runId":"run-1","affected":1}' }] };
    }
  });
  const res = await ops.call("heal_batch_plan", {
    summary: "Two steps",
    steps: [
      { tool: "heal_adhoc_plan", label: "First", args: { env: "prod", collection: "corporations", filter: { _id: "1" }, expectedMax: 1, action: { kind: "unset", unset: ["x"] } } },
      { tool: "heal_adhoc_plan", label: "Second", args: { env: "prod", collection: "corporations", filter: { _id: "2" }, expectedMax: 1, action: { kind: "unset", unset: ["x"] } } }
    ]
  });
  const preview = JSON.parse(res.content[0].text);
  const out = await ops.applyByRef(preview.approval_id, developer);
  assert.equal(out.isError, true);
  const body = JSON.parse(out.content[0].text);
  assert.equal(body.appliedCount, 1);
  assert.equal(body.failedStep, 2);
  await assert.rejects(
    ops.applyByRef(preview.approval_id, developer),
    err => err.message.includes("partially applied")
  );
});

test("heal_batch_plan surfaces upstream rejection, guard verdict, and 0-match details", async t => {
  let mode = "error";
  const ops = setup(t, {
    async onCall() {
      if (mode === "error") {
        return { content: [{ text: JSON.stringify({ ok: false, error: "unknown operator: $oid" }) }] };
      }
      if (mode === "zero") {
        return { content: [{ text: JSON.stringify({ ok: true, plan: { affected: 0, moneyDelta: 0 } }) }] };
      }
      return {
        content: [{
          text: JSON.stringify({
            ok: true,
            plan: { affected: 1, moneyDelta: 0 },
            guards: [{ name: "turnLock", status: "block", reason: "turn 604 in progress" }]
          })
        }]
      };
    }
  });
  const step = {
    tool: "heal_adhoc_plan",
    label: "Step 1",
    args: { env: "prod", collection: "corporations", filter: { _id: "1" }, expectedMax: 1, action: { kind: "unset", unset: ["x"] } }
  };

  await assert.rejects(
    ops.call("heal_batch_plan", { summary: "Err case", steps: [step] }),
    err => err.message.includes("unknown operator: $oid")
  );

  mode = "zero";
  await assert.rejects(
    ops.call("heal_batch_plan", { summary: "Zero case", steps: [step] }),
    err => err.message.includes("matched 0 documents")
  );

  mode = "guard";
  await assert.rejects(
    ops.call("heal_batch_plan", { summary: "Guard case", steps: [step] }),
    err => err.message.includes("turn 604 in progress")
  );
});

test("heal_batch_plan stages concurrent dry-runs while preserving exact step order", async t => {
  let inFlight = 0;
  let maxInFlight = 0;
  const ops = setup(t, {
    async postPlanCard() { return { id: "777777777777777777" }; },
    async onCall(call, currentNow) {
      if (call.name === "heal_adhoc_plan") {
        const stepId = call.arguments.filter._id;
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        // Stagger reverse completion times so out-of-order resolution would fail without index slots
        await new Promise(resolve => setTimeout(resolve, (10 - Number(stepId)) * 3));
        inFlight -= 1;
        return {
          content: [{
            text: JSON.stringify({
              plan: { summary: `Fix ${stepId}`, affected: 1, moneyDelta: 0 },
              token: { id: `ctok-${stepId}`, expiresAt: new Date(currentNow + 60_000).toISOString() }
            })
          }]
        };
      }
      return { content: [{ text: JSON.stringify({ ok: true, runId: `run-${call.arguments.token}`, affected: 1 }) }] };
    }
  });

  const steps = Array.from({ length: 8 }, (_, idx) => ({
    tool: "heal_adhoc_plan",
    label: `Step ${idx + 1}`,
    args: {
      env: "prod",
      collection: "corporations",
      filter: { _id: String(idx + 1) },
      expectedMax: 1,
      action: { kind: "unset", unset: ["x"] }
    }
  }));

  const res = await ops.call("heal_batch_plan", { summary: "8 concurrent steps", steps });
  const preview = JSON.parse(res.content[0].text);
  assert.equal(preview.step_count, 8);
  assert.equal(preview.total_affected, 8);
  assert.equal(maxInFlight > 1, true);

  const applied = await ops.applyByRef(preview.approval_id, developer);
  const parsed = JSON.parse(applied.content[0].text);
  assert.deepEqual(
    parsed.runIds,
    ["run-ctok-1", "run-ctok-2", "run-ctok-3", "run-ctok-4", "run-ctok-5", "run-ctok-6", "run-ctok-7", "run-ctok-8"]
  );
});

test("lists and forwards heal_aggregate as a verified read-only tool", async t => {
  let receivedCall = null;
  const ops = setup(t, {
    async onCall(call) {
      receivedCall = call;
      return { content: [{ text: JSON.stringify({ ok: true, count: 1, rows: [{ _id: 605, total: 100 }] }) }] };
    }
  });
  const baseList = await ops.listTools();
  assert.equal(baseList.tools.some(tool => tool.name === "heal_aggregate"), false);

  const customOps = createStaffHealOps({
    file: ":memory:", channel, botId, now: () => TIME,
    async verifyDeveloper() { return { origin: { channel, developer }, message: { content: "Check totals" } }; },
    upstream: {
      async listTools() {
        return { tools: ["heal_query", "heal_aggregate"].map(name => ({ name, inputSchema: { type: "object", properties: {} } })) };
      },
      async callTool(call) {
        receivedCall = call;
        return { content: [{ text: JSON.stringify({ ok: true, count: 1, rows: [{ _id: 605, total: 100 }] }) }] };
      }
    }
  });
  t.after(() => customOps.close());

  const listed = await customOps.listTools();
  assert.deepEqual(listed.tools.map(tool => tool.name), ["heal_query", "heal_aggregate", "heal_batch_plan"]);

  const res = await customOps.callTool({
    name: "heal_aggregate",
    arguments: {
      message_id: messageId,
      env: "prod",
      collection: "financialTxLog",
      pipeline: [{ $match: { type: "corp_capacity_build" } }, { $group: { _id: "$turn", count: { $sum: 1 } } }]
    }
  });
  assert.equal(receivedCall.name, "heal_aggregate");
  assert.deepEqual(receivedCall.arguments.collection, "financialTxLog");
  assert.equal(JSON.parse(res.content[0].text).count, 1);
});


test("only configured verified Developers can approve their own large repairs", async t => {
  const owners = [developer, "555555555555555555"];
  const cards = [];
  for (const actor of [...owners, "666666666666666666", "777777777777777777"]) {
    const ops = setup(t, {
      moneyDelta: 150_000_000,
      soloApprovers: new Set(owners),
      async postPlanCard(card) { cards.push(card); return { id: botId }; }
    });
    ops.authorize("", {}, actor);
    const preview = await ops.prepare();
    const card = cards.at(-1);
    assert.equal(card.requiresSecondApprover, !owners.includes(actor));
    if (owners.includes(actor)) {
      await assert.rejects(ops.applyByRef(preview.approval_id), { message: "Developer identity required" });
      assert.equal(ops.calls.length, 1);
      ops.advance();
      const response = await ops.applyByRef(preview.approval_id, actor);
      assert.equal(JSON.parse(response.content[0].text).runId, "fixture");
      assert.deepEqual(ops.calls.map(call => call.name), ["heal_adhoc_plan", "heal_adhoc_plan", "heal_adhoc_apply"]);
      assert.equal(ops.calls.at(-1).arguments.operator, `Andy for Developer ${actor}`);
      assert.equal(ops.calls.at(-1).arguments.confirmProd, true);
    } else {
      await assert.rejects(ops.applyByRef(preview.approval_id, actor), { code: "second_approver_required" });
      assert.equal(ops.calls.length, 1);
    }
  }
});

test("uses the batch requester when refreshing a step above the second-approval threshold", async t => {
  const alternate = "555555555555555555";
  const ops = setup(t, {
    moneyDelta: 150_000_000,
    async postPlanCard() { return { id: botId }; }
  });
  const result = await ops.call("heal_batch_plan", {
    steps: [{
      tool: "heal_adhoc_plan",
      args: {env: "prod", collection: "corporations", filter: { _id: rowId },
        expectedMax: 1, action: { kind: "unset", unset: ["pendingDivestiture"] }}
    }]
  });
  const preview = JSON.parse(result.content[0].text);
  ops.advance();
  await assert.rejects(ops.applyByRef(preview.approval_id, developer), { code: "second_approver_required" });
  const applied = await ops.applyByRef(preview.approval_id, alternate);
  assert.equal(JSON.parse(applied.content[0].text).appliedCount, 1);
  assert.deepEqual(ops.calls.map(call => call.name), ["heal_adhoc_plan", "heal_adhoc_plan", "heal_adhoc_apply"]);
});
