"use strict";

const { createHash } = require("node:crypto");
const { prTargets, unsupportedPr } = require("./pr-target");
const { snapshot } = require("./project-pr-tools");

// Human decisions and actual permission denials remain parked. Revisit machine
// blockers once per observed revision or diagnostic capability.
function asksForMerge(question) {
  return /(?:please|need(?:s)?(?: to)?|(?:cannot|can.t)|confirm|directly|manually|(?:can|could|would) you).{0,180}?\bmerg(?:e|ing)\b|\bmerge (?:PR|it) .{0,30}directly/i.test(question);
}
async function fingerprint(wait, cfg, adapters, scopedAdapters, productionCheck) {
  let repository = cfg.gameRepoSlug;
  const question = wait.body;
  if (/\b(?:read_diagnostic|gamestate)\b/i.test(question) && /\btrace_(?:corp|sector)\b/i.test(question) && await productionCheck?.()) {
    const [discover] = require("./developer-work").developerDiagnostics({ adapters, check: async () => {}, productionCheck: async () => {} });
    const live = await discover.handler({ server: "gamestate" });
    if (["trace_corp", "trace_sector"].every(name => live.some(tool => tool.name === name)))
      return createHash("sha256").update("corporation-and-sector-diagnostics-available").digest("hex");
  }
  const watch = /^Waiting for GitHub workflow (https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/actions\/runs\/([1-9]\d*))\n/i.exec(question);
  if (watch && wait.waitFor === "github") {
    if (watch[2].toLowerCase() !== repository?.toLowerCase()) {
      adapters = await scopedAdapters?.(watch[2]);
      if (!adapters) return null;
      repository = watch[2];
    }
    const run = await adapters.readRepositoryRecords(repository,"actions/runs/"+watch[3],{});
    if (run.html_url?.toLowerCase() !== watch[1].toLowerCase() || String(run.id) !== watch[3] || run.status !== "completed" || !run.conclusion) return null;
    return createHash("sha256").update(JSON.stringify([run.id,run.run_attempt,run.head_sha,run.conclusion])).digest("hex");
  }
  const need = require("./project-access").credentialNeed(question);
  if (need && repository) {
    const target = require("./project-repository").repositoryTarget(wait.outcome,null,cfg);
    if (!target.slug) return null;
    if (target.slug.toLowerCase() !== repository.toLowerCase()) adapters = await scopedAdapters?.(target.slug);
    const grant = await adapters?.projectAccessReady?.(need);
    if (!grant) return null;
    return createHash("sha256").update([target.slug,need,grant].join(":")).digest("hex");
  }
  if (
    !repository ||
    (wait.waitFor === "human" && !asksForMerge(question)) ||
    /(?:token lacks|lacks the .*scope|disabled maintainer edits|author must (?:select|disclose))/i.test(
      question,
    )
  )
    return null;
  let evidence;
  if (
    /\b(?:heal_query|demand_scale_ramp)\b/i.test(question) &&
    /producerMarketOutcomes|demand.scale.ramp/i.test(wait.outcome)
  ) {
    // The diagnostic reads the active world via the same broker the worker uses.
    const world = await require("./economy-records").read(adapters, {
      collection: "gameState",
      fields: ["currentTurn"],
    });
    if (world.length) evidence = ["aggregate-economy-v1"];
  } else if (
    asksForMerge(question) || wait.waitFor === "github" ||
    /(?:no .*?(?:GitHub|network|credentials)|missing GitHub|checks? (?:are |is )?(?:pending|running)|waiting (?:for|on).*?(?:CI|checks?)|cannot .*?(?:PR|checks?)|no tool to poll)/is.test(
      question,
    )
  ) {
    const mergeWatch = /^Waiting on GitHub to merge (https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*)\.$/i.exec(question);
    const request = mergeWatch?.[1] || wait.outcome;
    const target = require("./project-repository").repositoryTarget(request,null,cfg);
    if (target.error) return null;
    if (target.slug.toLowerCase() !== repository.toLowerCase()) {
      adapters = await scopedAdapters?.(target.slug);
      if (!adapters) return null;
      repository = target.slug;
    }
    if (unsupportedPr(request, null, repository)) return null;
    const requested = prTargets(request, repository);
    const targets = (requested.length ? requested : prTargets(question,repository)).filter(t=>t.repo.toLowerCase() === repository.toLowerCase());
    if (!targets.length) return null;
    evidence = [];
    for (const { number } of targets) {
      const pr = await snapshot(adapters, repository, number);
      if (wait.waitFor === "human" && pr.state !== "merged") return null;
      if (mergeWatch && pr.state === "open" && pr.base === "development" && repository.toLowerCase() === "lakesidegamedev/ahdgame") {
        const owner = repository.split("/")[0];
        const promotions = await adapters.githubGet(`repos/${repository}/pulls?state=open&base=staging&head=${owner}:development`);
        if (!Array.isArray(promotions) || promotions.length) return null;
      }
      evidence.push([number, pr.state, pr.head,pr.mergeable,pr.mergeState,pr.bodyHash,pr.required,pr.mergeCommit]);
    }
  }
  return evidence
    ? createHash("sha256").update(JSON.stringify(evidence)).digest("hex")
    : null;
}
module.exports = { fingerprint, asksForMerge };
