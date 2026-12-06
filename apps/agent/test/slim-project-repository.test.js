"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const {
  repositoryTarget,
  scopedProject,
} = require("../lib/slim/project-repository");
const { createLiveAdapters } = require("../lib/slim/adapters");
const { createStaffReply } = require("../lib/slim/staff-mentions");

const cfg = {
  gameRepoSlug: "studio/game",
  projectRepositories: ["studio/game", "studio/other"],
};
test("repository selection keeps direct requests and developer replies bound to the named organization repository", () => {
  for (const [text, quote, expected] of [
    [
      "upgrade CodeQL in other using https://github.com/github/codeql-action",
      null,
      "studio/other",
    ],
    ["fix studio/new-client PR #4", null, "studio/new-client"],
    ["please update the tooling in other", null, "studio/other"],
    ["review #4", "https://github.com/studio/other/pull/4", "studio/other"],
    [
      "review studio/game#4",
      "https://github.com/studio/other/pull/4",
      "studio/game",
    ],
    [
      "check the CodeQL action github/codeql-action/init@v4",
      null,
      "studio/game",
    ],
  ])
    assert.equal(repositoryTarget(text, quote, cfg).slug, expected);
  assert.match(
    repositoryTarget("review person/game#2", null, cfg).error,
    /studio/,
  );
  assert.match(
    repositoryTarget("compare studio/one and studio/two", null, cfg).error,
    /Which repository/,
  );
});

test("engineering requests in numbered development channels reach the repository worker before the game reviewer", async () => {
  const reply = createStaffReply({
    developerReply: async (m) =>
      repositoryTarget(m.content, m.replyContext, cfg).slug,
    reviewPullRequest: () => assert.fail("wrong game review"),
    ticketForChannel: () => 0,
  });
  assert.equal(
    await reply({
      access: "engineering",
      developmentChannel: true,
      content: "review studio/foo PR #4",
    }),
    "studio/foo",
  );
});

test("a new repository uses its own default branch, GitHub identity, checkout and PR destination", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keir-org-repo-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const src = path.join(dir, "source"),
    remote = path.join(dir, "remote.git");
  const url = "https://github.com/studio/other.git",
    slug = "studio/other";
  const run = (args, o = {}) =>
    execFileSync("git", args, {
      cwd: o.cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  run(["init", "-b", "trunk", src]);
  fs.writeFileSync(path.join(src, "file"), "first\n");
  run(["-C", src, "add", "file"]);
  run([
    "-C",
    src,
    "-c",
    "user.name=test",
    "-c",
    "user.email=t@example.org",
    "commit",
    "-m",
    "init",
  ]);
  run(["clone", "--bare", src, remote]);
  const envFile = path.join(dir, "reviewer");
  fs.writeFileSync(envFile, "KEIR_GITHUB_TOKEN=test-only\n");
  const ticket = 2 ** 52 + 11;
  let created;
  const gh = async (args, options) => {
    assert.equal(options.env.GH_TOKEN, "test-only");
    if (args.includes("user")) return '{"login":"keir-bot"}';
    if (args.includes("repos/studio/other"))
      return JSON.stringify({
        id: 9,
        full_name: slug,
        name: "other",
        owner: { login: "studio" },
        default_branch: "trunk",
      });
    if (args[0] === "pr" && args[1] === "list") return "[]";
    if (args[0] === "pr" && args[1] === "create") {
      created = args;
      return "https://github.com/studio/other/pull/1";
    }
    assert.fail(JSON.stringify(args));
  };
  const git = async (args, opts) => {
    if (args[0] === "check-ref-format") return run(args);
    assert.equal(opts.env.GH_TOKEN, "test-only");
    if (args.includes("get-url")) return url;
    return run(
      [
        "-c",
        "user.name=test",
        "-c",
        "user.email=t@example.org",
        ...args.map((a) => (a === url ? remote : a)),
      ],
      opts,
    );
  };
  const scope = await scopedProject({
    repository: slug,
    ticket,
    cfg: {
      ...cfg,
      worktreeRoot: dir,
      githubReviewerEnvFile: envFile,
      provider: "agy",
    },
    gh,
    git,
    credentials: async () => ({ env: { GH_TOKEN: "test-only" } }),
    makeAdapters: (options) => createLiveAdapters(options),
  });
  const tree = await scope.checkout();
  assert.equal(run(["-C", tree, "branch", "--show-current"]), "trunk");
  fs.writeFileSync(path.join(tree, "file"), "change\n");
  assert.equal(
    (
      await scope.adapters.openPr({
        ticket,
        draft: true,
        title: "test",
        body: "test",
        tests: "passed",
      })
    ).url,
    "https://github.com/studio/other/pull/1",
  );
  assert.equal(created[created.indexOf("--base") + 1], "trunk");
  assert.equal(created[created.indexOf("-R") + 1], slug);
  assert.equal(
    run(["--git-dir=" + remote, "show", "keir/ticket-" + ticket + ":file"]),
    "change",
  );
  assert.equal(run(["--git-dir=" + remote, "show", "trunk:file"]), "first");
  const author = run([
    "--git-dir=" + remote,
    "log",
    "-1",
    "--format=%an <%ae>",
    "keir/ticket-" + ticket,
  ]);
  assert.equal(author, "keir-bot <keir-bot@users.noreply.github.com>");
  const prTree = fs.mkdtempSync(path.join(dir, "selected-pr-"));
  const lock = JSON.stringify({lockfileVersion:3});
  const lockAt = dir => path.join(dir, "package-lock.json");
  fs.writeFileSync(lockAt(tree),lock);
  fs.mkdirSync(path.join(tree,"node_modules"));
  fs.writeFileSync(lockAt(prTree),lock);
  assert.equal(scope.installedModules(prTree),path.join(tree,"node_modules"));
  fs.writeFileSync(lockAt(prTree),"{}");
  assert.equal(scope.installedModules(prTree),undefined);
  const digest = require("node:crypto").createHash("sha256").update("{}").digest("hex");
  const cached = path.join(dir,"keir-repositories","9","dependencies",digest);
  fs.mkdirSync(path.join(cached,"node_modules"),{recursive:true});
  fs.writeFileSync(lockAt(cached),"{}");
  assert.equal(scope.installedModules(prTree),path.join(cached,"node_modules"));

});

test("the project worker uses the selected repository for checks, delivery and its sandbox", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keir-org-worker-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const origin = {
    channel: "dev",
    developer: "larry",
    message: "1578621917420724396",
  };
  const scoped = {
    projectPullRequest: async () => null,
    githubGet: async (route) => {
      assert.match(route, /^repos\/studio\/other\//);
      if (route.includes("check-runs"))
        return {
          check_runs: [
            { id: 7, name: "lint", status: "completed", conclusion: "success" },
          ],
        };
      if (route.endsWith("/status")) return { statuses: [] };
      return {
        state: "open",
        head: { sha: "a".repeat(40), ref: "feature" },
        base: { ref: "trunk" },
        html_url: "https://github.com/studio/other/pull/42",
      };
    },
    projectCheckNames: async () => ["lint"],
  };
  const base = { ...cfg, stateDir: dir, gameRepo: dir };
  let tools, receipt;
  const worker = require("../lib/slim/project-worker").createProjectWorker({
    cfg: base,
    channel: "dev",
    developers: new Set(["larry"]),
    ownerOrigin: () => true,
    mayAct: () => true,
    adapters: {
      forProjectRepository: async (slug) => {
        assert.equal(slug, "studio/other");
        return {
          cfg: { ...base, gameRepoSlug: slug, projectBase: "trunk" },
          adapters: scoped,
          checkout: () => dir,
          gitView: () => null,
        };
      },
    },
    call: async (method, args) => {
      if (method === "claim")
        return {
          id: "1ddd905b-a487-44b0-a10d-ea6c64aa5d4e",
          claim: "ok",
          expires: Date.now() + 60000,
          origin,
        };
      if (method === "finish") receipt = args;
    },
    discord: async (_, route) =>
      route.includes("?before=")
        ? []
        : { author: { id: "larry" }, content: "Review studio/other PR #42" },
    toolServer: {
      open: async (args) => {
        tools = args.tools;
        return { close() {} };
      },
    },
    sessions: {
      wake: async (args) => {
        assert.equal(JSON.parse(args.prompt).repository, "studio/other");
        const status = await tools
          .find((t) => t.name === "read_project_pr")
          .handler({ number: 42 });
        assert.deepEqual(Object.keys(status.required), ["lint"]);
        await tools
          .find((t) => t.name === "finish_project")
          .handler({ summary: "Checked the requested revision." });
      },
    },
    log: (error) => assert.fail(error),
  });
  await worker.tick();
  assert.equal(receipt.evidence, "https://github.com/studio/other/pull/42");
});

test("only an explicit merge request can merge a scoped repository PR", async () => {
  const sha = "a".repeat(40);
  for (const [content, permitted] of [
    ["Is studio/other#7 ready to merge?", false],
    ["Do not merge studio/other#7.", false],
    ["Please merge studio/other#7", true],
    ["Can you merge https://github.com/studio/other/pull/7?", true],
  ]) {
    let count = 0;
    const commands = require("../lib/slim/project-pr-tools").projectPrTools({
      cfg: { gameRepoSlug: "studio/other" },
      ticket: 2 ** 52 + 8,
      message: { content },
      checkWrite: async () => {},
      adapters: {
        mergeProjectPr: async () => {
          count++;
          return { merged: true };
        },
      },
    });
    commands.inspected.set(7, { head: sha });
    const result = commands.tools
      .find((t) => t.name === "merge_project_pr")
      .handler({ number: 7, head: sha });
    if (permitted) await result;
    else await assert.rejects(result, /explicit merge/);
    assert.equal(count, Number(permitted));
  }
});

test("a conversational merge reply authorizes only the quoted PR", async () => {
  const head = "a".repeat(40);
  const calls = [];
  for (const [content, number, expectedError] of [
    ["Go ahead and merge it goofus. It's your PR", 7],
    ["Go ahead and merge it goofus. It's your PR", 8, /requested PR/],
    ["Merge it, please. It's your PR.", 7],
    ["Go ahead and merge it tomorrow. It's your PR.", 7, /explicit merge/],
    ["Go ahead and merge it. Don't merge until tomorrow.", 7, /explicit merge/],
    ["Can I merge it? It's your PR.", 7, /explicit merge/],
    ["Merge it? It's your PR.", 7, /explicit merge/],
  ]) {
    const commands = require("../lib/slim/project-pr-tools").projectPrTools({
      cfg: { gameRepoSlug: "studio/other" },
      ticket: 2 ** 52 + 8,
      message: { content },
      quote: { content: "All required checks passed on https://github.com/studio/other/pull/7" },
      existing: "https://github.com/studio/other/pull/8",
      checkWrite: async () => {},
      adapters: { mergeProjectPr: async number => calls.push(number) },
    });
    commands.inspected.set(number, { head });
    const merge = commands.tools.find(t => t.name === "merge_project_pr");
    if (expectedError) await assert.rejects(merge.handler({ number, head }), expectedError);
    else await merge.handler({ number, head });
  }
  assert.deepEqual(calls, [7, 7]);
});

test("the live catalog resolves repositories without a host checkout and coalesces lookups", async () => {
  let count = 0;
  const resolve = require("../lib/slim/project-repository").repositoryResolver(
    cfg,
    async () => {
      count++;
      return ["studio/new-dashboard", "studio/ask"];
    },
  );
  const result = await Promise.all([
    resolve("maintain new-dashboard"),
    resolve("Can I ask you a question?"),
    resolve("review the ask repo"),
  ]);
  assert.deepEqual(
    result.map((x) => x.slug),
    ["studio/new-dashboard", "studio/game", "studio/ask"],
  );
  assert.equal(count, 1);
});

test("the project worker can trace arbitrary workflows and their real analysis receipts in the selected repo", async () => {
  const calls = [];
  const tool = require("../lib/slim/project-records").projectRecords({
    repository: "studio/other",
    check: async () => {},
    read: async (...a) => {
      calls.push(a);
      return { total_count: 1 };
    },
  });
  const sha = "f".repeat(40);
  await tool.handler({
    resource: "actions/workflows/future-check.yml/runs",
    filters: { head_sha: sha },
  });
  await tool.handler({ resource: "actions/runs/123/jobs" });
  await tool.handler({
    resource: "code-scanning/analyses",
    filters: { ref: "refs/heads/trunk" },
  });
  for (const invalid of [
    "../other",
    "actions/secrets",
    "actions/runs/123/rerun",
    "//another.host",
  ])
    await assert.rejects(tool.handler({ resource: invalid }));
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[0], [
    "studio/other",
    "actions/workflows/future-check.yml/runs",
    { head_sha: sha, per_page: "5" },
  ]);
});
