"use strict";

const AHD_API = "https://api.github.com/repos/lakesidegamedev/AHDGame";
const REQUIRED_CHECKS = ["verify", "dependency-review", "custom-rules"];
const MIGRATION_REGISTRY = "src/lib/migrations/registry.ts";
const STARTUP_MIGRATIONS = "src/lib/migrations/startupMigrations.ts";
const MAX_SUMMARY_ITEMS = 6;
const DEFAULT_HOP_WAIT_MS = 110_000;
const DEFAULT_POLL_MS = 5_000;

function isFullSha(value) {
  return typeof value === "string" && value.length === 40 &&
    [...value].every(ch => "0123456789abcdef".includes(ch));
}

function summarizeCommits(commits) {
  if (!Array.isArray(commits)) return [];
  const lines = [];
  for (const item of commits) {
    const firstLine = String(item?.commit?.message || "").split("\n")[0].trim();
    if (!firstLine) continue;
    if (firstLine.startsWith("Merge pull request ") || firstLine.startsWith("Merge branch ")) continue;
    lines.push(firstLine.length > 110 ? firstLine.slice(0, 107) + "..." : firstLine);
  }
  return lines.slice(-MAX_SUMMARY_ITEMS);
}

function classifyMigrations(files) {
  const touchesRegistry = files.some(file => file?.filename === MIGRATION_REGISTRY);
  const touchesStartup = files.some(file => file?.filename === STARTUP_MIGRATIONS);
  return {
    migrationsPending: touchesRegistry && !touchesStartup,
    startupMigrations: touchesRegistry && touchesStartup
  };
}

function createProductionBatchPromoter({
  token,
  fetchImpl = fetch,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  now = Date.now,
  hopWaitMs = DEFAULT_HOP_WAIT_MS,
  pollMs = DEFAULT_POLL_MS
}) {
  async function request(route, method = "GET", body) {
    const authToken = typeof token === "function" ? await token() : token;
    const response = await fetchImpl(AHD_API + route, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${authToken}`,
        "Content-Type": "application/json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "Lakeside Andy production release"
      },
      ...(body && { body: JSON.stringify(body) }),
      redirect: "error",
      signal: AbortSignal.timeout(12000)
    });
    const data = await response.json();
    if (!response.ok) {
      const detail = typeof data?.message === "string" ? `: ${data.message.slice(0, 300)}` : "";
      throw new Error(`GitHub returned HTTP ${response.status}${detail}`);
    }
    return data;
  }

  async function findOpenPull(base, headBranch) {
    const pulls = await request(
      `/pulls?state=open&base=${encodeURIComponent(base)}&head=${encodeURIComponent(`lakesidegamedev:${headBranch}`)}&per_page=1`
    );
    return Array.isArray(pulls) ? pulls[0] || null : null;
  }

  async function ensurePull(base, headBranch, developer) {
    const existing = await findOpenPull(base, headBranch);
    if (existing) return existing;
    return request("/pulls", "POST", {
      base,
      head: headBranch,
      title: `chore(release): promote ${headBranch} to ${base}`,
      body: `Production release approved by Discord Developer ${developer} (merge commit, never squash).`
    });
  }

  async function evaluateChecks(sha) {
    const data = await request(`/commits/${sha}/check-runs?per_page=100`);
    const runs = Array.isArray(data?.check_runs) ? data.check_runs : [];
    const pending = [];
    const failed = [];
    for (const name of REQUIRED_CHECKS) {
      const matching = runs.filter(run => run.name === name).sort((a, b) => b.id - a.id);
      const latest = matching.find(run => run.conclusion !== "cancelled") || matching[0];
      if (!latest || latest.status !== "completed") {
        pending.push(name);
      } else if (latest.conclusion !== "success") {
        failed.push(`${name} (${latest.conclusion})`);
      }
    }
    return { pending, failed };
  }

  async function waitAndMerge(prNumber, expectedHead) {
    const deadline = now() + hopWaitMs;
    while (true) {
      const pr = await request(`/pulls/${prNumber}`);
      if (pr.merged) return { status: "merged", pr };
      if (pr.state !== "open") {
        return { status: "failed", detail: `PR #${prNumber} closed before merging.` };
      }
      if (expectedHead && pr.head?.sha !== expectedHead) {
        return { status: "head_changed" };
      }
      if (pr.mergeable === false) {
        return { status: "failed", detail: `PR #${prNumber} has merge conflicts.` };
      }
      const { pending, failed } = await evaluateChecks(pr.head.sha);
      if (failed.length) {
        return { status: "failed", detail: `Required check failed on PR #${prNumber}: ${failed.join(", ")}.` };
      }
      if (!pending.length) {
        let mergeError;
        try {
          const merged = await request(`/pulls/${prNumber}/merge`, "PUT", {
            sha: pr.head.sha,
            merge_method: "merge"
          });
          if (!merged.merged) mergeError = new Error("GitHub did not accept the merge");
        } catch (error) {
          mergeError = error;
        }
        const verified = await request(`/pulls/${prNumber}`);
        if (verified.merged) return { status: "merged", pr: verified };
        if (mergeError) throw mergeError;
        return { status: "failed", detail: `GitHub did not confirm merge of PR #${prNumber}.` };
      }
      if (now() >= deadline) {
        return { status: "waiting", prNumber };
      }
      await sleep(pollMs);
    }
  }

  async function inspectBatch() {
    const [branch, compare] = await Promise.all([
      request("/branches/development"),
      request("/compare/main...development")
    ]);
    const files = Array.isArray(compare?.files) ? compare.files : [];
    const aheadBy = Number(compare?.ahead_by || 0);
    const head = branch?.commit?.sha;
    if (aheadBy <= 0 || !files.length || !isFullSha(head)) {
      return { status: "up_to_date" };
    }
    const { migrationsPending, startupMigrations } = classifyMigrations(files);
    const filesIncomplete = files.length >= 300;
    const summaries = summarizeCommits(compare?.commits);
    return {
      status: "ready",
      head,
      commits: aheadBy,
      summaries,
      migrationsPending,
      startupMigrations,
      filesIncomplete
    };
  }

  async function promoteBatch({ head, developer, devStagingPr, stagingMainPr }) {
    const devCompare = await request("/compare/staging...development");
    const devFiles = Array.isArray(devCompare?.files) ? devCompare.files : [];
    if (Number(devCompare?.ahead_by || 0) > 0 && devFiles.length > 0) {
      const pr1 = devStagingPr
        ? await request(`/pulls/${devStagingPr}`).catch(() => ensurePull("staging", "development", developer))
        : await ensurePull("staging", "development", developer);
      const hop1 = await waitAndMerge(pr1.number, head);
      if (hop1.status === "waiting") {
        return {
          status: "waiting",
          devStagingPr: pr1.number,
          detail: `Waiting for checks on development -> staging (#${pr1.number}). Andy will continue to main automatically.`
        };
      }
      if (hop1.status !== "merged") return hop1;
    }

    const stagingCompare = await request("/compare/main...staging");
    const stagingFiles = Array.isArray(stagingCompare?.files) ? stagingCompare.files : [];
    if (Number(stagingCompare?.ahead_by || 0) <= 0 || !stagingFiles.length) {
      if (stagingMainPr) {
        const existingMain = await request(`/pulls/${stagingMainPr}`).catch(() => null);
        if (existingMain?.merged) {
          return { status: "merged", stagingMainPr, migrationsPending: false };
        }
      }
      return { status: "failed", detail: "Staging had no remaining changes to promote to main." };
    }
    const { migrationsPending } = classifyMigrations(stagingFiles);
    const pr2 = stagingMainPr
      ? await request(`/pulls/${stagingMainPr}`).catch(() => ensurePull("main", "staging", developer))
      : await ensurePull("main", "staging", developer);
    const hop2 = await waitAndMerge(pr2.number, null);
    if (hop2.status === "waiting") {
      return {
        status: "waiting",
        stagingMainPr: pr2.number,
        detail: `Merged to staging. Waiting for checks on staging -> main (#${pr2.number}). Andy will merge to main automatically.`
      };
    }
    if (hop2.status !== "merged") return hop2;
    return { status: "merged", stagingMainPr: pr2.number, migrationsPending };
  }

  return { inspectBatch, promoteBatch };
}

module.exports = { createProductionBatchPromoter };
