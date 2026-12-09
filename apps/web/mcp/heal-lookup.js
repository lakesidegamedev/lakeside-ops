"use strict";

const { z } = require("zod");

const projections = {
  corporations: { _id: 1, name: 1, pendingDivestiture: 1, antitrustCase: 1, antitrustDivestiture: 1, updatedAt: 1 },
  gameState: { _id: 1, worldEpochId: 1, currentTurn: 1, lastTurnProcessed: 1, nextScheduledTurn: 1 },
  healRuns: { _id: 1, defectId: 1, env: 1, status: 1, operator: 1, planSummary: 1, planAffected: 1, moneyDelta: 1,
    startedAt: 1, finishedAt: 1 }
};
const objectId = /^[a-f\d]{24}$/i;
const runId = /^run_[\dTZ:-]{16,26}_[a-f\d]{8}$/;
const result = data => ({ content: [{ type: "text", text: JSON.stringify(data) }] });

function recordFilter(collection, id) {
  switch (collection) {
    case "corporations":
      return objectId.test(id) ? { $expr: { $eq: ["$_id", { $toObjectId: id }] } } : null;
    case "gameState":
      return id === "current" ? { _id: id } : null;
    case "healRuns":
      return runId.test(id) ? { _id: id } : null;
    default:
      return null;
  }
}

function registerHealLookup(server, runCli) {
  server.tool(
    "heal_lookup",
    "Read one current gameplay record or audit receipt by exact ID. Use corporations to verify a live order, gameState with ID current to see the last processed turn, and healRuns to check a cited receipt's actual status. A successful lookup with matched: 0 means the record was absent.",
    {
      env: z.enum(["dev", "sandbox", "prod"]),
      collection: z.enum(Object.keys(projections)),
      id: z.string().min(1).max(64)
    },
    async ({ env, collection, id }) => {
      const filter = recordFilter(collection, id);
      if (!filter) return result({ ok: false, error: "Use a supported collection and its exact record ID." });
      return result(await runCli([
        "query", collection, "--filter", JSON.stringify(filter),
        "--projection", JSON.stringify(projections[collection]), "--limit", "1"
      ], env));
    }
  );
}

module.exports = { registerHealLookup };
