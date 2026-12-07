"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const { projectBranch } = require("../lib/slim/project-github");
const { unsupportedPr } = require("../lib/slim/pr-target");
const { fingerprint } = require("../lib/slim/project-reconsider");
const { developerDiagnostics } = require("../lib/slim/developer-work");

test("a qualified repository survives a shorthand follow-up", () => {
  const quote = "https://github.com/other/product/pull/42";
  assert.match(unsupportedPr("review #42", quote), /other\/product#42/);
  assert.match(
    unsupportedPr("commit these changes", quote),
    /other\/product#42/,
  );
  assert.equal(unsupportedPr("review AHDGame PR #12", quote), null);
});

test("discovered economy records use a bounded active-world query and fresh authority", async () => {
  let authorized = true;
  const calls = [];
  const adapters = {
    mcpCall: async (s, n, a) => {
      calls.push(a);
      return {
        ok: true,
        docs:
          a.collection === "gameState"
            ? [{ worldEpochId: "active", currentTurn: 439 }]
            : [{ turn: 435 }],
      };
    },
  };
  const tools = developerDiagnostics({
    adapters,
    check: async () => {},
    productionCheck: async () => {
      if (!authorized) throw Error("role revoked");
    },
  });
  assert.equal(
    (
      await tools[0].handler({ server: "heal-ops", tool: "heal_query" })
    )[0].inputSchema.properties.collection.enum.includes(
      "producerMarketOutcomes",
    ),
    true,
  );
  const read = (args) =>
    tools[1].handler({ server: "heal-ops", tool: "heal_query", args });
  assert.deepEqual(
    await read({
      collection: "producerMarketOutcomes",
      fields: ["turn"],
      fromTurn: 435,
      toTurn: 439,
    }),
    [{ turn: 435 }],
  );
  assert.deepEqual(calls.at(-1).filter, {
    worldEpoch: "active",
    turn: { $gte: 435, $lte: 439 },
  });
  const corpId = "a".repeat(24);
  await read({ collection: "financialTxLog", corporationId: corpId, transactionType: "defence_contract_payment",
    fromTurn: 435, toTurn: 439, fields: ["turn", "meta.netMargin"] });
  assert.deepEqual(calls.at(-1).filter, { turn: { $gte: 435, $lte: 439 }, subjectType: "corporation",
    subjectId: { $oid: corpId }, type: "defence_contract_payment" });
  assert.deepEqual(calls.at(-1).projection, { turn: 1, "meta.netMargin": 1, _id: 0 });
  await assert.rejects(read({ collection: "corporationHistory" }), /corporation ID/);
  await assert.rejects(read({ collection: "players" }), /listed/);
  await assert.rejects(
    read({ collection: "gameState", fields: ["password"] }),
    /fields/,
  );
  authorized = false;
  await assert.rejects(read({ collection: "gameConfig" }), /revoked/);
});

test("merged PRs supersede stale GitHub waits, but personal choices remain parked", async () => {
  const cfg = { gameRepoSlug: "game/repo" };
  const a = {
    githubGet: async (route) =>
      route.includes("check-runs")
        ? { check_runs: [] }
        : {
            merged: true,
            base: { ref: "development" },
            head: { sha: "a", ref: "b" },
          },
  };
  const wait = {
    outcome: "Fix PR #8238",
    body: "This worker has no GitHub PR or branch tools.",
  };
  assert.ok(await fingerprint(wait, cfg, a));
  assert.equal(
    await fingerprint(
      { ...wait, body: "Which conflict of interest should the author select?" },
      cfg,
      a,
    ),
    null,
  );
});

test("a restored forensic read can resume an existing developer investigation", async () => {
  const wait = { body: "read_diagnostic cannot reach gamestate trace_corp. Let me know after deploy.", waitFor: "human" };
  const cfg = { gameRepoSlug: "game/repo" };
  const adapters = { mcpList: async () => [{ name: "trace_corp" }, { name: "trace_sector" }] };
  assert.equal(await fingerprint(wait, cfg, adapters, null, async () => false), null);
  assert.match(await fingerprint(wait, cfg, adapters, null, async () => true), /^[a-f0-9]{64}$/);
});

test("a project commit updates only the requested existing fork head and verifies the new revision", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keir-fixture-pr-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const src = path.join(dir, "source"),
    remote = path.join(dir, "remote.git");
  const run = (args) =>
    execFileSync("git", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  run(["init", "-b", "development", src]);
  fs.mkdirSync(path.join(src, "node_modules"));
  fs.writeFileSync(path.join(src, ".gitignore"), "node_modules\n");
  fs.writeFileSync(path.join(src, "file"), "before\n");
  run(["-C", src, "add", "file", ".gitignore"]);
  run([
    "-C",
    src,
    "-c",
    "user.name=test",
    "-c",
    "user.email=t@example.org",
    "commit",
    "-m",
    "initial",
  ]);
  run(["clone", "--bare", src, remote]);
  const head = run(["-C", src, "rev-parse", "HEAD"]);
  for (const ref of ["refs/pull/9/head", "refs/heads/feature"])
    run(["--git-dir=" + remote, "update-ref", ref, head]);
  let writable = true;
  const repo = "game/repo",
    fork = "author/repo";
  const gh = async () =>
    JSON.stringify({
      html_url: "https://github.com/game/repo/pull/9",
      state: "open",
      maintainer_can_modify: writable,
      base: { ref: "development", sha:run(["--git-dir="+remote,"rev-parse","development"]), repo: { full_name: repo } },
      head: {
        ref: "feature",
        repo: { full_name: fork, default_branch: "development" },
        sha: run(["--git-dir=" + remote, "rev-parse", "feature"]),
      },
    });
  const git = async (args, options) =>
    execFileSync(
      "git",
      args.map((a) =>
        [repo, fork].some((s) => a === "https://github.com/" + s + ".git")
          ? remote
          : a,
      ),
      {
        cwd: options?.cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
  const broker = projectBranch({
    cfg: { gameRepoSlug: repo, worktreeRoot: dir, gameRepo: src },
    gh,
    git,
    credentials: async () => ({}),
  });
  const input = {
    ticket: 2 ** 52 + 12,
    number: 9,
    head,
    title: "fix: requested change",
  };
  const view = await broker.prepare(input);
  assert.equal(
    fs.readFileSync(path.join(view.tree, "file"), "utf8"),
    "before\n",
  );
  fs.writeFileSync(path.join(view.tree, "file"), "after\n");
  writable = false;
  await assert.rejects(
    broker.publish(input, async () => {}),
    /disabled maintainer edits/,
  );
  writable = true;
  await assert.rejects(
    broker.publish(input, async () => {
      throw Error("role revoked");
    }),
    /role revoked/,
  );
  const receipt = await broker.publish(input, async () => {});
  assert.equal(run(["--git-dir=" + remote, "rev-parse", "feature^"]), head);
  assert.equal(
    run(["--git-dir=" + remote, "rev-parse", "feature"]),
    receipt.commit,
  );
  assert.equal(run(["--git-dir=" + remote, "show", "feature:file"]), "after");
  assert.equal(run(["--git-dir=" + remote, "rev-parse", "development"]), head);
  await assert.rejects(
    broker.publish(input, async () => {}),
    /revision changed/,
  );
  fs.writeFileSync(path.join(src,"file"),"new base\n");
  run(["-C",src,"add","file"]);
  run(["-C",src,"-c","user.name=test","-c","user.email=test@example.test","commit","-m","Base update"]);
  run(["-C",src,"push",remote,"development"]);
  run(["--git-dir="+remote,"update-ref","refs/pull/9/head",receipt.commit]);
  const baseHead=run(["-C",src,"rev-parse","HEAD"]);
  const merge={...input,head:receipt.commit,baseHead};
  const mergedView=await broker.prepare(merge);
  assert.deepEqual(mergedView.conflicts,["file"]);
  await assert.rejects(broker.publish(merge,async()=>{}));
  fs.writeFileSync(path.join(mergedView.tree,"file"),"after and new base\n");
  const merged=await broker.publish(merge,async()=>{});
  assert.equal(run(["--git-dir="+remote,"show","-s","--format=%P",merged.commit]),receipt.commit+" "+baseHead);
  assert.equal(run(["--git-dir="+remote,"rev-parse","development"]),baseHead);

});

test("service credential failures do not ask developers to grant approval and resume on verified capability",async()=>{
  const {credentialNeed,noticeText}=require("../lib/slim/project-access");
  const cfg={gameRepoSlug:"org/game"};
  for(const body of ["Keir's PAT lacks the workflow scope. Reply to continue.","Blocked by a GitHub permission boundary: the Personal Access Token lacks the workflow scope."]) {
    assert.equal(credentialNeed(body),"workflow");
    assert.equal(noticeText({id:"old",kind:"question",body}).question,null);
    assert.doesNotMatch(noticeText({kind:"question",body}).content,/reply to this message/i);
    const wait={body,notice:"old",waitFor:"human",outcome:"Upgrade the action"};
    assert.equal(await fingerprint(wait,cfg,{projectAccessReady:async()=>false}),null);
    assert.ok(await fingerprint(wait,cfg,{projectAccessReady:async need=>need==="workflow"}));
  }
  assert.equal(noticeText({id:"choice",kind:"question",body:"Which release date do you prefer?"}).question,"choice");
});

test("a named post-merge workflow wakes only after its verified run finishes",async()=>{
  const url="https://github.com/org/game/actions/runs/312";
  const wait={waitFor:"github",body:"Waiting for GitHub workflow "+url+"\nChecking integration.",outcome:"Upgrade the repository tooling."};
  let status="queued";
  const a={readRepositoryRecords:async(repo,route)=>{
    assert.equal(repo,"org/game");assert.equal(route,"actions/runs/312");
    return {id:312,html_url:url,status,head_sha:"abc",run_attempt:1,conclusion:status==="completed"?"failure":null};
  }};
  const cfg={gameRepoSlug:"org/game"};
  assert.equal(await fingerprint(wait,cfg,a),null);
  status="completed";
  assert.ok(await fingerprint(wait,cfg,a));
  assert.equal(await fingerprint({...wait,body:wait.body.replace("org/game","external/repo")},cfg,a),null);
  assert.equal(require("../lib/slim/project-access").noticeText({kind:"question",body:wait.body,id:"notice"}).question,null);
});
