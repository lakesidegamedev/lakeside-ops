"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { parseEnv } = require("node:util");
const { execFile } = require("node:child_process");

const sectorPath =
  /^\/corporation\/([a-f\d]{24}|[1-9]\d{0,14})\/sector\/([a-f\d]{24})\/?$/i;
const panels = ["overview", "market", "build", "operations"];

function render(input) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [path.join(__dirname, "ticket-sector-browser.js")],
      {
        env: {
          PATH: "/usr/bin:/bin",
          HOME: process.env.HOME,
          KEIR_PLAYWRIGHT_MODULE:
            process.env.KEIR_PLAYWRIGHT_MODULE || "playwright-core",
        },
        timeout: 65000,
        maxBuffer: 12 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (error)
          return reject(
            new Error(
              `Sector inspection failed: ${String(stderr || error.message).slice(0, 400)}`,
            ),
          );
        try {
          resolve(JSON.parse(stdout));
        } catch (e) {
          reject(e);
        }
      },
    );
    child.stdin.on("error", reject);
    child.stdin.end(JSON.stringify(input));
  });
}

async function inspect(
  ticket,
  input,
  { envFile, request = fetch, capture = render },
) {
  const match = sectorPath.exec(input.path);
  if (
    !Number.isSafeInteger(ticket) ||
    ticket < 1 ||
    !match ||
    !panels.includes(input.panel)
  )
    throw new Error("Give a ticket-linked sector page and panel.");
  if (!envFile)
    throw new Error("The support sector inspection service is not configured.");
  const token = parseEnv(fs.readFileSync(envFile, "utf8")).DISCORD_BOT_API_KEY;
  if (!token)
    throw new Error("The support view service credential is unavailable.");
  const url = new URL(
    `/api/discord-bot/tickets/${ticket}/sector-view`,
    "https://ahousedividedgame.com",
  );
  url.searchParams.set("corporation", match[1]);
  url.searchParams.set("sector", match[2]);
  if (input.settlement_turn !== undefined)
    url.searchParams.set("settlementTurn", String(input.settlement_turn));
  const response = await request(url, {
    headers: { "X-Bot-Token": token },
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(45000),
  });
  if (!response.ok)
    throw new Error(
      `Ticket sector projection returned HTTP ${response.status}. Check the linked reporter, page and service status before requesting player evidence.`,
    );
  const snapshot = await response.json();
  if (
    snapshot.path !== input.path.replace(/\/$/, "") ||
    snapshot.page?.isCeo !== true ||
    !Number.isInteger(snapshot.turn)
  )
    throw new Error(
      "The service did not confirm the requested page, turn and viewer entitlement.",
    );
  const { settlement, ...browserSnapshot } = snapshot;
  const { title, text, png } = await capture({
    snapshot: browserSnapshot,
    panel: input.panel,
    device: input.device,
    darkMode: input.darkMode,
    reducedMotion: input.reducedMotion,
    focus_text: input.focus_text,
  });
  return {
    title,
    text,
    url: new URL(snapshot.path, url.origin).href,
    panel: input.panel,
    privateSupportView: true,
    turn: snapshot.turn,
    capturedAt: snapshot.capturedAt,
    pricing: snapshot.page.pricing,
    settlement,
    note: "The released sector panel rendered the linked reporter’s CEO data for the capture turn. Browser navigation is anonymous. Historical settlements and the current screen are dated separately. Share this image with the reporter in this private ticket using post_reply with visual_example: true.",
    image: { data: png, media_type: "image/png" },
  };
}
module.exports = { inspect, sectorPath, panels };
