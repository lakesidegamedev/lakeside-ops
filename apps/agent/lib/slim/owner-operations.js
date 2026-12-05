"use strict";

const { DatabaseSync } = require("node:sqlite");

const switches = {
  government: { label: "Government contracts", collection: "gameConfig", id: "default", field: "governmentContractsEnabled", defaultOn: true },
  extraction: { label: "Extraction issuance", collection: "gameConfig", id: "default", field: "contractIssuanceEnabled" },
  defence: { label: "Defence procurement", collection: "gameState", id: "current", field: "defenceProcurementPaused", inverted: true },
};
const assent = /^(?:yes[, ]+)?(?:do it|go ahead)[.!]*$/i;
const filler = /^(?:right now|please|[!.]+)$/i;
const clean = value => String(value || "").replace(/^\s*<@!?\d+>\s*/, "").trim();

function parse(text) {
  // A repeated initial keystroke is common on mobile. Only match the full imperative.
  const command = text.replace(/^(please )?([a-z])\2+(?=[a-z])/i, "$1$2");
  const match = /^(?:please )?(enable|reenable|re-enable|turn on|disable|turn off) (?:the )?(contracts|government contracts|extraction issuance|defen[cs]e procurement)(?: please)?[.!]*$/i.exec(command);
  if (!match) return null;
  const noun = match[2].toLowerCase();
  const scope = noun === "contracts" ? null : noun.startsWith("defen") ? "defence" : noun.split(" ")[0];
  return { on: !/^(?:disable|turn off)$/i.test(match[1]), scope };
}

function createOwnerOperations({ authorized, canInspect = authorized, mayAct, discord, mcp, file }) {
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE IF NOT EXISTS operations(message TEXT PRIMARY KEY, reply TEXT)");
  async function one(collection, id, fields) {
    const row = await mcp.call("heal-ops", "heal_query", {
      env: "prod", collection, filter: { _id: id }, projection: fields, limit: 1,
    });
    if (!row.ok || row.docs?.length !== 1 || row.docs[0]._id !== id) throw new Error("Could not verify the live " + collection + " record.");
    return row.docs[0];
  }
  async function snapshot() {
    const [gameConfig, gameState] = await Promise.all([
      one("gameConfig", "default", { governmentContractsEnabled: 1, contractIssuanceEnabled: 1 }),
      one("gameState", "current", { defenceProcurementPaused: 1, currentTurn: 1 }),
    ]);
    return { gameConfig, gameState };
  }
  function display({ gameConfig, gameState }) {
    return { governmentContractsEnabled: gameConfig.governmentContractsEnabled !== false,
      extractionIssuanceEnabled: gameConfig.contractIssuanceEnabled === true, defenceProcurementPaused: gameState.defenceProcurementPaused === true,
      turn: gameState.currentTurn };
  }
  async function inspect() { return display(await snapshot()); }

  async function request(m) {
    if (!await canInspect(m)) return null;
    const text = clean(m.content);
    let intent = parse(text);
    if (!intent) {
      if (!assent.test(text) || !await authorized(m)) return null;
      if (m.replyContext) {
        intent = parse(clean(m.replyContext));
      } else {
        const recent = await discord("GET", `/channels/${m.channelId}/messages?before=${m.messageId}&limit=5`);
        const proposal = recent.find(entry => !filler.test(String(entry.content).trim()));
        const age = Date.parse(m.at) - Date.parse(proposal?.timestamp);
        if (!proposal || proposal.author?.bot || proposal.webhook_id || !Number.isFinite(age) || age < 0 || age > 120000) return null;
        intent = parse(clean(proposal.content));
      }
      if (!intent) return null;
    }
    const previous = db.prepare("SELECT reply FROM operations WHERE message=?").get(m.messageId);
    if (previous?.reply && await authorized(m)) return previous.reply;
    const records = await snapshot();
    const before = display(records);
    const verb = intent.on ? "enable" : "disable";
    if (!intent.scope && (!intent.on || !before.extractionIssuanceEnabled || before.defenceProcurementPaused)) {
      return `Government contracts are ${before.governmentContractsEnabled ? "on" : "off"}, extraction issuance is ${before.extractionIssuanceEnabled ? "on" : "off"}, and defence procurement is ${before.defenceProcurementPaused ? "paused" : "open"}. Do you want to ${verb} government contracts, extraction issuance, or defence procurement? ${await authorized(m) ? "Name the switch here and I can apply it." : "A trusted operator can confirm here by mentioning me with the exact switch and direction."}`;
    }
    const target = switches[intent.scope || "government"];
    if (!await authorized(m)) return `I can ${verb} ${target.label.toLowerCase()} here with operator approval. A trusted operator can confirm by mentioning me with “${verb} ${target.label.toLowerCase()}”.`;
    if (!mayAct()) throw new Error("Owner operations are paused.");
    const raw = records[target.collection][target.field];
    if (raw !== undefined && typeof raw !== "boolean") throw new Error("Unexpected production switch value.");
    const desired = target.inverted ? !intent.on : intent.on;
    if ((raw ?? Boolean(target.defaultOn)) !== desired && !previous) {
      const spec = { env: "prod", collection: target.collection, filter: { _id: target.id, [target.field]: raw ?? { $exists: false } },
        action: { kind: "set", set: { [target.field]: desired } }, expectedMax: 1,
        description: `${verb} ${target.label}, Discord request ${m.messageId}`, operator: `keir-discord-${m.authorId}` };
      const plan = await mcp.call("heal-ops", "heal_adhoc_plan", spec, true);
      const touched = plan.plan?.touched;
      if (!plan.ok || !plan.token?.id || plan.plan?.affected !== 1 || touched?.length !== 1 ||
          touched[0].collection !== target.collection || touched[0].ids?.length !== 1 || touched[0].ids[0] !== target.id)
        throw new Error("Contract switch plan did not match the game configuration singleton.");
      if (!await authorized(m)) throw new Error("Production authority changed before the contract update.");
      if (!mayAct()) throw new Error("Owner operations are paused.");
      const reserved = db.prepare("INSERT OR IGNORE INTO operations VALUES(?,NULL)").run(m.messageId);
      if (reserved.changes) await mcp.call("heal-ops", "heal_adhoc_apply", {
        ...spec, token: plan.token.id, confirmAdminApply: true, confirmProd: true,
      }, true);
    }
    const after = await snapshot();
    if ((after[target.collection][target.field] ?? Boolean(target.defaultOn)) !== desired) throw new Error("The live contract switch does not match the requested state.");
    const live = display(after);
    const reply = `${target.label} ${target.field === "governmentContractsEnabled" ? "are" : "is"} ${intent.on ? "enabled" : "disabled"} in production. I verified the live setting on turn ${live.turn}. Extraction issuance is ${live.extractionIssuanceEnabled ? "on" : "off"} and defence procurement is ${live.defenceProcurementPaused ? "paused" : "unpaused"}.`;
    db.prepare("INSERT OR REPLACE INTO operations VALUES(?,?)").run(m.messageId, reply);
    return reply;
  }
  return { request, inspect, close: () => db.close() };
}

module.exports = { createOwnerOperations };
