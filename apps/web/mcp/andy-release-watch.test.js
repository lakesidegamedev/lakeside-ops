"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { enqueue, runWatches } = require("./andy-release-watch");

const url = "https://github.com/lakesidegamedev/AHDGame/pull/42";
const origin = { channel: "111111111111111111", message: "222222222222222222" };

async function directory(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "andy-release-watch-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test("deduplicates requests and replies once to the original message when both services are live", async t => {
  const dir = await directory(t);
  await Promise.all([enqueue(dir, url, origin, 0), enqueue(dir, url, origin, 0)]);
  const sent = [];
  const deliver = async (channel, body) => sent.push({ channel, ...body });
  await runWatches({ dir, now: 1, status: async () => ({ status: "not_live_on_both" }), deliver });
  assert.deepEqual(sent, []);
  const status = async () => ({ status: "live" });
  await runWatches({ dir, now: 2, status, deliver });
  await runWatches({ dir, now: 3, status, deliver });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].channel, origin.channel);
  assert.equal(sent[0].message_reference.message_id, origin.message);
  assert.match(sent[0].content, /live on the website and turn worker/);
});

test("an unresolved release produces a terminal update even when the status reader fails", async t => {
  const dir = await directory(t);
  const receipt = await enqueue(dir, url, origin, 0);
  const sent = [];
  await runWatches({ dir, now: receipt.maximum_wait_minutes * 60000, status: async () => { throw Error("unavailable"); },
    deliver: async (_, body) => sent.push(body.content) });
  assert.equal(sent.length, 1);
  assert.match(sent[0], /release watch.*ended/);
});
