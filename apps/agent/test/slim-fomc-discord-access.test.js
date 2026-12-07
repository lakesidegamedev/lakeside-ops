"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createFomcDiscordAccess } = require("../lib/slim/fomc-discord-access");

const guildId = "100000000000000001";
const channelId = "100000000000000002";
const roleId = "100000000000000003";
const newcomer = "100000000000000004";
const departed = "100000000000000005";
const outsideGuild = "100000000000000006";
const character = "a".repeat(24);
const otherCharacter = "b".repeat(24);
const user = "c".repeat(24);
const otherUser = "d".repeat(24);

function fixture() {
  const world = { worldEpochId: "world", currentTurn: 12, isProcessing: false };
  const board = [
    { occupantType: "player", characterId: character },
    { occupantType: "player", characterId: otherCharacter },
    { occupantType: "npp" },
  ];
  const members = new Map([[newcomer, []], [departed, [roleId, "another-role"]]]);
  const changes = [];
  const controls = { scope: true, rosterChanged: false, incompleteUsers: false, enabled: true };
  let boardReads = 0;
  const access = createFomcDiscordAccess({ guildId, channelId, roleId, mayAct: () => controls.enabled,
    mcp: { call: async (server, tool, args, write) => {
      assert.equal(server, "heal-ops");
      assert.equal(tool, "heal_query");
      assert.equal(args.env, "prod");
      assert.equal(write, undefined);
      let docs;
      if (args.collection === "gameState") docs = [world];
      if (args.collection === "centralBanks") {
        assert.deepEqual(args.filter, { _id: "US" });
        docs = [{ fomcBoard: ++boardReads > 1 && controls.rosterChanged ? board.slice(1) : board }];
      }
      if (args.collection === "characters") {
        assert.deepEqual(args.filter._id.$in, [{ $oid: character }, { $oid: otherCharacter }]);
        docs = [{ userId: user }, { userId: otherUser }];
      }
      if (args.collection === "users") {
        assert.deepEqual(args.projection, { discordId: 1 });
        docs = [{ discordId: newcomer }, { discordId: outsideGuild }];
        if (controls.incompleteUsers) docs.pop();
      }
      return { ok: true, docs, truncated: false };
    } },
    discord: async (method, route) => {
      if (route.endsWith("/channels")) return [{ id: channelId, type: 0, name: "central-banks", permission_overwrites: [
        { id: guildId, type: 0, allow: "0", deny: "1024" }, { id: roleId, type: 0, allow: "1024", deny: "0" },
      ] }, { id: "other-channel", permission_overwrites: controls.scope ? [] : [{ id: roleId, type: 0 }] }];
      if (route.endsWith(`/guilds/${guildId}/roles`)) return [{ id: roleId, name: "FOMC Member", permissions: "0", managed: false }];
      if (route.includes("/members?")) return [...members].map(([id, roles]) => ({ user: { id }, roles }));
      const id = route.split("/")[4];
      if (method === "GET") return { roles: members.get(id) };
      assert.equal(route, `/guilds/${guildId}/members/${id}/roles/${roleId}`);
      changes.push([method, id]);
      const roles = members.get(id);
      members.set(id, method === "PUT" ? [...roles, roleId] : roles.filter(role => role !== roleId));
    },
  });
  return { access, controls, world, members, changes };
}

test("FOMC role follows current linked members and removes a departed member's role", async () => {
  const { access, members, changes } = fixture();
  assert.deepEqual(await access.sync(), { seated: 2, linked: 2, members: 1, removed: 1, granted: 1 });
  assert.deepEqual(changes, [["DELETE", departed], ["PUT", newcomer]]);
  assert.deepEqual(members.get(departed), ["another-role"]);
  assert.deepEqual(members.get(newcomer), [roleId]);
  assert.deepEqual(await access.sync(), { seated: 2, linked: 2, members: 1, removed: 0, granted: 0 });
  assert.equal(changes.length, 2);
});

test("holds all role changes for an incomplete roster, widened scope, or unsettled turn", async () => {
  const { access, controls, world, changes } = fixture();
  controls.incompleteUsers = true;
  await assert.rejects(access.sync(), /game account could not be verified/);
  controls.incompleteUsers = false;
  controls.scope = false;
  await assert.rejects(access.sync(), /no longer limited to #central-banks/);
  controls.scope = true;
  world.isProcessing = true;
  assert.deepEqual(await access.sync(), { skipped: "turn in progress" });
  assert.deepEqual(changes, []);
});

test("rereads the seat list before a role change", async () => {
  const { access, changes, controls } = fixture();
  controls.rosterChanged = true;
  assert.deepEqual(await access.sync(), { skipped: "the game roster changed during the check" });
  assert.deepEqual(changes, []);
});
