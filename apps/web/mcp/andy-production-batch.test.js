"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createProductionBatchPromoter } = require("./andy-production-batch");

const devHead = "a".repeat(40);
const stagingHead = "b".repeat(40);
const greenChecks = ["verify", "dependency-review", "custom-rules"].map((name, id) => ({
  id: id + 1, name, status: "completed", conclusion: "success"
}));

test("inspectBatch reports ready with commit summaries and distinguishes startup vs manual migrations", async () => {
  let files = [{ filename: "src/app.ts" }, { filename: "src/lib/migrations/registry.ts" }];
  let aheadBy = 3;
  const commits = [
    { commit: { message: "Merge pull request #9670 from lakesidegamedev/fix" } },
    { commit: { message: "feat(politics): add House Apportionment Act (#9671)\n\nDetails" } },
    { commit: { message: "perf(banking): index loan quotes (#9672)" } }
  ];
  const promoter = createProductionBatchPromoter({
    token: "fixture",
    async fetchImpl(target) {
      const route = new URL(target).pathname;
      if (route.endsWith("/branches/development")) {
        return Response.json({ commit: { sha: devHead } });
      }
      if (route.endsWith("/compare/main...development")) {
        return Response.json({ ahead_by: aheadBy, files, commits });
      }
      throw new Error("Unexpected route: " + route);
    }
  });

  const manual = await promoter.inspectBatch();
  assert.deepEqual(manual, {
    status: "ready",
    head: devHead,
    commits: 3,
    summaries: [
      "feat(politics): add House Apportionment Act (#9671)",
      "perf(banking): index loan quotes (#9672)"
    ],
    migrationsPending: true,
    startupMigrations: false,
    filesIncomplete: false
  });

  files = [...files, { filename: "src/lib/migrations/startupMigrations.ts" }];
  const startup = await promoter.inspectBatch();
  assert.equal(startup.migrationsPending, false);
  assert.equal(startup.startupMigrations, true);

  aheadBy = 0;
  files = [];
  assert.deepEqual(await promoter.inspectBatch(), { status: "up_to_date" });
});

test("promoteBatch chains development -> staging -> main in one run with merge commits", async () => {
  let devAheadOfStaging = true;
  let stagingAheadOfMain = false;
  let pr1Merged = false;
  let pr2Merged = false;
  const created = [];
  const merged = [];

  const promoter = createProductionBatchPromoter({
    token: "fixture",
    sleep: async () => {},
    async fetchImpl(target, options = {}) {
      const url = new URL(target);
      const route = url.pathname;
      const method = options.method || "GET";

      if (route.endsWith("/compare/staging...development")) {
        return Response.json({
          ahead_by: devAheadOfStaging ? 2 : 0,
          files: devAheadOfStaging ? [{ filename: "src/a.ts" }] : []
        });
      }
      if (route.endsWith("/compare/main...staging")) {
        return Response.json({
          ahead_by: stagingAheadOfMain ? 2 : 0,
          files: stagingAheadOfMain ? [{ filename: "src/a.ts" }] : []
        });
      }
      if (route.endsWith("/pulls") && method === "GET") {
        return Response.json([]);
      }
      if (route.endsWith("/pulls") && method === "POST") {
        const body = JSON.parse(options.body);
        created.push(body);
        const number = body.base === "staging" ? 101 : 102;
        return Response.json({ number, head: { sha: body.base === "staging" ? devHead : stagingHead } });
      }
      if (route.endsWith("/pulls/101") && method === "GET") {
        return Response.json({ number: 101, state: "open", merged: pr1Merged, mergeable: true, head: { sha: devHead } });
      }
      if (route.endsWith("/pulls/102") && method === "GET") {
        return Response.json({ number: 102, state: "open", merged: pr2Merged, mergeable: true, head: { sha: stagingHead } });
      }
      if (route.endsWith("/check-runs")) {
        return Response.json({ check_runs: greenChecks });
      }
      if (route.endsWith("/pulls/101/merge") && method === "PUT") {
        merged.push({ number: 101, body: JSON.parse(options.body) });
        pr1Merged = true;
        devAheadOfStaging = false;
        stagingAheadOfMain = true;
        return Response.json({ merged: true, sha: stagingHead });
      }
      if (route.endsWith("/pulls/102/merge") && method === "PUT") {
        merged.push({ number: 102, body: JSON.parse(options.body) });
        pr2Merged = true;
        stagingAheadOfMain = false;
        return Response.json({ merged: true, sha: "c".repeat(40) });
      }
      throw new Error("Unexpected request: " + method + " " + route);
    }
  });

  const result = await promoter.promoteBatch({ head: devHead, developer: "333052320252297216" });
  assert.deepEqual(result, { status: "merged", stagingMainPr: 102, migrationsPending: false });
  assert.equal(created.length, 2);
  assert.equal(created[0].head, "development");
  assert.equal(created[0].base, "staging");
  assert.equal(created[1].head, "staging");
  assert.equal(created[1].base, "main");
  assert.deepEqual(merged, [
    { number: 101, body: { sha: devHead, merge_method: "merge" } },
    { number: 102, body: { sha: stagingHead, merge_method: "merge" } }
  ]);
});

test("promoteBatch stops with head_changed if development moved after approval", async () => {
  const newerHead = "d".repeat(40);
  const promoter = createProductionBatchPromoter({
    token: "fixture",
    sleep: async () => {},
    async fetchImpl(target, options = {}) {
      const route = new URL(target).pathname;
      if (route.endsWith("/compare/staging...development")) {
        return Response.json({ ahead_by: 1, files: [{ filename: "src/a.ts" }] });
      }
      if (route.endsWith("/pulls") && (options.method || "GET") === "GET") {
        return Response.json([{ number: 201, head: { sha: newerHead } }]);
      }
      if (route.endsWith("/pulls/201")) {
        return Response.json({ number: 201, state: "open", merged: false, mergeable: true, head: { sha: newerHead } });
      }
      throw new Error("Unexpected route: " + route);
    }
  });

  const result = await promoter.promoteBatch({ head: devHead, developer: "333052320252297216" });
  assert.deepEqual(result, { status: "head_changed" });
});
