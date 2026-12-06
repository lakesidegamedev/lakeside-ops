"use strict";

const { createHash, randomBytes } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { isDeepStrictEqual } = require("node:util");
const { redactSecrets } = require("../text");

const collections = ["corporations", "corporateSectors", "mergerReviews", "defenceContracts"];
const field = /^[a-z][a-zA-Z0-9_]{0,59}$/;
const moneyOrAuthority = /(?:money|cash|balance|fund|treasury|revenue|capital|price|wealth|salary|debt|income|cost|budget|payout|coupon|password|secret|token|permission|admin|shares|owner|userId|ceoId)/i;
const schema = {
  type: "object",
  properties: {
    collection: { type: "string", enum: collections },
    recordId: { type: "string", pattern: "^[a-fA-F0-9]{24}$" },
    reason: { type: "string", minLength: 10, maxLength: 160 },
    set: { type: "object", minProperties: 1, maxProperties: 4 },
    unset: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 4 },
  },
  required: ["collection", "recordId", "reason"],
  additionalProperties: false,
};

function safeValue(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean" || Number.isFinite(value)) return true;
  return value && typeof value === "object" && Object.entries(value)
    .every(([key, child]) => /^[a-zA-Z0-9_-]+$/.test(key) && key !== "__proto__" && key !== "constructor" && !moneyOrAuthority.test(key) && safeValue(child));
}

function normalize({ collection, recordId, reason, set, unset }) {
  if (!collections.includes(collection)) throw Error("Choose a supported gameplay collection.");
  if (!/^[a-f0-9]{24}$/i.test(recordId || "")) throw Error("Select one verified gameplay record by its ID.");
  if (typeof reason !== "string" || reason.trim().length < 10 || reason.length > 160) throw Error("Describe the verified reason for the repair.");
  if ((set === undefined) === (unset === undefined) || (unset !== undefined && !Array.isArray(unset)) ||
      (set !== undefined && (!set || typeof set !== "object" || Array.isArray(set)))) throw Error("Choose either set or unset.");
  const fields = set ? Object.keys(set) : unset;
  if (!fields.length || fields.length > 4 || new Set(fields).size !== fields.length ||
      fields.some(key => typeof key !== "string" || !field.test(key) || key === "constructor" || key === "updatedAt"))
    throw Error("Choose up to four top-level gameplay fields.");
  if (fields.some(key => moneyOrAuthority.test(key))) throw Error("Financial or authority changes require their existing audited operations.");
  if (set && (JSON.stringify(set).length > 500 || !safeValue(set))) throw Error("The repair value must be small, literal JSON.");
  return { collection, recordId: recordId.toLowerCase(), reason: reason.trim(), fields,
    action: set ? { kind: "set", set } : { kind: "unset", unset } };
}

// Match the reviewed field again at the database write. Object IDs and dates
// arrive as strings from the read service, so compare those BSON types by text.
function exactValue(path, value) {
  if (typeof value === "string") return { $and: [
    { $in: [{ $type: path }, ["string", "objectId", "date"]] },
    { $eq: [{ $convert: { input: path, to: "string", onError: null, onNull: null } }, { $literal: value }] },
  ] };
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const entries = Object.entries(value);
    if (entries.some(([key]) => !/^[a-zA-Z0-9_]+$/.test(key))) throw Error("A reviewed field contains a key which cannot be matched safely.");
    const isObject = { $eq: [{ $type: path }, "object"] };
    return { $and: [isObject, { $eq: [{ $size: { $objectToArray: { $cond: [isObject, path, {}] } } }, entries.length] },
      ...entries.map(([key, child]) => exactValue(`${path}.${key}`, child))] };
  }
  return { $eq: [path, { $literal: value }] };
}

function createGameRepairs({ file, mcp, now = Date.now }) {
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE IF NOT EXISTS game_repair (task TEXT PRIMARY KEY, proposal TEXT NOT NULL, state TEXT NOT NULL, result TEXT)");
  const get = db.prepare("SELECT * FROM game_repair WHERE task=?");
  const insert = db.prepare("INSERT INTO game_repair (task, proposal, state) VALUES (?, ?, 'pending')");
  const revise = db.prepare("UPDATE game_repair SET proposal=? WHERE task=? AND state='pending'");
  const reserve = db.prepare("UPDATE game_repair SET state='applying' WHERE task=? AND proposal=? AND state='pending'");
  const finish = db.prepare("UPDATE game_repair SET state='done',result=? WHERE task=? AND state='applying'");
  const identity = context => createHash("sha256").update(JSON.stringify([context.task.origin, context.content])).digest("hex");
  const selector = id => ({ $eq: [{ $toString: "$_id" }, id] });
  const waiting = question => ({ question, waitFor: "human" });
  const result = (context, summary) => ({ summary, evidence: context.source });

  async function snapshot({ collection, recordId, fields }) {
    const [target, world] = await Promise.all([
      mcp.call("heal-ops", "heal_query", { env: "prod", collection, filter: { $expr: selector(recordId) }, limit: 1,
        projection: { _id: 1, name: 1, ...Object.fromEntries(fields.map(key => [key, 1])) } }, false),
      mcp.call("heal-ops", "heal_query", { env: "prod", collection: "gameState", filter: { _id: "current" }, projection: { worldEpochId: 1 }, limit: 1 }, false),
    ]);
    const row = target?.docs?.[0], epoch = world?.docs?.[0]?.worldEpochId;
    if (!target?.ok || target.matched !== 1 || row?._id !== recordId || !world?.ok || !epoch)
      throw Error("Could not verify the exact gameplay record and active world.");
    return { name: row.name || recordId, epoch,
      values: Object.fromEntries(fields.map(key => [key, { present: Object.hasOwn(row, key), ...(Object.hasOwn(row, key) ? { value: row[key] } : {}) }])) };
  }

  function proposal(context, input, before) {
    const lines = input.fields.map(key => {
      const old = before.values[key];
      if (old.present) exactValue(`$${key}`, old.value);
      const next = input.action.kind === "set" ? JSON.stringify(input.action.set[key]) : "remove field";
      return `${key}: ${old.present ? JSON.stringify(old.value) : "absent"} → ${next}`;
    });
    const reference = randomBytes(5).toString("hex");
    const question = `Approve this live repair for ${before.name} (${input.collection}, ${input.recordId})?\n${input.reason}\n${lines.join("\n")}\nPlan ${reference}`;
    if (question.length > 1000 || redactSecrets(question) !== question) throw Error("The exact repair would not fit safely in an approval reply.");
    return { requester: identity(context), input, epoch: before.epoch, before: before.values, question, expiresAt: now() + 24 * 60 * 60_000 };
  }

  async function prepare(context, args) {
    const input = normalize(args);
    await context.verify();
    const existing = get.get(context.task.id);
    if (existing) throw Error("This assignment already has a repair proposal.");
    const before = await snapshot(input);
    const review = proposal(context, input, before);
    insert.run(context.task.id, JSON.stringify(review));
    return waiting(review.question);
  }

  async function resume(context) {
    const id = context.task.id;
    const row = get.get(id);
    if (!row) return null;
    const review = JSON.parse(row.proposal);
    if (review.requester !== identity(context)) return result(context, "The original request changed after the repair proposal. The proposal expired.");
    if (row.result) return JSON.parse(row.result);
    if (row.state === "applying") return result(context, "The repair may have started before execution was interrupted. The result is unverified and the write is fenced against retries.");
    if (now() >= review.expiresAt) return result(context, "The live repair proposal expired. The game record was left as it was.");
    const answer = context.task.answers?.findLast(item => item.question === review.question)?.answer?.trim();
    if (/^(?:decline|reject|no|don['’]t do it)[.!]?$/i.test(answer || "")) return result(context, "The repair was declined. The live record was left as it was.");
    if (!/^(?:approve[d]?|do it|go ahead|yes(?:,?\s+(?:please|do it|go ahead))?)[.!]?$/i.test(answer || "")) return waiting(review.question);
    await context.verify();
    const current = await snapshot(review.input);
    if (current.epoch !== review.epoch) return result(context, "The live world changed after approval. The proposal expired.");
    const { action, collection, recordId, reason, fields } = review.input;
    const matchesOutcome = values => fields.every(key => action.kind === "set"
      ? values[key].present && isDeepStrictEqual(values[key].value, action.set[key]) : !values[key].present);
    if (matchesOutcome(current.values)) return result(context, `I verified that ${current.name} already has the requested state.`);
    if (!isDeepStrictEqual(current.values, review.before)) {
      const revised = proposal(context, review.input, current);
      revise.run(JSON.stringify(revised), id);
      return waiting(revised.question);
    }
    const match = [selector(recordId)];
    for (const key of fields) {
      const before = current.values[key];
      match.push(before.present ? exactValue(`$${key}`, before.value) : { $eq: [{ $type: `$${key}` }, "missing"] });
    }
    const operator = `Keir for Developer ${context.task.origin.developer}`;
    const spec = { env: "prod", collection, description: reason, filter: { $expr: { $and: match } }, action, expectedMax: 1, operator };
    const plan = await mcp.call("heal-ops", "heal_adhoc_plan", spec, false);
    if (!plan?.ok || !plan.guards?.ok || !plan.token?.id || plan.plan?.affected !== 1 ||
        !isDeepStrictEqual(plan.plan.touched, [{ collection, ids: [recordId] }])) {
      const why = plan?.guards?.refusal || plan?.tokenWithheld || plan?.error;
      if (typeof why === "string" && /turn.{0,36}(?:lock|in progress|in flight|processing|running)/i.test(why))
        throw Error("Waiting for the live turn to finish before applying the approved repair.");
      return result(context, "The repair service could not validate the approved record and change at execution time. The write was declined.");
    }
    await context.verify();
    if (reserve.run(id, row.proposal).changes !== 1) throw Error("The repair proposal moved while it was being verified.");
    let response;
    try {
      const applied = await mcp.call("heal-ops", "heal_adhoc_apply", { ...spec, token: plan.token.id,
        confirmAdminApply: true, confirmProd: true }, true);
      const after = await snapshot(review.input);
      const verified = applied?.ok && applied.runId && after.epoch === review.epoch && matchesOutcome(after.values);
      response = result(context, verified ? `I repaired ${current.name} and verified the live record. Audit receipt ${applied.runId}.` :
        "The repair service returned without a verified result. Keir recorded the attempt and fenced it against retries.");
    } catch {
      response = result(context, "The repair attempt started, but I could not verify the receipt. Keir fenced the write against retries.");
    }
    finish.run(JSON.stringify(response), id);
    return response;
  }
  return { prepare, resume };
}

module.exports = { createGameRepairs, schema };
