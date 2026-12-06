"use strict";

const { accessFor } = require("./public");

function createDeveloperAccess({ guildId, discord, projectChannel }) {
  return async function developerOrigin(channel, actor) {
    if (!projectChannel(channel) || !/^\d{17,20}$/.test(actor)) return false;
    let member;
    try {
      member = await discord("GET", `/guilds/${guildId}/members/${actor}`);
    } catch (error) {
      if (error.status === 404) return false;
      throw error;
    }
    if (member.user?.id !== actor || member.user.bot) return false;
    const roles = await discord("GET", `/guilds/${guildId}/roles`);
    return (
      accessFor({
        authorId: actor,
        memberRoleIds: member.roles,
        roles: new Map(roles.map((role) => [role.id, role])),
      }) === "engineering"
    );
  };
}

// Production membership is pinned to the Discord role ID, independently of
// the broader engineering roles used for diagnostics and draft changes.
function createProductionRoleAccess({ guildId, roleId, projectChannel, discord }) {
  return async function productionRole(channel, actor) {
    if (!roleId || !projectChannel(channel) || !/^\d{17,20}$/.test(actor)) return false;
    try {
      const [member, destination] = await Promise.all([
        discord("GET", `/guilds/${guildId}/members/${actor}`),
        discord("GET", `/channels/${channel}`),
      ]);
      return destination.id === channel && destination.guild_id === guildId &&
        destination.type === 0 && /^(?:dev-bot|dev-chat(?:-\d+)?)$/.test(destination.name) &&
        member.user?.id === actor && !member.user.bot && member.roles?.includes(roleId) === true;
    } catch (error) {
      if (error.status === 403 || error.status === 404) return false;
      throw error;
    }
  };
}

// These services publish read-only engine telemetry. Discover the live schemas so new
// diagnostics are usable as soon as the service exposes them.
function developerDiagnostics({ adapters, check, productionCheck }) {
  const sources = ["turndiag", "engine", ...(productionCheck ? ["heal-ops", "gamestate"] : [])];
  const object = (properties, required) => ({
    type: "object",
    properties,
    required,
    additionalProperties: false,
  });
  const server = { type: "string", enum: sources };
  const tool = { type: "string" };
  async function catalog(server) {
    await check();
    if (!sources.includes(server))
      throw new Error("Choose a developer diagnostics service.");
    if (server === "heal-ops" || server === "gamestate") await productionCheck();
    if (server === "heal-ops") return [require("./economy-records").descriptor];
    if (server === "gamestate") return (await adapters.mcpList(server))
      .filter(({ name }) => name === "trace_corp" || name === "trace_sector");
    return adapters.mcpList(server);
  }
  return [
    {
      name: "discover_diagnostics",
      description:
        "Find live turn and engine diagnostics. Operators can also trace corporation and sector records in gamestate. Select a tool to see its argument schema.",
      input_schema: object({ server, tool }, ["server"]),
      async handler({ server, tool }) {
        return (await catalog(server))
          .filter((entry) => !tool || entry.name === tool)
          .map((entry) => ({
            name: entry.name,
            description: entry.description,
            ...(tool ? { inputSchema: entry.inputSchema } : {}),
          }));
      },
    },
    {
      name: "read_diagnostic",
      description:
        "Run an advertised diagnostic with Keir's read-only service credential.",
      input_schema: object({ server, tool, args: { type: "object" } }, [
        "server",
        "tool",
      ]),
      async handler({ server, tool, args }) {
        if (!(await catalog(server)).some((entry) => entry.name === tool))
          throw new Error("Unknown diagnostic on this service.");
        if (server === "heal-ops") return require("./economy-records").read(adapters, args || {});
        return adapters.mcpCall(server, tool, args || {});
      },
    },
  ];
}

module.exports = { createDeveloperAccess, createProductionRoleAccess, developerDiagnostics };
