"use strict";

const { isDeepStrictEqual } = require("node:util");

const objectId = value => typeof value === "string" && value.length === 24 &&
  [...value].every(character => "0123456789abcdef".includes(character));
const matchId = (field, id) => ({ $eq: [{ $toString: "$" + field }, id] });
const companyProjection = { _id: 1, name: 1, userId: 1, ceoId: 1, ceoType: 1, caretakerCeo: 1, shareholders: 1 };

async function readRows(query, collection, filter, projection, limit) {
  const result = await query({ collection, filter, projection, limit });
  if (!result?.ok || !Array.isArray(result.docs)) throw new Error("Could not verify " + collection + " for the live repair.");
  return result.docs;
}

async function currentWorld(query) {
  const [world] = await readRows(query, "gameState", { _id: "current" }, { worldEpochId: 1 }, 1);
  if (!world?.worldEpochId) throw new Error("Could not verify the active world.");
  return world.worldEpochId;
}

async function retiredOwner(query, characterId) {
  const active = await readRows(query, "characters", { $expr: matchId("_id", characterId) }, { _id: 1 }, 1);
  const retired = await readRows(query, "retiredCharacters", { $expr: matchId("characterId", characterId) },
    { userId: 1, retiredAt: 1 }, 2);
  if (active.length || retired.length !== 1 || !retired[0].retiredAt || !objectId(retired[0].userId))
    throw new Error("Could not verify the retired character and original account.");
  return retired[0].userId;
}

async function readCompanies(query, ids) {
  const records = await readRows(query, "corporations", { $expr: { $in: [{ $toString: "$_id" }, ids] } },
    companyProjection, ids.length);
  return records.sort((a, b) => a._id.localeCompare(b._id));
}

function eligible(company, ownerId, characterId) {
  const caretaker = company.caretakerCeo;
  return company.userId === ownerId && company.ceoType === "npp" && objectId(company.ceoId) &&
    caretaker?.appointmentSource === "vacancy" && caretaker.underlyingUserId === ownerId &&
    Number.isSafeInteger(caretaker.appointedTurn) &&
    (caretaker.underlyingCharacterId == null || caretaker.underlyingCharacterId === characterId) &&
    (company.shareholders == null || (Array.isArray(company.shareholders) && company.shareholders.length === 0));
}

async function prepareRetiredCompanyRepair(query, characterId, companyIds) {
  if (!objectId(characterId) || !Array.isArray(companyIds) || companyIds.length < 1 ||
      companyIds.length > 12 || !companyIds.every(objectId) || new Set(companyIds).size !== companyIds.length)
    throw new Error("Select one retired character and up to twelve distinct verified companies.");
  const [epoch, ownerId, records] = await Promise.all([
    currentWorld(query), retiredOwner(query, characterId), readCompanies(query, companyIds),
  ]);
  if (records.length !== companyIds.length || !records.every(record => eligible(record, ownerId, characterId)))
    throw new Error("Every company must have the verified account link, a vacancy caretaker and no shareholders.");
  return { epoch, ownerId, characterId, records };
}

function approvedFilter(plan) {
  return {
    ceoType: "npp",
    "caretakerCeo.appointmentSource": "vacancy",
    $or: [{ shareholders: { $size: 0 } }, { shareholders: null }],
    $expr: { $and: [
      matchId("userId", plan.ownerId),
      matchId("caretakerCeo.underlyingUserId", plan.ownerId),
      { $or: plan.records.map(record => ({ $and: [
        matchId("_id", record._id), matchId("ceoId", record.ceoId),
        { $eq: ["$caretakerCeo.appointedTurn", record.caretakerCeo.appointedTurn] },
        record.caretakerCeo.underlyingCharacterId == null
          ? { $eq: [{ $ifNull: ["$caretakerCeo.underlyingCharacterId", null] }, null] }
          : matchId("caretakerCeo.underlyingCharacterId", plan.characterId),
      ] })) },
    ] },
  };
}

async function executeRetiredCompanyRepair(mcp, { ticket, approvalId, plan, starting, wasStarted }) {
  const query = args => mcp.call("heal-ops", "heal_query", { env: "prod", ...args }, false);
  const ids = plan.records.map(record => record._id);
  const verify = async () => {
    const [epoch, records] = await Promise.all([currentWorld(query), readCompanies(query, ids)]);
    return epoch === plan.epoch && records.length === ids.length &&
      records.every(record => !Object.hasOwn(record, "userId") && !Object.hasOwn(record, "caretakerCeo") &&
        record.ceoType === "npp" && record.ceoId === plan.records.find(before => before._id === record._id)?.ceoId);
  };
  if (await verify()) return { status: "verified" };
  if (wasStarted) return { status: "blocked", reason: "A previous apply has no verified result. Keir did not repeat the write." };

  const [epoch, owner, records] = await Promise.all([
    currentWorld(query), retiredOwner(query, plan.characterId), readCompanies(query, ids),
  ]);
  if (epoch !== plan.epoch || owner !== plan.ownerId || !isDeepStrictEqual(records, plan.records))
    return { status: "blocked", reason: "A reviewed company or the active world changed before the repair could run." };

  const spec = {
    env: "prod", collection: "corporations", expectedMax: ids.length, ticket: String(ticket),
    description: "Clear verified retired-account and vacancy caretaker links for " + approvalId,
    operator: "Keir support",
    filter: approvedFilter(plan),
    action: { kind: "unset", unset: ["userId", "caretakerCeo"] },
  };
  const preview = await mcp.call("heal-ops", "heal_adhoc_plan", spec, false);
  if (!preview?.ok || !preview.guards?.ok || !preview.token?.id) {
    if (turnInProgress(preview?.guards?.refusal || preview?.tokenWithheld))
      return { status: "waiting" };
    return { status: "blocked", reason: "The repair service declined the verified plan." };
  }
  const touched = preview.plan?.touched;
  if (preview.plan?.affected !== ids.length || touched?.length !== 1 ||
      touched[0].collection !== spec.collection || !isDeepStrictEqual([...touched[0].ids].sort(), ids))
    return { status: "blocked", reason: "The repair service did not confirm the exact set of companies." };

  await starting();
  const result = await mcp.call("heal-ops", "heal_adhoc_apply", {
    ...spec, token: preview.token.id, confirmAdminApply: true, confirmProd: true,
  }, true);
  if (await verify()) return { status: "verified", runId: result?.runId };
  if (result?.ok === false && !result.runId && (turnInProgress(result.refusal) ||
      String(result.refusal || "").startsWith("world state moved since the dry run") ||
      String(result.refusal || "").startsWith("token expired"))) return { status: "waiting" };
  return { status: "blocked", reason: "The repair service returned without a verified result." };
}

function turnInProgress(reason) {
  const message = String(reason || "").toLowerCase();
  return message.startsWith("turn in flight") || message.startsWith("turn is in progress") ||
    message.includes("guards failing, no token issued: turn in flight");
}

module.exports = { prepareRetiredCompanyRepair, executeRetiredCompanyRepair };
