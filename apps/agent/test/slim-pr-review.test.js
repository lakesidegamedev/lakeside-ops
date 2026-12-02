"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createPrReviewer } = require("../lib/slim/pr-review");
const { createStaffReply } = require("../lib/slim/staff-mentions");

const request = {
  access: "engineering", developmentChannel: true, channelId: "dev", messageId: "7",
  content: "Can you review and prepare for staging https://github.com/lakesidegamedev/AHDGame/pull/7929",
};

test("a developer's actual Discord PR request reaches the review, a moderator still gets a reply, and explicit tickets win", async () => {
  const calls = [];
  const reply = createStaffReply({
    ticketForChannel: () => 0,
    readTicket: async (number) => ({ number }),
    enqueue: async () => "queued",
    answerGameplay: () => assert.fail("This is not a gameplay question"),
    reviewPullRequest: async (message) => { calls.push(message); return "Actual review"; },
  });
  assert.equal(await reply(request), "Actual review");
  assert.match(await reply({ ...request, access: "moderation" }), /available to developers and admins/);
  assert.match(await reply({ ...request, content: request.content + " for ticket #1939" }), /queued.*1939/);
  assert.deepEqual(calls, [request]);
});

test("Keir reads the exact diff, requires the staging verdict, posts a GitHub review once, and returns its receipt", async () => {
  const head = "a".repeat(40);
  const receipts = [];
  const github = [];
  const repo = "lakesidegamedev/AHDGame";
  const run = createPrReviewer({
    cfg: { gameRepoSlug: repo, stateDir: "/tmp", wakeTimeoutMs: 123456 },
    assertLive: () => {},
    adapters: {
      githubGet: async (url) => {
        if (url.endsWith("/check-runs?per_page=100")) return { check_runs: [
          { id: 8, name: "verify", conclusion: "failure" },
        ] };
        assert.match(url, /pulls\/7929$/);
        return { head: { sha: head }, state: "open" };
      },
      githubPages: async (url) => url.includes("/reviews?") ? receipts : [{ filename: "src/index.ts", patch: "+throw Error()" }],
      githubJobFailure: async (_repo, job) => { assert.equal(job, 8); return "FAIL guard"; },
      githubReview: async (review) => {
        github.push(review);
        const receipt = { user: { login: "keir-bot" }, commit_id: head, body: review.body, html_url: "https://github.com/lakesidegamedev/AHDGame/pull/7929#pullrequestreview-1" };
        receipts.push(receipt);
        return receipt;
      },
    },
    toolServer: { open: async ({ tools }) => {
      const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool.handler]));
      await assert.rejects(byName.post_review({ review: "Long enough review paragraph.\n\nVerdict: needs changes" }), /Read the changed code/);
      assert.match((await byName.read_pr_file({ file: "src/index.ts" })).text, /throw Error/);
      assert.equal(await byName.read_failed_check({ name: "verify" }), "FAIL guard");
      await assert.rejects(byName.post_review({ review: "This proposal should be approved for staging.\n\nVerdict: looks good" }), /Required checks/);
      await byName.post_review({ review: "Staging is blocked. The added throw in src/index.ts fails the guard.\n\nVerdict: needs changes" });
      return { close() {} };
    } },
    sessions: { wake: async ({ timeoutMs }) => { assert.equal(timeoutMs, 123456); } },
  });
  assert.match(await run(request), /pullrequestreview-1/);
  assert.match(await run(request), /pullrequestreview-1/);
  assert.equal(github.length, 1);
  assert.equal(github[0].head, head);
  await assert.rejects(run({ ...request, access: "moderation" }), /Developer access is required/);
});
