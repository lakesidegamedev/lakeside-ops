"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createProjectWorker } = require("../lib/slim/project-worker");

test("Keir claims an attachment request, opens a draft and finishes that assignment", async t => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "keir-project-"));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const origin = { channel: "dev", developer: "ben", message: "1577782906896777269" };
  const draft = "https://github.com/lakesidegamedev/AHDGame/pull/42";
  const methods = [];
  let tools;
  const worker = createProjectWorker({
    cfg: { stateDir, gameRepo: stateDir },
    channel: "dev", developers: new Set(["ben"]), mayAct: () => true,
    call: async (method, input) => {
      methods.push(method);
      if (method === "claim") return { id: "1ddd905b-a487-44b0-a10d-ea6c64aa5d4e", claim: "lease", origin, expires: Date.now() + 100000 };
      if (method === "finish") assert.equal(input.evidence, draft);
    },
    discord: async (_method, route) => route.includes("?before=") ? [] : ({ author: { id: "ben" }, content: "Prepare a patch", attachments: [{ filename: "message.txt" }] }),
    readFile: async () => "Use recent price movement to measure the brake.",
    adapters: {
      projectPullRequest: async () => null,
      githubGet: async route => route.includes("check-runs") ? {check_runs:[]} : {
        head:{sha:"a".repeat(40),ref:"feature"},base:{ref:"development"},state:"open",draft:true,html_url:draft,
      },
      openPr: async input => { assert.equal(input.draft, true); return { url: draft }; },
    },
    toolServer: { open: async args => { tools = args.tools; return { close() {} }; } },
    sessions: { wake: async args => {
      assert.match(args.prompt, /Use recent price movement/);
      assert(tools.find(tool => tool.name === "workspace_command"));
      await tools.find(tool => tool.name === "publish_patch").handler({ title: "fix: use price momentum", body: "Patch", tests: "Focused tests passed." });
      await assert.rejects(tools.find(t=>t.name==="finish_project").handler({summary:"Done."}),/Inspect the current PR/);
      await tools.find(t=>t.name==="read_project_pr").handler({number:42});
      await tools.find(t=>t.name==="finish_project").handler({summary:"Opened and verified the requested draft."});
    } },
    log: error => assert.fail(error),
  });
  await worker.tick();
  assert.deepEqual(methods, ["claim", "checkpoint", "finish"]);
});

test("a developer can discover and publish both halves of an unfamiliar feature in one assignment", async t => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(),"keir-cross-repo-"));
  t.after(() => fs.rmSync(stateDir,{recursive:true,force:true}));
  const origin = {channel:"dev",developer:"larry",message:"1578921950372307005"};
  const cfg = {stateDir,gameRepo:stateDir,gameRepoSlug:"studio/backend"};
  let role = true, result, tools;
  const published = [];
  function adapters(repo) {
    return {
      projectPullRequest: async () => null,
      openPr: async () => { published.push(repo); return {url:"https://github.com/"+repo+"/pull/3"}; },
      githubGet: async route => route.includes("check-runs") ? {check_runs:[]} : {
        head:{sha:"a".repeat(40),ref:"feature"},base:{ref:"main"},state:"open",html_url:"https://github.com/"+repo+"/pull/3",
      },
    };
  }
  const secondary = "studio/client";
  const worker = createProjectWorker({
    cfg, channel:"dev", developers:new Set(["larry"]), mayAct:()=>true, productionRole:async()=>role,
    adapters:{...adapters(cfg.gameRepoSlug),organizationRepositories:async()=>[cfg.gameRepoSlug,secondary],
      forProjectRepository:async slug=>{assert.equal(slug,secondary);return {cfg:{...cfg,gameRepoSlug:slug},adapters:adapters(slug),gitView:()=>null};}},
    call:async(method,args)=>{
      if(method==="claim") return {id:"7b41f6cb-5f2d-4531-a580-b13bfae08bc6",claim:"test",origin,expires:Date.now()+60000};
      if(method==="finish") result=args;
    },
    discord:async(_,route)=>route.includes("?before=") ? [] : {author:{id:"larry"},content:"Show how our customers' standings change over time."},
    toolServer:{open:async args=>{tools=Object.fromEntries(args.tools.map(t=>[t.name,t.handler]));return {close(){}};}},
    sessions:{wake:async()=>{
      assert.deepEqual((await tools.list_project_repositories({})).repositories,[cfg.gameRepoSlug,secondary]);
      for(const repository of [cfg.gameRepoSlug,secondary]){
        await tools.publish_patch({repository,title:"Show historical standings",body:"Display previous observations.",tests:"Focused checks passed."});
        await tools.read_project_pr({repository,number:3});
      }
      role=false;
      await assert.rejects(tools.read_project_pr({repository:secondary,number:3}),/authority|access/i);
      role=true;
      await tools.finish_project({summary:"Both drafts are ready."});
    }},
    log:error=>assert.fail(error),
  });
  await worker.tick();
  assert.deepEqual(published,[cfg.gameRepoSlug,secondary]);
  assert.equal(result.evidence,"https://github.com/studio/client/pull/3");
});

test("an already merged standalone request returns the GitHub receipt before requesting confirmation again", async t => {
  const stateDir=fs.mkdtempSync(path.join(os.tmpdir(),"keir-merged-"));
  t.after(()=>fs.rmSync(stateDir,{recursive:true,force:true}));
  const origin={channel:"dev",developer:"ben",message:"1578621917420724396"};
  let result;
  const worker=createProjectWorker({
    cfg:{stateDir,gameRepo:stateDir,gameRepoSlug:"game/repo"},channel:"dev",developers:new Set(["ben"]),mayAct:()=>true,
    discord:async()=>({author:{id:"ben"},content:"Go ahead and merge PR #8087"}),
    adapters:{githubGet:async route=>route.includes("check-runs")?{check_runs:[]}:{merged:true,merged_at:"2026-12-05T10:00:00Z",merge_commit_sha:"b".repeat(40),state:"closed",base:{ref:"development"},head:{sha:"a".repeat(40),ref:"feature"},html_url:"https://github.com/game/repo/pull/8087"}},
    call:async(method,args)=>{if(method==="claim") return {id:"1ddd905b-a487-44b0-a10d-ea6c64aa5d4e",claim:"ok",expires:Date.now()+60000,origin}; if(method==="finish") result=args;},
    log:e=>assert.fail(e),
  });
  await worker.tick();
  assert.match(result.summary,/merged into development/);
  assert.match(result.summary,/bbbbbbbb/);
  assert.equal(result.evidence,"https://github.com/game/repo/pull/8087");
});

test("an assigned merge stays with Keir until GitHub confirms it", async t => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "keir-merge-wait-"));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const url = "https://github.com/studio/repo/pull/42";
  const head = "a".repeat(40), commit = "b".repeat(40);
  let tools, wait, finish, ready = false, merged = false;
  const worker = createProjectWorker({
    cfg: { stateDir, gameRepo: stateDir, gameRepoSlug: "studio/repo" },
    channel: "dev", developers: new Set(["requester"]), mayAct: () => true,
    productionRole: async () => true,
    call: async (method, args) => {
      if (method === "claim") return { id: "1ddd905b-a487-44b0-a10d-ea6c64aa5d4e", claim: "lease",
        origin: { channel: "dev", developer: "requester", message: "1577782906896777269" }, expires: Date.now() + 100000 };
      if (method === "question") wait = args;
      if (method === "finish") finish = args;
    },
    discord: async (_, route) => route.includes("?before=") ? [] : {
      author: { id: "requester" }, content: "Merge it. It's your PR.", referenced_message: { content: url },
    },
    adapters: {
      projectPullRequest: async () => null,
      githubGet: async route => route.includes("check-runs") ? { check_runs: [] } : {
        head: { sha: head, ref: "feature" }, base: { ref: "development" }, state: merged ? "closed" : "open",
        mergeable_state: ready ? "clean" : "blocked", html_url: url, merged, merge_commit_sha: merged ? commit : null,
      },
      mergeProjectPr: async (number, revision, verify) => {
        assert.equal(number, 42);
        assert.equal(revision, head);
        await verify();
        merged = true;
        return { merged, commit };
      },
    },
    toolServer: { open: async args => { tools = Object.fromEntries(args.tools.map(t => [t.name, t.handler])); return { close() {} }; } },
    sessions: { wake: async () => {
      await tools.read_project_pr({ number: 42 });
      await assert.rejects(tools.finish_project({ summary: "The PR is open." }), /merge.*outstanding/i);
      const result = await tools.park_project({ question: "Can you merge the PR directly?", waitFor: "human" });
      if (ready) {
        assert.deepEqual(result, { merged: true, commit });
        await tools.read_project_pr({ number: 42 });
        await tools.finish_project({ summary: "Merged and verified." });
      }
    } },
    log: error => assert.fail(error),
  });
  await worker.tick();
  assert.equal(wait.waitFor, "github");
  assert.match(wait.body, /https:\/\/github\.com\/studio\/repo\/pull\/42/);
  assert.doesNotMatch(wait.body, /Can you merge/);
  assert.equal(merged, false);
  assert.equal(finish, undefined);
  const { fingerprint } = require("../lib/slim/project-reconsider");
  const observed = await fingerprint({ ...wait, outcome: "Merge it." }, { gameRepoSlug: "studio/repo" }, {
    githubGet: async route => route.includes("check-runs") ? { check_runs: [] } : {
      head: { sha: "a".repeat(40), ref: "feature" }, base: { ref: "development" }, state: "open", html_url: url,
    },
  });
  assert.match(observed, /^[a-f0-9]{64}$/);
  ready = true;
  await worker.tick();
  assert.equal(merged, true);
  assert.equal(finish.summary, "Merged and verified.");
});

test("a workflow discovered in a second repository resumes the original assignment", async () => {
  const {fingerprint} = require("../lib/slim/project-reconsider");
  const url = "https://github.com/studio/client/actions/runs/24";
  const wait = {waitFor:"github",outcome:"Show what changed between turns",body:"Waiting for GitHub workflow "+url+"\nVerifying the chart build."};
  let status = "in_progress";
  const scoped = async slug => {
    assert.equal(slug,"studio/client");
    return {readRepositoryRecords:async(repo,route)=>{
      assert.equal(repo,slug);
      assert.equal(route,"actions/runs/24");
      return {id:24,html_url:url,status,head_sha:"a".repeat(40),conclusion:status==="completed"?"success":null};
    }};
  };
  const cfg = {gameRepoSlug:"studio/api"};
  assert.equal(await fingerprint(wait,cfg,{},scoped),null);
  status = "completed";
  assert.match(await fingerprint(wait,cfg,{},scoped),/^[a-f0-9]{64}$/);
});

test("Discord approval resumes a developer's repair without another model session", async t => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "keir-game-repair-"));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const origin = { channel: "dev", developer: "developer", message: "1577782906896777269" };
  const question = "Approve this exact live repair?";
  let answers = [], tools, parked, finished, wakes = 0;
  const worker = createProjectWorker({
    cfg: { stateDir, gameRepo: stateDir, gameRepoSlug: "studio/game" }, channel: "dev", developers: new Set(),
    developerOrigin: async () => true, productionRole: async () => true, mayAct: () => true,
    discord: async (_, route) => route.includes("?before=") ? [] : { author: { id: origin.developer }, content: "Clear the obsolete divestiture order." },
    call: async (method, args) => {
      if (method === "claim") return { id: "1ddd905b-a487-44b0-a10d-ea6c64aa5d4e", claim: "lease", origin, answers, expires: Date.now() + 100000 };
      if (method === "question") parked = args;
      if (method === "finish") finished = args;
    },
    adapters: { projectPullRequest: async () => null },
    gameRepairs: {
      prepare: async context => { await context.verify(); return { question, waitFor: "human" }; },
      resume: async context => {
        if (!context.task.answers.length) return null;
        await context.verify();
        assert.deepEqual(context.task.answers, [{ question, answer: "Approve" }]);
        return { summary: "Verified the repaired record.", evidence: context.source };
      },
    },
    toolServer: { open: async args => { tools = Object.fromEntries(args.tools.map(tool => [tool.name, tool.handler])); return { close() {} }; } },
    sessions: { wake: async () => { wakes++; await tools.prepare_game_repair({}); } },
    log: error => assert.fail(error),
  });
  await worker.tick();
  assert.equal(parked.body, question);
  answers = [{ question, answer: "Approve" }];
  await worker.tick();
  assert.equal(wakes, 1);
  assert.equal(finished.summary, "Verified the repaired record.");
});

test("Discord project notices show the result once and keep machine waits out of human questions", () => {
  const {noticeText} = require("../lib/slim/project-access");
  const url = "https://github.com/studio/client/pull/42";
  assert.equal(noticeText({kind:"result",body:"Both changes are ready. "+url+"\nEvidence: "+url}).content,"Both changes are ready. "+url);
  const waiting = noticeText({kind:"question",waitFor:"github",body:"Waiting for a check at commit aabbcc."});
  assert.equal(waiting.question,null);
  assert.doesNotMatch(waiting.content,/aabbcc/);
});
