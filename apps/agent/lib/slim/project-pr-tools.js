"use strict";
const { createHash } = require("node:crypto");
const { checkPublicText } = require("./tools");
const { REQUIRED_CHECKS } = require("./adapters");
const { prTargets } = require("./pr-target");

async function snapshot(adapters, repository, number) {
  const pr = await adapters.githubGet(`repos/${repository}/pulls/${number}`);
  const head = pr.head.sha;
  // GitHub can retain the base SHA from the last PR update after the branch advances.
  const baseHead = pr.mergeable === false
    ? (await adapters.githubGet(`repos/${repository}/git/ref/heads/${pr.base.ref}`)).object.sha
    : pr.base.sha;
  const checks = await adapters.githubGet(
    `repos/${repository}/commits/${head}/check-runs?per_page=100`,
  );
  const latest = new Map();
  for (const run of [...(checks.check_runs || [])].sort((a, b) => a.id - b.id))
    latest.set(run.name, {
      id: run.id,
      status: run.status,
      conclusion: run.conclusion,
    });
  const requiredNames = adapters.projectCheckNames
    ? await adapters.projectCheckNames(pr.base.ref)
    : REQUIRED_CHECKS;
  if (adapters.projectCheckNames) {
    const combined = await adapters.githubGet(
      `repos/${repository}/commits/${head}/status`,
    );
    for (const status of combined.statuses || [])
      if (!latest.has(status.context))
        latest.set(status.context, {
          status: status.state === "pending" ? "in_progress" : "completed",
          conclusion: status.state,
        });
  }
  return {
    number,
    url: pr.html_url,
    state: pr.merged || pr.merged_at ? "merged" : pr.state,
    mergedAt: pr.merged_at || null,
    mergeCommit: pr.merged || pr.merged_at ? pr.merge_commit_sha : null,
    draft: pr.draft,
    head,
    base: pr.base.ref,
    baseHead,
    mergeable: pr.mergeable,
    mergeState: pr.mergeable_state,
    branch: pr.head.ref,
    required: Object.fromEntries(
      requiredNames.map((name) => [
        name,
        latest.get(name) || { status: "missing" },
      ]),
    ),
    checks: Object.fromEntries(latest),
    body: pr.body || "",
    bodyHash: createHash("sha256")
      .update(pr.body || "")
      .digest("hex"),
  };
}

function projectPrTools({
  cfg,
  adapters,
  ticket,
  message,
  quote,
  existing,
  check,
  checkWrite,
  select,
}) {
  const repo = cfg.gameRepoSlug || "lakesidegamedev/AHDGame";
  const direct = prTargets(message.content, repo);
  const scope = direct.length ? direct : prTargets(quote?.content, repo);
  const requestedMerge = scope.length === 1 && scope[0].repo.toLowerCase() === repo.toLowerCase()
    ? scope[0].number
    : null;
  const projectPrs = existing ? [...scope, ...prTargets(existing, repo)] : scope;
  const targets = new Set(
    projectPrs
      .filter((t) => t.repo.toLowerCase() === repo.toLowerCase())
      .map((t) => t.number),
  );
  const command = String(message.content || "").replace(
    /https?:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)|\b[\w.-]+\/[\w.-]+(?:\s+(?:PR|pull request)\s*#?\s*|#)(\d+)/gi,
    (_, urlNumber, shortNumber) => "PR #" + (urlNumber || shortNumber),
  ).replace(/\s+(?:in|of)\s+(?:the\s+)?[\w.-]+\/[\w.-]+(?=[?.!]?\s*$)/i, "");
  const mergeTarget = require("./pr-review").mergeCommand({ content: command }) ? requestedMerge : null;
  const inspected = new Map();
  let working;
  const numberField = { type: "integer", minimum: 1 },
    string = { type: "string" };
  const tool = (name, description, props, required, handler) => ({
    name,
    description,
    input_schema: {
      type: "object",
      properties: props,
      required,
      additionalProperties: false,
    },
    handler,
  });
  const base = (n) => `repos/${repo}/pulls/${n}`;
  function scoped(n) {
    if (!Number.isSafeInteger(n) || n <= 0) throw Error("Invalid PR number.");
  }
  async function read({ number, detail, job }) {
    scoped(number);
    await check();
    const pr = await snapshot(adapters, repo, number);
    inspected.set(number, pr);
    if (detail === "reviews" || detail === "files") {
      const type = detail === "files" ? "files" : "reviews";
      const rows = await adapters.githubPages(
        base(number) + "/" + type + "?per_page=100",
      );
      const items =
        type === "files"
          ? rows.map((f) => ({
              path: f.filename,
              status: f.status,
              patch: f.patch?.slice(0, 2000),
            }))
          : rows.map((r) => ({
              id: r.id,
              state: r.state,
              head: r.commit_id,
              body: r.body?.slice(0, 5000),
            }));
      const inline =
        detail === "reviews"
          ? await adapters.githubPages(base(number) + "/comments?per_page=100")
          : [];
      return {
        head: pr.head,
        items: items.slice(-50),
        inline: inline.slice(-35).map((c) => ({
          path: c.path,
          line: c.line,
          body: c.body?.slice(0, 1500),
        })),
      };
    }
    if (detail === "log") {
      if (
        !Number.isSafeInteger(job) ||
        !Object.values(pr.checks).some((run) => run.id === job)
      )
        throw Error("Choose a job on this PR's current head.");
      return {
        job,
        log: await adapters.githubJobFailure(repo, job),
        steps: await adapters.githubJobSteps(repo, job),
      };
    }
    return pr;
  }
  async function edit(input, kind) {
    const { number, head } = input;
    if (!targets.has(number) || inspected.get(number)?.head !== head)
      throw Error("Read the authorized PR at its current revision first.");
    const verify = async () => {
      await checkWrite(kind);
    };
    await verify();
    if (
      kind === "commit" &&
      (!input.title?.trim() || checkPublicText(input.title).length)
    )
      throw Error("Provide a public commit title.");
    if (kind === "description" && checkPublicText(input.body).length)
      throw Error("Remove private material from the PR description.");
    const args = { ...input, ticket };
    if (kind === "checkout") {
      const view = await adapters.projectBranch.prepare(args);
      working = { number, head, baseHead:input.baseHead };
      select(view);
      return { ready: true, number, head, ...(input.baseHead ? {baseHead:input.baseHead,conflicts:view.conflicts} : {}) };
    }
    if (
      kind === "commit" &&
      (working?.number !== number || working.head !== head)
    )
      throw Error("Select the target branch and revision first.");
    const result =
      kind === "commit"
        ? await adapters.projectBranch.publish({...args,baseHead:working.baseHead}, verify)
        : await adapters.projectBranch.updateBody(args, verify);
    inspected.delete(number);
    return result;
  }
  return {
    targets,
    mergeTarget,
    inspected,
    tools: [
      tool(
        "read_project_pr",
        "Read the named repository PR at its current revision, including checks, review text, changed files or a current job log.",
        {
          number: numberField,
          detail: {
            type: "string",
            enum: ["status", "reviews", "files", "log"],
          },
          job: numberField,
        },
        ["number"],
        read,
      ),
      ...(adapters.mergeProjectPr
        ? [
            tool(
              "merge_project_pr",
              "Merge the explicitly requested current revision under this repository's branch rules.",
              { number: numberField, head: string },
              ["number", "head"],
              async ({ number, head }) => {
                if (!mergeTarget && requestedMerge === number)
                  throw Error("An explicit merge instruction is required.");
                if (
                  mergeTarget !== number ||
                  inspected.get(number)?.head !== head
                )
                  throw Error("Inspect the requested PR revision first.");
                const verify = () => checkWrite("merge");
                await verify();
                const receipt = await adapters.mergeProjectPr(
                  number,
                  head,
                  verify,
                  ticket,
                );
                inspected.delete(number);
                return receipt;
              },
            ),
          ]
        : []),
      tool(
        "checkout_project_pr",
        "Select the PR for edits and tests. To bring in its base branch, include the baseHead from read_project_pr. Resolve any listed conflicts before committing.",
        { number: numberField, head: string,baseHead:string },
        ["number", "head"],
        (a) => edit(a, "checkout"),
      ),
      tool(
        "commit_project_pr",
        "Push the tested workspace changes as a commit on the authorized existing PR branch. Then read its fresh status.",
        { number: numberField, head: string, title: string },
        ["number", "head", "title"],
        (a) => edit(a, "commit"),
      ),
      tool(
        "edit_project_pr_description",
        "Update the authorized PR description, preserving the author's personal declarations. Supply the currently observed bodyHash.",
        {
          number: numberField,
          head: string,
          expectedBodyHash: string,
          body: string,
        },
        ["number", "head", "expectedBodyHash", "body"],
        (a) => edit(a, "description"),
      ),
    ],
  };
}
module.exports = { snapshot, projectPrTools };
