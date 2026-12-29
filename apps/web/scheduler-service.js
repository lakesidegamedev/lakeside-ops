"use strict";
const { assertSimTurns } = require("./worldsim-limits");

const os = require("os");
const path = require("path");
const { execFile } = require("child_process");
const crypto = require("crypto");
const { promisify } = require("util");
const { MongoClient } = require("mongodb");
const { getConfig } = require("./src/core/config");
const { localState, sentState } = require("./scheduler-state");

const execFileAsync = promisify(execFile);
const schedulerConfig = getConfig().scheduler || {};
const QUEUE_BIN = process.env.CHECK_SCHEDULER_BIN || schedulerConfig.queueBin || "lakeside-check-queue";
const QUEUE_ROOT = process.env.CHECK_SCHEDULER_STATE || schedulerConfig.queueRoot || path.join(os.homedir(), ".local", "state", "ops-dashboard", "check-queue");
const SIM_CONTROL_URI = process.env.SIM_CONTROL_URI || "mongodb://127.0.0.1:27018";
const SIM_CONTROL_DB = process.env.SIM_CONTROL_DB || "sim_control";
const SENT_STATE = process.env.SCHEDULER_SENT_STATE || "/var/lib/lakeside-platform/eu-deploy-state/scheduler.json";
const HYGIENE_REPORT = process.env.HYGIENE_REPORT || schedulerConfig.hygieneReport || path.join(QUEUE_ROOT, "hygiene.json");

const CHECK_PRESETS = Object.freeze({
  typecheck: ["npm", "run", "typecheck"],
  test: ["npm", "test"],
  verify: ["npm", "run", "verify"],
  build: ["npm", "run", "build"],
});
async function enqueueCheck({ workdir, preset, label, priority = "normal" }) {
  if (!CHECK_PRESETS[preset]) throw new Error("Unknown check preset");
  if (!/^(low|normal|high)$/.test(priority)) throw new Error("Invalid priority");
  const args = ["enqueue", "--workdir", String(workdir), "--label", String(label || preset).slice(0, 120), "--priority", priority, "--", ...CHECK_PRESETS[preset]];
  const { stdout } = await execFileAsync(QUEUE_BIN, args, { timeout: 5000 });
  return stdout.trim();
}

async function listWorldSims(limit = 30) {
  const client = new MongoClient(SIM_CONTROL_URI, { serverSelectionTimeoutMS: 1500 });
  try {
    await client.connect();
    return await client.db(SIM_CONTROL_DB).collection("simJobs")
      .find({}, { projection: { metrics: 0 } }).sort({ createdAt: -1 }).limit(limit).toArray();
  } finally { await client.close().catch(() => {}); }
}

async function enqueueWorldSim({ preset, turns, seed, autonomyLevel = "v3", marketSystemMode = "off" }) {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(String(preset || ""))) throw new Error("Invalid preset");
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(String(seed || ""))) throw new Error("Invalid seed");
  turns = assertSimTurns(turns);
  if (!["v3", "v4", "v5"].includes(autonomyLevel)) throw new Error("Invalid autonomy level");
  if (!["off", "realization", "ledger", "clearing", "capital", "plants"].includes(marketSystemMode)) throw new Error("Invalid market mode");
  const runId = crypto.randomUUID();
  const now = new Date();
  const client = new MongoClient(SIM_CONTROL_URI, { serverSelectionTimeoutMS: 1500 });
  try {
    await client.connect();
    await client.db(SIM_CONTROL_DB).collection("simJobs").insertOne({
      _id: runId, runId, preset, turns, seed,
      dbName: `ahd_sim_${seed}`.replace(/[^a-zA-Z0-9_-]/g, "_"),
      autonomyLevel, marketSystemMode, startPolicy: "window", status: "queued", currentTurn: 0,
      error: null, createdAt: now, updatedAt: now, source: "ops-scheduler",
    });
    return runId;
  } finally { await client.close().catch(() => {}); }
}

async function schedulerSnapshot() {
  let worldSims = [];
  let worldSimError = null;
  try { worldSims = await listWorldSims(); } catch (error) { worldSimError = error.message; }
  const sent = sentState(SENT_STATE);
  if (sent && !sent.state) throw new Error("The build host has not reported for over 3 minutes");
  const state = sent ? sent.state : localState({ queueRoot: QUEUE_ROOT, hygieneReport: HYGIENE_REPORT });
  // Checks run on the computer that owns the queue, so the form is only useful there.
  return { ...state, canQueueChecks: !sent, worldSims, worldSimError, presets: Object.keys(CHECK_PRESETS) };
}

module.exports = { CHECK_PRESETS, enqueueCheck, enqueueWorldSim, listWorldSims, schedulerSnapshot };
