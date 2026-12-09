"use strict";

const fs = require("node:fs");
const { McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js");
const { StdioServerTransport } = require("@modelcontextprotocol/sdk/server/stdio.js");
const { createGitHubReview, createProductionStatus, registerGitHubReview } = require("./github-pr-review");
const { createDiscordMergeAuthorization, createGitHubMerge, registerGitHubMerge, samePull } = require("./github-pr-merge");
const { registerReleaseWatch } = require("./andy-release-watch");
const { githubCredential, staffDiscordOptions, staffDiscordAccess } = require("./staff-github");

function mergeConfig(staff) {
  const organization = process.env.STAFF_GITHUB_MERGE_ORG;
  const repositories = process.env.STAFF_GITHUB_MERGE_REPOS?.split(",").map(repo => repo.trim()).filter(Boolean);
  if (!organization && !repositories?.length) return null;
  const config = { organization, repositories, token: githubCredential };
  const operatorApprovalFile = process.env.STAFF_GITHUB_OPERATOR_APPROVAL_FILE;
  if (operatorApprovalFile) {
    const approval = JSON.parse(fs.readFileSync(operatorApprovalFile, "utf8"));
    return { ...config, authorize: ({ url, head }) => {
      if (!approval.url || !samePull(approval.url, url) || head !== approval.head ||
          Date.now() >= Date.parse(approval.expiresAt) || !Number.isFinite(Date.parse(approval.expiresAt))) {
        throw new Error("The operator approval does not cover this PR revision");
      }
      return "Verified operator session";
    } };
  }

  const authorize = createDiscordMergeAuthorization({
    ...staff,
    primaryRepo: process.env.STAFF_GITHUB_PRIMARY_REPO ?? repositories?.[0]
  });
  return { ...config, authorize };
}

async function start() {
  const staff = process.env.STAFF_DISCORD_CHANNEL_ID ? staffDiscordOptions() : undefined;
  const merge = mergeConfig(staff);
  const tokenFile = process.env.STAFF_GITHUB_TOKEN_FILE;
  const token = tokenFile ? fs.readFileSync(tokenFile, "utf8").trim() : undefined;
  const access = staff && staffDiscordAccess(staff);
  const review = createGitHubReview({
    organization: process.env.STAFF_GITHUB_ORG, token,
    productionStatus: staff && createProductionStatus(process.env.STAFF_AHD_PR_STATUS_SOCKET || "/run/lakeside-ahd-pr-status.sock"),
    authorizeRead: access && (async messageId => {
      await access.verify(messageId);
      return githubCredential();
    })
  });
  const server = new McpServer({ name: "github-pr", version: "1.1.0" });
  registerGitHubReview(server, review);
  if (access) registerReleaseWatch(server, access.verify);
  if (merge) {
    const applyMerge = createGitHubMerge(merge);
    registerGitHubMerge(server, async input => {
      const result = await applyMerge(input);
      if ((result.status === "merged" || result.status === "already_merged") &&
          result.url.toLowerCase().startsWith("https://github.com/lakesidegamedev/ahdgame/pull/")) {
        return { ...result, release: await review.release(result.url) };
      }
      return result;
    });
  }
  await server.connect(new StdioServerTransport());
}

start().catch(error => {
  console.error("GitHub MCP unavailable:", error.message);
  process.exitCode = 1;
});
