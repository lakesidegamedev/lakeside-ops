"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createGitHubReview } = require("./github-pr-review");

const url = "https://github.com/lakesidegamedev/AHDGame/pull/42";
const head = "b".repeat(40);
const base = "a".repeat(40);
const path = "src/loan terms.ts";

function fixture({ moved = false, patch = "+repay()", failed = false } = {}) {
  const calls = [];
  let reads = 0;
  const review = createGitHubReview({
    organization: "lakesidegamedev",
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

test("uses the Platform receipt to distinguish branch merges from production deployment", async () => {
  const places = [
    { kind: "branch", name: "main", contains: true },
    { kind: "live", name: "web", contains: true },
    { kind: "live", name: "worker", contains: false }
  ];
  const review = createGitHubReview({
    organization: "lakesidegamedev",
    productionStatus: async number => ({ repo: "lakesidegamedev/AHDGame", pr: { number, merged: true }, places })
  });
  assert.equal((await review.release(url)).status, "not_live_on_both");
  places[2].contains = true;
  assert.equal((await review.release(url)).status, "live");
  places[2].contains = null;
  assert.equal((await review.release(url)).status, "unavailable");
  assert.equal((await review.release(url.replace("AHDGame", "lakeside-platform"))).status, "unsupported_repository");
});

test("reads the bounded tail of an exact-head Actions job without sending credentials to its download host", async () => {
  const targetJob = 21;
  const review = createGitHubReview({
    organization: "lakesidegamedev", token: "fixture",
    async fetchImpl(target, options) {
      const address = new URL(target);
      if (address.hostname === "actions.example.com") {
        assert.equal(options.headers, undefined);
        return new Response("first line\n" + "x".repeat(33000) + "\nactual failed assertion\n");
      }
      assert.equal(options.headers.Authorization, "Bearer fixture");
      if (address.pathname.endsWith("/logs")) {
        assert.equal(options.redirect, "manual");
        return Response.redirect("https://actions.example.com/logs");
      }
      if (address.pathname.includes("/actions/jobs/")) return Response.json({
        id: targetJob, head_sha: address.pathname.endsWith("/21") ? head : base, name: "test (4)", status: "completed",
        conclusion: "failure", steps: [{ name: "Run tests", conclusion: "failure" }]
      });
      return Response.json({ base: { sha: base }, head: { sha: head } });
    }
  });
  const result = await review.ciLog(url, head, targetJob);
  assert.equal(result.truncated, true);
  assert.equal(result.text, "actual failed assertion\n");
  assert.deepEqual(result.failed_steps, ["Run tests"]);
  await assert.rejects(review.ciLog(url, head, 22), /different PR revision/);
});

test("lists pull requests, reads discussion comments, and filters diffs by prefix", async () => {
  const review = createGitHubReview({
    organization: "lakesidegamedev",
    async fetchImpl(target) {
      const route = new URL(target);
      if (route.pathname === "/repos/lakesidegamedev/AHDGame/pulls" && !route.pathname.endsWith("/42")) {
        return Response.json([{
          number: 99, html_url: url.replace("/42", "/99"), title: "fix: market", state: "open", draft: false,
          user: { login: "alice" }, base: { ref: "development" }, head: { ref: "fix/market", sha: head },
          updated_at: "2026-12-14T00:00:00Z", labels: [{ name: "bug" }]
        }]);
      }
      if (route.pathname.endsWith("/pulls/42/comments")) {
        return Response.json([{
          id: 11, in_reply_to_id: null, user: { login: "rev" }, created_at: "2026-12-14T01:00:00Z",
          commit_id: head, path: "src/a.ts", line: 12, body: "Handle null"
        }]);
      }
      if (route.pathname.endsWith("/issues/42/comments")) {
        return Response.json([{
          id: 12, user: { login: "dev" }, created_at: "2026-12-14T02:00:00Z", body: "Updated"
        }]);
      }
      if (route.pathname.endsWith("/reviews")) return Response.json([]);
      if (route.pathname.endsWith("/files")) {
        return Response.json([
          { filename: "src/lib/a.ts", status: "modified", patch: "+a", additions: 1, deletions: 0 },
          { filename: "messages/en/x.json", status: "modified", patch: "+b", additions: 1, deletions: 0 }
        ]);
      }
      return Response.json({
        html_url: url, title: "PR", state: "open", changed_files: 2,
        base: { sha: base, ref: "development" }, head: { sha: head }
      });
    }
  });
  const list = await review.listPulls("AHDGame", { state: "open", base: "development", limit: 10 });
  assert.equal(list.count, 1);
  assert.equal(list.pulls[0].number, 99);
  assert.deepEqual(list.pulls[0].labels, ["bug"]);

  const disc = await review.discussion(url);
  assert.equal(disc.count, 2);
  const parsed = JSON.parse(disc.text);
  assert.equal(parsed[0].kind, "inline");
  assert.equal(parsed[0].path, "src/a.ts");
  assert.equal(parsed[1].kind, "comment");

  const filtered = await review.changes(url, head, undefined, 0, undefined, {
    path_prefix: "src/",
    exclude_prefixes: ["messages/"]
  });
  assert.equal(filtered.matched_files, 1);
  assert.match(filtered.text, /src\/lib\/a\.ts/);
  assert.doesNotMatch(filtered.text, /messages\/en\/x\.json/);
});
