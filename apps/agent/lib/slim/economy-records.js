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
};
const descriptor = {
  name: "heal_query",
  description:
    "Read approved aggregate game records in the active world. See fields in the collection description. The turn range applies to producerMarketOutcomes.",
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
      fields: { type: "array", items: { type: "string" }, maxItems: 20 },
      fromTurn: { type: "integer", minimum: 0 },
      toTurn: { type: "integer", minimum: 0 },
    },
    required: ["collection"],
    additionalProperties: false,
  },
};
async function read(adapters, args) {
  const { collection, fields, fromTurn, toTurn, country } = args || {};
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
  if (
    collection !== "producerMarketOutcomes" &&
    (fromTurn !== undefined || toTurn !== undefined)
  )
    throw Error("Turn windows apply to market outcomes.");
  if (collection.startsWith("producer")) {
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
        worldEpoch: world.worldEpochId,
        turn: { $gte: start, $lte: end },
      };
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
    collection === "producerMarketOutcomes" ? 30 : 1,
    collection === "producerMarketOutcomes" ? { turn: 1 } : null,
  );
}
module.exports = { descriptor, read };
