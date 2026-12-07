"use strict";

// The repository and identity are supplied by the host. A developer can follow
// ordinary GitHub records through this reader without a new action per workflow.
function projectRecords({ repository, read, check }) {
  const resource =
    /^(?:issues(?:\/[1-9]\d*(?:\/comments)?)?|pulls(?:\/[1-9]\d*(?:\/(?:files|reviews|comments|commits))?)?|branches|commits(?:\/[a-f0-9]{7,40}(?:\/(?:status|check-runs))?)?|actions\/(?:workflows(?:\/[\w-]+(?:\.ya?ml)?(?:\/runs)?)?|runs(?:\/[1-9]\d*(?:\/jobs)?)?|jobs\/[1-9]\d*)|code-scanning\/analyses(?:\/[1-9]\d*)?)$/;
  const keys = [
    "branch",
    "ref",
    "head_sha",
    "status",
    "state",
    "event",
    "per_page",
    "page",
  ];
  return {
    name: "read_repository_records",
    description:
      "Read issues, PRs, branch and commit records, Actions workflows, runs and jobs, or CodeQL analysis receipts in the selected repository. Supply a repository-relative GitHub REST resource, such as actions/workflows/codeql.yml/runs, actions/runs/123/jobs or code-scanning/analyses. Filter by head_sha, branch or ref when verifying deployment. Page large lists.",
    input_schema: {
      type: "object",
      properties: {
        resource: { type: "string" },
        filters: {
          type: "object",
          properties: Object.fromEntries(
            keys.map((k) => [k, { type: "string" }]),
          ),
          additionalProperties: false,
        },
      },
      required: ["resource"],
      additionalProperties: false,
    },
    async handler({ resource: route, filters = {} }) {
      if (typeof route !== "string" || !resource.test(route))
        throw Error("Choose a supported repository record.");
      const fields = { ...filters };
      if (
        !Number.isInteger(Number(fields.per_page || 5)) ||
        Number(fields.per_page || 5) < 1 ||
        Number(fields.per_page || 5) > 25
      )
        throw Error("Choose a page of 1 to 25 records.");
      for (const [k, v] of Object.entries(fields)) {
        if (
          !keys.includes(k) ||
          typeof v !== "string" ||
          !/^[\w./-]{1,160}$/.test(v)
        )
          throw Error("Invalid GitHub filter.");
      }
      fields.per_page ||= "5";
      await check();
      const response = await read(repository, route, fields);
      // Preserve complete items and an explicit truncation indicator for large records.
      const json = JSON.stringify(response);
      return json.length <= 24000
        ? response
        : { truncated: true, preview: json.slice(0, 24000) };
    },
  };
}

module.exports = { projectRecords };
