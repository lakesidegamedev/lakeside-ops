"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { parse } = require("dotenv");
const { McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js");
const { StdioServerTransport } = require("@modelcontextprotocol/sdk/server/stdio.js");
const { createGitHubReview, registerGitHubReview } = require("./github-pr-review");
const { createDiscordMergeAuthorization, createGitHubMerge, registerGitHubMerge, samePull } = require("./github-pr-merge");

function readCredentials(directory, name) {
  return parse(fs.readFileSync(path.join(directory, name)));
}

function mergeConfig() {
  const credentialDir = process.env.CREDENTIALS_DIRECTORY;
  const repositories = process.env.STAFF_GITHUB_MERGE_REPOS?.split(",").map(repo => repo.trim()).filter(Boolean);
  if (!repositories?.length) return null;
  if (!credentialDir) throw new Error("Missing staff GitHub service credential directory");

  const credentials = readCredentials(credentialDir, "github.env");
  const token = credentials.STAFF_GITHUB_TOKEN || credentials.KEIR_GITHUB_TOKEN;
  const operatorApprovalFile = process.env.STAFF_GITHUB_OPERATOR_APPROVAL_FILE;
  if (operatorApprovalFile) {
    const approval = JSON.parse(fs.readFileSync(operatorApprovalFile, "utf8"));
    return { repositories, token, authorize: ({ url, head }) => {
      if (!approval.url || !samePull(approval.url, url) || head !== approval.head ||
          Date.now() >= Date.parse(approval.expiresAt) || !Number.isFinite(Date.parse(approval.expiresAt))) {
        throw new Error("The operator approval does not cover this PR revision");
      }
      return "Verified operator session";
    } };
  }

  const bot = readCredentials(credentialDir, "discord.env");
  const authorize = createDiscordMergeAuthorization({
    guildId: process.env.STAFF_DISCORD_GUILD_ID,
    channelId: process.env.STAFF_DISCORD_CHANNEL_ID,
    roleId: process.env.STAFF_DISCORD_DEVELOPER_ROLE_ID,
    primaryRepo: process.env.STAFF_GITHUB_PRIMARY_REPO ?? repositories[0],
    botId: bot.ANDY_BURNHAM_APP_ID,
    async discord(route) {
      const response = await fetch("https://discord.com/api/v10" + route, {
        headers: { authorization: `Bot ${bot.DISCORD_BOT_TOKEN}`, "user-agent": "Lakeside Staff GitHub MCP" },
        redirect: "error", signal: AbortSignal.timeout(8000)
      });
      if (!response.ok) throw new Error(`Discord could not verify the request (HTTP ${response.status})`);
      return response.json();
    }
  });
  return { repositories, token, authorize };
}

async function start() {
  const merge = mergeConfig();
  const tokenFile = process.env.STAFF_GITHUB_TOKEN_FILE;
  const token = tokenFile ? fs.readFileSync(tokenFile, "utf8").trim() : undefined;
  const review = createGitHubReview({ organization: process.env.STAFF_GITHUB_ORG, token });
  const server = new McpServer({ name: "github-pr", version: "1.1.0" });
  registerGitHubReview(server, review);
  if (merge) registerGitHubMerge(server, createGitHubMerge({ ...merge, hasReadChanges: review.hasReadChanges }));
  await server.connect(new StdioServerTransport());
}

start().catch(error => {
  console.error("GitHub MCP unavailable:", error.message);
  process.exitCode = 1;
});
