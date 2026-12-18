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
  reviewRequired = false, organization, ruleError, headRef = "fix/loan", baseRef = "development",
  headRepo = repo, files } = {}) {
  const writes = [];
  let merged = false;
  const merge = createGitHubMerge({
    organization, repositories: organization ? [] : [repo], token: "fixture",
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
      if (files && route.pathname.endsWith("/files")) {
        const page = Number(route.searchParams.get("page") || 1);
        return Response.json(files.slice((page - 1) * 100, page * 100));
      }
      if (options.method === "PUT") {
        assert.match(route.pathname, /\/pulls\/42\/merge$/);
        writes.push(JSON.parse(options.body));
        merged = writeLanded;
        return Response.json({ merged: true, sha: receipt });
      }
      return Response.json({
        head: { sha: initialHead, ref: headRef, repo: { full_name: headRepo } },
        base: { ref: baseRef, sha: "a".repeat(40) }, merged,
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

test("production card can only land the authorized canonical staging batch", async () => {
  const nonMain = gitHub({ headRef: "development", baseRef: "staging", files: [] });
  assert.equal((await nonMain.merge({ url, head }, { productionCard: true })).status, "outside_release_card_scope");
  assert.deepEqual(nonMain.writes, []);

  const withMigrations = gitHub({ headRef: "staging", baseRef: "main", files: [{ filename: "src/lib/migrations/registry.ts" }] });
  const inspected = await withMigrations.merge({ url }, { inspect: true, productionCard: true });
  assert.equal(inspected.status, "ready");
  assert.equal(inspected.migrationsPending, true);
  const mergedWithMigrations = await withMigrations.merge({ url, head }, { productionCard: true });
  assert.equal(mergedWithMigrations.status, "merged");
  assert.equal(typeof mergedWithMigrations.migrations_pending, "string");
  assert.ok(mergedWithMigrations.migrations_pending.includes("migration registry"));
  assert.deepEqual(withMigrations.writes, [{ sha: head, merge_method: "merge" }]);

  const clean = gitHub({ headRef: "staging", baseRef: "main", files: [] });
  const mergedClean = await clean.merge({ url, head }, { productionCard: true });
  assert.equal(mergedClean.status, "merged");
  assert.equal(mergedClean.migrations_pending, undefined);
  assert.deepEqual(clean.writes, [{ sha: head, merge_method: "merge" }]);
});

test("conditional merges can follow a local review while respecting the live required checks", async () => {
  const requestId = "222222222222222222";
  const { merge, writes } = gitHub({ reviewRequired: true, checks: validChecks.slice(1) });
  assert.equal((await merge({ url, head, message_id: requestId })).status, "waiting_for_required_checks");
  assert.deepEqual(writes, []);
  const green = gitHub({ reviewRequired: true });
  assert.equal((await green.merge({ url, head, message_id: requestId })).status, "merged");
  assert.equal(green.writes.length, 1);
});

test("does not claim a merge until GitHub confirms the result", async () => {
  const { merge } = gitHub({ writeLanded: false });
  await assert.rejects(merge({ url, head }), /did not verify/);
});

test("merges AHDGame release promotes as merge commits without the promotion wait", async () => {
  const workflow = [{ filename: ".github/workflows/ci.yml" }];
  for (const [headRef, baseRef] of [["development", "staging"], ["staging", "main"]]) {
    const { merge, writes } = gitHub({ headRef, baseRef, files: workflow, promotion: [{ html_url: url }] });
    const result = await merge({ url, head });
    assert.equal(result.status, "merged");
    assert.equal(result.release, `${headRef} -> ${baseRef}`);
    assert.equal(result.migrations_pending, undefined);
    assert.deepEqual(writes, [{ sha: head, merge_method: "merge" }]);
  }
});

test("flags pending migrations on a main release, even past the first page of files", async () => {
  const files = Array.from({ length: 150 }, (_, index) => ({ filename: `src/file-${index}.ts` }));
  files.push({ filename: "src/lib/migrations/registry.ts" });
  const { merge } = gitHub({ headRef: "staging", baseRef: "main", files });
  assert.match((await merge({ url, head })).migrations_pending, /migration registry/);
});

test("still refuses other AHDGame bases, forks, and unauthorized releases", async () => {
  for (const options of [
    { headRef: "fix/loan", baseRef: "main" },
    { headRef: "development", baseRef: "main" },
    { headRef: "staging", baseRef: "main", headRepo: "someone/AHDGame" }
  ]) {
    const { merge, writes } = gitHub(options);
    await assert.rejects(merge({ url, head }), /feature PRs into development/);
    assert.deepEqual(writes, []);
  }
  const denied = gitHub({ headRef: "staging", baseRef: "main", deny: true });
  await assert.rejects(denied.merge({ url, head }), /approval required/);
  assert.deepEqual(denied.writes, []);
});

const now = Date.parse("2026-12-07T01:00:00Z");
const messageId = ((BigInt(now - 1000) - 1420070400000n) << 22n).toString();
const guildId = "111111111111111111";
const channelId = "222222222222222222";
const botId = "333333333333333333";
const roleId = "444444444444444444";
const authorId = "555555555555555555";

function discord({ fields = {}, roles = [roleId], previous, clock = () => now, extraMessages = {},
  thread, threadHistory = [] } = {}) {
  return createDiscordMergeAuthorization({
    guildId, channelId, botId, roleId, primaryRepo: repo, now: clock,
    async discord(route) {
      if (route.startsWith("/guilds/")) {
        if (route.endsWith("/threads/active")) return { threads: thread ? [thread] : [] };
        return { user: { id: authorId }, roles };
      }
      if (thread && route === `/channels/${channelId}/messages/${messageId}`) {
        throw new Error("Unknown Message");
      }
      if (thread && route === `/channels/${thread.id}/messages/${messageId}`) {
        return {
          id: messageId, channel_id: thread.id, author: { id: authorId }, mentions: [],
          content: `<@${botId}> please merge PR #42`, ...fields
        };
      }
      if (thread && route === `/channels/${thread.id}/messages?limit=50`) return threadHistory;
      if (route.includes("?before=")) return previous ? [previous] : [];
      for (const [id, msg] of Object.entries(extraMessages)) {
        if (route.endsWith(`/messages/${id}`)) return msg;
      }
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
  const approval = await authorize(input);
  assert.match(approval.receipt, /Developer request/);
  approval.pinHead();
  assert.throws((await authorize({ ...input, head: receipt })).pinHead, /authorized PR head changed/);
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

test("named approval and slash approval work for verified developers", async () => {
  const input = { url, head, message_id: messageId };
  for (const content of ["Approve #42", "/approve #42",
    "The card never appeared. I am approving it.\n\n/approve #42"]) {
    const authorize = discord({ fields: { content } });
    assert.match((await authorize(input)).receipt, /Developer request/);
    await assert.rejects(authorize({ ...input, url: url.replace("42", "43") }), /does not authorize/);
  }
  for (const content of ["Approve #42?", "Do not approve #42", "> /approve #42"]) {
    await assert.rejects(discord({ fields: { content } })(input), /does not authorize/);
  }
  assert.ok((await discord({ fields: { content: "Approve #42 and #43" } })(input)).receipt.includes("Developer request"));
  await assert.rejects(discord({ fields: { content: "Approve #42" }, roles: [] })(input), /Developer role/);
});

test("accepts natural-language release approvals for AHD release promotes without requiring the PR number", async () => {
  const input = { url, head, message_id: messageId };
  for (const content of ["Approve release", "approve the release", "Promote to main", "ship the release", "Promote staging to main"]) {
    const auth = await discord({ fields: { content } })(input);
    assert.equal(auth.releaseApprovalOnly, true);
    const prod = createGitHubMerge({
      repositories: [repo], token: "fixture",
      authorize: async () => auth,
      async fetchImpl(target, options) {
        const route = new URL(target);
        if (route.pathname.endsWith("/check-runs")) return Response.json({ check_runs: validChecks });
        if (route.pathname.includes("/rules/branches/")) return Response.json([]);
        if (route.pathname.endsWith("/files")) return Response.json([]);
        if (options.method === "PUT") return Response.json({ merged: true, sha: receipt });
        return Response.json({
          head: { sha: head, ref: "staging", repo: { full_name: repo } },
          base: { ref: "main", sha: "a".repeat(40) }, merged: options.method !== "GET" ? true : false,
          merge_commit_sha: receipt, html_url: url, state: "open", mergeable: true
        });
      }
    });
    const feature = createGitHubMerge({
      repositories: [repo], token: "fixture",
      authorize: async () => auth,
      async fetchImpl(target) {
        const route = new URL(target);
        if (route.pathname.endsWith("/check-runs")) return Response.json({ check_runs: validChecks });
        if (route.pathname.includes("/rules/branches/")) return Response.json([]);
        return Response.json({
          head: { sha: head, ref: "fix/loan", repo: { full_name: repo } },
          base: { ref: "development", sha: "a".repeat(40) }, merged: false,
          merge_commit_sha: null, html_url: url, state: "open", mergeable: true
        });
      }
    });
    assert.equal((await prod({ url, head, message_id: messageId }, { inspect: true })).status, "ready");
    await assert.rejects(feature({ url, head, message_id: messageId }), error =>
      error.message.includes("AHDGame release promote"));
  }
  for (const content of ["Approve release?", "Don't approve release", "> Approve release", "Hold release"]) {
    await assert.rejects(discord({ fields: { content } })(input), error =>
      error.message.includes("does not authorize"));
  }
});

test("resolves affirmative replies to Andy release card embeds", async () => {
  const cardMessage = {
    author: { id: botId },
    channel_id: channelId,
    content: "",
    embeds: [{ title: "AHD #42 · chore(release): promote staging to main", url, description: "Ready." }]
  };
  const input = { url, head, message_id: messageId };
  for (const content of ["Approve", "Approve release", "Merge it", "Yes"]) {
    const auth = await discord({ fields: { content, mentions: [], referenced_message: cardMessage } })(input);
    assert.ok(auth.receipt.includes("Developer request"));
  }
  await assert.rejects(
    discord({ fields: { content: "Approve", mentions: [], referenced_message: cardMessage } })({ ...input, url: url.replace("42", "43") }),
    error => error.message.includes("does not authorize")
  );
});

test("accepts a natural Get it merged reply to Andy's PR status message", async () => {
  const status = { author: { id: botId }, channel_id: channelId,
    content: `PR [#42](<${url}>) is ready. Reply merge #42 when checks pass.` };
  const fields = { content: "Get it merged", mentions: [], referenced_message: status };
  const input = { url, head, message_id: messageId };
  assert.match((await discord({ fields })(input)).receipt, /Developer request/);
  await assert.rejects(discord({ fields })({ ...input, url: url.replace("42", "43") }),
    error => error.message.includes("does not authorize"));
});

test("resolves Get it merged from the unique PR in Andy's thread context", async () => {
  const threadId = (BigInt(messageId) - 5n).toString();
  const thread = { id: threadId, parent_id: channelId, owner_id: botId };
  const threadHistory = [
    { id: messageId, channel_id: threadId, author: { id: authorId }, content: "Get it merged" },
    { id: (BigInt(messageId) - 1n).toString(), channel_id: threadId, author: { id: botId },
      content: `PR [#42](<${url}>) passed CI and is waiting for the merge.`, embeds: [] }
  ];
  const fields = { content: "Get it merged", mentions: [] };
  const input = { url, head, message_id: messageId };
  assert.match((await discord({ fields, thread, threadHistory })(input)).receipt, /Developer request/);
  await assert.rejects(discord({ fields, thread, threadHistory })({ ...input, url: url.replace("42", "43") }),
    error => error.message.includes("does not authorize"));
});

test("still rejects Get it merged when no PR can be resolved from context", async () => {
  const fields = { content: "Get it merged" };
  await assert.rejects(discord({ fields })({ url, head, message_id: messageId }),
    error => error.message.includes("does not authorize"));
});

test("resolves merge it through the same developer's approval in the reply chain", async () => {
  const precedingId = "777777777777777777";
  const prior = { id: precedingId, author: { id: authorId }, channel_id: channelId,
    content: "The card never appeared.\n/approve #42" };
  const botReply = { author: { id: botId }, channel_id: channelId, content: `[${url}](<${url}>) waits for #43.`,
    message_reference: { message_id: precedingId }, referenced_message: prior };
  const fields = { content: "I need you to merge it, less word salad too", mentions: [], referenced_message: botReply };
  const input = { url, head, message_id: messageId };
  const authorize = discord({ fields });
  assert.match((await authorize(input)).receipt, /Developer request/);
  await assert.rejects(authorize({ ...input, url: url.replace("42", "43") }), /does not authorize/);
  await assert.rejects(discord({ fields: { ...fields, referenced_message: { ...botReply,
    referenced_message: { ...prior, author: { id: "888888888888888888" } } } } })(input), /does not authorize/);
});

test("can collect an approval while an open promotion holds the merge", async () => {
  const promotion = url.replace("42", "43");
  const { merge, writes } = gitHub({ promotion: [{ html_url: promotion }], headRef: "andy/current-developer-pr", files: [] });
  const candidate = await merge({ url }, { inspect: true, releaseCard: true });
  assert.equal(candidate.status, "ready");
  assert.equal(candidate.promotion, promotion);
  assert.equal((await merge({ url, head }, { releaseCard: true })).status, "waiting_for_promotion");
  assert.deepEqual(writes, []);
});

test("a reply approves the exact PR from Andy's merge proposal after a long CI run", async () => {
  const proposal = { author: { id: botId }, channel_id: channelId, content: `Approve merging ${url} at \`${head}\`?` };
  const authorize = discord({ fields: { content: "Yes", mentions: [], referenced_message: proposal } });
  assert.match((await authorize({ url, head, message_id: messageId })).receipt, /Developer request/);
  await assert.rejects(authorize({ url, head: receipt, message_id: messageId }), /does not authorize/);
});

test("accepts a Developer's edited follow-up that explicitly carries a merge instruction forward", async () => {
  const authorize = discord({ fields: {
    edited_timestamp: "edited",
    content: `what about this one “<@${botId}> review, grade, if fixes are needed fix them yourself, then merge. ${url}`
  } });
  assert.equal((await authorize({ url, head, message_id: messageId })).reviewRequired, true);
  await assert.rejects(authorize({ url: url.replace(/42$/, "420"), head, message_id: messageId }), /does not authorize/);
});

test("rejects role failures and review text describing a merge", async () => {
  for (const options of [
    { roles: [] }, { fields: { content: `“<@${botId}> merge ${url}”` } },
    { fields: { content: `Review this text: merge ${url}` } }
  ]) {
    await assert.rejects(discord(options)({ url, head, message_id: messageId }));
  }
});

test("rejects expired merge authorizations", async () => {
  const authorize = discord({ clock: () => now + (4 * 60 + 1) * 60_000 });
  await assert.rejects(authorize({ url, head, message_id: messageId }), /recent Developer authorization/);
});

test("the verified requesting Developer can approve their own Andy feature PR", async () => {
  const authorize = discord({ fields: { content: "Approve #42" } });
  const result = await authorize({ url, head, message_id: messageId });
  result.pinHead();
  const { merge, writes } = gitHub({ headRef: "andy/current-developer-pr", files: [] });
  assert.equal((await merge({ url, head })).status, "merged");
  assert.equal(writes.length, 1);
});

test("requires an explicit proposal reply for promotion bases and workflow changes", async () => {
  const directAuth = await discord()({ url, head, message_id: messageId });
  assert.throws(() => directAuth.requireExplicitProposal(), /Promotion merges and workflow changes/);

  const proposal = { author: { id: botId }, channel_id: channelId, content: `Approve merging ${url} at \`${head}\`?` };
  const replyAuth = await discord({ fields: { content: "Yes", mentions: [], referenced_message: proposal } })({
    url, head, message_id: messageId
  });
  replyAuth.requireExplicitProposal();
});

test("accepts valid #dev-bot button grant_id and still blocks promotion bases without explicit reply", async () => {
  const validGrant = "a1b2c3d4e5f60718";
  const auth = createDiscordMergeAuthorization({
    guildId, channelId, botId, roleId, primaryRepo: repo,
    discord: async () => { throw new Error("should not call discord"); },
    verifyGrant: async id => {
      if (id !== validGrant) throw new Error("The #dev-bot button grant expired");
      return { channel: channelId, developer: authorId };
    }
  });
  const granted = await auth({ url, head, grant_id: validGrant });
  assert.match(granted.receipt, /button grant/);
  assert.throws(() => granted.requireExplicitProposal(), /Promotion merges/);
  await assert.rejects(auth({ url, head, grant_id: "0000000000000000" }), /expired/);
  await assert.rejects(auth({ url, head, grant_id: "bad-grant!" }), /invalid/);
});
