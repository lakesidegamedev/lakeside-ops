"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createDiscordIntake, createDiscordOriginVerifier } = require("./discord-intake");

const now = Date.parse("2026-12-06T22:00:00Z");
const messageId = ((BigInt(now - 1000) - 1420070400000n) << 22n).toString();
const guildId = "111111111111111111";
const channelId = "222222222222222222";
const botId = "333333333333333333";
const roleId = "444444444444444444";
const authorId = "555555555555555555";
const actor = { id: authorId };
const origin = { channel: channelId, message: messageId, developer: authorId };

function setup(messageFields = {}, roles = [roleId], start = now) {
  const calls = [];
  let active;
  const intake = createDiscordIntake({
    guildId, channelId, botId, roleId, now: () => start,
    async discord(route) {
      if (route.startsWith("/guilds/")) return { user: actor, roles };
      return { id: messageId, channel_id: channelId, author: actor,
        content: `<@${botId}> Repair the verified in-game record.`,
        mentions: [{ id: botId }], ...messageFields };
    },
    async coordinator(kind, input, key) {
      calls.push({ kind, input, key });
      if (kind === "status") return active;
      active = { id: "assignment", state: "ready", origin };
      return { id: active.id };
    }
  });
  return { intake, calls };
}

test("submits the real Developer instruction and resolves duplicate retries", async () => {
  const { intake, calls } = setup();
  assert.equal((await intake.submit(messageId)).id, "assignment");
  assert.equal((await intake.submit(messageId)).id, "assignment");
  const submits = calls.filter(item => item.kind === "submit");
  assert.equal(submits.length, 1);
  assert.deepEqual(submits[0].input.origin, origin);
  assert.equal(submits[0].input.outcome, "Repair the verified in-game record.");
  assert.equal(submits[0].key, `discord:${messageId}`);
  assert.equal((await intake.status(messageId)).state, "ready");
});

test("rejects foreign channels, missing bot mentions, and unauthorized senders before reaching the coordinator", async () => {
  for (const [fields, roles] of [
    [{ channel_id: guildId }, [roleId]],
    [{ mentions: [] }, [roleId]],
    [{ author: { ...actor, bot: true } }, [roleId]],
    [{}, []]
  ]) {
    const { intake, calls } = setup(fields, roles);
    await assert.rejects(intake.submit(messageId));
    assert.deepEqual(calls, []);
  }
});

test("refuses a first submission after edits or expiration", async () => {
  for (const [fields, start] of [[{ edited_timestamp: "edited" }, now], [{}, now + 31 * 60_000]]) {
    const { intake, calls } = setup(fields, [roleId], start);
    await assert.rejects(intake.submit(messageId), /recent, unedited/);
    assert.deepEqual(calls.map(call => call.kind), ["status"]);
  }
});

test("accepts a short Developer action and treats a bare approval as part of its existing workflow", async () => {
  const fix = setup({ content: "Fix em", message_reference: { message_id: "666666666666666666" } });
  assert.equal((await fix.intake.submit(messageId)).state, "ready");
  assert.equal(fix.calls.at(-1).input.outcome, "Fix em");
  const approve = setup({ content: "yes" });
  await assert.rejects(approve.intake.submit(messageId));
  assert.deepEqual(approve.calls.map(call => call.kind), ["status"]);
});

test("can verify the current Developer author without requiring special message formatting", async () => {
  const message = { id: messageId, channel_id: channelId, author: actor, edited_timestamp: "edited",
    content: "What about this one?", mentions: [] };
  let roles = [roleId];
  const verify = createDiscordOriginVerifier({
    guildId, channelId, botId, roleId, requireAddress: false,
    async discord(route) {
      return route.startsWith("/guilds/") ? { user: actor, roles } : message;
    }
  });
  assert.deepEqual((await verify(messageId)).origin, origin);
  roles = [];
  await assert.rejects(verify(messageId), /Developer role/);

  const verifyWithOp = createDiscordOriginVerifier({
    guildId, channelId, botId, roleId, operatorIds: [authorId], requireAddress: false,
    async discord(route) {
      return route.startsWith("/guilds/") ? { user: actor, roles: [] } : message;
    }
  });
  assert.deepEqual((await verifyWithOp(messageId)).origin, origin);
});

function threadVerifier({ owner = botId, parent = channelId, threadId, fields = {} } = {}) {
  const thread = { id: threadId, parent_id: parent, owner_id: owner };
  const followUp = { id: messageId, channel_id: threadId, author: actor, content: "merge 8910", mentions: [], ...fields };
  return createDiscordOriginVerifier({
    guildId, channelId, botId, roleId,
    async discord(route) {
      if (route === `/channels/${channelId}/messages/${messageId}`) throw new Error("Discord could not verify the request (HTTP 404)");
      if (route === `/guilds/${guildId}/threads/active`) return { threads: [thread] };
      if (route === `/channels/${threadId}/messages/${messageId}`) return followUp;
      if (route.startsWith(`/guilds/${guildId}/members/`)) return { user: actor, roles: [roleId] };
      throw new Error(`unexpected route ${route}`);
    }
  });
}

test("accepts an unmentioned Developer follow-up inside Andy's own #dev-bot thread", async () => {
  const threadId = (BigInt(messageId) - 5n).toString();
  const { origin: verified } = await threadVerifier({ threadId })(messageId);
  assert.deepEqual(verified, { channel: channelId, message: messageId, developer: authorId, thread: threadId });
});

test("rejects thread messages outside #dev-bot, in threads Andy did not open, or from before the thread", async () => {
  const older = (BigInt(messageId) - 5n).toString();
  const newer = (BigInt(messageId) + 5n).toString();
  await assert.rejects(threadVerifier({ threadId: older, parent: guildId })(messageId), /could not verify/);
  await assert.rejects(threadVerifier({ threadId: older, owner: authorId })(messageId), /addressed to this bot/);
  await assert.rejects(threadVerifier({ threadId: newer })(messageId), /could not verify/);
});
