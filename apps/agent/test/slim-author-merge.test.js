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
  let liveChecks = 0;
  let otherAdmin = false;
  const assignments = [];
  const adapters = createLiveAdapters({ cfg, gh: async (args, options) => {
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
});

test("a pending merge request only follows the originally requested commit", async () => {
  let sha = "a".repeat(40);
  let attempts = 0;
  const reviewer = createPrReviewer({ cfg: { gameRepoSlug: "lakesidegamedev/AHDGame" }, authorForMerge: () => "123",
    adapters: { githubGet: async () => ({ head: { sha }, user: { id: 123 }, base: { ref: "development" }, state: "open" }),
      mergeToDevelopment: async () => { attempts++; return { retry: true, note: "Waiting for verify." }; } } });
  const message = { access: "engineering", content: "<@123> merge it", replyToKeir: true, replyContext: "#42 is ready.", at: new Date().toISOString() };
  await assert.rejects(reviewer(message, async () => {}), { waitingForChecks: true });
  sha = "b".repeat(40);
  assert.match(await reviewer(JSON.parse(JSON.stringify(message)), async () => {}), /changed after your merge request/);
  assert.equal(attempts, 1);
});
