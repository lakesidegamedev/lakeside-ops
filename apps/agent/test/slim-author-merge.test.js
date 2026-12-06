"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createMentionRouter } = require("../lib/slim/public");
const { createStaffReply } = require("../lib/slim/staff-mentions");
const { createPrReviewer } = require("../lib/slim/pr-review");
const { createLiveAdapters, REQUIRED_CHECKS } = require("../lib/slim/adapters");

test("Discord self-merge matches both identities, checks the newest runs, and verifies a SHA-pinned merge receipt", async t => {
  const credentialDir = fs.mkdtempSync(path.join(os.tmpdir(), "keir-author-action-"));
  t.after(() => fs.rmSync(credentialDir, { recursive: true, force: true }));
  const credentials = path.join(credentialDir, "test-config");
  fs.writeFileSync(credentials, "KEIR_GITHUB_TOKEN=test-fixture");
  const cfg = { gameRepoSlug: "lakesidegamedev/AHDGame", githubReviewerEnvFile: credentials };
  const full = { "100000000000000001": "101", "100000000000000002": "102" };
  const [first, second] = Object.keys(full);
  const pr = { user: { id: 101 }, head: { sha: "1".repeat(40) }, state: "open", base: { ref: "development" },
    mergeable: true, mergeable_state: "clean", html_url: "https://github.com/lakesidegamedev/AHDGame/pull/42" };
  const checks = REQUIRED_CHECKS.map((name, id) => ({ id, name, status: "completed", conclusion: "success" }));
  const writes = [];
  const ready = [];
  let liveChecks = 0;
  let otherAdmin = false;
  const assignments = [];
  const adapters = createLiveAdapters({ cfg, gh: async (args, options) => {
    if (args[1] === "ready") {
      assert.equal(options.env.GH_TOKEN, "test-fixture");
      ready.push(args[2]);
      pr.draft = false;
      return "";
    }
    if (args[1] === "user") {
      assert.equal(options.env.GH_TOKEN, "test-fixture");
      return JSON.stringify({ login: "keir-bot" });
    }
    if (args.includes("PUT")) {
      assert.equal(options.env.GH_TOKEN, "test-fixture");
      assert.deepEqual(args.slice(2), ["PUT", "repos/lakesidegamedev/AHDGame/pulls/42/merge", "-f", "merge_method=squash", "-f", "sha=" + pr.head.sha]);
      writes.push(pr.user.id);
      return JSON.stringify({ merged: true, sha: "a".repeat(40) });
    }
    if (args.some(arg => arg.includes("/collaborators?permission=admin"))) return otherAdmin ? JSON.stringify({ id: 102, role_name: "admin" }) : "";
    if (args.some(arg => arg.includes("/issues/42/comments"))) return JSON.stringify({ user: { id: 102 }, body: "/approve " + pr.head.sha.slice(0, 9) });
    const route = args.at(-1);
    if (route.includes("/collaborators/contributor/permission")) return JSON.stringify({ user: { id: 102 }, role_name: "admin" });
    if (route.endsWith("/pulls/42")) return JSON.stringify(pr);
    if (route.includes("/check-runs?")) return JSON.stringify({ check_runs: checks });
    if (route.includes("/pulls?state=open&base=staging")) return "[]";
    assert.fail(route);
  } });
  const reviewer = createPrReviewer({ cfg, adapters,
    prepareMergeConflict: async (message, outcome) => { assignments.push([message.authorId, outcome]); return { id: "job" }; },
    assertLive: () => { liveChecks++; },
    authorForMerge: m => m.guildId === "guild" && m.channelId === "dev" ? full[m.authorId] : undefined });
  const staff = createStaffReply({ ticketForChannel: () => 0, reviewPullRequest: reviewer });
  const route = createMentionRouter({ guildId: "guild", botId: "123", ownerIds: Object.keys(full),
    developmentChannel: "dev", guild: { channels: [{ id: "dev", name: "dev-bot" }] }, onMention: staff });
  const send = (actor, content = "<@123> merge PR #42", extra = {}) => route("MESSAGE_CREATE", {
    id: "message", author: { id: actor }, content, mentions: [{ id: "123" }], channel_id: "dev", guild_id: "guild", ...extra,
  });
  assert.match(await send(first), /squash-merged.*aaaaaaaaaa/);
  assert.match(await send(second), /requires repository Admin/);
  otherAdmin = true;
  assert.match(await send(second), /squash-merged/);
  assert.match(await send(first, undefined, { channel_id: "outside" }), /development channel/);
  pr.user.id = 102;
  assert.match(await send(second), /squash-merged/);
  checks.unshift({ id: 90, name: "verify", status: "completed", conclusion: "failure" });
  assert.match(await send(second), /need attention: verify/);
  checks.shift();
  pr.base.ref = "main";
  assert.match(await send(second), /into development/);
  pr.base.ref = "development";
  pr.mergeable = false;
  assert.match(await send(second, "Go ahead and merge PR #42"), /queued the conflict resolution/);
  assert.equal(assignments.length, 1);
  assert.equal(assignments[0][0], second);
  assert.ok(assignments[0][1].includes(pr.head.sha));
  pr.mergeable = true;
  pr.user.login = "contributor";
  assert.match(await send(second, "<@123> Can I self-merge PR #42?"), /You can merge your own/);
  assert.match(await send(second, "<@123> Can you approve this PR now https://github.com/lakesidegamedev/AHDGame/pull/42. According to the screenshot I am supposed to be able to approve these now"), /GitHub disables Approve.*Admin access.*found your \/approve comment/s);
  assert.equal(await send(first, undefined, { webhook_id: "external" }), undefined);
  assert.deepEqual(writes, [101, 101, 102]);
  assert.equal(liveChecks, 3);
  assert.equal(assignments.length, 1);
  pr.draft = true;
  const message = { access: "engineering", authorId: second, channelId: "dev", guildId: "guild",
    content: "Merge PR #42", at: new Date().toISOString() };
  await assert.rejects(reviewer(message, async (_, text) => assert.match(text, /marked.*ready.*recheck/)),
    { waitingForChecks: true });
  assert.deepEqual(ready, ["42"]);
  assert.deepEqual(writes, [101, 101, 102]);
  assert.match(await reviewer(message), /squash-merged/);
});

test("a pending merge request only follows the originally requested commit", async () => {
  let sha = "a".repeat(40);
  let attempts = 0;
  const reviewer = createPrReviewer({ cfg: { gameRepoSlug: "lakesidegamedev/AHDGame" }, authorForMerge: () => "123",
    adapters: { githubGet: async () => ({ head: { sha }, user: { id: 123 }, base: { ref: "development" }, state: "open" }),
      mergeToDevelopment: async () => { attempts++; return { retry: true, note: "Waiting for verify." }; } } });
  const message = { access: "engineering", content: "<@123> merge it", replyToKeir: true, replyContext: "#42 is ready.", at: new Date().toISOString() };
  assert.match(await reviewer({ ...message, replyContext: "PR #42 and PR #43 are ready." }), /more than one/);
  assert.equal(attempts, 0);
  await assert.rejects(reviewer(message, async () => {}), { waitingForChecks: true });
  sha = "b".repeat(40);
  assert.match(await reviewer(JSON.parse(JSON.stringify(message)), async () => {}), /changed after your merge request/);
  assert.equal(attempts, 1);
});

test("linked operators' clear merge requests go straight to the merge handler", async () => {
  const progress = async () => {};
  let direct = true;
  const staff = createStaffReply({
    directMerge: () => direct,
    developerReply: async () => "semantic intake",
    reviewPullRequest: async (message, notify) => {
      assert.equal(notify, progress);
      assert.match(message.replyContext, /PR #42/);
      return "verified merge";
    },
  });
  const request = { access: "engineering", developmentChannel: true, replyToKeir: true,
    content: "Go ahead and merge it goofus. It's your PR", replyContext: "PR #42 is ready." };
  assert.equal(await staff(request, progress), "verified merge");
  assert.equal(await staff({ ...request, content: "Can I merge it?" }, progress), "semantic intake");
  assert.equal(await staff({ ...request, replyContext: "https://github.com/studio/other/pull/42" }, progress), "semantic intake");
  direct = false;
  assert.equal(await staff(request, progress), "semantic intake");
});

test("review then merge follows the clean review and waits for required checks", async () => {
  const head = "a".repeat(40);
  const url = "https://github.com/lakesidegamedev/AHDGame/pull/42";
  let verdict = "looks good", pending = true;
  const merges = [];
  const reviewer = createPrReviewer({
    cfg: { gameRepoSlug: "lakesidegamedev/AHDGame" }, authorForMerge: () => "101",
    adapters: {
      githubGet: async route => route.includes("check-runs") ? {
        check_runs: REQUIRED_CHECKS.map(name => ({ name,
          status: pending ? "in_progress" : "completed", conclusion: pending ? null : "success" })),
      } : { user: { id: 101 }, head: { sha: head }, state: "open", base: { ref: "development" }, html_url: url },
      githubPages: async () => [{ user: { login: "keir-bot" }, state: "COMMENTED", commit_id: head,
        body: `Reviewed all changed paths.\n\nVerdict: ${verdict}\n\n<!-- keir-review:${head} -->\n<!-- keir-request:request -->`, html_url: url + "#review" }],
      mergeToDevelopment: async args => { merges.push(args.head); return { merged: true, sha: "b".repeat(40) }; },
    },
  });
  const message = { access: "engineering", developmentChannel: true, at: new Date().toISOString(), messageId: "request",
    content: `Review this PR ${url}\n\nIf it's good, merge it please` };
  const notify = async () => {};
  await assert.rejects(reviewer(message, notify), { waitingForChecks: true });
  assert.deepEqual(merges, []);
  pending = false;
  verdict = "needs changes";
  await reviewer(message, notify);
  assert.deepEqual(merges, []);
  verdict = "looks good";
  assert.match(await reviewer(message, notify), /squash-merged/);
  assert.deepEqual(merges, [head]);
});

test("Ben's two-part reply merges its parent PR and resumes the exact follow-up after a restart", async () => {
  const { mergeCommand } = require("../lib/slim/pr-review");
  const content = "Merge this PR now please.\n\nAfter it's merged please toggle on the 24-hour ramp";
  const message = { access: "engineering", content, replyToKeir: true, replyContext: "AHDGame #42 conflicts with development." };
  let merged = false;
  const calls = [];
  const reviewer = createPrReviewer({ cfg: { gameRepoSlug: "lakesidegamedev/AHDGame" }, authorForMerge: () => "123",
    adapters: { githubGet: async path => { assert.match(path, /pulls\/42$/); return { merged, head: { sha: "1".repeat(40) }, user: { id: 123 }, base: { ref: "development" }, state: merged ? "closed" : "open" }; },
      mergeToDevelopment: async () => { merged = true; calls.push("merge"); return { merged, sha: "a".repeat(40) }; } },
    afterMerge: async ({ number, instruction }) => {
      assert.equal(number, 42);
      assert.equal(instruction, "please toggle on the 24-hour ramp");
      calls.push("follow");
      if (calls.length === 2) throw new Error("pending release");
      return "verified";
    } });
  const staff = createStaffReply({ ticketForChannel: () => 0, reviewPullRequest: reviewer,
    rolloutAction: () => assert.fail("no early rollout"), ownerOperation: () => assert.fail("no early operation") });
  await assert.rejects(staff(message), /pending release/);
  assert.match(await staff(JSON.parse(JSON.stringify(message))), /already merged.*verified/);
  assert.deepEqual(calls, ["merge", "follow", "follow"]);
  assert.equal(mergeCommand({ content: "Can I merge this PR now please?" }), null);
  assert.equal(mergeCommand({ content: "Merge PR #42 only if Larry approves." }), null);
  assert.equal(mergeCommand({ content: "Don't merge PR #42. Then start the ramp" }), null);
  assert.equal(mergeCommand({ content: "Merge PR #42 and then check the exports" }).next, "check the exports");
});

test("post-merge ramp checks both releases, matches the PR, and verifies a single activation across retries", async () => {
  const { createPostMerge } = require("../lib/slim/post-merge");
  let live = false, applies = 0, supported = true;
  const row = { _id: "default" };
  const task = { message: { authorId: "123", messageId: "456", at: new Date().toISOString() }, number: 42, instruction: "please toggle on the 24-hour ramp" };
  const handler = createPostMerge({ repository: "repo", mayAct: () => true,
    adapters: { githubPages: async () => supported ? [{ filename: "src/lib/extraction/rules/extractionRebalance.ts" }] : [], deployStatus: async () => ({ merged: true, live }) },
    assign: async (_, outcome) => { assert.match(outcome, /#42/); return { id: "worker" }; },
    mcp: { call: async (_, tool, spec) => {
      assert.equal(live, true);
      if (tool === "heal_query") return { ok: true, docs: [spec.collection === "gameState" ? { _id: "current", worldEpochId: "world", currentTurn: 424, isProcessing: false } : { ...row }] };
      assert.equal(spec.touchesMoney, true, "the production ledger classifies rebalance field names as money-shaped");
      if (tool === "heal_adhoc_plan") return { ok: true, token: { id: "plan" }, plan: { affected: 1, touched: [{ collection: "gameConfig", ids: ["default"] }] } };
      assert.equal(tool, "heal_adhoc_apply");
      applies++; Object.assign(row, spec.action.set);
      return { ok: true };
    } } });
  await assert.rejects(handler(task), { retryMs: 120000 });
  live = true;
  assert.match(await handler(task), /turn 425.*turn 448/);
  assert.match(await handler(task), /turn 425/);
  supported = false;
  assert.match(await handler(task), /assigned/);
  assert.match(await handler({ ...task, instruction: "check the exports" }), /assigned/);
  assert.equal(applies, 1);
});

test("Discord can deliver the CI wait, deployment wait and verified result for one request", async () => {
  const { createMentionPoster } = require("../lib/slim/public");
  const nonces = [];
  const post = createMentionPoster({ assertLive() {}, discord: async (_, __, payload) => nonces.push(payload.nonce) });
  const message = { channelId: "dev", messageId: "1234567890123456789" };
  for (const phase of ["merge-wait", "post-merge-deploy", undefined]) await post(message, "receipt", phase);
  assert.equal(new Set(nonces).size, 3);
});

test("conflict resolution keeps a compound request pending and checks the updated PR before continuing", async () => {
  let conflicted = true, merged = false;
  const reviewer = createPrReviewer({ cfg: { gameRepoSlug: "lakesidegamedev/AHDGame" }, authorForMerge: () => "123",
    prepareMergeConflict: async (_, outcome) => { assert.match(outcome, /check the export/); return { id: "job" }; },
    adapters: { githubGet: async () => ({ mergeable: !conflicted, head: { sha: (conflicted ? "1" : "2").repeat(40) }, user: { id: 123 }, base: { ref: "development" }, state: "open" }),
      mergeToDevelopment: async ({ head }) => { assert.equal(head, "2".repeat(40)); merged = true; return { merged, sha: "3".repeat(40) }; } },
    afterMerge: async ({ instruction }) => { assert.ok(merged); assert.equal(instruction, "check the export"); return "checked"; } });
  const msg = { access: "engineering", content: "Merge PR #42 then check the export", at: new Date().toISOString() };
  await assert.rejects(reviewer(msg, async () => {}), { waitingForChecks: true });
  assert.equal(merged, false);
  conflicted = false;
  assert.match(await reviewer(JSON.parse(JSON.stringify(msg)), async () => {}), /checked/);
});
