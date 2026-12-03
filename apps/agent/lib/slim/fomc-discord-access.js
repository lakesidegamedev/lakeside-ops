"use strict";

const SNOWFLAKE = /^\d{17,22}$/;
const OBJECT_ID = /^[a-f0-9]{24}$/i;
const VIEW_CHANNEL = 1024n;
const PAGE_SIZE = 1000;

function createFomcDiscordAccess({ mcp, discord, guildId, channelId, roleId, mayAct }) {
  if (![guildId, channelId, roleId].every(value => SNOWFLAKE.test(value || ""))) {
    throw new Error("FOMC access needs the server, channel and role IDs");
  }
  const guild = `/guilds/${guildId}`;

  async function query(collection, filter, projection, limit) {
    const result = await mcp.call("heal-ops", "heal_query", { env: "prod", collection, filter, projection, limit });
    if (!result?.ok || !Array.isArray(result.docs) || result.truncated !== false) {
      throw new Error(`Could not verify the production ${collection} roster data`);
    }
    return result.docs;
  }
  async function readWorld() {
    const [world] = await query("gameState", { _id: "current" }, { worldEpochId: 1, currentTurn: 1, isProcessing: 1 }, 1);
    if (!world?.worldEpochId || !Number.isSafeInteger(world.currentTurn)) throw new Error("Could not verify the live world");
    return world;
  }
  async function readCommittee() {
    const [fed] = await query("centralBanks", { _id: "US" }, { "fomcBoard.occupantType": 1, "fomcBoard.characterId": 1 }, 1);
    if (!Array.isArray(fed?.fomcBoard) || !fed.fomcBoard.length) throw new Error("Could not verify the FOMC board");
    const ids = [...new Set(fed.fomcBoard.filter(seat => seat.occupantType === "player").map(seat => seat.characterId))].sort();
    if (ids.length > 20 || ids.some(id => typeof id !== "string" || !OBJECT_ID.test(id))) throw new Error("The FOMC roster contains an invalid player seat");
    return ids;
  }
  async function readLinkedAccounts(characterIds) {
    if (!characterIds.length) return new Set();
    const filter = ids => ({ _id: { $in: ids.map(id => ({ $oid: id })) } });
    const characters = await query("characters", filter(characterIds), { userId: 1 }, 20);
    if (characters.length !== characterIds.length || characters.some(row => typeof row.userId !== "string" || !OBJECT_ID.test(row.userId))) {
      throw new Error("A seated FOMC character could not be matched to a game account");
    }
    const userIds = [...new Set(characters.map(row => row.userId))];
    const users = await query("users", filter(userIds), { discordId: 1 }, 20);
    if (users.length !== userIds.length || users.some(row => row.discordId != null && row.discordId !== "" && !SNOWFLAKE.test(row.discordId))) {
      throw new Error("A seated FOMC game account could not be verified");
    }
    return new Set(users.flatMap(row => row.discordId ? [row.discordId] : []));
  }
  async function verifyRoleScope() {
    const [roles, channels] = await Promise.all([discord("GET", `${guild}/roles`), discord("GET", `${guild}/channels`)]);
    const role = roles.find(item => item.id === roleId);
    const channel = channels.find(item => item.id === channelId);
    const overwrite = channel?.permission_overwrites?.find(item => item.id === roleId && item.type === 0);
    const everyone = channel?.permission_overwrites?.find(item => item.id === guildId && item.type === 0);
    const shared = channels.some(item => item.id !== channelId && item.permission_overwrites?.some(rule => rule.id === roleId));
    if (!role || role.name !== "FOMC Member" || role.managed || role.permissions !== "0" || role.mentionable || role.hoist ||
      channel?.type !== 0 || channel.name !== "central-banks" || shared || overwrite?.allow !== String(VIEW_CHANNEL) || overwrite.deny !== "0" ||
      !(BigInt(everyone?.deny || 0) & VIEW_CHANNEL)) throw new Error("The FOMC role is no longer limited to #central-banks");
  }
  async function readDiscordMembers() {
    const members = new Map();
    let after = "0";
    for (let page = 0; page < 20; page++) {
      const batch = await discord("GET", `${guild}/members?limit=${PAGE_SIZE}&after=${after}`);
      if (!Array.isArray(batch) || batch.some(member => !SNOWFLAKE.test(member.user?.id || "") || !Array.isArray(member.roles))) {
        throw new Error("Could not verify the server member list");
      }
      let next = after;
      for (const member of batch) {
        const id = member.user.id;
        if (BigInt(id) <= BigInt(after) || members.has(id)) throw new Error("Discord member pagination did not advance");
        if (BigInt(id) > BigInt(next)) next = id;
        members.set(id, { bot: member.user.bot === true, hasRole: member.roles.includes(roleId) });
      }
      if (batch.length < PAGE_SIZE) return members;
      after = next;
    }
    throw new Error("Could not complete the server member list");
  }

  let busy = false;
  async function sync() {
    if (busy || !mayAct()) return { skipped: "paused or already running" };
    busy = true;
    try {
      const world = await readWorld();
      if (world.isProcessing !== false) return { skipped: "turn in progress" };
      const seats = await readCommittee();
      const [accounts, members] = await Promise.all([readLinkedAccounts(seats), readDiscordMembers()]);
      await verifyRoleScope();
      const desired = new Set([...accounts].filter(id => members.has(id) && !members.get(id).bot));
      const removals = [...members].filter(([id, member]) => member.hasRole && !desired.has(id)).map(([id]) => id);
      const additions = [...desired].filter(id => !members.get(id).hasRole);
      if (removals.length || additions.length) {
        const [latest, latestSeats] = await Promise.all([readWorld(), readCommittee()]);
        if (latest.isProcessing !== false || latest.worldEpochId !== world.worldEpochId || latest.currentTurn !== world.currentTurn ||
          latestSeats.join(",") !== seats.join(",")) return { skipped: "the game roster changed during the check" };
      }
      let granted = 0;
      let removed = 0;
      for (const [ids, shouldHave] of [[removals, false], [additions, true]]) {
        for (const id of ids) {
          if (!mayAct()) return { skipped: "paused during the update", granted, removed };
          const route = `${guild}/members/${id}`;
          await discord(shouldHave ? "PUT" : "DELETE", `${route}/roles/${roleId}`);
          const member = await discord("GET", route);
          if (member?.roles?.includes(roleId) !== shouldHave) throw new Error("Discord did not confirm the requested role change");
          if (shouldHave) granted++;
          else removed++;
        }
      }
      return { seated: seats.length, linked: accounts.size, members: desired.size, granted, removed };
    } finally { busy = false; }
  }
  return { sync };
}

module.exports = { createFomcDiscordAccess };
