"use strict";

const fs = require("node:fs");
const path = require("node:path");

const POLICIES = new Map([
  ["producerDemandScaleRampStage", { pr: 7929, telemetry: "demandScaleRamp", pause: "producerDemandScaleRampPaused" }],
]);

function rolloutRequest(message) {
  if (message.access !== "engineering" || !message.developmentChannel) return null;
  const content = String(message.content || "").replace(/<@!?\d+>|\x60/g, "").trim();
  const action = /^(?:(?:what I am saying is|please)\s+)?(?:enable|set|switch\s+to)\s+([A-Za-z][A-Za-z0-9]+)\s*(?::|=|\bto\b)\s*([12])\b/i.exec(content);
  if (!action || !POLICIES.has(action[1])) return null;
  const after = /\bfor\s+(\d{1,2})\s+(?:completed\s+)?turns?\b/i.exec(content);
  const target = new RegExp(`\\bswitch\\s+to\\s+${action[1]}\\s*(?::|=|\\bto\\b)\\s*2\\b`, "i").test(content);
  return { flag: action[1], stage: Number(action[2]), sampleCount: after ? Number(after[1]) : null, target };
}

function tripwires(rows, field) {
  return [...new Set(rows.flatMap(row => Object.values(row[field] || {})
    .map(country => country.tripwireReason).filter(Boolean)))];
}

const warningText = {
  physical_supply_wall: "workers or resources limited how much producers could supply",
  tail_price_spike: "some goods were unusually expensive",
  avg_price_heat: "prices were high across the market",
  shortage_breadth: "too many goods were in short supply",
  sector_solvency: "too few industries were making a profit",
  wallet_overhang: "households already had substantial cash left to spend",
  operator_paused: "the rollout was paused",
};

function explainWarnings(warnings) {
  const explanations = [...new Set(warnings.map(warning =>
    warningText[warning] || "a market warning needs a closer look"))];
  return explanations.map(explanation =>
    explanation[0].toUpperCase() + explanation.slice(1) + ".").join(" ");
}

function createRollouts({ file, mcp, ownerIds, productionRole = () => false, promotionStatus, mayAct, post }) {
  let plans = {};
  try { plans = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file + ".tmp", JSON.stringify(plans), { mode: 0o600 });
    fs.renameSync(file + ".tmp", file);
  };

  async function rows(collection, filter, projection, limit, sort) {
    const report = await mcp.call("heal-ops", "heal_query", { env: "prod", collection, filter, projection, limit, ...(sort ? { sort } : {}) });
    if (!report.ok || !Array.isArray(report.docs)) throw new Error("The production read did not return a confirmed result.");
    return report.docs;
  }
  async function snapshot(flag, policy, start) {
    const [[config], [world]] = await Promise.all([
      rows("gameConfig", { _id: "default" }, { [flag]: 1, [policy.pause]: 1 }, 1),
      rows("gameState", { _id: "current" }, { worldEpochId: 1, currentTurn: 1 }, 1),
    ]);
    if (!config || !world?.worldEpochId || !Number.isInteger(world.currentTurn)) throw new Error("The production configuration or world could not be verified.");
    const telemetry = await rows("producerMarketOutcomes", {
      worldEpoch: world.worldEpochId, turn: { $gte: start ?? Math.max(1, world.currentTurn - 10), $lte: world.currentTurn },
      [policy.telemetry]: { $exists: true },
    }, { turn: 1, [policy.telemetry]: 1 }, 12, { turn: 1 });
    return { world, stage: config[flag] ?? 0, explicit: config[flag] !== undefined,
      paused: config[policy.pause] === true, telemetry: telemetry.filter(row => Object.keys(row[policy.telemetry] || {}).length > 0) };
  }

  const authorized = origin => ownerIds.includes(origin.authorId) || productionRole(origin.channelId, origin.authorId);
  async function apply(flag, target, state, policy, origin) {
    if (origin && !await authorized(origin)) throw new Error("Production authority changed before the rollout.");
    if (!mayAct()) throw new Error("Keir is paused.");
    const spec = { env: "prod", description: `Keir rollout: set ${flag} to ${target}`, collection: "gameConfig",
      filter: { _id: "default", [flag]: state.explicit ? state.stage : { $exists: false }, [policy.pause]: { $ne: true } },
      action: { kind: "set", set: { [flag]: target } }, expectedMax: 1, operator: "keir-rollout" };
    const plan = await mcp.call("heal-ops", "heal_adhoc_plan", spec, true);
    if (!plan.ok || !plan.token?.id) throw new Error("The production dry run withheld its approval token.");
    if (origin && !await authorized(origin)) throw new Error("Production authority changed before the rollout.");
    if (!mayAct()) throw new Error("Keir is paused.");
    const result = await mcp.call("heal-ops", "heal_adhoc_apply", { ...spec, confirmProd: true, confirmAdminApply: true, token: plan.token.id }, true);
    if (!result.ok || (await snapshot(flag, policy)).stage !== target) throw new Error("The new stage could not be verified in production.");
  }

  async function request(message) {
    const action = rolloutRequest(message);
    if (!action) return null;
    const { flag, stage, sampleCount, target } = action;
    const policy = POLICIES.get(flag);
    const owner = await authorized(message);
    const approval = { channelId: message.channelId, authorId: message.authorId };
    if (sampleCount !== null && (sampleCount < 1 || sampleCount > 10)) return "Give me a measurement window between one and ten completed turns.";
    if (stage === 2) {
      const plan = plans[flag];
      if (!plan) return "There’s no active shadow measurement plan to validate yet. Give me the Stage 1 measurement window first.";
      if (!owner) return "The shadow review is recorded. Moving to Stage 2 changes live spending and procurement and needs a production operator’s approval.";
      plan.authorized = true;
      plan.approval = approval;
      save();
      return "I recorded your approval for Stage 2. I’ll apply it once the planned shadow review passes and verify the resulting stage.";
    }
    const release = await promotionStatus({ pr: policy.pr });
    if (!release.live) return "The change still needs to reach both production services. I checked the deploy; Stage 1 is waiting on that release.";
    let state = await snapshot(flag, policy);
    if (state.stage === 2) {
      if (!sampleCount || !target) return "This rollout is already active at Stage 2.";
      const start = plans[flag]?.active && plans[flag].world === state.world.worldEpochId
        ? plans[flag].start : state.world.currentTurn + 1;
      plans[flag] = { id: message.messageId, channelId: message.channelId, world: state.world.worldEpochId,
        start, sampleCount: 1, active: true };
      save();
      return `Stage 2 is already active. I’ve recorded a follow-up for the first completed active turn, starting with turn ${start}, and will tell you here what happened.`;
    }
    if (state.paused) return "The operator pause is on. The rollout stays paused until that hold is lifted.";
    const already = state.stage === 1;
    if (!already) {
      if (!owner) return "A production operator must request the Stage 1 change.";
      try { await apply(flag, 1, state, policy, approval); }
      catch (error) { return `I apologise. I tried to enable Stage 1, but the live change could not be completed. ${error.message}`; }
      state = await snapshot(flag, policy, state.world.currentTurn + 1);
    }
    if (!sampleCount) return already ? "I verified that Stage 1 is already on." : "Stage 1 is on. I verified the new setting in production.";
    const previous = plans[flag];
    const start = previous?.id === message.messageId && previous.world === state.world.worldEpochId
      ? previous.start : state.telemetry[0]?.turn ?? state.world.currentTurn + 1;
    plans[flag] = { id: message.messageId, channelId: message.channelId, world: state.world.worldEpochId,
      start, sampleCount, target, approval: target && owner ? approval : previous?.approval, authorized: (target && owner) || (previous?.id === message.messageId && previous.world === state.world.worldEpochId && previous.authorized === true) };
    save();
    const seen = state.telemetry.filter(row => row.turn >= start).slice(0, sampleCount);
    const alarms = tripwires(seen, policy.telemetry);
    return [
      already ? "Stage 1 is already on. I verified it in production." : "Stage 1 is on. I verified the new setting in production.",
      `I’ve recorded a ${sampleCount}-turn shadow review from turn ${start}. ${seen.length} of ${sampleCount} turns are complete.`,
      alarms.length ? explainWarnings(alarms) : "",
      "I’ll report what the completed window shows here.",
      target && !plans[flag].authorized ? "Stage 2 changes live spending and procurement. It needs a production operator’s approval as well as a clear shadow review." : "",
    ].filter(Boolean).join(" ");
  }

  let checking = false;
  async function tick() {
    if (checking || !mayAct()) return;
    checking = true;
    try {
      for (const [flag, plan] of Object.entries(plans)) {
        const policy = POLICIES.get(flag);
        if (!policy) continue;
        const state = await snapshot(flag, policy, plan.start);
        if (plans[flag] !== plan || !mayAct()) continue;
        const samples = state.telemetry.slice(0, plan.sampleCount);
        let text = plan.outcome;
        if (!text && plan.active) {
          if (state.world.worldEpochId !== plan.world || state.stage !== 2) {
            text = "The active-turn review stopped because the world or stage changed.";
          } else if (samples.length < 1) continue;
          else {
            const alarms = tripwires(samples, policy.telemetry);
            text = [
              `Stage 2 stayed on through turn ${samples[0].turn}, its first completed turn.`,
              alarms.length ? explainWarnings(alarms) : "The game recorded no market warnings.",
              alarms.length ? "The brakes limit extra demand when these warnings appear. That helps keep demand from running ahead of what producers can supply." : "",
            ].filter(Boolean).join(" ");
          }
        }
        // A receipt that failed to post is retried verbatim.
        if (text) {
        } else if (plan.authorized && state.world.worldEpochId === plan.world && state.stage === 2) {
          text = "Stage 2 is active. I verified the production setting.";
        } else if (state.world.worldEpochId !== plan.world || state.stage !== 1 || state.paused) {
          text = "The shadow review stopped because the world, stage, or operator pause changed. I’ve held the activation.";
        } else if (samples.length < plan.sampleCount || plan.reported && !plan.authorized) continue;
        else {
          const alarms = tripwires(samples, policy.telemetry);
          const prefix = `The trial is complete for turns ${samples.map(row => row.turn).join(", ")}.`;
          if (alarms.length) text = `${prefix} I’m keeping Stage 2 off. ${explainWarnings(alarms)}`;
          else if (!plan.target) text = `${prefix} The game recorded no market warnings. Stage 1 is still on.`;
          else if (!plan.authorized) text = `${prefix} The game recorded no market warnings. Stage 1 stays on pending a production operator’s Stage 2 approval.`;
          else {
            const release = await promotionStatus({ pr: policy.pr });
            if (!release.live) { text = `${prefix} Stage 2 is held because the production deployment is no longer verified.`; }
            else {
              try { await apply(flag, 2, state, policy, plan.approval); text = `${prefix} Stage 2 is active. I verified the new production setting.`; }
              catch (error) { text = `${prefix} I apologise. I could not complete the Stage 2 change. ${error.message}`; }
            }
          }
        }
        if (plans[flag] !== plan || !mayAct()) continue;
        plan.outcome = text;
        save();
        await post({ channelId: plan.channelId, messageId: plan.id }, text, "rollout-result");
        if (plans[flag] !== plan) continue;
        if (text.includes("pending a production operator’s")) { plan.reported = true; delete plan.outcome; }
        else delete plans[flag];
        save();
      }
    } finally { checking = false; }
  }

  return { request, tick };
}

module.exports = { createRollouts, rolloutRequest };
