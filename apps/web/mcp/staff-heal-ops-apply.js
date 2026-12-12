"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { StreamableHTTPClientTransport } = require("@modelcontextprotocol/sdk/client/streamableHttp.js");
const { createStaffHealOps } = require("./staff-heal-ops");

function isHex16(value) {
  if (typeof value !== "string" || value.length !== 16) return false;
  for (const ch of value) {
    if (!((ch >= "0" && ch <= "9") || (ch >= "a" && ch <= "f"))) return false;
  }
  return true;
}

function isSnowflake(value) {
  if (typeof value !== "string" || value.length < 17 || value.length > 22) return false;
  for (const ch of value) {
    if (ch < "0" || ch > "9") return false;
  }
  return true;
}

async function main() {
  const [ref, developerId] = process.argv.slice(2);
  if (!isHex16(ref) || !isSnowflake(developerId)) {
    throw new Error("Invalid approval reference or developer ID");
  }
  const directory = process.env.CREDENTIALS_DIRECTORY;
  const channel = process.env.STAFF_DISCORD_CHANNEL_ID;
  const dbFile = process.env.STAFF_HEAL_APPROVAL_DB;
  if (!directory || !channel || !dbFile) {
    throw new Error("Missing credentials directory, channel, or approval DB path");
  }
  const token = fs.readFileSync(path.join(directory, "heal-ops.token"), "utf8").trim();
  const upstream = new Client({ name: "staff-heal-ops-apply", version: "1.0" });
  await upstream.connect(new StreamableHTTPClientTransport(new URL("http://127.0.0.1:9747/mcp"), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } }
  }));
  const ops = createStaffHealOps({
    file: dbFile,
    channel,
    botId: "0",
    verifyDeveloper: async () => { throw new Error("unused"); },
    upstream
  });
  try {
    const result = await ops.applyByRef(ref, developerId);
    if (result?.isError) {
      throw new Error(result.content?.[0]?.text || "Heal Ops returned an error");
    }
    const text = result?.content?.[0]?.text;
    if (text) {
      try {
        const parsed = JSON.parse(text);
        if (parsed && parsed.ok === false) {
          throw new Error(parsed.error || "Heal Ops refused the repair");
        }
      } catch (parseErr) {
        if (parseErr.message !== text && !parseErr.message.includes("JSON")) throw parseErr;
      }
    }
    process.stdout.write(JSON.stringify({
      ok: true,
      alreadyApplied: Boolean(result?.alreadyApplied),
      ticketNumber: result?.ticketNumber || null,
      requester: result?.requester || null,
      result
    }));
  } finally {
    ops.close();
    await upstream.close().catch(() => {});
  }
}

main().catch(error => {
  process.stdout.write(JSON.stringify({ ok: false, error: error.message, code: error.code || null }));
});
