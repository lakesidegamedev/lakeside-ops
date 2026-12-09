"use strict";

const { prTargets } = require("./pr-target");

function summarize(pr) {
  return {
    number: pr.number,
    url: pr.html_url,
    title: pr.title,
    state: pr.merged_at ? "merged" : pr.state,
    target: pr.base?.ref,
  };
}

function createWorkLookup({ repository, adapters }) {
  const pulls = `repos/${repository}/pulls`;
  return async ({ number, query }, references) => {
    const targets = references.flatMap(text => prTargets(text,repository));
    if (number !== undefined) {
      const firstReference = targets.find(t => t.number === number);
      if (firstReference && firstReference.repo.toLowerCase() !== repository.toLowerCase()) {
        throw Error("The referenced PR belongs to " + firstReference.repo + ". This lookup covers " + repository + ".");
      }
      if (!Number.isSafeInteger(number) || number < 1) throw new Error("Provide a pull request number.");
      const pr = await adapters.githubGet(`${pulls}/${number}`);
      const result = { ...summarize(pr), revision: pr.head?.sha, description: String(pr.body || "").slice(0, 9000) };
      if (pr.merged_at) {
        const { inDevelopment, inStaging, inMain, live } = await adapters.promotionStatus({ pr: number });
        result.release = { inDevelopment, inStaging, inMain, live };
      } else if (pr.state === "open" && /^[a-f0-9]{40}$/.test(pr.head?.sha || "")) {
        const checks = await adapters.githubGet(`repos/${repository}/commits/${pr.head.sha}/check-runs?per_page=100`);
        result.checks = (checks.check_runs || []).filter((check) =>
          ["verify", "dependency-review", "custom-rules"].includes(check.name))
          .slice(0, 15).map(({ name, status, conclusion, html_url }) => ({ name, status, conclusion, url: html_url }));
      }
      return result;
    }

    const named = [...new Set(targets.filter(t => t.repo.toLowerCase() === repository.toLowerCase()).map(t => t.number))].slice(0, 5);
    const terms = String(query || "").trim().toLowerCase().split(/\s+/).filter((term) => term.length >= 3).slice(0, 8);
    if (!terms.length) return { referencedPullRequests: named };
    const exact = terms.join(" ");
    const recent = await adapters.githubGet(`${pulls}?state=all&sort=updated&direction=desc&per_page=50`);
    const matches = recent.map((pr) => {
      const title = String(pr.title || "").toLowerCase();
      const body = String(pr.body || "").toLowerCase();
      const score = (title.includes(exact) ? 12 : 0) + (body.includes(exact) ? 8 : 0) +
        terms.filter((term) => title.includes(term)).length * 2 + terms.filter((term) => body.includes(term)).length;
      return { pr, score };
    }).filter(({ score }) => score >= Math.min(terms.length, 2))
      .sort((a, b) => b.score - a.score).slice(0, 5).map(({ pr }) => summarize(pr));
    return { referencedPullRequests: named, matches, scope: "The 50 most recently updated game pull requests." };
  };
}

module.exports = { createWorkLookup };
