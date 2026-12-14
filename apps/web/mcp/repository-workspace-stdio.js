#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { createHash, randomBytes } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { promisify } = require("node:util");
const { isAllowedRepo, githubCredential, staffDiscordAccess } = require("./staff-github");
const { JOB_ID, workspaceJob } = require("./repository-workspace-jobs");
const { repositoryDirectory, npmSetup } = require("./repository-workspace-npm");

const exec = promisify(execFile);
const SHA = /^[a-f0-9]{40}$/i;
const REPOSITORY = /^[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9_.-]*$/i;
const BRANCH = /^[a-z0-9][a-z0-9_./-]*$/i;

if (/^Username for /.test(process.argv[2] || "")) {
  process.stdout.write("x-access-token\n");
  process.exit(0);
}
if (/^Password for /.test(process.argv[2] || "")) {
  githubCredential().then(token => process.stdout.write(token + "\n")).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
  return;
}

const { z } = require("zod");
const { McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js");
const { StdioServerTransport } = require("@modelcontextprotocol/sdk/server/stdio.js");

const PR = /^https:\/\/github\.com\/([a-z0-9-]+\/[a-z0-9_.-]+)\/pull\/(\d{1,9})\/?$/i;
const WORKSPACE_ID = /^[a-f0-9]{32}$/;

function isGrantId(value) {
  return typeof value === "string" && value.length >= 16 && value.length <= 64 &&
    [...value].every(c => "0123456789abcdef".includes(c));
}

async function resolveOrigin({
  messageId,
  grantId,
  access,
  channel = process.env.STAFF_DISCORD_CHANNEL_ID,
  dbPath = process.env.STAFF_BUTTON_GRANT_DB,
  requireFresh = true,
  now = Date.now
}) {
  if (messageId) return access.verify(messageId);
  if (!grantId) throw new Error("Pass either message_id or grant_id from the Developer request");
  if (!isGrantId(grantId) || !dbPath || !channel) {
    throw new Error("The #dev-bot button grant expired. Click the button again or send a Developer message");
  }
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    const row = db.prepare(
      "SELECT grant_id, channel, developer, expires FROM staff_heal_grant WHERE grant_id = ? AND channel = ?"
    ).get(grantId, String(channel));
    if (!row || (requireFresh && row.expires <= now())) {
      throw new Error("The #dev-bot button grant expired. Click the button again or send a Developer message");
    }
    return { origin: { channel: row.channel, developer: row.developer, grant: grantId }, message: null };
  } finally {
    db.close();
  }
}

function loadWorkspace(id) {
  const file = process.env.STAFF_REPO_WORKSPACE_FILE ||
    (WORKSPACE_ID.test(id || "") && path.join(process.env.STAFF_REPO_WORKSPACE_ROOT, id, "workspace.json"));
  if (!file) throw new Error("Open a repository workspace first");
  const config = JSON.parse(fs.readFileSync(file, "utf8"));
  const expires = Date.parse(config.expiresAt);
  if (!REPOSITORY.test(config.repo) || !SHA.test(config.head) || !BRANCH.test(config.branch) ||
      config.branch.includes("..") || ["main", "staging", "development", "master"].includes(config.branch) ||
      !path.isAbsolute(config.workspace) || (process.env.STAFF_REPO_WORKSPACE_FILE
        ? !Number.isFinite(expires) || expires <= Date.now()
        : !(config.origin?.message || config.origin?.grant))) {
    throw new Error("An authorized repository workspace is required");
  }
  return config;
}

function gitEnvironment() {
  return {
    PATH: "/usr/bin:/bin", HOME: "/nonexistent", GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: __filename, GIT_LITERAL_PATHSPECS: "1",
    CREDENTIALS_DIRECTORY: process.env.CREDENTIALS_DIRECTORY
  };
}

async function githubRequest(route, method = "GET", body) {
  const response = await fetch(`https://api.github.com${route}`, {
    method,
    headers: {
      Authorization: `Bearer ${await githubCredential()}`, "User-Agent": "Lakeside Repository Workspace",
      Accept: "application/vnd.github+json", "Content-Type": "application/json"
    },
    ...(body && { body: JSON.stringify(body) }),
    redirect: "error"
  });
  if (!response.ok) throw new Error(`GitHub repository request failed (HTTP ${response.status})`);
  return response.json();
}

function allowedRepositories() {
  return (process.env.STAFF_REPO_WORKSPACE_REPOS || "").split(",").map(repo => repo.trim());
}

async function openWorkspace({ url, messageId, grantId, access }) {
  const match = PR.exec(url);
  const allow = allowedRepositories();
  const organization = process.env.STAFF_GITHUB_ORG;
  if (!match || Number(match[2]) < 1 || !isAllowedRepo(match[1], organization, allow)) {
    throw new Error("Use a GitHub pull request URL from the configured organization");
  }
  const [, repo, number] = match;
  const { origin } = await resolveOrigin({ messageId, grantId, access });
  const [pr, repository] = await Promise.all([
    githubRequest(`/repos/${repo}/pulls/${number}`),
    githubRequest(`/repos/${repo}`)
  ]);
  if (pr.state !== "open" || pr.head?.repo?.full_name?.toLowerCase() !== repo.toLowerCase() ||
      !SHA.test(pr.head.sha) || !BRANCH.test(pr.head.ref) || pr.head.ref.includes("..") ||
      ["main", "staging", "development", "master", repository.default_branch, pr.base?.ref].includes(pr.head.ref)) {
    throw new Error("The PR must be open with a writable feature branch in the configured repository");
  }
  const id = createHash("sha256").update(JSON.stringify([origin, repo, number, pr.head.sha])).digest("hex").slice(0, 32);
  return prepareWorkspace({
    id, repo, origin, checkout: pr.head.ref, branch: pr.head.ref, head: pr.head.sha, url: pr.html_url
  });
}

async function openRepository({ repo, base, messageId, grantId, access }) {
  const organization = process.env.STAFF_GITHUB_ORG;
  const name = repo.replace(/^https:\/\/github\.com\//i, "").replace(/\/$/, "");
  const fullName = name.includes("/") ? name : `${organization || allowedRepositories()[0].split("/")[0]}/${name}`;
  if (!isAllowedRepo(fullName, organization, allowedRepositories())) {
    throw new Error("Use a repository from the configured GitHub organization");
  }
  const { origin } = await resolveOrigin({ messageId, grantId, access });
  const repository = await githubRequest(`/repos/${fullName}`);
  const target = repository.full_name;
  if (target?.toLowerCase() !== fullName.toLowerCase()) throw new Error("The GitHub repository changed");
  const checkout = base || (target.toLowerCase() === "lakesidegamedev/ahdgame" ? "development" : repository.default_branch);
  if (target.toLowerCase() === "lakesidegamedev/ahdgame" && checkout !== "development") {
    throw new Error("AHDGame workspaces must branch from development");
  }
  if (!BRANCH.test(checkout || "") || checkout.includes("..")) throw new Error("Use a valid base branch");
  const id = createHash("sha256").update(JSON.stringify([origin, target, checkout])).digest("hex").slice(0, 32);
  const originTag = origin.message || `grant-${String(origin.grant).slice(0, 12)}`;
  return prepareWorkspace({
    id, repo: target, origin, checkout, branch: `andy/${originTag}-${id.slice(0, 8)}`,
    url: repository.html_url, newPull: true
  });
}

async function prepareWorkspace({ id, repo, origin, checkout, branch, head, url, newPull = false }) {
  const root = process.env.STAFF_REPO_WORKSPACE_ROOT;
  const directory = path.join(root, id);
  const state = path.join(directory, "workspace.json");
  if (fs.existsSync(state)) {
    const saved = JSON.parse(fs.readFileSync(state, "utf8"));
    return { workspace_id: id, url, head: saved.head, branch, ...(newPull && { base: checkout }) };
  }
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  fs.mkdirSync(directory, { mode: 0o700 });
  try {
    const workspace = path.join(directory, "source");
    await exec("/usr/bin/git", ["-c", "core.hooksPath=/dev/null", "clone", "--quiet", "--depth=50", "--single-branch",
      "--branch", checkout, `https://github.com/${repo}.git`, workspace], {
      env: gitEnvironment(), maxBuffer: 1024 * 1024
    });
    const checkedOut = await exec("/usr/bin/git", ["-C", workspace, "rev-parse", "HEAD"]);
    const revision = checkedOut.stdout.trim();
    if (!SHA.test(revision) || (head && revision !== head)) throw new Error("The revision changed during checkout");
    if (newPull) await exec("/usr/bin/git", ["-C", workspace, "-c", "core.hooksPath=/dev/null", "switch", "-c", branch],
      { env: gitEnvironment() });
    const dependencies = JSON.parse(process.env.STAFF_REPO_WORKSPACE_DEPS || "{}")[repo.toLowerCase()];
    if (dependencies) fs.mkdirSync(path.join(workspace, "node_modules"), { recursive: true });
    fs.writeFileSync(state, JSON.stringify({
      repo, branch, head: revision, workspace, dependencies, origin,
      ...(newPull ? { base: checkout } : { pullUrl: url }),
      toolchain: process.env.STAFF_REPO_WORKSPACE_TOOLCHAIN
    }), { mode: 0o600, flag: "wx" });
    return { workspace_id: id, url, head: revision, branch, ...(newPull && { base: checkout }) };
  } catch (error) {
    fs.rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

function present(result) {
  return { content: [{ type: "text", text: JSON.stringify(result) }] };
}

function sandboxArguments({ workspace, dependencies, toolchain }, command, workdir = "", npmCache) {
  const args = [
    "--unshare-all", "--die-with-parent", "--new-session", "--clearenv",
    "--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin",
    "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
    "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp",
    "--bind", workspace, "/workspace",
    "--ro-bind", path.join(workspace, ".git"), "/workspace/.git"
  ];
  if (dependencies) {
    args.push("--ro-bind", dependencies, "/workspace/node_modules");
    for (const cacheSubdir of [".vitest-cache", ".vite"]) {
      const hostCacheDir = path.join(dependencies, cacheSubdir);
      try {
        if (fs.statSync(hostCacheDir).isDirectory()) {
          args.push("--tmpfs", `/workspace/node_modules/${cacheSubdir}`);
        }
      } catch {}
    }
  }
  if (toolchain) args.push("--ro-bind", toolchain, "/toolchain");
  if (npmCache) {
    args.push("--bind", npmCache, "/npm-cache", "--setenv", "npm_config_cache", "/npm-cache",
      "--setenv", "npm_config_offline", "true");
  }
  args.push(
    "--setenv", "PATH", toolchain ? "/toolchain/bin:/usr/bin:/bin" : "/usr/bin:/bin",
    "--setenv", "HOME", "/tmp",
    "--setenv", "VITEST_FS_MODULE_CACHE_PATH", "/tmp/fsmc",
    "--setenv", "CI", "1",
    "--chdir", path.posix.join("/workspace", workdir),
    "--", "/bin/bash", "-o", "pipefail", "-c", command
  );
  return args;
}

function terminal(config, { command, jobId, waitSeconds, workdir }) {
  const root = path.join(path.dirname(config.workspace), "command-jobs");
  if (!command) return workspaceJob(root, { jobId, waitSeconds });
  const directory = repositoryDirectory(config.workspace, workdir);
  const useNpm = /(?:^|[;&|\n])\s*(?:[a-z_][a-z0-9_]*=\S+\s+)*(?:npm|npx|node)(?:\s|$)/i.test(command);
  const npm = useNpm && npmSetup(config, directory);
  const args = sandboxArguments(config, command, directory.relative, npm?.cache);
  if (npm) {
    npm.installArgs = sandboxArguments(config, "npm ci --offline --no-audit --no-fund", npm.relative, npm.cache);
  }
  return workspaceJob(root, { jobId, waitSeconds, command: { executable: "/usr/bin/bwrap", args, npm } });
}

function relativeFile(filename) {
  return !path.isAbsolute(filename) && !filename.startsWith("-") &&
    filename.split("/").every(part => part && ![".", "..", ".git"].includes(part)) &&
    !/[\x00-\x1f\\]/.test(filename);
}

async function ensurePullRequest(config, commit, subject, body) {
  const { repo, branch, base } = config;
  const pulls = `/repos/${repo}/pulls`;
  const params = new URLSearchParams({ state: "all", head: `${repo.split("/")[0]}:${branch}`, base });
  const find = async () => (await githubRequest(`${pulls}?${params}`)).find(pr =>
    pr.head?.sha === commit && pr.head.ref === branch && pr.base?.ref === base);
  let pr = await find();
  if (!pr) {
    try {
      pr = await githubRequest(pulls, "POST", { title: subject, body, head: branch, base });
    } catch (error) {
      pr = await find();
      if (!pr) throw error;
    }
  }
  if (pr.head?.sha !== commit || !pr.html_url) throw new Error("GitHub could not verify the pull request revision");
  return pr.html_url;
}

async function publish(config, files, subject, runGit = exec, openPull = ensurePullRequest, body, { allowWorkflows = false } = {}) {
  if (!files.every(relativeFile) || !subject.trim() || /[\x00-\x1f]/.test(subject)) {
    throw new Error("Use repository-relative files and a single-line commit subject");
  }
  const env = gitEnvironment();
  const git = async (...args) => {
    const { stdout } = await runGit("/usr/bin/git", [
      "-C", config.workspace, "-c", "core.hooksPath=/dev/null", "-c", "credential.helper=", ...args
    ], { env, maxBuffer: 1024 * 1024 });
    return stdout.endsWith("\0") ? stdout : stdout.trim();
  };
  const remote = `https://github.com/${config.repo}.git`;
  const ref = `refs/heads/${config.branch}`;
  const expectedRemote = config.base && !config.lastPublish ? "" : config.head;
  const remoteHead = async () => (await git("ls-remote", remote, ref)).split(/\s+/)[0];
  const inside = (file, selection) => file === selection || file.startsWith(selection + "/");
  const selected = file => files.some(selection => inside(file, selection));
  const changedPaths = async (...args) =>
    (await git("diff", "--no-renames", "--name-only", "-z", ...args)).split("\0").filter(Boolean);
  const local = await git("rev-parse", "HEAD");
  const currentRemote = await remoteHead();
  let commit = local;
  let staged;
  if (local === config.head && currentRemote === expectedRemote) {
    if (config.lastPublish?.subject === subject
        && JSON.stringify([...files].sort()) === JSON.stringify(config.lastPublish.files)
        && !(await changedPaths("--cached")).length
        && !await git("status", "--porcelain=v1", "--untracked-files=all", "--", ...files)) {
      return config.lastPublish.receipt;
    }
    const stagedDeletions = await changedPaths("--cached", "--diff-filter=D");
    const unstagedDeletions = stagedDeletions.length ? await changedPaths("--diff-filter=D") : [];
    const pathsToAdd = files.flatMap(selection => {
      if (!stagedDeletions.some(file => inside(file, selection))
          || fs.lstatSync(path.join(config.workspace, selection), { throwIfNoEntry: false })) return [selection];
      return unstagedDeletions.filter(file => inside(file, selection));
    });
    if (pathsToAdd.length) await git("add", "--", ...pathsToAdd);
    await git("diff", "--cached", "--check");
    staged = await changedPaths("--cached");
    if (!staged.length || staged.some(name => !selected(name))) {
      throw new Error("The staged files do not match the requested patch");
    }
    if (!allowWorkflows && staged.some(name => name.startsWith(".github/workflows/"))) {
      throw new Error("Modifying .github/workflows requires an explicit workflow request from a Developer");
    }
    await git("-c", "user.name=Andy Burnham", "-c", "user.email=andy-burnham@users.noreply.github.com",
      "commit", "-m", subject);
    commit = await git("rev-parse", "HEAD");
  } else {
    if (![expectedRemote, local].includes(currentRemote) || await git("rev-parse", "HEAD^") !== config.head ||
        await git("log", "-1", "--format=%s") !== subject) {
      throw new Error("The PR branch changed. Read the updated head before publishing");
    }
    staged = await changedPaths(config.head, local);
    if (!staged.length || staged.some(name => !selected(name))) {
      throw new Error("The existing commit does not match the requested patch");
    }
    if (!allowWorkflows && staged.some(name => name.startsWith(".github/workflows/"))) {
      throw new Error("Modifying .github/workflows requires an explicit workflow request from a Developer");
    }
  }
  if (currentRemote !== commit) await git("push", `--force-with-lease=${ref}:${expectedRemote}`, remote, `HEAD:${ref}`);
  if (await remoteHead() !== commit) throw new Error("GitHub did not verify the published patch head");
  const pull = config.base ? await openPull(config, commit, subject, body) : config.pullUrl;
  return { status: "published", repo: config.repo, branch: config.branch, commit, files: staged, pull_request: pull };
}

const workspaceId = z.string().regex(WORKSPACE_ID);
const discordMessageId = z.string().regex(/^\d{17,22}$/);

const CONVENTIONAL_TYPES = new Set([
  "feat", "fix", "docs", "perf", "refactor", "test", "chore", "ci", "build", "style", "revert"
]);

function isConventionalSubject(subject) {
  const text = String(subject || "").trim();
  const colon = text.indexOf(": ");
  if (colon <= 0) return false;
  const header = text.slice(0, colon);
  const summary = text.slice(colon + 2).trim();
  if (!summary) return false;
  const cleanHeader = header.endsWith("!") ? header.slice(0, -1) : header;
  const openParen = cleanHeader.indexOf("(");
  if (openParen === -1) {
    return CONVENTIONAL_TYPES.has(cleanHeader);
  }
  if (!cleanHeader.endsWith(")") || openParen === 0) return false;
  const typePart = cleanHeader.slice(0, openParen);
  const scopePart = cleanHeader.slice(openParen + 1, -1);
  return CONVENTIONAL_TYPES.has(typePart) && Boolean(scopePart.trim());
}

function checkpointPublish(config, result, files, subject) {
  const file = process.env.STAFF_REPO_WORKSPACE_FILE || path.join(path.dirname(config.workspace), "workspace.json");
  const pending = `${file}.${randomBytes(8).toString("hex")}`;
  fs.writeFileSync(pending, JSON.stringify({
    ...config, head: result.commit, lastPublish: { subject, files: [...files].sort(), receipt: result }
  }), { mode: 0o600, flag: "wx" });
  fs.renameSync(pending, file);
}

async function start() {
  const server = new McpServer({ name: "repository-workspace", version: "1.0" });
  const access = process.env.STAFF_REPO_WORKSPACE_FILE ? null : staffDiscordAccess();
  function tool(name, description, schema, action) {
    server.tool(name, description, schema, async args => {
      try { return present(await action(args)); }
      catch (error) {
        const message = error.killed ? "The command timed out. Check the workspace or live PR before retrying." : error.message;
        return { isError: true, content: [{ type: "text", text: message }] };
      }
    });
  }
  const buttonGrantId = z.string().min(16).max(64).optional().describe("Button grant ID from a #dev-bot button click when no Discord message_id is present");
  if (access) {
    tool("open_pr_workspace", "Open the verified Developer request's pull request at its current head for editing and tests.",
      { url: z.string(), message_id: discordMessageId.optional(), grant_id: buttonGrantId },
      ({ url, message_id, grant_id }) => openWorkspace({ url, messageId: message_id, grantId: grant_id, access }));
    tool("open_repository_workspace",
      "Open any Lakeside repository for a verified Developer request, starting from the supplied base or the project's development branch. Use the same terminal for repository reads, edits and tests. Publishing will open a PR.",
      { repo: z.string().min(1), base: z.string().optional(), message_id: discordMessageId.optional(), grant_id: buttonGrantId },
      ({ repo, base, message_id, grant_id }) => openRepository({ repo, base, messageId: message_id, grantId: grant_id, access }));
  }
  tool("workspace_terminal",
    "Run a command in the authorized worktree or check a previous job ID. Commands keep running while you wait or continue working. With neither input, list previous jobs for this workspace.",
    { workspace_id: workspaceId.optional(), command: z.string().min(1).optional(), job_id: z.string().regex(JOB_ID).optional(),
      workdir: z.string().optional().describe("Repository-relative working directory for the command and its package lock."),
      wait_seconds: z.number().int().min(0).optional().describe("Time to wait for this tool's response. The job continues after the response."),
      timeout_seconds: z.number().int().min(0).optional().describe("Legacy name for wait_seconds. The job continues after the response.") },
    async ({ workspace_id, command, job_id, wait_seconds, timeout_seconds, workdir }) => {
      const config = loadWorkspace(workspace_id);
      if (access) {
        let origin;
        if (config.origin?.message) {
          ({ origin } = await access.verify(config.origin.message));
        } else if (config.origin?.grant) {
          ({ origin } = await resolveOrigin({
            grantId: config.origin.grant,
            channel: config.origin.channel,
            requireFresh: false
          }));
        } else {
          throw new Error("An authorized repository workspace is required");
        }
        if (origin.channel !== config.origin.channel || origin.developer !== config.origin.developer) {
          throw new Error("This workspace belongs to a different Developer channel or request");
        }
      }
      return terminal(config, { command, jobId: job_id, waitSeconds: wait_seconds ?? timeout_seconds, workdir });
    });
  tool("publish_pr_fix",
    "Commit and publish selected files or directories from the authorized workspace. Select a directory to include its generated deletions. A repository workspace opens a pull request. A PR workspace updates the existing PR.",
    { workspace_id: workspaceId.optional(), message_id: discordMessageId.optional(), grant_id: buttonGrantId,
      files: z.array(z.string().min(1)).min(1), subject: z.string().min(1), body: z.string().optional() },
    async ({ workspace_id, message_id, grant_id, files, subject, body }) => {
      const config = loadWorkspace(workspace_id);
      if (config.base && !config.lastPublish && !isConventionalSubject(subject)) {
        throw new Error("New PR subjects must use Conventional Commits (e.g. 'fix(scope): summary' or 'feat(scope): summary') so lint-title passes");
      }
      let allowWorkflows = Boolean(process.env.STAFF_REPO_WORKSPACE_FILE);
      if (access) {
        if (config.origin?.message) {
          const { origin, message } = await access.verify(message_id || config.origin.message);
          if (origin.message !== config.origin?.message || origin.channel !== config.origin?.channel ||
              origin.developer !== config.origin?.developer) {
            throw new Error("Use the original Developer request that opened this workspace");
          }
          allowWorkflows = String(message?.content || "").toLowerCase().includes("workflow");
        } else if (config.origin?.grant) {
          const { origin } = await resolveOrigin({
            grantId: grant_id || config.origin.grant,
            channel: config.origin.channel,
            requireFresh: true
          });
          if (origin.channel !== config.origin?.channel || origin.developer !== config.origin?.developer) {
            throw new Error("Use the original Developer request that opened this workspace");
          }
          allowWorkflows = false;
        } else {
          throw new Error("Use the original Developer request that opened this workspace");
        }
      }
      const result = await publish(config, files, subject, exec, ensurePullRequest, body, { allowWorkflows });
      checkpointPublish(config, result, files, subject);
      return result;
    });
  await server.connect(new StdioServerTransport());
}

if (require.main === module) start().catch(error => {
  console.error("Repository workspace unavailable:", error.message);
  process.exitCode = 1;
});

module.exports = { publish, sandboxArguments, resolveOrigin, isConventionalSubject };
