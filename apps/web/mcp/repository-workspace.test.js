"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { mkdtempSync, rmSync, mkdirSync, rmdirSync, writeFileSync, unlinkSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { publish, sandboxArguments } = require("./repository-workspace-stdio");
const { workspaceJob } = require("./repository-workspace-jobs");
const { npmTarballs } = require("./repository-workspace-npm");

const head = "a".repeat(40);
const patch = "b".repeat(40);
const other = "c".repeat(40);
const relative = "src/example.ts";
const subject = "Address the review";
const config = {
  repo: "lakesidegamedev/AHDGame", workspace: "/data/workspace",
  dependencies: "/app/deps", branch: "fix/example", head
};

function gitFixture({ local = head, remote = head } = {}) {
  const calls = [];
  return { calls, git: async (command, args) => {
    assert.equal(command, "/usr/bin/git");
    const flags = args.slice(6);
    calls.push(flags);
    const [operation, ...parameters] = flags;
    let stdout = "";
    if (operation === "rev-parse") stdout = parameters[0] === "HEAD^" ? head : local;
    if (operation === "ls-remote" && remote) stdout = remote + "\trefs/heads/fix/example";
    if (operation === "log") stdout = subject;
    if (operation === "diff" && parameters.includes("--name-only") && !parameters.includes("--diff-filter=D")) {
      stdout = relative + "\0";
    }
    if (flags.includes("commit")) local = patch;
    if (operation === "push") remote = local;
    return { stdout };
  } };
}

test("sandbox gives tools the repository and dependencies without host credentials or network", () => {
  const args = sandboxArguments(config, "git status");
  assert(args.includes("--unshare-all"));
  assert(args.includes("--clearenv"));
  assert(args.includes("/workspace/node_modules"));
  assert(args.includes("/workspace/.git"));
  assert(args.includes("pipefail"));
  for (const dir of ["/root", "/run", "/var/lib", "/etc"]) assert(!args.includes(dir));
});

test("publish pushes only the named feature branch and checks the resulting head", async () => {
  const { calls, git } = gitFixture();
  const result = await publish(config, [relative], subject, git);
  assert.equal(result.commit, patch);
  assert.deepEqual(calls.find(args => args[0] === "push"), [
    "push", `--force-with-lease=refs/heads/fix/example:${head}`,
    "https://github.com/lakesidegamedev/AHDGame.git", "HEAD:refs/heads/fix/example"
  ]);
  assert.equal(calls.at(-1)[0], "ls-remote");
});

test("publish refuses a changed remote head", async () => {
  const { calls, git } = gitFixture({ remote: other });
  await assert.rejects(publish(config, [relative], subject, git), /branch changed/);
  assert(!calls.some(args => args[0] === "push" || args.includes("commit")));
});

test("publish can verify a retried accepted push without rewriting the branch", async () => {
  const { calls, git } = gitFixture({ local: patch, remote: patch });
  const result = await publish(config, [relative], subject, git);
  assert.equal(result.commit, patch);
  assert(!calls.some(args => args[0] === "push" || args.includes("commit")));
});

test("publishes a new topic branch and opens its PR when work started from the repo", async () => {
  const { calls, git } = gitFixture({ remote: "" });
  const workspace = { ...config, base: "development" };
  const url = "https://github.com/lakesidegamedev/AHDGame/pull/42";
  const result = await publish(workspace, [relative], subject, git, async (details, commit) => {
    assert.equal(details.base, "development");
    assert.equal(commit, patch);
    return url;
  });
  assert.equal(result.pull_request, url);
  assert.deepEqual(calls.find(args => args[0] === "push"), [
    "push", "--force-with-lease=refs/heads/fix/example:",
    "https://github.com/lakesidegamedev/AHDGame.git", "HEAD:refs/heads/fix/example"
  ]);
});

test("publishes a directory of consumed release notes after a partial staging attempt", async t => {
  const workspace = mkdtempSync(path.join(tmpdir(), "staff-workspace-release-"));
  t.after(() => rmSync(workspace, { force: true, recursive: true }));
  const localGit = (...args) => execFileSync("/usr/bin/git", ["-C", workspace, ...args], { encoding: "utf8" });
  localGit("init", "-q");
  mkdirSync(path.join(workspace, "unreleased"));
  writeFileSync(path.join(workspace, "unreleased", "first.md"), "First change\n");
  writeFileSync(path.join(workspace, "unreleased", "second.md"), "Second change\n");
  localGit("add", "unreleased");
  localGit("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "Base");
  const baseHead = localGit("rev-parse", "HEAD").trim();
  localGit("rm", "-q", "unreleased/first.md");
  unlinkSync(path.join(workspace, "unreleased", "second.md"));
  rmdirSync(path.join(workspace, "unreleased"));
  writeFileSync(path.join(workspace, "release.md"), "Current release\n");
  let remote = baseHead;
  const git = async (_command, args) => {
    const flags = args.slice(6);
    if (flags[0] === "ls-remote") return { stdout: remote + "\trefs/heads/fix/example\n" };
    if (flags[0] === "push") {
      remote = localGit("rev-parse", "HEAD").trim();
      return { stdout: "" };
    }
    return { stdout: localGit(...flags) };
  };
  const files = ["unreleased/first.md", "unreleased", "release.md"];
  const result = await publish({ ...config, workspace, head: baseHead }, files, subject, git);
  assert.deepEqual(result.files, ["release.md", "unreleased/first.md", "unreleased/second.md"]);
  assert.equal(result.commit, remote);
  const recovered = await publish({
    ...config, workspace, head: result.commit, lastPublish: { subject, files: [...files].sort(), receipt: result }
  }, files, subject, git);
  assert.deepEqual(recovered, result);
});

test("a workspace command continues after the first response and preserves its real exit code", async t => {
  const root = mkdtempSync(path.join(tmpdir(), "staff-workspace-jobs-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const first = await workspaceJob(root, {
    waitSeconds: 0,
    command: { executable: process.execPath, args: ["-e", 'setTimeout(() => { console.log("finished"); process.exitCode = 7; }, 500)'] }
  });
  assert.equal(first.status, "running");
  const end = await workspaceJob(root, { jobId: first.job_id, waitSeconds: 5 });
  assert.equal(end.status, "completed");
  assert.equal(end.exit_code, 7);
  assert.equal(end.stdout, "finished\n");
});

test("hydrates the public npm lock without forwarding credentials or reaching private hosts", () => {
  const url = "https://registry.npmjs.org/example/-/example-1.0.0.tgz";
  assert.deepEqual(npmTarballs({ packages: {
    "node_modules/example": { resolved: url, integrity: "sha512-fixture" },
    "node_modules/workspace": { resolved: "apps/workspace", link: true },
    "node_modules/private": { resolved: "https://host.example/package.tgz", integrity: "sha512-private" },
    "node_modules/auth": { resolved: "https://user:password@registry.npmjs.org/package.tgz", integrity: "sha512-auth" }
  } }), [{ url, integrity: "sha512-fixture" }]);
});

test("publish refuses .github/workflows changes unless explicitly authorized", async () => {
  const workflowFile = ".github/workflows/deploy.yml";
  const { git } = gitFixture();
  const workflowGit = async (command, args) => {
    const flags = args.slice(6);
    if (flags[0] === "diff" && flags.includes("--name-only")) return { stdout: workflowFile + "\0" };
    return git(command, args);
  };
  await assert.rejects(publish(config, [workflowFile], subject, workflowGit), /explicit workflow request/);
  const allowed = await publish(config, [workflowFile], subject, workflowGit, undefined, undefined, { allowWorkflows: true });
  assert.equal(allowed.commit, patch);
});
