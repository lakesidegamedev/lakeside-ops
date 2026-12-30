"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { postDiscordBot, postDiscordEmbed } = require("./ticket-ship-notify");
const { postDiscordWithFile } = require("./ticket-evidence-attach");
const { discord } = require("./mcp/support-merge");

const CHANNEL = "100000000000000001";
const sends = [
  () => postDiscordBot(CHANNEL, "hello"),
  () => postDiscordEmbed(CHANNEL, { title: "hello" }),
  () => postDiscordWithFile(CHANNEL, "hello", { file: Buffer.from("x") }),
  () => discord(`/channels/${CHANNEL}/messages`, { method: "POST", body: "{}" }),
];

async function run(env, action) {
  const names = ["DISCORD_BOT_TOKEN", "ANDY_DISCORD_BOT_TOKEN"];
  const before = names.map((name) => process.env[name]), realFetch = global.fetch, used = [];
  names.forEach((name) => { if (env[name]) process.env[name] = env[name]; else delete process.env[name]; });
  global.fetch = async (_url, init) => {
    used.push(init.headers.Authorization);
    return { ok: true, status: 200, json: async () => ({ id: "1" }), text: async () => "{}" };
  };
  try { return { result: await action().catch((error) => ({ error: error.message })), used }; }
  finally {
    global.fetch = realFetch;
    names.forEach((name, i) => { if (before[i] === undefined) delete process.env[name]; else process.env[name] = before[i]; });
  }
}

test("players only ever hear from Andy", async () => {
  for (const send of sends) {
    const { used } = await run({ DISCORD_BOT_TOKEN: "game", ANDY_DISCORD_BOT_TOKEN: "andy" }, send);
    assert.deepEqual(used, ["Bot andy"]);
  }
});

test("nothing is sent under the game bot's name when Andy is missing", async () => {
  for (const send of sends) {
    const { used, result } = await run({ DISCORD_BOT_TOKEN: "game" }, send);
    assert.deepEqual(used, []);
    assert.ok(result.skipped || result.error);
  }
});

test("the game's bot still manages ticket channels", async () => {
  const { used } = await run({ DISCORD_BOT_TOKEN: "game", ANDY_DISCORD_BOT_TOKEN: "andy" },
    () => discord(`/channels/${CHANNEL}`, { method: "DELETE" }));
  assert.deepEqual(used, ["Bot game"]);
});
