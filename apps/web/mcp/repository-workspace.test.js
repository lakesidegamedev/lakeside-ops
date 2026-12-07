"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { publish, sandboxArguments } = require("./repository-workspace-stdio");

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
    if (operation === "ls-remote") stdout = remote + "\trefs/heads/fix/example";
    if (operation === "log") stdout = subject;
    if (operation === "diff" && parameters.includes("--name-only")) stdout = relative;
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
