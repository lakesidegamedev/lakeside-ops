#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { createHash } = require("node:crypto");
const { promisify } = require("node:util");
const { parse } = require("dotenv");

const exec = promisify(execFile);
const SHA = /^[a-f0-9]{40}$/i;
const REPOSITORY = /^[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9_.-]*$/i;
const BRANCH = /^[a-z0-9][a-z0-9_./-]*$/i;
const COMMIT_SUBJECT = /^(fix|feat|test|refactor|docs|chore|perf|ci|build)(?:\([a-z0-9_.-]+\))?: .+$/i;

function credential() {
  const values = parse(fs.readFileSync(path.join(process.env.CREDENTIALS_DIRECTORY, "github.env")));
  const token = values.STAFF_GITHUB_TOKEN || values.KEIR_GITHUB_TOKEN;
  if (!token) throw new Error("Missing GitHub writer credential");
  return token;
}

if (/^Username for /.test(process.argv[2] || "")) {
  process.stdout.write("x-access-token\n");
  process.exit(0);
}
if (/^Password for /.test(process.argv[2] || "")) {
  process.stdout.write(credential() + "\n");
  process.exit(0);
}

const { z } = require("zod");
const { McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js");
const { StdioServerTransport } = require("@modelcontextprotocol/sdk/server/stdio.js");

const { createDiscordOriginVerifier, requestAge, REQUEST_WINDOW } = require("../../coordination/discord-intake");
const PR = /^https:\/\/github\.com\/([a-z0-9-]+\/[a-z0-9_.-]+)\/pull\/(\d{1,9})\/?$/i;
const WORKSPACE_ID = /^[a-f0-9]{32}$/;

function loadWorkspace(id) {
  const file = process.env.STAFF_REPO_WORKSPACE_FILE ||
    (WORKSPACE_ID.test(id || "") && path.join(process.env.STAFF_REPO_WORKSPACE_ROOT, id, "workspace.json"));
  if (!file) throw new Error("Open a workspace for the PR first");
  const config = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!REPOSITORY.test(config.repo) || !SHA.test(config.head) || !BRANCH.test(config.branch) ||
      config.branch.includes("..") || ["main", "staging", "development", "master"].includes(config.branch) ||
      !path.isAbsolute(config.workspace) || Date.parse(config.expiresAt) <= Date.now() ||
      !Number.isFinite(Date.parse(config.expiresAt))) {
    throw new Error("An active, exact PR workspace authorization is required");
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

function discordAccess() {
  const bot = parse(fs.readFileSync(path.join(process.env.CREDENTIALS_DIRECTORY, "discord.env")));
  const botId = bot.ANDY_BURNHAM_APP_ID;
  const verifyOrigin = createDiscordOriginVerifier({
    guildId: process.env.STAFF_DISCORD_GUILD_ID,
    channelId: process.env.STAFF_DISCORD_CHANNEL_ID,
    roleId: process.env.STAFF_DISCORD_DEVELOPER_ROLE_ID,
    botId,
    allowReply: true,
    async discord(route) {
      const response = await fetch("https://discord.com/api/v10" + route, {
        headers: { authorization: `Bot ${bot.DISCORD_BOT_TOKEN}`, "user-agent": "Lakeside Repository Workspace" },
        redirect: "error", signal: AbortSignal.timeout(8000)
      });
      if (!response.ok) throw new Error(`Discord could not verify the request (HTTP ${response.status})`);
      return response.json();
    }
  });
  return { botId, async verify(messageId) {
    const { message, origin } = await verifyOrigin(messageId);
    const age = requestAge(messageId, Date.now());
    if (message.edited_timestamp || age < 0 || age > REQUEST_WINDOW) {
      throw new Error("Use a recent, unedited Developer request");
    }
    return { message, origin };
  } };
}

async function openWorkspace({ url, messageId, access }) {
  const match = PR.exec(url);
  const allow = (process.env.STAFF_REPO_WORKSPACE_REPOS || "").split(",").map(repo => repo.toLowerCase());
  if (!match || !allow.includes(match[1].toLowerCase())) throw new Error("Use an enabled GitHub PR URL");
  const [, repo, number] = match;
  const { message, origin } = await access.verify(messageId);
  const text = message.content || "";
  const reply = message.referenced_message;
  const context = reply?.author?.id === access.botId ? text + "\n" + reply.content : text;
  const named = [...context.matchAll(/https:\/\/github\.com\/([a-z0-9-]+\/[a-z0-9_.-]+)\/pull\/(\d{1,9})/gi)]
    .some(([, namedRepo, namedNumber]) => namedRepo.toLowerCase() === repo.toLowerCase() && namedNumber === number);
  const short = repo.toLowerCase() === allow[0] && context.match(/#\d+/g)?.includes(`#${number}`);
  if (!/\b(?:review|fix|address|repair|resolve|patch|implement|update)\b/i.test(text) || (!named && !short)) {
    throw new Error("The verified Developer message must request work on this pull request");
  }
  const response = await fetch(`https://api.github.com/repos/${repo}/pulls/${number}`, {
    headers: { Authorization: `Bearer ${credential()}`, "User-Agent": "Lakeside Repository Workspace" },
    redirect: "error", signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw new Error(`Could not read the pull request (HTTP ${response.status})`);
  const pr = await response.json();
  if (pr.state !== "open" || pr.head?.repo?.full_name?.toLowerCase() !== repo.toLowerCase() ||
      !SHA.test(pr.head.sha) || !BRANCH.test(pr.head.ref) || pr.head.ref.includes("..") ||
      ["main", "staging", "development", "master"].includes(pr.head.ref)) {
    throw new Error("The PR must be open with a writable feature branch in the configured repository");
  }
  const head = pr.head.sha;
  const id = createHash("sha256").update(JSON.stringify([origin, repo, number, head])).digest("hex").slice(0, 32);
  const root = process.env.STAFF_REPO_WORKSPACE_ROOT;
  const directory = path.join(root, id);
  const state = path.join(directory, "workspace.json");
  if (fs.existsSync(state)) return { workspace_id: id, url: pr.html_url, head };
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  fs.mkdirSync(directory, { mode: 0o700 });
  try {
    const workspace = path.join(directory, "source");
    await exec("/usr/bin/git", ["-c", "core.hooksPath=/dev/null", "clone", "--depth=1", "--single-branch",
      "--branch", pr.head.ref, `https://github.com/${repo}.git`, workspace], {
      env: gitEnvironment(), timeout: 125000, maxBuffer: 1024 * 1024
    });
    const checkedOut = await exec("/usr/bin/git", ["-C", workspace, "rev-parse", "HEAD"]);
    if (checkedOut.stdout.trim() !== head) throw new Error("The PR changed during checkout");
    const dependencies = JSON.parse(process.env.STAFF_REPO_WORKSPACE_DEPS || "{}")[repo.toLowerCase()];
    if (dependencies) fs.mkdirSync(path.join(workspace, "node_modules"), { recursive: true });
    fs.writeFileSync(state, JSON.stringify({
      repo, branch: pr.head.ref, head, workspace, dependencies, origin,
      toolchain: process.env.STAFF_REPO_WORKSPACE_TOOLCHAIN,
      expiresAt: new Date(Date.now() + REQUEST_WINDOW).toISOString()
    }), { mode: 0o600, flag: "wx" });
    return { workspace_id: id, url: pr.html_url, head };
  } catch (error) {
    fs.rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

function present(result) {
  return { content: [{ type: "text", text: JSON.stringify(result) }] };
}

function sandboxArguments({ workspace, dependencies, toolchain }, command) {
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
  }
  if (toolchain) args.push("--ro-bind", toolchain, "/toolchain");
  args.push(
    "--setenv", "PATH", toolchain ? "/toolchain/bin:/usr/bin:/bin" : "/usr/bin:/bin",
    "--setenv", "HOME", "/tmp",
    "--setenv", "CI", "1",
    "--chdir", "/workspace",
    "--", "/bin/bash", "-c", command
  );
  return args;
}

async function terminal(config, command, timeout) {
  try {
    const { stdout, stderr } = await exec("/usr/bin/bwrap", sandboxArguments(config, command), {
      timeout: timeout * 1000, maxBuffer: 1024 * 1024
    });
    return { exit_code: 0, stdout: stdout.slice(-16000), stderr: stderr.slice(-4000) };
  } catch (error) {
    if (error.stdout === undefined) throw error;
    return {
      exit_code: typeof error.code === "number" ? error.code : 1,
      interrupted: Boolean(error.killed),
      stdout: error.stdout.slice(-16000), stderr: error.stderr.slice(-4000)
    };
  }
}

function relativeFile(filename) {
  return !path.isAbsolute(filename) && !filename.startsWith("-") &&
    filename.split("/").every(part => part && ![".", "..", ".git"].includes(part)) &&
    !/[\x00-\x1f\\]/.test(filename);
}

async function publish(config, files, subject, runGit = exec) {
  if (!files.every(relativeFile) || !COMMIT_SUBJECT.test(subject) || /[\r\n]/.test(subject)) {
    throw new Error("Use repository-relative files and a conventional commit subject");
  }
  const env = gitEnvironment();
  const git = async (...args) => {
    const { stdout } = await runGit("/usr/bin/git", [
      "-C", config.workspace, "-c", "core.hooksPath=/dev/null", "-c", "credential.helper=", ...args
    ], { env, timeout: 30000, maxBuffer: 1024 * 1024 });
    return stdout.trim();
  };
  const remote = `https://github.com/${config.repo}.git`;
  const ref = `refs/heads/${config.branch}`;
  const remoteHead = async () => (await git("ls-remote", remote, ref)).split(/\s+/)[0];
  const splitPaths = text => text.split("\n").filter(Boolean);
  const local = await git("rev-parse", "HEAD");
  const currentRemote = await remoteHead();
  let commit = local;
  let staged;
  if (local === config.head && currentRemote === config.head) {
    await git("add", "--", ...files);
    await git("diff", "--cached", "--check");
    staged = splitPaths(await git("diff", "--cached", "--name-only"));
    if (!staged.length || staged.some(name => !files.includes(name))) {
      throw new Error("The staged files do not match the requested patch");
    }
    await git("-c", "user.name=Andy Burnham", "-c", "user.email=andy-burnham@users.noreply.github.com",
      "commit", "-m", subject);
    commit = await git("rev-parse", "HEAD");
  } else {
    if (![config.head, local].includes(currentRemote) || await git("rev-parse", "HEAD^") !== config.head ||
        await git("log", "-1", "--format=%s") !== subject) {
      throw new Error("The PR branch changed. Read the updated head before publishing");
    }
    staged = splitPaths(await git("diff", "--name-only", config.head, local));
    if (!staged.length || staged.some(name => !files.includes(name))) {
      throw new Error("The existing commit does not match the requested patch");
    }
  }
  if (currentRemote !== commit) await git("push", remote, `HEAD:${ref}`);
  if (await remoteHead() !== commit) throw new Error("GitHub did not verify the published patch head");
  return { status: "published", repo: config.repo, branch: config.branch, commit, files: staged };
}

const workspaceId = z.string().regex(WORKSPACE_ID);
const discordMessageId = z.string().regex(/^\d{17,22}$/);

async function start() {
  const server = new McpServer({ name: "repository-workspace", version: "1.0" });
  const access = process.env.STAFF_REPO_WORKSPACE_FILE ? null : discordAccess();
  function tool(name, description, schema, action) {
    server.tool(name, description, schema, async args => {
      try { return present(await action(args)); }
      catch (error) {
        const message = error.killed ? "The command timed out. Check the workspace or live PR before retrying." : error.message;
        return { isError: true, content: [{ type: "text", text: message }] };
      }
    });
  }
  if (access) {
    tool("open_pr_workspace", "Open the verified Developer request's pull request at its current head for editing and tests.",
      { url: z.string().max(250), message_id: discordMessageId },
      ({ url, message_id }) => openWorkspace({ url, messageId: message_id, access }));
  }
  tool("workspace_terminal",
    "Read, edit, or test the authorized PR in an isolated worktree. The sandbox has repository files and local dependencies.",
    { workspace_id: workspaceId.optional(), command: z.string().min(1).max(20000), timeout_seconds: z.number().int().min(1).max(180).optional() },
    ({ workspace_id, command, timeout_seconds }) =>
      terminal(loadWorkspace(workspace_id), command, timeout_seconds ?? 40));
  tool("publish_pr_fix",
    "Commit the tested files and push to the authorized PR branch at its verified head. This operation never merges.",
    { workspace_id: workspaceId.optional(), message_id: discordMessageId.optional(),
      files: z.array(z.string().min(1).max(400)).min(1).max(100), subject: z.string().max(120) },
    async ({ workspace_id, message_id, files, subject }) => {
      const config = loadWorkspace(workspace_id);
      if (access) {
        const { origin } = await access.verify(message_id);
        if (origin.message !== config.origin?.message || origin.channel !== config.origin?.channel ||
            origin.developer !== config.origin?.developer) {
          throw new Error("Use the original Developer request that opened this workspace");
        }
      }
      return publish(config, files, subject);
    });
  await server.connect(new StdioServerTransport());
}

if (require.main === module) start().catch(error => {
  console.error("Repository workspace unavailable:", error.message);
  process.exitCode = 1;
});

module.exports = { publish, sandboxArguments };
