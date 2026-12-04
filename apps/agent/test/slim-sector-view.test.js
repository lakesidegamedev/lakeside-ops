"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { inspect } = require("../lib/operator/ticket-sector-view");
const pagePath = "/corporation/123/sector/0123456789abcdef01234567";

test("support credentials stay on the private ticket request and out of the browser and result", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sector-view-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const envFile = path.join(dir, "service.env");
  fs.writeFileSync(
    envFile,
    "DISCORD_BOT_API_KEY=fixture-key\nUNRELATED=also-private\n",
  );
  const snapshot = {
    path: pagePath,
    turn: 40,
    page: { isCeo: true, pricing: { posture: null } },
    settlement: { turn: 39 },
  };
  const input = { path: pagePath, panel: "build", settlement_turn: 39 };
  let captured = false;
  const request = async (url, opts) => {
    assert.equal(url.origin, "https://ahousedividedgame.com");
    assert.equal(url.pathname, "/api/discord-bot/tickets/88/sector-view");
    assert.equal(url.searchParams.get("settlementTurn"), "39");
    assert.equal(opts.headers["X-Bot-Token"], "fixture-key");
    assert.equal(opts.redirect, "error");
    return Response.json(snapshot);
  };
  const capture = async (args) => {
    captured = true;
    assert.doesNotMatch(
      JSON.stringify(args),
      /fixture-key|also-private|settlement/,
    );
    return { title: "sector", text: "orders", png: "AA==" };
  };
  const result = await inspect(88, input, { envFile, request, capture });
  assert.equal(captured, true);
  assert.equal(result.privateSupportView, true);
  assert.equal(result.settlement.turn, 39);
  assert.equal(result.turn, 40);
  for (const response of [
    new Response("denied", { status: 403 }),
    Response.json({ ...snapshot, path: "/different" }),
    Response.json({ ...snapshot, page: { isCeo: false } }),
  ]) {
    await assert.rejects(
      inspect(88, input, {
        envFile,
        request: async () => response,
        capture: () => assert.fail("rendered a denied page"),
      }),
    );
  }
  await assert.rejects(
    inspect(
      88,
      { ...input, path: "https://example.test/" },
      { envFile, request: () => assert.fail("requested arbitrary URL") },
    ),
  );
});
