"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { createOperatorActions } = require("../lib/slim/operator-actions");

const guildId = "100000000000000000",
  channelId = "100000000000000001",
  authorId = "100000000000000002",
  reportId = "100000000000000003",
  messageId = "100000000000000004",
  player = "100000000000000005",
  ticketChannel = "100000000000000006";
function setup(t, development) {
  const request = {
    id: messageId,
    channel_id: channelId,
    author: { id: authorId },
    content: "Please handle the report",
  };
  const report = {
    id: reportId,
    channel_id: channelId,
    author: { id: player },
    content: "How do I fix this?",
    attachments: [
      {
        content_type: "image/png",
        url: "https://cdn.discordapp.com/attachments/123/456/original.png",
      },
    ],
  };
  const controls = {},
    writes = [],
    tickets = [];
  let active = true;
  const actions = createOperatorActions({
    guildId,
    operatorIds: [authorId],
    ownerOrigin: (c) => development && c === channelId,
    supportChannel: (c) => c === channelId,
    file: ":memory:",
    mayAct: () => active,
    token: "fixture",
    discord: async (_method, path) => {
      if (path === "/channels/" + channelId)
        return {
          guild_id: guildId,
          type: 0,
          name: development ? "dev-bot" : "new-player-help",
        };
      if (path.endsWith("/" + messageId)) return request;
      if (path.endsWith("/" + reportId)) return report;
      if (path.endsWith("/channels")) return [];
      throw Error("Unexpected Discord read");
    },
    mcp: {
      call: async (server, name, args, write) => {
        assert.equal(server, "support");
        assert.equal(name, "support_create_ticket");
        assert.equal(write, true);
        tickets.push(args);
        return {
          ok: true,
          intakePersisted: true,
          receiptDelivered: true,
          reporter: { id: player },
          channelId: ticketChannel,
          ticketNumber: 12,
        };
      },
    },
    fetchImpl: async (_url, opts) => {
      if (opts.method === "POST") {
        const { change } = JSON.parse(opts.body);
        writes.push(change);
        Object.assign(controls, change);
      }
      return Response.json({
        tools: [
          {
            name: "fixture",
            inputSchema: {
              type: "object",
              properties: Object.fromEntries(
                Object.keys(controls).map((k) => [k, { type: "boolean" }]),
              ),
            },
            state: controls,
          },
        ],
      });
    },
  });
  t.after(() => actions.close());
  const message = {
    guildId,
    channelId,
    authorId,
    messageId,
    content: request.content,
  };
  const tools = Object.fromEntries(
    actions.forMessage(message).map((tool) => [tool.name, tool.handler]),
  );
  return {
    actions,
    tools,
    message,
    request,
    report,
    controls,
    writes,
    tickets,
    pause: () => {
      active = false;
    },
  };
}
test("a control introduced at runtime is discovered, changed, independently read back and deduplicated", async (t) => {
  const { tools, controls, writes } = setup(t, true);
  const flag = "feature" + randomBytes(8).toString("hex");
  controls[flag] = false;
  const args = {
    surface: "fixture",
    changeJson: JSON.stringify({ [flag]: true }),
    expectedStateJson: JSON.stringify({ [flag]: true }),
  };
  await assert.rejects(tools.apply_game_control(args), /Discover/);
  const catalog = await tools.discover_game_controls({});
  assert.equal(catalog[0].inputSchema.properties[flag].type, "boolean");
  assert.equal((await tools.apply_game_control(args)).verified, true);
  assert.equal((await tools.apply_game_control(args)).observed[flag], true);
  assert.deepEqual(writes, [{ [flag]: true }]);
});
test("public intake preserves original author, words and image, and deduplicates concurrent deliveries", async (t) => {
  const { tools, tickets, report } = setup(t, false);
  assert.deepEqual(Object.keys(tools), ["open_player_ticket"]);
  const args = {
    reportMessageId: reportId,
    title: "Player issue",
    category: "gameplay",
  };
  const outcomes = await Promise.allSettled([
    tools.open_player_ticket(args),
    tools.open_player_ticket(args),
  ]);
  assert(outcomes.some((x) => x.value?.number === 12));
  assert.equal((await tools.open_player_ticket(args)).number, 12);
  assert.equal(tickets.length, 1);
  assert.equal(tickets[0].discord_user_id, player);
  assert.deepEqual(tickets[0].image_urls, [report.attachments[0].url]);
  assert(tickets[0].description.includes(report.content));
});
test("ordinary players, a different guild, edited and paused requests cannot use operator authority", async (t) => {
  const { actions, tools, message, request, pause } = setup(t, true);
  assert.deepEqual(actions.forMessage({ ...message, authorId: player }), []);
  assert.deepEqual(actions.forMessage({ ...message, guildId: player }), []);
  request.content = "Different instruction";
  await assert.rejects(
    tools.discover_game_controls({}),
    /could not be verified/,
  );
  request.content = message.content;
  pause();
  await assert.rejects(tools.discover_game_controls({}), /paused/);
});
