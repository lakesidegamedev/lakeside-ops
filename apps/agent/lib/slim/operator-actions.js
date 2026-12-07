"use strict";

const { DatabaseSync } = require("node:sqlite");
const { isDeepStrictEqual } = require("node:util");
const { moderationChannel } = require("./intake");

const gameUrl =
  "https://www.ahousedividedgame.com/api/discord-bot/operator-controls";
const id = /^\d{17,20}$/;
const input = (properties, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const string = { type: "string", minLength: 1 };

function createOperatorActions({
  guildId,
  operatorIds,
  ownerOrigin,
  productionRole = () => false,
  supportChannel,
  mayAct,
  discord,
  mcp,
  file,
  token,
  fetchImpl = fetch,
}) {
  const db = new DatabaseSync(file);
  db.exec(
    "CREATE TABLE IF NOT EXISTS actions (key TEXT PRIMARY KEY, receipt TEXT)",
  );
  const reserve = db.prepare("INSERT OR IGNORE INTO actions(key) VALUES (?)");
  const save = db.prepare("UPDATE actions SET receipt = ? WHERE key = ?");
  const prior = db.prepare("SELECT receipt FROM actions WHERE key = ?");
  async function game(m, command) {
    if (!token)
      throw new Error("The game control service credential is unavailable.");
    const response = await fetchImpl(gameUrl, {
      method: command ? "POST" : "GET",
      redirect: "error",
      cache: "no-store",
      headers: {
        "content-type": "application/json",
        "x-keir-control-token": token,
        "x-discord-operator": m.authorId,
        "x-discord-request": m.messageId,
      },
      ...(command ? { body: JSON.stringify(command) } : {}),
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(
        `Game control service returned ${response.status}. ${String(error.error || error.message || "").slice(0, 360)}`,
      );
    }
    return response.json();
  }
  async function forMessage(m, assertActive = () => {}) {
    if (
      m.guildId !== guildId ||
      ![m.messageId, m.channelId, m.authorId].every((v) => id.test(v))
    )
      return [];
    const named = operatorIds.includes(m.authorId);
    const canUseGame = async () => (named && ownerOrigin(m.channelId, m.authorId)) || await productionRole(m.channelId, m.authorId);
    const canUseSupport = () => named && (supportChannel(m.channelId) || ownerOrigin(m.channelId, m.authorId));
    const development = await canUseGame();
    if (!development && !canUseSupport()) return [];
    async function verifySource(scope) {
      assertActive();
      if (!mayAct()) throw new Error("Operator actions are paused.");
      const [channel, request] = await Promise.all([
        discord("GET", "/channels/" + m.channelId),
        discord("GET", `/channels/${m.channelId}/messages/${m.messageId}`),
      ]);
      if (
        channel.guild_id !== guildId ||
        channel.type !== 0 ||
        moderationChannel(channel.name) ||
        /^(?:closed-)?ticket-/.test(channel.name) ||
        request.id !== m.messageId ||
        request.channel_id !== m.channelId ||
        request.author?.id !== m.authorId ||
        request.author.bot ||
        request.webhook_id ||
        request.content !== m.content ||
        (scope === "game"
          ? !(await canUseGame())
          : !canUseSupport())
      )
        throw new Error(
          "The original operator instruction or channel could not be verified.",
        );
      return request;
    }
    function writable() {
      assertActive();
      if (!mayAct()) throw new Error("Operator actions are paused.");
    }
    const tools = canUseSupport() ? [
      {
        name: "open_player_ticket",
        description:
          "Open or recover a support ticket for a player report in this channel, using its original Discord message ID from context. Includes the original player and images. Use only on the operator's instruction.",
        input_schema: input({
          reportMessageId: string,
          title: string,
          category: { enum: ["gameplay", "bug", "account", "other"] },
        }),
        async handler({ reportMessageId, title, category }) {
          const request = await verifySource("support");
          if (
            !id.test(reportMessageId) ||
            BigInt(reportMessageId) >= BigInt(request.id) ||
            !["gameplay", "bug", "account", "other"].includes(category) ||
            typeof title !== "string" ||
            !title.trim() ||
            title.length > 200
          )
            throw new Error(
              "Select the original preceding report and a support category.",
            );
          const report = await discord(
            "GET",
            `/channels/${m.channelId}/messages/${reportMessageId}`,
          );
          if (
            report.id !== reportMessageId ||
            report.channel_id !== m.channelId ||
            !id.test(report.author?.id) ||
            report.author.bot ||
            report.webhook_id
          )
            throw new Error(
              "The source must be a player's message in this channel.",
            );
          const source = `https://discord.com/channels/${guildId}/${m.channelId}/${report.id}`;
          const key = "ticket:" + source;
          const recorded = prior.get(key);
          if (recorded?.receipt) return JSON.parse(recorded.receipt);
          const channels = await discord("GET", `/guilds/${guildId}/channels`);
          for (const c of channels.filter(
            (c) =>
              /^(?:closed-)?ticket-.+-\d+$/.test(c.name) &&
              !/ticket-moderation-/.test(c.name) &&
              c.permission_overwrites?.some(
                (o) => o.type === 1 && o.id === report.author.id,
              ),
          )) {
            const number = Number(c.name.split("-").pop());
            const t = await mcp.call(
              "support",
              "support_get",
              { kind: "ticket", number },
              false,
            );
            if (
              t.number === number &&
              t.conversation?.channelId === c.id &&
              t.description?.includes(source)
            ) {
              const receipt = {
                number,
                url: `https://discord.com/channels/${guildId}/${c.id}`,
                existing: true,
                status: t.status,
              };
              reserve.run(key);
              save.run(JSON.stringify(receipt), key);
              return receipt;
            }
          }
          const image_urls = (report.attachments || [])
            .filter(
              (a) =>
                a.content_type?.startsWith("image/") &&
                /^https:\/\/(?:cdn\.discordapp\.com|media\.discordapp\.net)\/attachments\//.test(
                  a.url,
                ),
            )
            .slice(0, 10)
            .map((a) => a.url);
          writable();
          if (!reserve.run(key).changes)
            throw new Error(
              "An earlier intake is pending reconciliation. No duplicate was opened.",
            );
          const created = await mcp.call(
            "support",
            "support_create_ticket",
            {
              discord_user_id: report.author.id,
              category,
              title,
              description: `${String(report.content || "").slice(0, 3800)}\nOriginal player report: ${source}`,
              image_urls,
            },
            true,
          );
          if (
            !created.ok ||
            !created.intakePersisted ||
            !created.receiptDelivered ||
            created.reporter?.id !== report.author.id ||
            !id.test(created.channelId) ||
            !Number.isSafeInteger(created.ticketNumber)
          )
            throw new Error("Support has not verified ticket intake.");
          const receipt = {
            number: created.ticketNumber,
            url: `https://discord.com/channels/${guildId}/${created.channelId}`,
            existing: false,
          };
          save.run(JSON.stringify(receipt), key);
          return receipt;
        },
      },
    ] : [];
    if (!development) return tools;
    let catalog;
    async function discover() {
      const response = await game(m);
      if (!Array.isArray(response.tools) || !response.tools.length)
        throw new Error("The deployed game did not publish its controls.");
      return response.tools;
    }
    tools.push(
      {
        name: "discover_game_controls",
        description:
          "Read live game-owned control schemas and effective production values. Discover a new feature here before considering a code change.",
        input_schema: input({ surface: string, field: string }, []),
        async handler({ surface, field } = {}) {
          await verifySource("game");
          catalog = await discover();
          const selected = catalog.filter(
            (s) => !surface || s.name === surface,
          );
          if (!field) return selected;
          return selected.map((s) => {
            const properties = s.inputSchema.properties;
            if (!properties) return s;
            const keys = Object.keys(properties).filter((k) =>
              k.toLowerCase().includes(field.toLowerCase()),
            );
            return {
              name: s.name,
              inputSchema: {
                ...s.inputSchema,
                properties: Object.fromEntries(
                  keys.map((k) => [k, properties[k]]),
                ),
              },
              state: Object.fromEntries(
                keys
                  .filter((k) => Object.hasOwn(s.state, k))
                  .map((k) => [k, s.state[k]]),
              ),
            };
          });
        },
      },
      {
        name: "apply_game_control",
        description:
          "Apply an explicitly requested change using the discovered surface schema. Supply the expected effective state as a nested JSON subset. Arguments are JSON strings. Verifies with a fresh independent read.",
        input_schema: input({
          surface: string,
          changeJson: string,
          expectedStateJson: string,
        }),
        async handler({ surface, changeJson, expectedStateJson }) {
          await verifySource("game");
          if (!catalog?.some((s) => s.name === surface))
            throw new Error("Discover this deployed surface first.");
          const change = JSON.parse(changeJson),
            expected = JSON.parse(expectedStateJson);
          const object = (v) =>
            v !== null && typeof v === "object" && !Array.isArray(v);
          if (
            !object(change) ||
            !Object.keys(change).length ||
            !object(expected) ||
            !Object.keys(expected).length
          )
            throw new Error(
              "Supply a change and its expected effective state.",
            );
          function leaves(o, path = []) {
            return Object.entries(o).flatMap(([k, v]) =>
              object(v) ? leaves(v, [...path, k]) : [[[...path, k], v]],
            );
          }
          const checks = leaves(expected);
          if (!checks.length)
            throw new Error(
              "Expected state must identify the setting to verify.",
            );
          const read = async () =>
            (await discover()).find((s) => s.name === surface)?.state;
          function readPath(state, path) {
            let current = state;
            for (const key of path) {
              if (!object(current) || !Object.hasOwn(current, key))
                return undefined;
              current = current[key];
            }
            return current;
          }
          const matches = (state) =>
            checks.every(([path, value]) =>
              isDeepStrictEqual(readPath(state, path), value),
            );
          const before = await read();
          if (checks.some(([path]) => readPath(before, path) === undefined))
            throw new Error(
              "The requested readback is absent from the live control surface.",
            );
          // When the command names a readable field, its requested value must be part of the readback.
          const fields = Object.entries(change)
            .filter(([k]) => Object.hasOwn(before, k))
            .map(([k, v]) => [[k], v]);
          let keyedValue = false;
          if (
            typeof change.key === "string" &&
            Object.hasOwn(change, "value")
          ) {
            const paths = leaves(before).filter(
              ([path]) => path.at(-1) === change.key,
            );
            if (paths.length === 1) {
              fields.push([paths[0][0], change.value]);
              keyedValue = Object.keys(change).every((k) =>
                ["kind", "key", "value"].includes(k),
              );
            }
          }
          if (
            fields.some(
              ([path, value]) =>
                !isDeepStrictEqual(readPath(expected, path), value),
            )
          )
            throw new Error(
              "The expected state must verify each named setting and its requested value.",
            );
          // Dedupe retries by the actual command, regardless of model JSON property ordering.
          const canonical = (v) =>
            object(v)
              ? Object.fromEntries(
                  Object.keys(v)
                    .sort()
                    .map((k) => [k, canonical(v[k])]),
                )
              : Array.isArray(v)
                ? v.map(canonical)
                : v;
          const key = JSON.stringify([
            "game",
            m.messageId,
            surface,
            canonical(change),
          ]);
          if (
            fields.length &&
            (keyedValue || fields.length === Object.keys(change).length) &&
            matches(before)
          ) {
            return {
              verified: true,
              alreadyApplied: true,
              surface,
              observed: expected,
            };
          }
          if (prior.get(key)) {
            if (matches(before))
              return { verified: true, surface, observed: expected };
            throw new Error(
              "A previous write was attempted and its requested state is unverified. Inspect the live settings before retrying.",
            );
          }
          await verifySource("game");
          writable();
          if (!reserve.run(key).changes)
            throw new Error("Another worker has claimed this change.");
          await game(m, { surface, change });
          if (!matches(await read()))
            throw new Error(
              "The game accepted the request but its effective state did not match. Investigate before claiming success.",
            );
          const receipt = { verified: true, surface, observed: expected };
          save.run(JSON.stringify(receipt), key);
          return receipt;
        },
      },
    );
    return tools;
  }
  return { forMessage, close: () => db.close() };
}
module.exports = { createOperatorActions };
