"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createBridge } = require("../lib/slim/coordination");
const {
  createDeveloperAccess,
  createProductionRoleAccess,
  developerDiagnostics,
  requesterCorporations,
} = require("../lib/slim/developer-work");

const channel = "100000000000000011",
  actor = "100000000000000012",
  role = "100000000000000013";
test("Discord developer can delegate in developer chat, and membership is rechecked on redelivery", async (t) => {
  let membership = [role];
  const developerOrigin = createDeveloperAccess({
    guildId: "100000000000000001",
    projectChannel: (c) => c === channel,
    discord: async (_, path) =>
      path.endsWith("/roles")
        ? [{ id: role, name: "Developer", permissions: "0" }]
        : { user: { id: actor }, roles: membership },
  });
  const queued = [];
  const bridge = createBridge({
    file: ":memory:",
    channel: "different",
    developers: new Set(),
    developerOrigin,
    projectChannel: (c) => c === channel,
    mayAct: () => true,
    discord: async () => ({ id: "notice" }),
    log: () => {},
    call: async (method, args) => {
      if (method === "submit") {
        queued.push(args);
        return { id: "assignment" };
      }
      if (method === "notices") return [];
    },
  });
  t.after(() => bridge.close());
  const m = {
    channelId: channel,
    authorId: actor,
    messageId: "100000000000000014",
    access: "engineering",
    content: "Please prepare a fix for the history export.",
  };
  await bridge.submitOwnerWork(m, "Investigate and repair the history export");
  assert.equal(queued[0].origin.developer, actor);
  assert.equal(bridge.accept(m), true);
  membership = [];
  await bridge.tick();
  assert.equal(queued.length, 1);
  await assert.rejects(
    bridge.submitOwnerWork(m, "Run this again"),
    /unavailable/,
  );
  assert.equal(await developerOrigin("another-channel", actor), false);
});
test("a delayed project result is posted as a fresh reply", async () => {
  const { createBridge } = require("../lib/slim/coordination");
  const now = Date.parse("2026-12-06T22:00:00Z");
  const discordId = time => String((BigInt(time) - 1420070400000n) << 22n);
  for (const [age, expected] of [[4 * 60 * 60_000, "POST"], [60_000, "PATCH"]]) {
    const sent = [];
    const original = discordId(now - 5 * 60 * 60_000);
    const previous = discordId(now - age);
    const fresh = discordId(now);
    const bridge = createBridge({ file: ":memory:", channel, developers: new Set([actor]), mayAct: () => true,
      now: () => now, log: error => assert.fail(error),
      call: async method => method === "notices" ? [{ id: "notice", task: "task", kind: "result", body: "Verified result.",
        origin: { channel, developer: actor, message: original }, replaceMessage: previous }] : null,
      discord: async (method, _, payload) => { sent.push({ method, payload }); return { id: method === "POST" ? fresh : previous }; },
    });
    await bridge.tick();
    assert.equal(sent[0].method, expected);
    if (expected === "POST") assert.equal(sent[0].payload.message_reference.message_id, original);
    await bridge.tick();
    assert.equal(sent.length, 1);
    bridge.close();
  }
});

test("developer diagnostics execute new advertised reads and check access on each call", async () => {
  let authorized = true;
  const name = "new_turn_diagnostic";
  const reads = [];
  const adapters = {
    mcpList: async () => [{ name, inputSchema: { type: "object" } }],
    mcpCall: async (...a) => {
      reads.push(a);
      return { phase: "complete" };
    },
  };
  const [list, read] = developerDiagnostics({
    adapters,
    check: async () => {
      if (!authorized) throw Error("revoked");
    },
  });
  assert.equal(
    (await list.handler({ server: "turndiag", tool: name }))[0].inputSchema
      .type,
    "object",
  );
  assert.deepEqual(
    await read.handler({ server: "turndiag", tool: name, args: { turn: 20 } }),
    { phase: "complete" },
  );
  await assert.rejects(
    read.handler({ server: "support", tool: name }),
    /Choose/,
  );
  await assert.rejects(
    read.handler({ server: "turndiag", tool: "unpublished" }),
    /Unknown/,
  );
  authorized = false;
  await assert.rejects(
    read.handler({ server: "turndiag", tool: name }),
    /revoked/,
  );
  assert.equal(reads.length, 1);
});

test("the requester's corporation is resolved using the authenticated Discord link", async () => {
  const account = "a".repeat(24), character = "b".repeat(24);
  const calls = [];
  const adapters = { async mcpCall(server, tool, args) {
    calls.push(args);
    assert.equal(server, "heal-ops");
    assert.equal(tool, "heal_query");
    if (args.collection === "users") return { ok: true, docs: [{ _id: account }] };
    if (args.collection === "characters") return { ok: true, docs: [{ _id: character }] };
    return { ok: true, docs: [{ sequentialId: 138, name: "Fixture Industries", countryId: "US", userId: account }] };
  } };
  assert.deepEqual(await requesterCorporations(adapters, actor), [{ corporation: "138", name: "Fixture Industries", country: "US" }]);
  assert.deepEqual(calls[0].filter, { discordId: actor });
  assert.deepEqual(calls[0].projection, { _id: 1 });
  assert.deepEqual(calls[1].filter, { userId: { $oid: account } });
  assert.deepEqual(calls[2].projection, { _id: 0, sequentialId: 1, name: 1, countryId: 1 });
  assert.equal(await requesterCorporations(adapters, "unverified mention"), undefined);
  assert.equal(calls.length, 3);
});

test("operators can discover and run corporation and sector diagnostics", async () => {
  const reads = [];
  const inputSchema = { type: "object" };
  const adapters = {
    mcpList: async () => ["trace_corp", "trace_sector", "entity_search", "trace_account"].map(name => ({ name, inputSchema })),
    mcpCall: async (...args) => { reads.push(args); return { currentTurn: 449 }; },
  };
  let allowed = true;
  const check = async () => {};
  const [list, read] = developerDiagnostics({ adapters, check, productionCheck: async () => {
    if (!allowed) throw Error("operator role revoked");
  } });
  assert.deepEqual((await list.handler({ server: "gamestate" })).map(entry => entry.name), ["trace_corp", "trace_sector"]);
  assert.deepEqual((await list.handler({ server: "gamestate", tool: "trace_sector" }))[0].inputSchema, inputSchema);
  const args = { corporation: "126", state: "OR" };
  assert.deepEqual(await read.handler({ server: "gamestate", tool: "trace_sector", args }), { currentTurn: 449 });
  await assert.rejects(read.handler({ server: "gamestate", tool: "trace_account" }), /Unknown diagnostic/);
  const [, withoutOperator] = developerDiagnostics({ adapters, check });
  await assert.rejects(withoutOperator.handler({ server: "gamestate", tool: "trace_sector", args }), /Choose a developer diagnostics service/);
  allowed = false;
  await assert.rejects(read.handler({ server: "gamestate", tool: "trace_corp" }), /operator role revoked/);
  assert.deepEqual(reads, [["gamestate", "trace_sector", args]]);
});

test("production requires the configured Discord role on a current human member in a developer channel", async () => {
  const guildId = "100000000000000001";
  const member = { user: { id: actor }, roles: [role] };
  const destination = { id: channel, guild_id: guildId, type: 0, name: "dev-chat-4" };
  const access = createProductionRoleAccess({
    guildId, roleId: role, projectChannel: c => c === channel,
    discord: async (_, path) => path === "/channels/" + channel ? destination : member,
  });
  assert.equal(await access(channel, actor), true);
  member.roles = ["junior", "administrator", "different-developer-role"];
  assert.equal(await access(channel, actor), false);
  member.roles = [role];
  member.user.bot = true;
  assert.equal(await access(channel, actor), false);
  member.user.bot = false;
  destination.name = "mod-tickets";
  assert.equal(await access(channel, actor), false);
  destination.name = "dev-bot";
  destination.guild_id = "another-guild";
  assert.equal(await access(channel, actor), false);
});
