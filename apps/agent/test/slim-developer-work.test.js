"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createBridge } = require("../lib/slim/coordination");
const {
  createDeveloperAccess,
  developerDiagnostics,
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
