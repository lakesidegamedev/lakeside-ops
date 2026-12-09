"use strict";

const STAGE = "producerExtractionRebalanceStage";
const START = "producerExtractionRebalanceStartTurn";
const extractionRules = "src/lib/extraction/rules/extractionRebalance.ts";
const enableRamp = /^(?:please )?(?:toggle on|turn on|enable|activate|start) (?:the |its )?(?:24[- ](?:hour|turn) (?:extraction (?:rebalance )?)?ramp|extraction rebalance(?: ramp)?)[.!]?$/i;

function createPostMerge({ adapters, repository, mcp, mayAct, assign, now = Date.now }) {
  async function one(collection, id, projection) {
    const row = await mcp.call("heal-ops", "heal_query", { env: "prod", collection, filter: { _id: id }, projection, limit: 1 });
    if (!row.ok || row.docs?.length !== 1 || row.docs[0]._id !== id) throw new Error("Could not verify production " + collection);
    return row.docs[0];
  }
  const world = () => one("gameState", "current", { currentTurn: 1, worldEpochId: 1, isProcessing: 1 });
  const config = () => one("gameConfig", "default", { [STAGE]: 1, [START]: 1 });
  function defer(reason) { throw Object.assign(new Error(reason), { retryMs: 120000 }); }

  return async ({ message, number, instruction, progress }) => {
    if (!mayAct()) throw new Error("Operator actions are paused.");
    const delegate = async reason => {
      const job = await assign(message, `AHDGame #${number} has merged. ${reason} Complete the operator's remaining instruction: ${instruction}. Verify the result and reply in the original channel.`);
      if (!job?.id) throw new Error("The project coordinator did not confirm the follow-up.");
      return "I assigned the remaining instruction to the project worker, which will report back here.";
    };
    if (!enableRamp.test(instruction)) return delegate("Trace the requested operation.");
    const files = await adapters.githubPages(`repos/${repository}/pulls/${number}/files?per_page=100`);
    if (!files.some(f => f.filename === extractionRules && f.status !== "removed")) return delegate("Identify the rollout associated with this PR before applying it.");
    const release = await adapters.deployStatus({ pr: number });
    if (!release.merged || !release.live) {
      if (now() - Date.parse(message.at) > 24 * 3600000) return delegate("Production deployment has been pending for a day. Verify both services first.");
      await progress?.("post-merge-deploy", `AHDGame #${number} is merged. I’ll enable the 24-turn extraction ramp once the live website and turn worker both include it, then report the starting turn here.`);
      defer("Waiting for both production services");
    }
    const before = await config();
    if (![undefined, 0, 1].includes(before[STAGE])) return delegate("The production extraction stage is unexpected.");
    let start = before[START];
    if (before[STAGE] !== 1 || !Number.isSafeInteger(start)) {
      const state = await world();
      if (!state.worldEpochId || !Number.isSafeInteger(state.currentTurn) || state.isProcessing !== false) defer("Waiting for a settled production turn");
      start = state.currentTurn + 1;
      const spec = { env: "prod", collection: "gameConfig", filter: { _id: "default",
        [STAGE]: before[STAGE] ?? { $exists: false }, [START]: before[START] ?? { $exists: false } },
        action: { kind: "set", set: { [STAGE]: 1, [START]: start } }, expectedMax: 1, touchesMoney: true,
        description: `Enable extraction rebalance for PR #${number}, Discord request ${message.messageId}`, operator: `keir-discord-${message.authorId}` };
      const plan = await mcp.call("heal-ops", "heal_adhoc_plan", spec, true);
      const touched = plan.plan?.touched;
      if (!plan.ok || !plan.token?.id || plan.plan?.affected !== 1 || touched?.length !== 1 ||
        touched[0].collection !== "gameConfig" || touched[0].ids?.length !== 1 || touched[0].ids[0] !== "default") {
        const reason = plan.problems?.map(problem => problem.detail).filter(Boolean).join(" ");
        throw new Error(reason || "Extraction ramp plan did not match the live configuration.");
      }
      const current = await world();
      if (current.isProcessing !== false || current.currentTurn !== state.currentTurn || current.worldEpochId !== state.worldEpochId) defer("Production turn changed during the dry run");
      if (!mayAct()) throw new Error("Operator actions are paused.");
      const applied = await mcp.call("heal-ops", "heal_adhoc_apply", { ...spec, confirmProd: true, confirmAdminApply: true, token: plan.token.id }, true);
      if (!applied.ok) throw new Error("Production did not confirm the extraction ramp change.");
    }
    const after = await config();
    if (after[STAGE] !== 1 || after[START] !== start) throw new Error("Extraction ramp readback changed.");
    return `I verified the extraction ramp is on in production. It starts at 1/24 on turn ${start} and reaches full strength on turn ${start + 23}.`;
  };
}
module.exports = { createPostMerge };
