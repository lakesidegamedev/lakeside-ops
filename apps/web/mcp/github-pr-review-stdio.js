"use strict";

const fs = require("node:fs");
const { McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js");
const { StdioServerTransport } = require("@modelcontextprotocol/sdk/server/stdio.js");
const { createGitHubReview, registerGitHubReview } = require("./github-pr-review");

async function start() {
  const tokenFile = process.env.STAFF_GITHUB_TOKEN_FILE;
  const token = tokenFile ? fs.readFileSync(tokenFile, "utf8").trim() : undefined;
  const review = createGitHubReview({ organization: process.env.STAFF_GITHUB_ORG, token });
  const server = new McpServer({ name: "github-pr-review", version: "1.0.0" });
  registerGitHubReview(server, review);
  await server.connect(new StdioServerTransport());
}

start().catch(error => {
  console.error("GitHub review MCP unavailable:", error.message);
  process.exitCode = 1;
});
