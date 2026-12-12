"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { sign } = require("node:crypto");
const { parse } = require("dotenv");
const { parse: parseYaml } = require("yaml");
const { createDiscordOriginVerifier } = require("../../coordination/discord-intake");

const OWNER = /^[a-z0-9][a-z0-9-]{0,38}$/i;
const REPOSITORY = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]+$/i;

function isAllowedRepo(repo, organization, repositories = []) {
  if (!REPOSITORY.test(repo || "") || [".", ".."].includes(repo.split("/")[1])) return false;
  const [owner] = repo.toLowerCase().split("/");
  return owner === organization?.toLowerCase() ||
    repositories.some(name => name.toLowerCase() === repo.toLowerCase());
}

function readCredentials(name) {
  return parse(fs.readFileSync(path.join(process.env.CREDENTIALS_DIRECTORY, name)));
}

let installation;

function hostGitHubCredential(file) {
  let host;
  try {
    host = parseYaml(fs.readFileSync(file, "utf8"))?.["github.com"];
  } catch {
    throw new Error("The host GitHub CLI credential is unavailable");
  }
  const token = host?.oauth_token;
  if (typeof token !== "string" || !token.trim()) throw new Error("Missing host GitHub CLI credential");
  return token;
}

async function githubCredential() {
  const directory = process.env.CREDENTIALS_DIRECTORY;
  const hostsFile = directory && path.join(directory, "hosts.yml");
  if (hostsFile && fs.existsSync(hostsFile)) return hostGitHubCredential(hostsFile);
  const values = readCredentials("github.env");
  if (!values.STAFF_GITHUB_APP_ID) {
    const token = values.STAFF_GITHUB_TOKEN || values.KEIR_GITHUB_TOKEN;
    if (!token) throw new Error("Missing staff GitHub service credential");
    return token;
  }
  if (!/^\d+$/.test(values.STAFF_GITHUB_APP_ID) || !/^\d+$/.test(values.STAFF_GITHUB_INSTALLATION_ID)) {
    throw new Error("Configure the staff GitHub App and installation IDs");
  }
  if (installation?.expires > Date.now() + 60_000) return installation.token;
  const key = fs.readFileSync(path.join(process.env.CREDENTIALS_DIRECTORY, "github-app.pem"));
  const now = Math.floor(Date.now() / 1000);
  const jwt = [
    { alg: "RS256", typ: "JWT" },
    { iat: now - 60, exp: now + 540, iss: values.STAFF_GITHUB_APP_ID }
  ].map(part => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".");
  const signature = sign("RSA-SHA256", Buffer.from(jwt), key).toString("base64url");
  const response = await fetch(`https://api.github.com/app/installations/${values.STAFF_GITHUB_INSTALLATION_ID}/access_tokens`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${jwt}.${signature}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "Lakeside Staff GitHub MCP",
      "X-GitHub-Api-Version": "2022-11-28"
    },
    redirect: "error", signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw new Error(`GitHub App authentication failed (HTTP ${response.status})`);
  const { token, expires_at } = await response.json();
  if (!token || !Number.isFinite(Date.parse(expires_at))) throw new Error("Invalid GitHub App access token response");
  installation = { token, expires: Date.parse(expires_at) };
  return token;
}

function staffDiscordOptions() {
  const bot = readCredentials("discord.env");
  const operatorIds = String(process.env.STAFF_FULL_OPERATOR_IDS || "")
    .split(",").map(value => value.trim()).filter(Boolean);
  return {
    guildId: process.env.STAFF_DISCORD_GUILD_ID,
    channelId: process.env.STAFF_DISCORD_CHANNEL_ID,
    roleId: process.env.STAFF_DISCORD_DEVELOPER_ROLE_ID,
    operatorIds,
    botId: bot.ANDY_BURNHAM_APP_ID,
    async discord(route) {
      const response = await fetch("https://discord.com/api/v10" + route, {
        headers: { authorization: `Bot ${bot.DISCORD_BOT_TOKEN}`, "user-agent": "Lakeside Staff GitHub MCP" },
        redirect: "error", signal: AbortSignal.timeout(8000)
      });
      if (!response.ok) throw new Error(`Discord could not verify the request (HTTP ${response.status})`);
      return response.json();
    }
  };
}

function staffDiscordAccess(options = staffDiscordOptions()) {
  return { verify: createDiscordOriginVerifier({ ...options, requireAddress: false }) };
}

module.exports = { OWNER, isAllowedRepo, githubCredential, readCredentials, staffDiscordOptions, staffDiscordAccess };
