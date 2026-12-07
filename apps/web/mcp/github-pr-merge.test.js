"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createDiscordMergeAuthorization, createGitHubMerge } = require("./github-pr-merge");

const repo = "lakesidegamedev/AHDGame";
const url = `https://github.com/${repo}/pull/42`;
const head = "b".repeat(40);
const receipt = "c".repeat(40);
const validChecks = ["verify", "dependency-review", "custom-rules"].map((name, id) => ({
  id, name, status: "completed", conclusion: "success"
}));

function gitHub({ checks = validChecks, promotion = [], initialHead = head, deny = false, writeLanded = true,
  reviewRequired = false, hasReadChanges, organization, ruleError } = {}) {
  const writes = [];
  let merged = false;
  const merge = createGitHubMerge({
    organization, repositories: organization ? [] : [repo], token: "fixture", hasReadChanges,
    async authorize() {
      if (deny) throw new Error("Developer approval required");
      return { receipt: "verified fixture", reviewRequired };
    },
    async fetchImpl(target, options) {
      const route = new URL(target);
      if (route.pathname === "/repos/lakesidegamedev/lakeside-platform") {
        return Response.json({ allow_squash_merge: false, allow_merge_commit: true, permissions: { push: true } });
      }
      if (route.pathname.endsWith("/check-runs")) return Response.json({ check_runs: checks });
      if (route.pathname.includes("/rules/branches/")) {
        return ruleError ? Response.json({ message: ruleError }, { status: 403 }) : Response.json([]);
      }
      if (route.searchParams.has("base")) return Response.json(promotion);
      if (options.method === "PUT") {
        assert.match(route.pathname, /\/pulls\/42\/merge$/);
        writes.push(JSON.parse(options.body));
        merged = writeLanded;
        return Response.json({ merged: true, sha: receipt });
      }
      return Response.json({
        head: { sha: initialHead, ref: "fix/loan" }, base: { ref: "development", sha: "a".repeat(40) }, merged,
        merge_commit_sha: merged ? receipt : null, html_url: url, state: "open", mergeable: true
      });
    }
  });
  return { merge, writes };
}

test("merges the authorized exact head and verifies the commit", async () => {
  const { merge, writes } = gitHub();
  assert.equal((await merge({ url, head })).merge_commit, receipt);
  assert.deepEqual(writes, [{ sha: head, merge_method: "squash" }]);
  assert.equal((await merge({ url, head })).status, "already_merged");
  assert.equal(writes.length, 1);
});

test("enables another organization repository and honors its merge settings", async () => {
  const { merge, writes } = gitHub({
    organization: "lakesidegamedev",
    ruleError: "Upgrade to GitHub Pro or make this repository public to enable this feature."
  });
  const platform = url.replace("AHDGame", "lakeside-platform");
  await assert.rejects(merge({ url: platform.replace("lakesidegamedev", "another-org"), head }), /allowed PR/);
  assert.equal((await merge({ url: platform, head })).status, "merged");
  assert.deepEqual(writes, [{ sha: head, merge_method: "merge" }]);
});

test("rejects unauthorized and changed heads before making a write", async () => {
  for (const options of [{ deny: true }, { initialHead: receipt }]) {
    const { merge, writes } = gitHub(options);
    await assert.rejects(merge({ url, head }), /approval required|head changed/);
    assert.deepEqual(writes, []);
  }
});

test("holds on a missing required check or an open promotion", async () => {
  for (const [options, expected] of [
    [{ checks: validChecks.slice(1) }, "waiting_for_required_checks"],
    [{ promotion: [{ html_url: url }] }, "waiting_for_promotion"]
  ]) {
    const { merge, writes } = gitHub(options);
    assert.equal((await merge({ url, head })).status, expected);
    assert.deepEqual(writes, []);
  }
});

test("conditional merges require the full diff for that exact head and request", async () => {
  const requestId = "222222222222222222";
  let reviewed = false;
  const { merge, writes } = gitHub({ reviewRequired: true, hasReadChanges(...parts) {
    assert.deepEqual(parts, [url, head, "a".repeat(40), requestId]);
    return reviewed;
  } });
  assert.equal((await merge({ url, head, message_id: requestId })).status, "waiting_for_diff_review");
  assert.deepEqual(writes, []);
  reviewed = true;
  assert.equal((await merge({ url, head, message_id: requestId })).status, "merged");
  assert.equal(writes.length, 1);
});

test("does not claim a merge until GitHub confirms the result", async () => {
  const { merge } = gitHub({ writeLanded: false });
  await assert.rejects(merge({ url, head }), /did not verify/);
});

const now = Date.parse("2026-12-07T01:00:00Z");
const messageId = ((BigInt(now - 1000) - 1420070400000n) << 22n).toString();
const guildId = "111111111111111111";
const channelId = "222222222222222222";
const botId = "333333333333333333";
const roleId = "444444444444444444";
const authorId = "555555555555555555";

function discord({ fields = {}, roles = [roleId], previous, verificationTime = now } = {}) {
  return createDiscordMergeAuthorization({
    guildId, channelId, botId, roleId, primaryRepo: repo, now: () => verificationTime,
    async discord(route) {
      if (route.startsWith("/guilds/")) return { user: { id: authorId }, roles };
      if (route.includes("?before=")) return previous ? [previous] : [];
      return {
        id: messageId, channel_id: channelId, author: { id: authorId }, mentions: [{ id: botId }],
        content: `<@${botId}> please merge PR #42`, ...fields
      };
    }
  });
}

test("accepts a directed Developer merge and binds retries to its first head", async () => {
  const authorize = discord();
  const input = { url, head, message_id: messageId };
  assert.match((await authorize(input)).receipt, /Developer request/);
  await assert.rejects(authorize({ ...input, head: receipt }), /authorized PR head changed/);
  await assert.rejects(authorize({ ...input, url: url.replace(/42$/, "43") }), /does not authorize/);
});

test("accepts review and merge if good for the exact linked PR", async () => {
  const authorize = discord({
    fields: { content: `<@${botId}> review and merge if good pls\n\n${url}` }
  });
  const input = { url, head, message_id: messageId };
  assert.match((await authorize(input)).receipt, /Developer request/);
  assert.equal((await authorize({ ...input, head: receipt })).reviewRequired, true);
  await assert.rejects(authorize({ ...input, url: url.replace(/42$/, "43") }), /does not authorize/);
});

test("accepts a directed review, grade, fix and merge request", async () => {
  const authorize = discord({
    verificationTime: now + 31 * 60_000,
    fields: { content: `<@${botId}> review, grade, if fixes are needed fix them yourself, then merge. ${url}` }
  });
  assert.equal((await authorize({ url, head, message_id: messageId })).reviewRequired, true);
});

test("resolves finish and merge against the same Developer's immediately preceding PR number", async () => {
  const fields = { content: `finish and merge <@${botId}>` };
  const previous = { channel_id: channelId, author: { id: authorId }, content: "42" };
  const input = { url, head, message_id: messageId };
  assert.equal((await discord({ fields, previous })(input)).reviewRequired, true);
  await assert.rejects(discord({ fields, previous })( { ...input, url: url.replace(/42$/, "43") } ), /does not authorize/);
  await assert.rejects(discord({ fields, previous: { ...previous, author: { id: botId, bot: true } } })(input),
    /does not authorize/);
});

test("does not revive a stale direct merge action", async () => {
  const authorize = discord({ verificationTime: now + 31 * 60_000 });
  await assert.rejects(authorize({ url, head, message_id: messageId }), /recent direct merge/);
});

test("a reply approves the exact PR from Andy's merge proposal after a long CI run", async () => {
  const proposal = { author: { id: botId }, channel_id: channelId, content: `Approve merging ${url} at \`${head}\`?` };
  const authorize = discord({
    fields: { content: "Yes", mentions: [], referenced_message: proposal },
    verificationTime: now + 31 * 60_000
  });
  assert.match((await authorize({ url, head, message_id: messageId })).receipt, /Developer request/);
  await assert.rejects(authorize({ url, head: receipt, message_id: messageId }), /does not authorize/);
});

test("rejects role failures, edited requests, and review text describing a merge", async () => {
  for (const options of [
    { roles: [] }, { fields: { edited_timestamp: "edited" } },
    { fields: { content: `Review this text: merge ${url}` } }
  ]) {
    await assert.rejects(discord(options)({ url, head, message_id: messageId }));
  }
});
