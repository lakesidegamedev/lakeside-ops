"use strict";

const fs = require("node:fs");
const path = require("node:path");

const LIMITS = new Map([
  ["producerDemandScaleRampMaxRise", [0.005, 0.25]],
  ["producerDemandScaleRampMaxLead", [0, 1]],
  ["producerDemandScaleRampGlideShare", [0, 1]],
]);
const STAGE = "producerDemandScaleRampStage";
const CAP = "producerDemandScaleRampMax";
const PAUSED = "producerDemandScaleRampPaused";
const projection = Object.fromEntries([...LIMITS.keys(), STAGE, CAP, PAUSED].map(key => [key, 1]));
const command = /^(?:On production gameConfig \(_id: "default"\), please \$set:|(?:please )?set production gameConfig:)\s*/i;
const keep = /^Keep producerDemandScaleRampStage: 2, producerDemandScaleRampMax: (\d+(?:\.\d+)?), and producerDemandScaleRampPaused: false\.\s*/;
const restart = /^Do not restart the worker(?: [\u2014-] it reads gameConfig fresh on the next turn)?\.\s*/;
const report = /^After the next turn settles, please report producerMarketOutcomes\.demandScaleRamp for US \(and how many countries had brakeHeat === 0 vs > 0\)\.$/;

function parseConfigHeal(content) {
  const text = String(content || "").replace(/^\s*<@!?\d+>\s*/, "").trim();
  const start = command.exec(text);
  if (!start) return null;
  const body = /^(?:`{3}(?:json)?\s*|json\s+)?(\{[^{}]*\})\s*(?:`{3}\s*)?([\s\S]*)$/i.exec(text.slice(start[0].length));
  if (!body) return {};
  let settings;
  try { settings = JSON.parse(body[1]); } catch { return {}; }
  const keys = Object.keys(settings);
  if (!keys.length || keys.length !== (body[1].match(/:/g) || []).length || keys.some(key => {
    const range = LIMITS.get(key);
    return !range || !Number.isFinite(settings[key]) || settings[key] < range[0] || settings[key] > range[1];
  })) return {};
  const tail = body[2].trim();
  const baseline = keep.exec(tail);
  const rest = tail.slice(baseline?.[0].length || 0).replace(restart, "");
  if (rest && !report.test(rest)) return {};
  return { settings, cap: baseline ? Number(baseline[1]) : null, follow: Boolean(rest) };
}

function createConfigHeals({ file, mcp, operationsIds, productionRole = () => false, mayAct, post, now = Date.now }) {
  const readState = () => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  const entries = readState();
  const running = new Set();
  function save() {
    const cutoff = now() - 7 * 86400000;
    for (const [id, entry] of Object.entries(entries)) if (entry.at < cutoff && !running.has(id)) delete entries[id];
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(entries), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  }
  async function one(collection, filter, fields) {
    const result = await mcp.call("heal-ops", "heal_query", { env: "prod", collection, filter, projection: fields, limit: 1 });
    if (!result.ok || !Array.isArray(result.docs)) throw new Error("Production read was not confirmed");
    return result.docs[0];
  }
  const config = () => one("gameConfig", { _id: "default" }, projection);
  const state = () => one("gameState", { _id: "current" }, { currentTurn: 1, worldEpochId: 1, isProcessing: 1 });
  const matches = (settings, row) => Boolean(row) && Object.entries(settings).every(([key, value]) => row[key] === value);

  const authorized = m => operationsIds.includes(m.authorId) || productionRole(m.channelId, m.authorId);
  async function request(message) {
    const parsed = parseConfigHeal(message.content);
    if (!parsed) return null;
    if (!message.developmentChannel || message.access !== "engineering" || !await authorized(message)) {
      return "Production ramp changes can be requested by an authorized operator in #dev-bot.";
    }
    if (!parsed.settings) return "Send the exact ramp settings as a JSON object. I can set max rise (0.005 to 0.25), max lead (0 to 1), and glide share (0 to 1).";
    const { messageId, channelId, authorId } = message;
    const sentAt = Date.parse(message.at);
    if (!/^\d{17,22}$/.test(messageId) || !/^\d{17,22}$/.test(authorId) || !Number.isFinite(sentAt)) return "I could not verify the request's Discord identity.";
    const existing = entries[messageId];
    if (existing?.reply) return existing.reply;
    if (running.has(messageId)) return "I’m already verifying this request.";
    if (!mayAct() || now() - sentAt > 10 * 60000) return "Keir is paused or this request has expired. Send a fresh request when ready.";

    running.add(messageId);
    try {
      const { settings, cap, follow } = parsed;
      const [before, world] = await Promise.all([config(), state()]);
      if (!before || !world?.worldEpochId || !Number.isSafeInteger(world.currentTurn)) return "I could not verify the production configuration and turn.";
      if (before[STAGE] !== 2 || before[PAUSED] === true || !Number.isFinite(before[CAP]) || (cap !== null && before[CAP] !== cap)) {
        return "The production ramp stage, cap, or pause differs from the requested baseline. I left the settings as they are.";
      }
      const entry = existing || { at: now(), channelId, world: world.worldEpochId, turn: world.currentTurn + 1, follow, settings };
      const already = matches(settings, before);
      let verified = already;
      if (!already && !existing) {
        if (world.isProcessing !== false) return "The turn worker is active. Send the request again after the turn settles.";
        const filter = { _id: "default", ...Object.fromEntries(Object.keys(projection).map(key => [key, Object.hasOwn(before, key) ? before[key] : { $exists: false }])) };
        const spec = { env: "prod", collection: "gameConfig", filter, action: { kind: "set", set: settings }, expectedMax: 1,
          description: `Demand ramp settings requested in Discord message ${messageId}`, operator: `keir-discord-${authorId}` };
        const plan = await mcp.call("heal-ops", "heal_adhoc_plan", spec, true);
        const touched = plan.plan?.touched;
        if (!plan.ok || !plan.token?.id || plan.plan?.affected !== 1 || touched?.length !== 1 || touched[0].collection !== "gameConfig" || touched[0].ids?.length !== 1 || touched[0].ids[0] !== "default") {
          return "The production dry run did not approve exactly one game configuration document. The change was held.";
        }
        const latest = await state();
        if (latest?.isProcessing !== false || latest.worldEpochId !== world.worldEpochId || latest.currentTurn !== world.currentTurn) {
          return "The game turn changed while I was checking the request. Send it again after the turn settles.";
        }
        if (!await authorized(message)) return "Production authority changed before the update.";
        if (!mayAct() || now() - sentAt > 10 * 60000) return "Keir paused or the request expired during verification. The change was held.";
        entries[messageId] = entry;
        save();
        // After an ambiguous response, use the readback. A retry of this Discord event never writes again.
        const receipt = await mcp.call("heal-ops", "heal_adhoc_apply", { ...spec, token: plan.token.id,
          confirmAdminApply: true, confirmProd: true }, true).catch(() => null);
        if (receipt?.runId) entry.runId = receipt.runId;
        verified = matches(settings, await config());
      }
      entry.reply = verified
        ? `I verified these production ramp settings${already ? " are already in effect" : " after applying the change"}. ${Object.entries(settings).map(([key, value]) => `${key} = ${value}`).join(", ")}.${follow ? ` I’ll check turn ${entry.turn} and post the US ramp and country brake counts here.` : " The worker reads them on its next turn."}`
        : "I could not verify the requested production values. Check the current settings before issuing another request.";
      entry.follow = entry.follow && verified;
      entries[messageId] = entry;
      save();
      return entry.reply;
    } finally { running.delete(messageId); }
  }

  let checking = false;
  async function tick() {
    if (checking || !mayAct()) return;
    const pending = Object.entries(entries).filter(([, entry]) => entry.reply && entry.follow);
    if (!pending.length) return;
    checking = true;
    try {
      const world = await state();
      for (const [messageId, entry] of pending) {
        if (!mayAct()) break;
        let text;
        if (world?.worldEpochId && world.worldEpochId !== entry.world) text = "The game world changed before the ramp follow-up completed.";
        else if (world?.currentTurn >= entry.turn && world.isProcessing === false) {
          const history = await mcp.call("engine", "recent_turns", { limit: 8 });
          const turn = Array.isArray(history) && history.find(item => item.turn === entry.turn && item.success === true);
          const row = turn && await one("producerMarketOutcomes", { _id: `${entry.world}:${entry.turn}` }, { demandScaleRamp: 1 });
          if (row?.demandScaleRamp?.US) {
            const ramp = Object.values(row.demandScaleRamp);
            const zero = ramp.filter(country => country.brakeHeat === 0).length;
            const positive = ramp.filter(country => Number.isFinite(country.brakeHeat) && country.brakeHeat > 0).length;
            text = `Turn ${entry.turn} settled. ${zero} of ${ramp.length} countries had zero brake heat and ${positive} had positive brake heat.\n\nUS demand ramp\n\`\`\`json\n${JSON.stringify(row.demandScaleRamp.US, null, 2)}\n\`\`\``;
          }
        }
        if (!text && now() - entry.at > 2 * 3600000) text = `I could not verify a settled ramp result for turn ${entry.turn} within two hours.`;
        if (!text || !mayAct()) continue;
        await post({ channelId: entry.channelId, messageId }, text, "config-heal-result");
        entry.follow = false;
        save();
      }
    } finally { checking = false; }
  }
  async function readRampConfig() {
    const row = await config();
    return row && { stage: row[STAGE] ?? 0, paused: row[PAUSED] === true };
  }
  return { request, tick, readRampConfig };
}

module.exports = { createConfigHeals, parseConfigHeal };
