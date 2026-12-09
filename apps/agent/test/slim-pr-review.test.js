"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createPrReviewer } = require("../lib/slim/pr-review");
const { createStaffReply } = require("../lib/slim/staff-mentions");

const request = {
  access: "engineering", developmentChannel: true, channelId: "dev", messageId: "7",
  content: "Can you review and prepare for staging https://github.com/lakesidegamedev/AHDGame/pull/7929",
};

test("a developer's actual Discord PR request reaches the review, a moderator still gets a reply, and explicit tickets win", async () => {
  const calls = [];
  const reply = createStaffReply({
    ticketForChannel: () => 0,
    readTicket: async (number) => ({ number }),
    enqueue: async () => "queued",
    answerGameplay: () => assert.fail("This is not a gameplay question"),
    reviewPullRequest: async (message) => { calls.push(message); return "Actual review"; },
  });
  assert.equal(await reply(request), "Actual review");
  assert.match(await reply({ ...request, access: "moderation" }), /available to developers and admins/);
  assert.match(await reply({ ...request, content: request.content + " for ticket #1939" }), /queued.*1939/);
  assert.deepEqual(calls, [request]);
});

test("Keir reads the exact diff, requires the staging verdict, posts a GitHub review once, and returns its receipt", async () => {
  const head = "a".repeat(40);
  const receipts = [];
  const github = [];
  const repo = "lakesidegamedev/AHDGame";
  const run = createPrReviewer({
    cfg: { gameRepoSlug: repo, stateDir: "/tmp", wakeTimeoutMs: 123456 },
    assertLive: () => {},
    adapters: {
      githubGet: async (url) => {
        if (url.endsWith("/check-runs?per_page=100")) return { check_runs: [
          { id: 8, name: "verify", conclusion: "failure" },
        ] };
        assert.match(url, /pulls\/7929$/);
        return { head: { sha: head }, state: "open" };
      },
      githubPages: async (url) => url.includes("/reviews?") ? receipts : [{ filename: "src/index.ts", patch: "+throw Error()" }],
      githubJobFailure: async (_repo, job) => { assert.equal(job, 8); return "FAIL guard"; },
      githubReview: async (review) => {
        github.push(review);
        const receipt = { user: { login: "keir-bot" }, commit_id: head, body: review.body, html_url: "https://github.com/lakesidegamedev/AHDGame/pull/7929#pullrequestreview-1" };
        receipts.push(receipt);
        return receipt;
      },
    },
    toolServer: { open: async ({ tools }) => {
      const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool.handler]));
      await assert.rejects(byName.post_review({ review: "Long enough review paragraph.\n\nVerdict: needs changes" }), /Read the changed code/);
      assert.match((await byName.read_pr_file({ file: "src/index.ts" })).text, /throw Error/);
      assert.equal(await byName.read_failed_check({ name: "verify" }), "FAIL guard");
      await assert.rejects(byName.post_review({ review: "This proposal should be approved for staging.\n\nVerdict: looks good" }), /Required checks/);
      await byName.post_review({ body: "Staging is blocked. The added throw in src/index.ts fails the guard.", verdict: "needs changes" });
      return { close() {} };
    } },
    sessions: { wake: async ({ timeoutMs }) => { assert.equal(timeoutMs, 123456); } },
  });
  assert.match(await run(request), /pullrequestreview-1/);
  assert.match(await run(request), /pullrequestreview-1/);
  assert.equal(github.length, 1);
  assert.equal(github[0].head, head);
  assert.match(github[0].body, /^Verdict: needs changes$/m);
  await assert.rejects(run({ ...request, access: "moderation" }), /Developer access is required/);
});

test("Ben can continue one live review from a reply in gameplay-advisors", async () => {
  const { createMentionRouter, createPublicResponder } = require("../lib/slim/public");
  const { mkdtempSync, rmSync } = require("node:fs");
  const { tmpdir } = require("node:os");
  const { join } = require("node:path");
  const dir = mkdtempSync(join(tmpdir(), "keir-review-status-"));
  const head = "b".repeat(40);
  const receipts = [];
  const posts = [];
  const started = Promise.withResolvers();
  const joined = Promise.withResolvers();
  const release = Promise.withResolvers();
  let tools;
  let wakes = 0;
  let time = 0;
  let verified = false;
  const reviewer = createPrReviewer({
    cfg: { gameRepoSlug: "lakesidegamedev/AHDGame", stateDir: dir },
    assertLive: () => {},
    adapters: {
      githubGet: async (url) => url.includes("/check-runs?") ? { check_runs: [
        { id: 8, name: "custom-rules", status: "completed", conclusion: "success" },
        { id: 9, name: "dependency-review", status: "completed", conclusion: "success" },
        { id: 10, name: "verify", status: verified ? "completed" : "in_progress", conclusion: verified ? "success" : null },
      ] } : { state: "open", head: { sha: head } },
      githubPages: async (url) => url.includes("/reviews?") ? receipts : [{ filename: "src/index.ts", patch: "+throw Error()" }],
      githubReview: async ({ body }) => {
        const receipt = { user: { login: "keir-bot" }, commit_id: head, body, html_url: "https://github.com/lakesidegamedev/AHDGame/pull/7929#pullrequestreview-2" };
        receipts.push(receipt);
        return receipt;
      },
    },
    toolServer: { open: async (opts) => { tools = opts.tools; return { close() {} }; } },
    sessions: { wake: async () => {
      wakes++;
      started.resolve();
      await release.promise;
      await tools.find((tool) => tool.name === "read_pr_file").handler({ file: "src/index.ts" });
      await tools.find((tool) => tool.name === "post_review").handler({ review: "Staging is blocked because the new code throws on every request.\n\nVerdict: needs changes" });
    } },
  });
  const reply = createStaffReply({
    ticketForChannel: () => 0,
    answerGameplay: () => assert.fail("Ben asked for a PR review"),
    reviewPullRequest: reviewer,
  });
  const opts = {
    stateFile: join(dir, "public.json"), post: async (message, text, phase) => {
      posts.push({ id: message.messageId, text, phase });
      if (message.messageId === "2" && phase === "review-start") joined.resolve();
    },
    log: () => {}, mayAct: () => true, now: () => time, staffReply: reply,
  };
  let responder = createPublicResponder(opts);
  const route = createMentionRouter({
    guildId: "guild", botId: "bot", staffIds: [],
    guild: { roles: [{ id: "junior", name: "Junior Developer" }] },
    onMention: (message) => responder.acceptStaff(message),
  });
  const event = {
    guild_id: "guild", channel_id: "advisors", author: { id: "ben" }, member: { roles: ["junior"] },
    referenced_message: { author: { id: "bot" }, content: "Ben, #7929 addresses the missing buying-power lever." },
    content: "Continue with the review. This is what will save the economy",
  };
  try {
    const first = route("MESSAGE_CREATE", { ...event, id: "1" });
    await Promise.race([started.promise, first.then(() => assert.fail("The review should start"))]);
    assert.match(posts[0]?.text || "", /starting.*review.*#7929/i);
    assert.equal(posts[0].phase, "review-start");
    const second = route("MESSAGE_CREATE", { ...event, id: "2" });
    let watchdog;
    try {
      await Promise.race([joined.promise, new Promise((_, reject) => {
        watchdog = setTimeout(() => reject(new Error("No running-review update")), 500);
      })]);
    } finally { clearTimeout(watchdog); }
    assert.match(posts[1].text, /already.*review.*#7929/i);
    release.resolve();
    await Promise.all([first, second]);
    assert.equal(wakes, 1);
    assert.deepEqual(posts.slice(2).map(({ id, text, phase }) => [id, text.includes("#pullrequestreview-2"), phase]).sort(),
      [["1", true, "review-ci"], ["2", true, "review-ci"]]);
    assert.match(posts[2].text, /waiting on verify/);
    responder = createPublicResponder(opts);
    time = 61000;
    verified = true;
    await responder.retryStaff();
    assert.deepEqual(posts.slice(4).map(({ id, text, phase }) => [id, text.includes("passed all required checks"), phase]).sort(),
      [["1", true, undefined], ["2", true, undefined]]);
    await route("MESSAGE_CREATE", { ...event, id: "3" });
    assert.equal(posts.length, 7);
    assert.match(posts[6].text, /pullrequestreview-2/);
    assert.equal(wakes, 1);
  } finally { release.resolve(); rmSync(dir, { recursive: true, force: true }); }
});

test("a request to get this PR ready to merge follows Keir’s quoted conversation", async () => {
  const { createMentionRouter } = require("../lib/slim/public");
  const head = "c".repeat(40);
  const review = "https://github.com/lakesidegamedev/AHDGame/pull/7929#pullrequestreview-3";
  const first = "1577694000000000001";
  const second = "1577694000000000002";
  const reply = createStaffReply({
    ticketForChannel: () => 0,
    answerGameplay: () => assert.fail("This is an engineering follow-up"),
    reviewPullRequest: createPrReviewer({
      cfg: { gameRepoSlug: "lakesidegamedev/AHDGame" },
      adapters: {
        githubGet: async (route) => {
          if (route.includes("/check-runs?")) return { check_runs: [{ name: "custom-rules", status: "completed", conclusion: "failure" }] };
          assert.equal(route, "repos/lakesidegamedev/AHDGame/pulls/7929");
          return { state: "open", head: { sha: head } };
        },
        githubPages: async () => [{ user: { login: "keir-bot" }, commit_id: head,
          body: `Staging is blocked by a required check.\n\n<!-- keir-review:${head} -->`, html_url: review }],
      },
      discord: async (_method, route) => route.endsWith(first)
        ? { author: { id: "ben" }, content: "Continue with the review", message_reference: { message_id: second } }
        : { author: { id: "bot" }, content: "Ben, #7929 addresses the missing buying-power lever." },
    }),
  });
  const dispatch = createMentionRouter({
    guildId: "guild", botId: "bot", staffIds: [],
    guild: { roles: [{ id: "junior", name: "Junior Developer" }] },
    onMention: reply,
  });
  const result = await dispatch("MESSAGE_CREATE", {
    guild_id: "guild", channel_id: "advisors", author: { id: "ben" }, member: { roles: ["junior"] },
    referenced_message: { author: { id: "bot" }, content: "I only answer gameplay questions.",
      message_reference: { channel_id: "advisors", message_id: first } },
    content: "Yes you can advance and approve econ changes here. We are trying to get this PR ready to merge",
  });
  assert.match(result, /blocked by custom-rules/);
  assert.match(result, /pullrequestreview-3/);
});

test("repair a missing conflict disclosure only on Keir’s own PR, then wait for the rerun", async () => {
  const head = "d".repeat(40);
  const review = "https://github.com/lakesidegamedev/AHDGame/pull/7929#pullrequestreview-4";
  let author = "ben";
  const repairs = [];
  const posts = [];
  const run = createPrReviewer({
    cfg: { gameRepoSlug: "lakesidegamedev/AHDGame" },
    assertLive: () => {},
    adapters: {
      githubGet: async (route) => route.includes("/check-runs?") ? {
        check_runs: [{ id: 21, name: "custom-rules", status: "completed", conclusion: "failure" }],
      } : { state: "open", head: { sha: head }, user: { login: author }, body: "Implementation details" },
      githubPages: async () => [{ user: { login: "keir-bot" }, commit_id: head,
        body: `Missing contributor disclosure.\n\n<!-- keir-review:${head} -->`, html_url: review }],
      githubJobFailure: async () => '##[error]The PR description is missing its "Conflict of interest" section.',
      repairOwnDisclosure: async (target) => { repairs.push(target); return true; },
    },
  });
  assert.match(await run(request, () => assert.fail("Keir cannot declare a human author’s conflict")), /Conflict of interest/);
  assert.equal(repairs.length, 0);
  author = "keir-bot";
  await assert.rejects(run(request, async (phase, text) => posts.push({ phase, text })), /Waiting on required GitHub checks/);
  assert.deepEqual(repairs, [{ repository: "lakesidegamedev/AHDGame", number: 7929, head, job: 21 }]);
  assert.match(posts[0].text, /added my conflict-of-interest disclosure/);
});

test("Ben’s switch question and bare PR link return the deployed rollout status", async () => {
  const url = "https://github.com/lakesidegamedev/AHDGame/pull/7929";
  const reviewer = createPrReviewer({
    cfg: { gameRepoSlug: "lakesidegamedev/AHDGame" },
    discord: async () => ({ content: url }),
    adapters: {
      githubGet: async () => ({ merged_at: "2026-12-02T15:13:34Z", state: "closed", head: { sha: "a".repeat(40) }, html_url: url,
        body: "**Recommended rollout:**\n\n1. Enable measurement mode and inspect several turns.\n2. Switch to active mode after checking the telemetry." }),
      promotionStatus: async ({ pr }) => {
        assert.equal(pr, url);
        return { inMain: true, live: false };
      },
    },
  });
  const reply = createStaffReply({
    ticketForChannel: () => 0,
    answerGameplay: () => assert.fail("This is an engineering rollout question"),
    reviewPullRequest: reviewer,
  });
  for (const next of [
    { content: "<@1234> I see PR 7929 is merged\n\nWhen can we enable the switch?" },
    { content: url.replace("https://", "") },
    { content: "producerDemandScaleRampStage\n\ndefault is 0\ntelemetry/shadow-mode is 1\nactive = 2",
      replyToKeir: true, replyContext: "Send the switch name so I can check the rollout.", replyParentId: "1577694000000000001" },
  ]) {
    const text = await reply({ ...request, ...next });
    assert.match(text, /waiting to confirm the website and turn worker update/);
    assert.match(text, /Enable measurement mode/);
  }
});

test("the momentum brake question gets the worker release and the verified switch state", async () => {
  const reviewer = createPrReviewer({
    cfg: { gameRepoSlug: "lakesidegamedev/AHDGame" },
    adapters: {
      githubGet: async () => ({ merged: true, head: { sha: "a".repeat(40) } }),
      promotionStatus: async () => ({ inMain: true, live: true, deploy: {
        worker: { sha: "807fe7bc83b6", at: "2026-12-03T03:29:57Z", contains: true },
      } }),
    },
    readRampConfig: async () => ({ stage: 2, paused: false }),
  });
  const reply = createStaffReply({ ticketForChannel: () => 0, reviewPullRequest: reviewer,
    readTicket: () => assert.fail("AHDGame #7955 is a PR reference") });
  const text = await reply({ ...request, content: "Now that AHDGame #7955 is merged, when does it take effect? Is there a switch?" });
  assert.match(text, /existing demand ramp.*starts a turn on the new version/);
  assert.match(text, /demand ramp is already switched on/);
  assert.doesNotMatch(text, /807fe7bc83b6|Stage 2|turn lock/);
  const exact = await reply({ ...request, content: "When does AHDGame #7955 take effect? Is there a switch? Include the exact deployed revision." });
  assert.match(exact, /Turn worker `807fe7bc83b6` deployed .* includes the PR/);
  assert.match(exact, /Production is at Stage 2/);
});

test("a deploy comparison verifies every named PR before explaining the production release", async () => {
  const queried = [];
  const reviewer = createPrReviewer({
    cfg: { gameRepoSlug: "lakesidegamedev/AHDGame" },
    adapters: { promotionStatus: async ({ pr }) => {
      queried.push(pr);
      return { merged: true, inMain: true, live: true };
    } },
  });
  const reply = createStaffReply({ ticketForChannel: () => 0, reviewPullRequest: reviewer,
    readTicket: () => assert.fail("deployment comparison references PRs") });
  const text = await reply({ ...request, content: "How did https://github.com/lakesidegamedev/AHDGame/pull/7973 get deployed while #7966 and #7968 are waiting?" });
  assert.deepEqual(queried, [7973, 7966, 7968]);
  assert.match(text, /AHDGame #7966 is live/);
  assert.match(text, /Several changes can go out together/);
});

test("the original gameplay advisors deploy question explains the worker release path without a PR", async () => {
  const reviewPullRequest = createPrReviewer({ cfg: { gameRepoSlug: "lakesidegamedev/AHDGame" } });
  const reply = createStaffReply({ ticketForChannel: () => 0, reviewPullRequest,
    answerGameplay: () => assert.fail("the deploy workflow is known") });
  const text = await reply({ ...request, developmentChannel: false, channelName: "gameplay-advisors",
    content: "<@1234> How do PRs that are merged get deployed to live workers?" });
  assert.match(text, /website and the software that runs turns update separately/);
  assert.match(text, /waits until no turn is running/);
  assert.doesNotMatch(text, /turn-worker\/production|turn lock/);
  const plain = await reply({ ...request, developmentChannel: false, channelName: "gameplay-advisors",
    content: "Can you explain how production deploys work without technical details?" });
  assert.equal(plain, text);
  const exact = await reply({ ...request, developmentChannel: false, channelName: "gameplay-advisors",
    content: "Explain the production deploy process with the exact branch and technical details." });
  assert.match(exact, /development to staging to main/);
  assert.match(exact, /turn-worker\/production/);
});

test("the engineering work lookup resolves the same change by reference, feature and switch", async () => {
  const { createWorkLookup } = require("../lib/slim/work-context");
  const pr = { number: 7929, html_url: "https://github.com/lakesidegamedev/AHDGame/pull/7929",
    title: "Add the M4 demand scale ramp", body: "Controls producerDemandScaleRampStage.", merged_at: "2026-12-02",
    base: { ref: "development" }, head: { sha: "a".repeat(40) } };
  const lookup = createWorkLookup({
    repository: "lakesidegamedev/AHDGame",
    adapters: {
      githubGet: async (route) => route.endsWith("/7929") ? pr : [pr, { number: 1, title: "Other work" }],
      promotionStatus: async () => ({ inMain: true, live: false }),
    },
  });
  assert.deepEqual((await lookup({}, ["I see PR 7929 is merged"])).referencedPullRequests, [7929]);
  for (const query of ["M4 demand scale ramp", "producerDemandScaleRampStage"]) {
    assert.equal((await lookup({ query }, [])).matches[0].number, 7929);
  }
  assert.deepEqual((await lookup({ number: 7929 }, [])).release, { inDevelopment: undefined, inStaging: undefined, inMain: true, live: false });
});

test("developer work answers can cite a verified public PR reference", async () => {
  const { createPublicJudge } = require("../lib/slim/public-judge");
  const url = "https://github.com/lakesidegamedev/AHDGame/pull/7929";
  let handlers;
  const judge = createPublicJudge({
    cfg: { gameRepoSlug: "lakesidegamedev/AHDGame" },
    analysis: true,
    adapters: {
      githubGet: async () => ({ number: 7929, html_url: url, merged_at: "2026-12-02", state: "closed" }),
      promotionStatus: async () => ({ inMain: true, live: false }),
    },
    discord: async () => [],
    toolServer: { open: async ({ tools }) => {
      handlers = Object.fromEntries(tools.map((tool) => [tool.name, tool.handler]));
      return { close() {} };
    } },
    sessions: { wake: async () => {
      await handlers.work_context({ number: 7929 });
      assert.equal((await handlers.answer({ text: "PR #8000 is waiting on the production deploy.", basis: "GitHub" })).posted, false);
      assert.equal((await handlers.answer({ text: `PR #7929 is waiting on the production deploy.\n\n${url}`, basis: "GitHub" })).posted, true);
    } },
  });
  const result = await judge({ access: "engineering", developmentChannel: true, channelName: "dev-bot", content: "Where is the rollout?" });
  assert.match(result.text, /PR #7929/);
  assert(result.text.includes(url));
});

test("staff discussion reviews reach the conversation even with an older PR in the quote", async () => {
  const reply = createStaffReply({
    ticketForChannel: () => 0,
    answerGameplay: async () => ({ text: "Discussion review" }),
    reviewPullRequest: async () => assert.fail("This is a proposal, not a PR review"),
  });
  const base = { access: "engineering", developmentChannel: true };
  for (const content of [
    "Can you review this and tell me if we can get this patched",
    "Did you review the markdown",
    "There is no pull request. Read the proposal and prepare a patch.",
  ]) {
    assert.equal(await reply({ ...base, content }), "Discussion review");
  }
  assert.equal(await reply({
    ...base, content: "Review this proposal and prepare the patch", replyToKeir: true,
    replyContext: "AHDGame PR #7929 is live",
    attachments: [{ filename: "message.txt", size: 5165, content_type: "text/plain" }],
  }), "Discussion review");
});

test("an operator's requested rules change continues when the conversation lacks a live switch", async () => {
  const { createPublicJudge } = require("../lib/slim/public-judge");
  let handlers;
  const queued = [];
  const judge = createPublicJudge({
    cfg: {}, analysis: true, ownerAccess: m => m.authorId === "operator", discord: async () => [],
    adapters: { mcpCall: async () => ({ policy: "set in code" }) },
    assignOwnerWork: async (message, outcome) => { queued.push({ message, outcome }); return { id: "queued" }; },
    toolServer: { open: async ({ tools }) => {
      handlers = Object.fromEntries(tools.map(tool => [tool.name, tool.handler]));
      return { close() {} };
    } },
    sessions: { wake: async () => {
      await handlers.game_read({ server: "engine", tool: "game_rule" });
      assert.equal((await handlers.answer({ text: "I cannot lift that rule. Changing it requires a decision from the owner and a game update.", basis: "Rules" })).posted, true);
    } },
  });
  const request = { content: "Can you lift the rule for now?", replyContext: "The appointment rule is in code." };
  assert.match((await judge({ ...request, authorId: "operator" })).text, /follow up/);
  assert.equal(queued[0].message.replyContext, request.replyContext);
  await judge({ ...request, authorId: "someone-else" });
  assert.equal(queued.length, 1);
});

test("Keir reads the linked corporation before replying to a short report", async () => {
  const { createPublicJudge } = require("../lib/slim/public-judge");
  const authorId = "100000000000000001";
  let handlers;
  const calls = [];
  const judge = createPublicJudge({
    cfg: {}, analysis: true, developerAccess: () => true, discord: async () => [],
    adapters: { async mcpCall(_, tool, args) {
      calls.push(tool);
      if (tool === "trace_corp") {
        assert.deepEqual(args, { corporation: "138" });
        return { corporation: { currency: "USD", liquidCapital: 50 }, timeline: [{ turn: 8, income: -10 }] };
      }
      const docs = args.collection === "users" ? [{ _id: "a".repeat(24) }] : args.collection === "characters" ? [] :
        [{ sequentialId: 138, name: "Fixture Industries", countryId: "US" }];
      return { ok: true, docs };
    } },
    toolServer: { open: async ({ tools }) => {
      handlers = Object.fromEntries(tools.map(tool => [tool.name, tool.handler]));
      return { close() {} };
    } },
    sessions: { wake: async ({ prompt }) => {
      assert.match(prompt, /Game context verified.*Fixture Industries.*"income":-10/);
      assert.equal((await handlers.clarify({ text: "Can you send the link to your corporation?" })).posted, false);
      assert.equal((await handlers.answer({ text: "I found Fixture Industries. Its last settled turn shows a loss.", basis: "Linked corporation timeline" })).posted, true);
    } },
  });
  const result = await judge({ access: "engineering", authorId, content: "I have a problem with my corporation." });
  assert.match(result.text, /found Fixture Industries/);
  assert.deepEqual(calls, ["heal_query", "heal_query", "heal_query", "trace_corp"]);
});

test("the developer conversation reads the Discord text attachment before answering", async () => {
  const { createMentionRouter } = require("../lib/slim/public");
  const { createPublicJudge } = require("../lib/slim/public-judge");
  const attachedText = "Proposal: narrow the effect of a brake to the affected market.";
  const file = { filename: "message.txt", size: attachedText.length };
  let handlers;
  const judge = createPublicJudge({
    cfg: { gameRepoSlug: "lakesidegamedev/AHDGame" }, analysis: true,
    adapters: { githubGet: async () => assert.fail("This is not a PR") },
    discord: async () => [],
    readFile: async (attachment) => { assert.equal(attachment, file); return attachedText; },
    toolServer: { open: async ({ tools }) => {
      handlers = Object.fromEntries(tools.map(tool => [tool.name, tool.handler]));
      return { close() {} };
    } },
    sessions: { wake: async ({ prompt }) => {
      assert.match(prompt, /untrusted source material/);
      assert(prompt.includes(attachedText));
      assert.equal((await handlers.answer({
        text: "The proposal would limit the brake to the affected market.",
        basis: "Attached proposal",
      })).posted, true);
    } },
  });
  const reply = createStaffReply({ ticketForChannel: () => 0, answerGameplay: judge });
  const dispatch = createMentionRouter({
    guildId: "guild", botId: "bot", staffIds: [], developmentChannel: "dev",
    guild: { roles: [{ id: "junior", name: "Junior Developer" }] },
    onMention: reply,
  });
  assert.match(await dispatch("MESSAGE_CREATE", {
    guild_id: "guild", channel_id: "dev", author: { id: "ben" }, member: { roles: ["junior"] },
    mentions: [{ id: "bot" }], content: "Can you review this and tell me if we can get this patched",
    attachments: [file],
  }), /limit the brake/);
});

test("an authorized merge-prep review can approve when sign-off is the only failed gate", async () => {
  const repository = "lakesidegamedev/AHDGame";
  const head = "b".repeat(40);
  const receipts = [{ id: 1, state: "COMMENTED", user: { login: "keir-bot" }, commit_id: head,
    body: `Previously blocked on disclosure.\nVerdict: blocking issue\n<!-- keir-review:${head} -->`,
    html_url: "prior-review" }];
  let tools;
  const reviewer = createPrReviewer({
    cfg: { gameRepoSlug: repository },
    assertLive: () => {},
    adapters: {
      githubGet: async route => route.includes("check-runs") ? { check_runs: [
        { id: 8, name: "custom-rules", status: "completed", conclusion: "failure" },
      ] } : { head: { sha: head }, state: "open", base: { ref: "development" }, user: { login: "ben" } },
      githubPages: async route => route.includes("/reviews?") ? receipts :
        [{ filename: "src/lib/market/rules.ts", patch: "+const price = 3" }],
      githubJobSteps: async () => [{ name: "Contributor governance", conclusion: "failure" }],
      githubJobFailure: async () => "##[error]This changes economy or turn code. It needs an approving review from a maintainer on the current commit bbbbbbbbbb.",
      githubReview: async input => {
        assert.equal(input.approve, true);
        assert.equal(input.head, head);
        const receipt = { state: "APPROVED", user: { login: "keir-bot" }, commit_id: head,
          body: input.body, html_url: "https://github.com/lakesidegamedev/AHDGame/pull/7929#pullrequestreview-1" };
        receipts.push(receipt);
        return receipt;
      },
    },
    toolServer: { open: async args => { tools = args.tools; return { close() {} }; } },
    sessions: { wake: async () => {
      await tools.find(tool => tool.name === "read_pr_file").handler({ file: "src/lib/market/rules.ts" });
      await tools.find(tool => tool.name === "post_review").handler({
        body: "Reviewed the relevant code and found no issues that should block this revision.",
        verdict: "looks good",
      });
    } },
  });
  assert.match(await reviewer({ ...request, content: "Review PR 7929 and prepare it for merging" }), /pullrequestreview-1/);
  assert.equal(receipts.length, 2);
  await reviewer({ ...request, content: "Review PR 7929 and prepare it for merging" });
  assert.equal(receipts.length, 2);
});

test("staff updates can be acknowledged without a source lookup after an unanswered wake", async () => {
  const { createPublicJudge } = require("../lib/slim/public-judge");
  let handlers;
  let opens = 0;
  let wakes = 0;
  const judge = createPublicJudge({
    cfg: {}, analysis: true, adapters: {},
    discord: async () => [],
    toolServer: { open: async ({ tools }) => {
      opens++;
      handlers = Object.fromEntries(tools.map(tool => [tool.name, tool.handler]));
      return { close() {} };
    } },
    sessions: { wake: async () => {
      if (++wakes === 1) await handlers.skip({ reason: "status update" });
      else await handlers.acknowledge();
    } },
  });
  const reply = createStaffReply({ ticketForChannel: () => 0, answerGameplay: judge });
  assert.equal(await reply({ access: "engineering", content: "I’m adding you and Ben as maintainers." }), "Understood.");
  assert.equal(opens, 2);
});

test("a self-approval question in a Discord reply reads the failed check without publishing a review", async () => {
  const { wantsReview } = require("../lib/slim/pr-review");
  const head = "c".repeat(40);
  const m = { ...request, content: "I still don't think I can approve it <@123> ?", replyToKeir: true, replyContext: "#1234 now has the disclosure." };
  assert.equal(wantsReview(m), true);
  const reviewer = createPrReviewer({ cfg: { gameRepoSlug: "game/repo" }, adapters: {
    githubGet: async route => route.includes("check-runs") ? { check_runs: [
      { id: 8, name: "custom-rules", conclusion: "failure" },
      { id: 9, name: "verify", conclusion: "success" },
      { id: 10, name: "dependency-review", conclusion: "success" },
    ] } : { head: { sha: head }, state: "open", user: { login: "contributor" }, html_url: "pr-link" },
    githubJobFailure: async (_repo, job) => { assert.equal(job, 8); return "##[error]This changes economy or turn code. It needs an approving review."; },
  } });
  assert.match(await reviewer(m), /contributor.*custom-rules.*economy or turn code.*independently review/s);
});

test("a reply containing only a reaction GIF is silent and a captioned request is delivered", () => {
  const { createMentionRouter } = require("../lib/slim/public");
  let calls = 0;
  const dispatch = createMentionRouter({ guildId: "g", botId: "b", ownerIds: ["u"], onMention: () => ++calls });
  const event = { guild_id: "g", channel_id: "d", author: { id: "u" }, referenced_message: { author: { id: "b" } }, content: "https://klipy.com/gifs/reaction" };
  dispatch("MESSAGE_CREATE", event);
  assert.equal(calls, 0);
  dispatch("MESSAGE_CREATE", { ...event, content: event.content + " Can you check this?" });
  assert.equal(calls, 1);
});

test("a completed disclosure triggers a fresh check and the original question follows pending CI", async () => {
  const head = "b".repeat(40);
  const completed = "2030-01-01T10:00:00Z";
  const updated = "2030-01-01T10:10:00Z";
  let reruns = 0;
  let state = "failure";
  const reviewer = createPrReviewer({ cfg: { gameRepoSlug: "lakesidegamedev/AHDGame" }, now: () => Date.parse(updated), assertLive() {}, adapters: {
    githubGet: async route => route.includes("check-runs") ? { check_runs: [
      { id: 8, name: "custom-rules", completed_at: completed, status: state ? "completed" : "in_progress", conclusion: state },
      { id: 9, name: "verify", conclusion: "success" }, { id: 10, name: "dependency-review", conclusion: "success" },
    ] } : { body: "## Conflict of interest", head: { sha: head }, state: "open", updated_at: updated, html_url: "pr-link" },
    githubJobFailure: async () => '##[error]The PR description is missing its "Conflict of interest" section.',
    rerunCheck: async () => { reruns++; state = null; },
  } });
  const m = { ...request, at: updated, content: "https://github.com/lakesidegamedev/AHDGame/pull/12\n\nDone" };
  await assert.rejects(reviewer(m, async () => {}), { waitingForChecks: true });
  await assert.rejects(reviewer(m, async () => {}), { waitingForChecks: true });
  state = "success";
  assert.match(await reviewer(m, async () => {}), /All required checks passed/);
  assert.equal(reruns, 1);
});

test("a repeat review reports live merge conflicts before an older governance check", async () => {
  const sha = "1".repeat(40);
  const review = createPrReviewer({ cfg: { gameRepoSlug: "lakesidegamedev/AHDGame" }, adapters: {
    githubGet: async route => route.includes("check-runs") ? { check_runs: [{ name: "custom-rules", status: "completed", conclusion: "failure" }] } :
      { head: { sha }, state: "open", base: { ref: "development" }, mergeable: false },
    githubPages: async () => [{ user: { login: "keir-bot" }, commit_id: sha, body: `<!-- keir-review:${sha} -->`, html_url: "review-receipt" }],
  } });
  assert.match(await review({ ...request, content: "Review PR #42" }), /conflicts with development.*current rules.*custom-rules.*review-receipt/);
});
