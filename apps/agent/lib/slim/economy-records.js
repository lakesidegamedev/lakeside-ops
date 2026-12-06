"use strict";

// Only these aggregate economic fields leave the read-only game service.
// Filters are constructed here, never supplied as Mongo expressions by the model.
const configFields = [
  "Stage",
  "Paused",
  "Max",
  "Plateaus",
  "HoldTurns",
  "MaxRise",
  "MaxLead",
  "GlideShare",
].map((s) => "producerDemandScaleRamp" + s);
const datasets = {
  producerMarketOutcomes: ["turn", "worldEpoch", "demandScaleRamp"],
  producerHouseholdSource: ["worldEpoch", "demandScaleRampByCountry"],
  gameConfig: configFields,
  gameState: ["worldEpochId", "currentTurn", "isProcessing"],
  corporations: ["name", "countryId", "liquidCapital", "liquidCurrencyCode", "pendingDivestiture", "antitrustDivestiture", "antitrustCase"],
  corporationHistory: ["turn", "currencyCode", "liquidCapital", "revenue", "income", "totalCosts", "costBreakdown", "dividendPaidPerTurn", "settledBankLoanInterestPaid"],
  financialTxLog: ["turn", "type", "amount", "currencyCode", "balanceAfter", "meta.productionCost", "meta.netMargin", "meta.kind"],
};
const descriptor = {
  name: "heal_query",
  description:
    "Read approved live game records. Select listed fields and a window up to 30 turns. Compare settled corporation income with transaction margins for cash changes.",
  inputSchema: {
    type: "object",
    properties: {
      collection: {
        type: "string",
        enum: Object.keys(datasets),
        description: JSON.stringify(datasets),
      },
      country: {
        type: "string",
        pattern: "^[A-Z]{2,3}$",
        description: "Limit the aggregate ramp fields to a country code.",
      },
      corporationId: { type: "string", pattern: "^[a-fA-F0-9]{24}$", description: "Required for corporate records. Use the corporation ID from trace_corp." },
      transactionType: { type: "string", pattern: "^[a-z][a-z0-9_]{0,60}$", description: "Optional exact transaction type for financialTxLog." },
      fields: { type: "array", items: { type: "string" }, maxItems: 20 },
      fromTurn: { type: "integer", minimum: 0 },
      toTurn: { type: "integer", minimum: 0 },
    },
    required: ["collection"],
    additionalProperties: false,
  },
};
async function read(adapters, args) {
  const { collection, fields, fromTurn, toTurn, country, corporationId, transactionType } = args || {};
  if (
    !Object.hasOwn(datasets, collection) ||
    Object.keys(args).some(
      (k) => !Object.hasOwn(descriptor.inputSchema.properties, k),
    )
  )
    throw Error("Choose a listed economic dataset and fields.");
  if (
    country !== undefined &&
    (typeof country !== "string" ||
      !/^[A-Z]{2,3}$/.test(country) ||
      !collection.startsWith("producer"))
  )
    throw Error(
      "Country applies to producer datasets and must be a country code.",
    );
  const selected = fields ?? datasets[collection];
  if (
    !Array.isArray(selected) ||
    !selected.length ||
    selected.length > 20 ||
    selected.some(
      (f) => typeof f !== "string" || !datasets[collection].includes(f),
    )
  )
    throw Error("Choose fields listed for this dataset.");
  const q = async (name, filter, projection, limit, sort) => {
    const result = await adapters.mcpCall("heal-ops", "heal_query", {
      env: "prod",
      collection: name,
      filter,
      projection: { ...projection, _id: 0 },
      limit,
      ...(sort ? { sort } : {}),
    });
    if (!result?.ok || !Array.isArray(result.docs))
      throw Error("Game records could not be verified.");
    return result.docs;
  };
  let filter = { _id: collection === "gameState" ? "current" : "default" };
  const corporate = ["corporations", "corporationHistory", "financialTxLog"].includes(collection);
  const byTurn = collection === "corporationHistory" || collection === "financialTxLog" || collection === "producerMarketOutcomes";
  if (corporate ? !/^[a-f0-9]{24}$/i.test(corporationId || "") : corporationId !== undefined)
    throw Error("A verified corporation ID is required for corporate records only.");
  if (transactionType !== undefined && (collection !== "financialTxLog" || typeof transactionType !== "string" || !/^[a-z][a-z0-9_]{0,60}$/.test(transactionType)))
    throw Error("Choose an exact financial transaction type.");
  if (collection === "corporations") filter = { _id: { $oid: corporationId } };
  if (
    !byTurn &&
    (fromTurn !== undefined || toTurn !== undefined)
  )
    throw Error("Turn windows apply to market outcomes and corporate records.");
  if (byTurn || collection === "producerHouseholdSource") {
    const [world] = await q(
      "gameState",
      { _id: "current" },
      { worldEpochId: 1, currentTurn: 1 },
      1,
    );
    if (!world?.worldEpochId || !Number.isSafeInteger(world.currentTurn))
      throw Error("Active world is unavailable.");
    if (collection === "producerHouseholdSource")
      filter = { _id: world.worldEpochId };
    else {
      const end = toTurn ?? world.currentTurn,
        start = fromTurn ?? Math.max(0, end - 4);
      if (
        ![start, end].every(Number.isSafeInteger) ||
        start < 0 ||
        end < start ||
        end - start >= 30
      )
        throw Error("Choose a window of 1 to 30 turns.");
      filter = {
        turn: { $gte: start, $lte: end },
      };
      if (collection === "corporationHistory") filter.corporationId = { $oid: corporationId };
      else if (collection === "financialTxLog") Object.assign(filter, { subjectType: "corporation", subjectId: { $oid: corporationId } });
      else filter.worldEpoch = world.worldEpochId;
      if (transactionType) filter.type = transactionType;
    }
  }
  return q(
    collection,
    filter,
    Object.fromEntries(
      selected.map((f) => [
        country && ["demandScaleRamp", "demandScaleRampByCountry"].includes(f)
          ? f + "." + country
          : f,
        1,
      ]),
    ),
    collection === "financialTxLog" ? 200 : byTurn ? 30 : 1,
    byTurn ? { turn: 1 } : null,
  );
}
module.exports = { descriptor, read };
