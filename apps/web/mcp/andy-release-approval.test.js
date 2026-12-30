"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { enqueueBatchProductionApproval, enqueueProductionApproval, enqueueReleaseApproval, followPublishedRepair, isBatchProductionActive, runReleaseApprovals } = require("./andy-release-approval");

const url = "https://github.com/lakesidegamedev/AHDGame/pull/9071";
const origin = { channel: "100000000000000001", developer: "100000000000000002", message: "100000000000000003" };
const card = "100000000000000004";
const developer = "100000000000000005";

test("keeps one card through CI, a changed head, verified approval and the live deploy", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "andy-release-approval-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await enqueueReleaseApproval(url, origin, { dir, now: 100 });
  await enqueueReleaseApproval(url, origin, { dir, now: 200 });

  const firstHead = "a".repeat(40);
  const head = "b".repeat(40);
  const sent = [];
  const merges = [];
  let candidate = { status: "waiting_for_required_checks", head: firstHead };
  let released = { status: "not_live_on_both" };
  const run = now => runReleaseApprovals({
    dir, now, inspect: async () => candidate, status: async () => released, report: assert.fail,
    deliver: async (channel, body, existing) => { sent.push({ channel, body, existing }); return card; },
    merge: async (input, actor) => {
      merges.push({ input, actor });
      candidate = { status: "already_merged" };
      return { status: "merged" };
    }
  });
  const click = (revision, actor) => fs.writeFile(path.join(dir, `9071-${revision}.click`), JSON.stringify({
    card, channel: origin.channel, developer: actor, at: 110
  }));

  await run(103);
  assert.equal(sent.length, 0);
  candidate = { status: "ready", head: firstHead, title: "Sector prices" };
  await run(104);
  await run(105);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.components[0].components[0].custom_id, `andy_release:9071:${firstHead}`);

  await click(firstHead, developer);
  candidate = { status: "waiting_for_required_checks", head };
  await run(111);
  assert.deepEqual(sent[1].body.components, []);
  assert.equal(merges.length, 0);
  const promotion = "https://github.com/lakesidegamedev/AHDGame/pull/9072";
  candidate = { status: "ready", head, title: "Sector prices", promotion };
  await run(112);
  assert.ok(sent.at(-1).body.embeds[0].description.includes("approve merging this change to development"));
  await click(head, origin.developer);
  await run(113);
  assert.equal(merges.length, 0);
  // The click counts while another release is open: the button goes and the card says what it waits for.
  assert.deepEqual(sent.at(-1).body.components, []);
  assert.ok(sent.at(-1).body.embeds[0].description.startsWith("Approved."));
  const said = sent.length;
  await run(113);
  assert.equal(sent.length, said);
  candidate = { status: "ready", head, title: "Sector prices" };
  await run(114);
  await run(115);
  assert.deepEqual(merges, [{ input: { url, head }, actor: origin.developer }]);
  assert.ok(sent.at(-1).body.embeds[0].description.includes("Merged to development"));
  released = { status: "live" };
  await run(116);
  await run(117);
  assert.equal(sent.length, 6);
  // One new message for each revision that asked for a decision.
  assert.equal(sent.filter(message => !message.existing).length, 2);
  assert.equal(sent.at(-1).body.embeds[0].description, "Live on the website and turn worker.");
});

test("a release nobody approves for half an hour takes in the finished fixes", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "andy-join-release-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const minute = 60 * 1000;
  const release = url.replace("9071", "9080");
  const fix = "c".repeat(40), another = "d".repeat(40);
  let releaseHead = "a".repeat(40), releaseStatus = "ready", running = 0;
  const merges = [];
  const merged = new Set();
  await enqueueProductionApproval(9080, origin.channel, dir);
  await enqueueReleaseApproval(url, origin, { dir, now: 1, publishedHead: fix });
  await enqueueReleaseApproval(url.replace("9071", "9073"), origin, { dir, now: 1, publishedHead: another });
  const run = now => runReleaseApprovals({
    dir, now, report: assert.fail, status: async () => ({ status: "not_live_on_both" }),
    inspect: async target => target === release ? { status: releaseStatus, head: releaseHead, title: "Release" }
      : merged.has(target) ? { status: "already_merged" }
        : { status: "ready", head: target === url ? fix : another, title: "Fix", promotion: release },
    deliver: async (channel, body, existing) => existing || card,
    merge: async (input, actor, production, joining) => {
      assert.equal(++running, 1);
      await new Promise(resolve => setTimeout(resolve, 5));
      running -= 1;
      merges.push([input.url, production, joining]);
      merged.add(input.url);
      return { status: "merged" };
    }
  });
  await run(minute);
  await run(20 * minute);
  assert.deepEqual(merges, []);

  // A recorded approval keeps the release exactly as it was approved.
  const click = path.join(dir, `9080-${releaseHead}.click`);
  await fs.writeFile(click, "{}");
  await run(32 * minute);
  assert.deepEqual(merges, []);
  await fs.rm(click);

  await run(33 * minute);
  assert.equal(merges.length, 2);
  assert.ok(merges.every(([, production, joining]) => production === false && joining === true));

  // The changed release checks again, asks again, and the half hour starts over.
  releaseHead = "b".repeat(40);
  releaseStatus = "waiting_for_required_checks";
  await run(35 * minute);
  releaseStatus = "ready";
  await run(60 * minute);
  const entry = JSON.parse(await fs.readFile(path.join(dir, "9080.json"), "utf8"));
  assert.equal(entry.phase, "ready");
  assert.equal(entry.readyAt, 60 * minute);
});

test("requests one separate approval for the checked production revision", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "andy-production-approval-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await enqueueProductionApproval(9071, origin.channel, dir);
  await enqueueProductionApproval(9071, origin.channel, dir);
  const firstHead = "a".repeat(40);
  const head = "b".repeat(40);
  let candidate = { status: "ready", head: firstHead, title: "Production batch" };
  const sent = [];
  const merges = [];
  const run = now => runReleaseApprovals({
    dir, now, report: assert.fail,
    inspect: async (target, production) => { assert.equal(production, true); return candidate; },
    deliver: async (channel, body, existing) => { sent.push({ body, existing }); return card; },
    merge: async (input, actor, production) => {
      merges.push({ input, actor, production }); return { status: "merged" };
    }
  });
  const click = revision => fs.writeFile(path.join(dir, `9071-${revision}.click`), JSON.stringify({
    card, channel: origin.channel, developer, at: 100
  }));
  await run(100);
  assert.equal(sent[0].body.components[0].components[0].label, "Approve production release");
  assert.deepEqual(merges, []);
  await click(firstHead);
  candidate = { ...candidate, head };
  await run(101);
  assert.equal(sent[1].existing, null);
  assert.deepEqual(merges, []);
  await click(head);
  await run(102);
  assert.deepEqual(merges, [{ input: { url, head }, actor: developer, production: true }]);
});

test("keeps the Approve production release button and warns when migrations are pending", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "andy-production-migrations-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await enqueueProductionApproval(9071, origin.channel, dir);
  const head = "d".repeat(40);
  const sent = [];
  const merges = [];
  const run = now => runReleaseApprovals({
    dir, now, report: assert.fail,
    inspect: async () => ({ status: "ready", head, title: "Production batch", migrationsPending: true }),
    deliver: async (channel, body, existing) => { sent.push({ body, existing }); return card; },
    merge: async (input, actor, production) => {
      merges.push({ input, actor, production });
      return { status: "merged", migrations_pending: "Run migrations between turns." };
    }
  });
  await run(100);
  assert.equal(sent[0].body.components[0].components[0].label, "Approve production release");
  assert.ok(sent[0].body.embeds[0].description.includes("migration registry"));
  await fs.writeFile(path.join(dir, `9071-${head}.click`), JSON.stringify({
    card, channel: origin.channel, developer, at: 100
  }));
  await run(101);
  assert.equal(merges.length, 1);
  assert.ok(sent[1].body.embeds[0].description.includes("pending migrations"));
});

test("one batch approval covers development -> staging -> main and resets cleanly for the next batch", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "andy-batch-release-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await enqueueBatchProductionApproval(origin.channel, { dir });

  const firstHead = "a".repeat(40);
  const secondHead = "b".repeat(40);
  let batchState = { status: "ready", head: firstHead, commits: 2, migrationsPending: false };
  let promoteResult = { status: "waiting", mainPr: 501, detail: "Waiting for checks on development -> staging (#501)." };
  let released = { status: "not_live_on_both" };
  const sent = [];
  const promoteCalls = [];

  const run = now => runReleaseApprovals({
    dir, now, report: assert.fail,
    inspectBatch: async () => batchState,
    promoteBatch: async args => { promoteCalls.push(args); return promoteResult; },
    status: async () => released,
    deliver: async (channel, body, existing) => { sent.push({ body, existing }); return existing || card; }
  });

  // The automatic promotion gets a head start before anybody is asked.
  await run(-24 * 60 * 60 * 1000);
  assert.equal(sent.length, 0);
  await run(100);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.components[0].components[0].custom_id, `andy_release:0:${firstHead}`);
  assert.equal(await isBatchProductionActive(dir), false);

  batchState = { status: "ready", head: secondHead, commits: 3, migrationsPending: false };
  await run(101);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].existing, card);
  assert.equal(sent[1].body.components[0].components[0].custom_id, `andy_release:0:${secondHead}`);

  await fs.writeFile(path.join(dir, `0-${secondHead}.click`), JSON.stringify({
    card, channel: origin.channel, developer, at: 102
  }));
  await run(103);
  assert.equal(promoteCalls.length, 1);
  assert.equal(await isBatchProductionActive(dir), true);
  assert.deepEqual(sent.at(-1).body.components, []);

  promoteResult = { status: "merged", stagingMainPr: 502, migrationsPending: true };
  await run(104);
  assert.equal(promoteCalls.length, 2);
  assert.equal(promoteCalls[1].mainPr, 501);
  assert.ok(sent.at(-1).body.embeds[0].description.includes("Approved and merged (#502)"));
  assert.ok(sent.at(-1).body.embeds[0].description.includes("pending migrations"));

  released = { status: "live" };
  await run(105);
  assert.equal(sent.at(-1).body.embeds[0].description, "Live on the website and turn worker.");
  assert.equal(await isBatchProductionActive(dir), false);

  const nextBatch = await enqueueBatchProductionApproval(origin.channel, { dir });
  assert.equal(nextBatch.number, 0);
  assert.equal(nextBatch.card, undefined);
});

test("merges a Developer's published revision when CI and the promotion allow it", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "andy-release-approval-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const head = "a".repeat(40);
  const laterHead = "b".repeat(40);
  const promotion = "https://github.com/lakesidegamedev/AHDGame/pull/9072";
  const sent = [];
  const merges = [];
  let candidate = { status: "waiting_for_required_checks", head };
  const run = now => runReleaseApprovals({
    dir, now, inspect: async () => candidate, report: assert.fail,
    deliver: async (channel, body) => { sent.push(body); return card; },
    merge: async (input, actor) => { merges.push({ input, actor }); return { status: "merged" }; }
  });

  const tracked = await enqueueReleaseApproval(url, origin, { dir, now: 100, publishedHead: head });
  assert.equal(tracked.status, "watching_for_merge");
  const changed = await enqueueReleaseApproval(url, origin, { dir, now: 101, publishedHead: laterHead });
  assert.equal(changed.status, "watching_for_approval");
  await run(102);
  candidate = { status: "ready", head: laterHead };
  await run(103);
  assert.equal(sent.at(-1).components[0].components[0].custom_id, `andy_release:9071:${laterHead}`);
  assert.equal(merges.length, 0);

  candidate = { status: "ready", head, promotion };
  await run(104);
  assert.deepEqual(sent.at(-1).components, []);
  assert.equal(merges.length, 0);
  candidate = { status: "ready", head };
  await run(105);
  assert.deepEqual(merges, [{ input: { url, head }, actor: origin.developer }]);
  assert.deepEqual(sent.at(-1).components, []);
});

test("keeps the existing release watch on a workspace repair of an authorized revision", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "andy-release-repair-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const before = "a".repeat(40);
  const outside = "b".repeat(40);
  const repaired = "c".repeat(40);
  await enqueueReleaseApproval(url, origin, { dir, now: 100, publishedHead: before });
  assert.equal((await followPublishedRepair(url, { previousHead: outside, head: repaired, dir, now: 101 })).status,
    "watching_for_approval");
  assert.equal((await followPublishedRepair(url, { previousHead: before, head: repaired, dir, now: 102 })).status,
    "watching_for_merge");

  const merges = [];
  const run = candidate => runReleaseApprovals({
    dir, now: 103, inspect: async () => candidate, report: assert.fail,
    deliver: async (channel, body) => { assert.deepEqual(body.components, []); return card; },
    merge: async (input, actor) => { merges.push({ input, actor }); return { status: "merged" }; }
  });
  await run({ status: "waiting_for_required_checks", head: repaired });
  assert.equal(merges.length, 0);
  await run({ status: "ready", head: repaired });
  assert.deepEqual(merges, [{ input: { url, head: repaired }, actor: origin.developer }]);
});
