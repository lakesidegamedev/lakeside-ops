"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { slimConfig } = require("../lib/slim/config");
const { buildTools } = require("../lib/slim/tools");
const S = require("../lib/slim/state");

function makeCtx(adapters = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keir-slim-exec-"));
  const store = S.createFileStore(dir);
  const now = Date.parse("2026-12-02T16:30:00.000Z");
  return {
    store,
    now,
    ctx: {
      ticket: 1950,
      store,
      cfg: { ownerNames: ["Owner"], ownerPrivateNames: [] },
      killSwitch: { state: () => ({ engaged: false }) },
      now: () => now,
      playerNames: () => ["Tester"],
      effects: [],
      ruleHits: [],
      adapters,
    },
  };
}

test("slimConfig exposes codingRepos for AHDGame, ask-site, AHDClient, and ahd-docs", () => {
  const cfg = slimConfig({ KEIR_SLIM_MODE: "replay", KEIR_SLIM_GAME_REPO: "/tmp/game" });
  assert.equal(cfg.codingRepos.AHDGame.base, "development");
  assert.equal(cfg.codingRepos["ask-site"].slug, "lakesidegamedev/ask");
  assert.equal(cfg.codingRepos["ask-site"].base, "main");
  assert.equal(cfg.codingRepos.AHDClient.slug, "lakesidegamedev/AHDClient");
  assert.equal(cfg.codingRepos["ahd-docs"].base, "master");
});

test("execute_approved_heal enforces owner approval and one-shot execution", async () => {
  const calls = [];
  const { store, now, ctx } = makeCtx({
    executeApprovedHeal: async (a) => { calls.push(a); return { ok: true, runId: "hr-1" }; },
  });
  let state = store.load(ctx.ticket);
  const { state: s1, approval: comp } = S.addApproval(state, "compensation", { summary: "Pay $1M" }, now);
  store.save(s1);

  const tools = buildTools(ctx);
  const execHeal = tools.find((t) => t.name === "execute_approved_heal");

  // Pending approval must be refused.
  await assert.rejects(() => execHeal.handler({ approval_id: comp.id, tool: "heal_compensate_apply", args: { token: "t1" } }), /does not authorize/);

  // Once approved, executes exactly once.
  const { state: s2 } = S.answerApproval(store.load(ctx.ticket), comp.id, { status: "approved", text: "Approved", by: "owner" }, now + 1000);
  store.save(s2);
  const res = await execHeal.handler({ approval_id: comp.id, tool: "heal_compensate_apply", args: { token: "t1" } });
  assert.equal(res.executed, true);
  assert.equal(calls.length, 1);

  // Second call on same approval must be refused.
  await assert.rejects(() => execHeal.handler({ approval_id: comp.id, tool: "heal_compensate_apply", args: { token: "t1" } }), /already executed/);
});

test("execute_approved_promote enforces promote approval and one-shot execution", async () => {
  const calls = [];
  const { store, now, ctx } = makeCtx({
    executeApprovedPromote: async (a) => { calls.push(a); return { triggered: true, pr: 7946, actions: ["triggered ahd-auto-promote.service"] }; },
  });
  const { state: s1, approval: prom } = S.addApproval(store.load(ctx.ticket), "promote", { summary: "Put live: cap fix" }, now);
  store.save(s1);

  const tools = buildTools(ctx);
  const execPromote = tools.find((t) => t.name === "execute_approved_promote");

  await assert.rejects(() => execPromote.handler({ approval_id: prom.id, pr: "7946" }), /does not authorize/);

  const { state: s2 } = S.answerApproval(store.load(ctx.ticket), prom.id, { status: "approved", text: "Yes", by: "owner" }, now + 1000);
  store.save(s2);
  const res = await execPromote.handler({ approval_id: prom.id, pr: "7946" });
  assert.equal(res.executed, true);
  assert.equal(calls.length, 1);

  await assert.rejects(() => execPromote.handler({ approval_id: prom.id, pr: "7946" }), /already executed/);
});

test("open_pr and prepare_repo_worktree pass non-AHDGame repo targets through adapters", async () => {
  const seen = { prep: null, dup: null, open: null };
  const { ctx } = makeCtx({
    prepareWorktree: (a) => { seen.prep = a; return { repo: a.repo, slug: "lakesidegamedev/ask", base: "main", path: "/tmp/wt-ask" }; },
    changedFiles: async (_ticket, repo) => [`src/${repo}.ts`],
    duplicatePrs: async (a) => { seen.dup = a; return { strong: [], related: [] }; },
    openPr: async (a) => { seen.open = a; return { opened: true, repo: a.repo, url: "https://github.com/lakesidegamedev/ask/pull/42" }; },
  });
  const tools = buildTools(ctx);
  const prep = tools.find((t) => t.name === "prepare_repo_worktree");
  const openPr = tools.find((t) => t.name === "open_pr");

  const wt = await prep.handler({ repo: "ask-site" });
  assert.equal(wt.repo, "ask-site");
  const pr = await openPr.handler({ repo: "ask-site", title: "fix: handoff link", body: "Fixes Ask handoff link.", tests: "npm test passed" });
  assert.equal(pr.opened, true);
  assert.equal(seen.dup.repo, "ask-site");
  assert.equal(seen.open.repo, "ask-site");
});
