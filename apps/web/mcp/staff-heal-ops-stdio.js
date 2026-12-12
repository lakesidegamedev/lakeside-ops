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
  const operatorIds = String(process.env.STAFF_FULL_OPERATOR_IDS || "")
    .split(",").map(value => value.trim()).filter(Boolean);
  const verifyDeveloper = createDiscordOriginVerifier({
    guildId: process.env.STAFF_DISCORD_GUILD_ID,
    channelId: channel,
    roleId: process.env.STAFF_DISCORD_DEVELOPER_ROLE_ID,
    operatorIds,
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
  async function postPlanCard(card) {
    const expiresUnix = Math.floor(Date.parse(card.expiresAt) / 1000);
    const filterLine = card.visibleArgs?.filter ? `- **Filter:** \`${JSON.stringify(card.visibleArgs.filter).slice(0, 300)}\`` : null;
    const actionLine = card.visibleArgs?.action ? `- **Action:** \`${JSON.stringify(card.visibleArgs.action).slice(0, 400)}\`` : null;
    const amountLine = card.visibleArgs?.amount !== undefined ? `- **Amount:** ${card.visibleArgs.amount}` : null;
    const stepLines = Array.isArray(card.stepSummaries) && card.stepSummaries.length
      ? card.stepSummaries.slice(0, 12).map((label, idx) => `  ${idx + 1}. ${label}`)
          .concat(card.stepSummaries.length > 12 ? [`  …and ${card.stepSummaries.length - 12} more step(s)`] : [])
      : [];
    const lines = [
      card.summary ? card.summary.slice(0, 900) : "Prepared Heal Ops repair.",
      ...(stepLines.length ? ["- **Steps:**", ...stepLines] : []),
      card.collection && !stepLines.length ? `- **Collection:** \`${card.collection}\`` : null,
      filterLine,
      actionLine,
      amountLine,
      card.affected !== null && card.affected !== undefined ? `- **Affected:** ${card.affected} record(s)` : null,
      card.moneyDelta ? `- **Money delta:** ${Number(card.moneyDelta).toLocaleString("en-US")}` : null,
      card.requiresSecondApprover ? "- **Second approver:** ⚠️ Over $100M — a different Developer must click Apply" : null,
      Number.isFinite(expiresUnix) ? `- **Expires:** <t:${expiresUnix}:R>` : null
    ].filter(Boolean);
    const title = card.stepCount
      ? `Heal Ops Batch Plan ${card.ref} (${card.stepCount} steps · ${card.env})`
      : `Heal Ops Plan ${card.ref} (${card.env})`;
    const applyLabel = card.stepCount ? `Apply All (${card.stepCount})` : "Apply Heal";
    const response = await fetch(`https://discord.com/api/v10/channels/${channel}/messages`, {
      method: "POST",
      headers: {
        authorization: `Bot ${bot.DISCORD_BOT_TOKEN}`,
        "Content-Type": "application/json",
        "user-agent": "Lakeside Staff Heal Ops"
      },
      body: JSON.stringify({
        embeds: [{
          title,
          description: lines.join("\n").slice(0, 3500),
          color: card.requiresSecondApprover ? 0xf59e0b : 0x10b981,
          footer: { text: `${card.operation} · Plan ${card.ref}` }
        }],
        components: [{
          type: 1,
          components: [
            { type: 2, style: 3, label: applyLabel, custom_id: `heal_apply:${card.ref}` },
            { type: 2, style: 4, label: "Cancel", custom_id: `heal_cancel:${card.ref}` }
          ]
        }]
      }),
      redirect: "error",
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) return null;
    return response.json();
  }
  const commands = createStaffHealOps({
    file: process.env.STAFF_HEAL_APPROVAL_DB, channel,
    botId: bot.ANDY_BURNHAM_APP_ID, verifyDeveloper, upstream, postPlanCard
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
