"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createGitHubReview } = require("./github-pr-review");

const url = "https://github.com/lakesidegamedev/AHDGame/pull/42";
const head = "b".repeat(40);
const base = "a".repeat(40);
const path = "src/loan terms.ts";

function fixture({ moved = false, patch = "+repay()", failed = false, now } = {}) {
  const calls = [];
  let reads = 0;
  const review = createGitHubReview({
    organization: "lakesidegamedev", now,
    async fetchImpl(target) {
      calls.push(target);
      const route = new URL(target);
      if (route.pathname.endsWith("/files")) return Response.json([{ filename: path, status: "modified", patch, additions: 1, deletions: 0 }]);
      if (route.pathname.endsWith("/reviews")) return Response.json([{ commit_id: head, body: "Prior findings" }]);
      if (route.pathname.endsWith("/check-runs")) return Response.json({ check_runs: [{
        id: 21, name: "verify", conclusion: failed ? "failure" : "success", output: { annotations_count: 2 }
      }] });
      if (route.pathname.endsWith("/check-runs/21/annotations")) return Response.json([
        { annotation_level: "failure", path: ".github", message: "Process exited" },
        { annotation_level: "failure", path, start_line: 7, message: "Incorrect result" }
      ]);
      if (route.pathname.includes("/contents/")) {
        assert.equal(route.pathname, "/repos/lakesidegamedev/AHDGame/contents/src/loan%20terms.ts");
        assert.equal(route.searchParams.get("ref"), head);
        return Response.json({ type: "file", encoding: "base64", content: Buffer.from("source").toString("base64") });
      }
      reads++;
      return Response.json({ html_url: url, title: "PR", state: "open", changed_files: 1,
        base: { sha: base, ref: "development" }, head: { sha: moved && reads > 1 ? base : head } });
    }
  });
  return { review, calls };
}

test("reads exact PR commits and reuses the bounded diff snapshot", async () => {
  const { review, calls } = fixture();
  const overview = await review.overview(url);
  assert.equal(overview.head, head);
  assert.equal(overview.checks[0].conclusion, "success");
  assert.deepEqual(overview.files.map(file => file.path), [path]);
  assert.match((await review.changes(url, head, [path])).text, /\+repay\(\)/);
  assert.equal(calls.filter(call => call.includes("/files")).length, 1);
  assert.equal((await review.source(url, head, path)).text, "source");
});

test("includes actionable failure annotations with the PR checks", async () => {
  const { review } = fixture({ failed: true });
  const summary = await review.overview(url);
  assert.deepEqual(summary.checks[0].failures, [{ path, line: 7, message: "Incorrect result" }]);
});

test("rejects a head that moves during diff collection", async () => {
  const { review } = fixture({ moved: true });
  await assert.rejects(review.changes(url, head), /head changed/);
});

test("rejects unrelated repos, traversal and unknown diff paths", async () => {
  const { review, calls } = fixture();
  await assert.rejects(review.overview("https://github.com/stranger/repo/pull/42"), /configured organization/);
  assert.deepEqual(calls, []);
  await assert.rejects(review.source(url, head, "../secret"), /repository-relative/);
  await assert.rejects(review.changes(url, head, ["not-a-change"]), /No changed file/);
  assert.equal(calls.some(call => call.includes("/contents/")), false);
});


test("records complete diff delivery for the exact Discord request and comparison", async () => {
  let timestamp = Date.now();
  const { review } = fixture({ patch: "+repay()\n".repeat(6000), now: () => timestamp });
  const requestId = "333333333333333333";
  await review.overview(url);
  assert(!review.hasReadChanges(url, head, base, requestId));
  await review.changes(url, head, [path], 0, requestId);
  assert(!review.hasReadChanges(url, head, base, requestId));
  let page = await review.changes(url, head, undefined, 0, requestId);
  assert(!review.hasReadChanges(url, head, base, requestId));
  while (page.next !== null) {
    page = await review.changes(url, head, undefined, page.next, requestId);
  }
  assert(review.hasReadChanges(url, head, base, requestId));
  timestamp += 31 * 60_000;
  assert(review.hasReadChanges(url, head, base, requestId));
  assert(!review.hasReadChanges(url, head, base, "444444444444444444"));
  assert(!review.hasReadChanges(url, head, head, requestId));
});

test("private PR snapshots require verified Developer access on every read", async () => {
  const requestId = "333333333333333333";
  const privateUrl = url.replace("AHDGame", "lakeside-platform");
  const review = createGitHubReview({
    organization: "lakesidegamedev",
    async authorizeRead(id) {
      if (id !== requestId) throw new Error("Developer access required");
      return "fixture";
    },
    async fetchImpl(target, { headers }) {
      if (headers.Authorization !== "Bearer fixture") return Response.json({}, { status: 404 });
      if (target.includes("/files?")) return Response.json([{ filename: path, patch: "+repay()" }]);
      return Response.json({ html_url: privateUrl, changed_files: 1, base: { sha: base }, head: { sha: head } });
    }
  });
  assert.match((await review.changes(privateUrl, head, undefined, 0, requestId)).text, /repay/);
  await assert.rejects(review.changes(privateUrl, head), /404/);
  await assert.rejects(review.changes(privateUrl, head, undefined, 0, "444444444444444444"), /Developer access required/);
});
