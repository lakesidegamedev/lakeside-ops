"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { parse } = require("dotenv");
const { z } = require("zod");
const { McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js");
const { StdioServerTransport } = require("@modelcontextprotocol/sdk/server/stdio.js");
const { createDiscordIntake } = require("../../coordination/discord-intake");
const { createClient } = require("../../agent/lib/coordination-client");

function registerDeveloperWork(server, intake) {
  function tool(name, description, perform) {
    server.tool(name, description, {
      message_id: z.string().regex(/^\d{17,22}$/).describe("ID of the original Developer message addressed to this bot")
    }, async ({ message_id }) => {
      try {
        const data = await perform(message_id);
        return { content: [{ type: "text", text: JSON.stringify(data ?? { state: "not_found" }) }] };
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: error.message }] };
      }
    });
  }

  tool("submit_developer_work", "Start or resume the verified Discord Developer request. The existing worker performs authorized repository edits, PR and merge operations, and bounded live repairs under its normal checks and approval flow. A ready or running state is a receipt for work in progress.", intake.submit);
  tool("developer_work_status", "Read the existing assignment and verified result for the original Developer Discord message.", intake.status);
}

async function start() {
  const credentialDir = process.env.CREDENTIALS_DIRECTORY;
  if (!credentialDir) throw new Error("Missing staff service credential directory");
  const load = name => parse(fs.readFileSync(path.join(credentialDir, name)));
  const bot = load("discord.env");
  const worker = load("coordination.env");
  const operatorIds = String(process.env.STAFF_FULL_OPERATOR_IDS || "")
    .split(",").map(value => value.trim()).filter(Boolean);
  const intake = createDiscordIntake({
    guildId: process.env.STAFF_DISCORD_GUILD_ID,
    channelId: process.env.STAFF_DISCORD_CHANNEL_ID,
    roleId: process.env.STAFF_DISCORD_DEVELOPER_ROLE_ID,
    operatorIds,
    botId: bot.ANDY_BURNHAM_APP_ID,
    coordinator: createClient({ url: worker.KEIR_COORD_URL, token: worker.KEIR_COORD_TOKEN }),
    async discord(route) {
      const response = await fetch("https://discord.com/api/v10" + route, {
        headers: { authorization: `Bot ${bot.DISCORD_BOT_TOKEN}`, "user-agent": "Lakeside Developer Work MCP" },
        redirect: "error", signal: AbortSignal.timeout(8000)
      });
      if (!response.ok) throw new Error(`Discord could not verify the request (HTTP ${response.status})`);
      return response.json();
    }
  });
  const server = new McpServer({ name: "developer-work", version: "1.0.0" });
  registerDeveloperWork(server, intake);
  await server.connect(new StdioServerTransport());
}

if (require.main === module) {
  start().catch(error => {
    console.error("Developer work MCP unavailable:", error.message);
    process.exitCode = 1;
  });
}

module.exports = { registerDeveloperWork };
