"use strict";

const assert = require("node:assert/strict");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { once } = require("node:events");
const { test } = require("node:test");
const { createFeedbackServer } = require("../lib/slim/feedback");

test("records verified Discord button and modal votes, and refuses unrelated answers", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "keir-slim-feedback-"));
  const file = join(dir, "votes.json");
  const botId = "123456789012345678";
  const guildId = "223456789012345678";
  const channelId = "323456789012345678";
  const messageId = "423456789012345678";
  const userId = "523456789012345678";
  const token = "x".repeat(24);
  let visibleRatingRow = true;
  let down = false;
  let calls = 0;
  const discord = async (method, route) => {
    assert.equal(method, "GET");
    calls++;
    if (route === `/webhooks/${botId}/${token}/messages/@original`) {
      return {
        author: { id: botId },
        channel_id: channelId,
        interaction_metadata: {
          user: { id: userId },
          ...(down ? { triggering_interaction_metadata: { interacted_message_id: messageId } } : { interacted_message_id: messageId }),
        },
        content: down ? "Saving feedback: 👎 Not helpful.\nReason: It missed my question." : "Thanks, feedback recorded: 👍 Helpful.",
      };
    }
    if (route === `/channels/${channelId}`) return { guild_id: guildId, name: "ticket-1915" };
    if (route === `/channels/${channelId}/messages/${messageId}`) {
      return {
        author: { id: botId },
        id: messageId,
        components: visibleRatingRow ? [{ components: [{ custom_id: "keir_fb:up" }] }] : [],
      };
    }
    throw Error("unexpected Discord request");
  };
  const server = createFeedbackServer({
    file, discord, identity: async () => ({ botId, guildId }),
    describeAnswer: () => ({ source: "slim", release: "fixture-release" }),
  });
  t.after(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  const vote = (body) => fetch(`${base}/api/summon/feedback`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  assert.equal((await vote({})).status, 400);
  assert.equal(calls, 0);
  assert.equal((await vote({ token })).status, 200);
  assert.equal(Object.values(JSON.parse(readFileSync(file))).at(0).vote, "up");
  down = true;
  assert.equal((await vote({ token })).status, 200);
  const saved = Object.values(JSON.parse(readFileSync(file)));
  assert.equal(saved.length, 1);
  assert.deepEqual([saved[0].vote, saved[0].reason, saved[0].ticket, saved[0].release], ["down", "It missed my question.", 1915, "fixture-release"]);
  visibleRatingRow = false;
  assert.equal((await vote({ token })).status, 404);
  assert.deepEqual(Object.values(JSON.parse(readFileSync(file))), saved);
  assert.equal((await fetch(`${base}/api/summon/poke`, { method: "POST" })).status, 404);
});
