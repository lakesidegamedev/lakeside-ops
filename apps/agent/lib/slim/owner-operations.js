"use strict";

const { DatabaseSync } = require("node:sqlite");

const command = /^(?:please )?(?:enable|reenable|re-enable|turn on) (?:the )?(?:government )?contracts(?: please)?[.!]*$/i;
const assent = /^(?:yes[, ]+)?(?:do it|go ahead)[.!]*$/i;
const filler = /^(?:right now|please|[!.]+)$/i;
const clean = value => String(value || "").replace(/^\s*<@!?\d+>\s*/, "").trim();

function createOwnerOperations({ authorized, mayAct, discord, mcp, file }) {
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE IF NOT EXISTS operations(message TEXT PRIMARY KEY, reply TEXT)");
  async function one(collection, id, fields) {
    const row = await mcp.call("heal-ops", "heal_query", {
      env: "prod", collection, filter: { _id: id }, projection: fields, limit: 1,
    });
    if (!row.ok || row.docs?.length !== 1 || row.docs[0]._id !== id) throw new Error("Could not verify the live " + collection + " record.");
    return row.docs[0];
  }
  async function inspect() {
    const [config, world] = await Promise.all([
      one("gameConfig", "default", { governmentContractsEnabled: 1, contractIssuanceEnabled: 1 }),
      one("gameState", "current", { defenceProcurementPaused: 1, currentTurn: 1 }),
    ]);
    return { governmentContractsEnabled: config.governmentContractsEnabled !== false,
      extractionIssuanceEnabled: config.contractIssuanceEnabled === true, defenceProcurementPaused: world.defenceProcurementPaused === true,
      turn: world.currentTurn };
  }
  async function request(m) {
    if (!authorized(m)) return null;
    const text = clean(m.content);
    let instruction = text;
    if (!command.test(text)) {
      if (!assent.test(text)) return null;
      if (m.replyContext) {
        instruction = m.replyContext.trim();
        if (!command.test(instruction)) return null;
      } else {
        const recent = await discord("GET", `/channels/${m.channelId}/messages?before=${m.messageId}&limit=5`);
        const proposal = recent.find(entry => !filler.test(String(entry.content).trim()));
        if (!proposal || proposal.author?.bot || proposal.webhook_id || !command.test(proposal.content.trim()) ||
            Date.parse(m.at) - Date.parse(proposal.timestamp) > 120000 ||
            !Number.isFinite(Date.parse(proposal.timestamp)) || !Number.isFinite(Date.parse(m.at))) return null;
        instruction = proposal.content.trim();
      }
    }
    const previous = db.prepare("SELECT reply FROM operations WHERE message=?").get(m.messageId);
    if (previous?.reply) return previous.reply;
    if (!mayAct()) throw new Error("Owner operations are paused.");
    const before = await inspect();
    if (!/government/i.test(instruction) && !before.extractionIssuanceEnabled) {
      return "Extraction issuance is off. Do you want government contracts, extraction issuance, or both enabled?";
    }
    if (!before.governmentContractsEnabled && !previous) {
      const spec = { env: "prod", collection: "gameConfig", filter: { _id: "default", governmentContractsEnabled: false },
        action: { kind: "set", set: { governmentContractsEnabled: true } }, expectedMax: 1,
        description: `Enable government contracts, Discord request ${m.messageId}`, operator: `keir-discord-${m.authorId}` };
      const plan = await mcp.call("heal-ops", "heal_adhoc_plan", spec, true);
      const touched = plan.plan?.touched;
      if (!plan.ok || !plan.token?.id || plan.plan?.affected !== 1 || touched?.length !== 1 ||
          touched[0].collection !== "gameConfig" || touched[0].ids?.length !== 1 || touched[0].ids[0] !== "default")
        throw new Error("Contract switch plan did not match the game configuration singleton.");
      if (!mayAct()) throw new Error("Owner operations are paused.");
      const reserved = db.prepare("INSERT OR IGNORE INTO operations VALUES(?,NULL)").run(m.messageId);
      if (reserved.changes) await mcp.call("heal-ops", "heal_adhoc_apply", {
        ...spec, token: plan.token.id, confirmAdminApply: true, confirmProd: true,
      }, true);
    }
    const live = await inspect();
    if (!live.governmentContractsEnabled) throw new Error("The live contract switch is still off after the attempted change.");
    const reply = `Government contracts are enabled in production. I verified the live setting on turn ${live.turn}. Extraction issuance is ${live.extractionIssuanceEnabled ? "on" : "off"} and defence procurement is ${live.defenceProcurementPaused ? "paused" : "unpaused"}.`;
    db.prepare("INSERT OR REPLACE INTO operations VALUES(?,?)").run(m.messageId, reply);
    return reply;
  }
  return { request, inspect, close: () => db.close() };
}

module.exports = { createOwnerOperations };
