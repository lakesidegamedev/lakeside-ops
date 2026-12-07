"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { parse } = require("dotenv");
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { StreamableHTTPClientTransport } = require("@modelcontextprotocol/sdk/client/streamableHttp.js");
const { Server } = require("@modelcontextprotocol/sdk/server/index.js");
const { StdioServerTransport } = require("@modelcontextprotocol/sdk/server/stdio.js");
const { CallToolRequestSchema, ListToolsRequestSchema } = require("@modelcontextprotocol/sdk/types.js");
const { createDiscordOriginVerifier } = require("../../coordination/discord-intake");
const { createStaffHealOps } = require("./staff-heal-ops");

async function start() {
  const directory = process.env.CREDENTIALS_DIRECTORY;
  const channel = process.env.STAFF_DISCORD_CHANNEL_ID;
  const bot = parse(fs.readFileSync(path.join(directory, "discord.env")));
  const token = fs.readFileSync(path.join(directory, "heal-ops.token"), "utf8").trim();
  const upstream = new Client({ name: "staff-heal-ops", version: "1.0" });
  await upstream.connect(new StreamableHTTPClientTransport(new URL("http://127.0.0.1:9747/mcp"), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } }
  }));
  const verifyDeveloper = createDiscordOriginVerifier({
    guildId: process.env.STAFF_DISCORD_GUILD_ID,
    channelId: channel,
    roleId: process.env.STAFF_DISCORD_DEVELOPER_ROLE_ID,
    botId: bot.ANDY_BURNHAM_APP_ID,
    allowReply: true,
    async discord(route) {
      const response = await fetch("https://discord.com/api/v10" + route, {
        headers: { authorization: `Bot ${bot.DISCORD_BOT_TOKEN}`, "user-agent": "Lakeside Staff Heal Ops" },
        redirect: "error", signal: AbortSignal.timeout(8000)
      });
      if (!response.ok) throw new Error(`Discord could not verify the request (HTTP ${response.status})`);
      return response.json();
    }
  });
  const commands = createStaffHealOps({
    file: process.env.STAFF_HEAL_APPROVAL_DB, channel,
    botId: bot.ANDY_BURNHAM_APP_ID, verifyDeveloper, upstream
  });
  const server = new Server({ name: "staff-heal-ops", version: "1.0" }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, () => commands.listTools());
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    try {
      return await commands.callTool(params);
    } catch (error) {
      return { isError: true, content: [{ type: "text", text: error.message }] };
    }
  });
  server.onclose = () => { commands.close(); upstream.close().catch(() => {}); };
  await server.connect(new StdioServerTransport());
}

start().catch(error => {
  console.error("Staff Heal Ops unavailable:", error.message);
  process.exitCode = 1;
});
