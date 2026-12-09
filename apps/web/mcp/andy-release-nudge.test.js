"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { loadBacklog, runReleaseNudge } = require("./andy-release-nudge");

const sha = "a".repeat(40);
const day = 86400000;
const now = Date.parse("2026-12-09T12:00:00Z");
const releases = [
  { tag_name: "game-v1.20.0", published_at: "2026-12-04T12:00:00Z" },
  { tag_name: "v1.20.0", published_at: "2026-11-15T12:00:00Z" }
];
const manifest = version => ({ content: Buffer.from(JSON.stringify({ version })).toString("base64") });

test("reads live AHD notes and skips the distinct single-player release stream", async () => {
  const requested = [];
  const results = [
    releases, [], manifest("1.20.0"), [{ name: "change.md", type: "file" }, { name: ".gitkeep", type: "file" }]
  ];
  const request = async url => {
    requested.push(url);
    if (url.endsWith("/login")) return { ok: true, text: async () => `<meta content="sentry-release=${sha}">` };
    return { ok: true, json: async () => results.shift() };
  };
  assert.deepEqual(await loadBacklog(request, now), { sha, count: 1, stableTag: "v1.20.0" });
  assert(requested.at(-1).endsWith(`/unreleased?ref=${sha}`));
});

test("does not remind while a release pull request is in flight", async () => {
  const results = [releases, [{ title: "chore(release): 1.21.0", head: { ref: "andy/release" } }]];
  const request = async () => ({ ok: true, json: async () => results.shift() });
  assert.equal(await loadBacklog(request, now), null);
});

test("does not remind while a merged release still needs publication", async () => {
  const results = [releases, [], manifest("1.21.0")];
  const request = async () => ({ ok: true, json: async () => results.shift() });
  assert.equal(await loadBacklog(request, now), null);
});

test("only sends for an accumulated backlog and waits three days before repeating", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "andy-release-nudge-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const sent = [];
  const options = {
    channel: "dev", stateFile: path.join(dir, "receipt.json"),
    deliver: async (channel, body) => sent.push({ channel, ...body })
  };
  const backlog = count => async () => ({ sha, count, stableTag: "v1.20.0" });
  await runReleaseNudge({ ...options, now, backlog: backlog(24) });
  await runReleaseNudge({ ...options, now: now + day, backlog: backlog(25) });
  await runReleaseNudge({ ...options, now: now + 2 * day, backlog: backlog(26) });
  assert.equal(sent.length, 1);
  assert(sent[0].content.includes("25 unreleased notes"));
  assert.deepEqual(sent[0].allowed_mentions, { parse: [] });
  await runReleaseNudge({ ...options, now: now + 4 * day, backlog: backlog(26) });
  assert.equal(sent.length, 2);
});
