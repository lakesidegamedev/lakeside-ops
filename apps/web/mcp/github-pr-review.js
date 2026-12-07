"use strict";

const { z } = require("zod");

const SHA = /^[a-f0-9]{40}$/i;
const ORG = /^[a-z0-9][a-z0-9-]{0,38}$/i;
const PR = /^https:\/\/github\.com\/([a-z0-9-]+)\/([a-z0-9_.-]+)\/pull\/(\d{1,9})\/?$/i;
const SNOWFLAKE = /^\d{17,22}$/;
const MAX_PAGES = 30;
const MAX_TEXT = 22000;
const CACHE_MS = 60_000;

function createGitHubReview({ organization, token, authorizeRead, fetchImpl = fetch, now = Date.now }) {
  if (!ORG.test(organization || "")) throw new Error("Configure the GitHub organization for PR review");
  const snapshots = new Map();
  const diffProgress = new Map();

  async function get(route, credential) {
    const response = await fetchImpl("https://api.github.com" + route, {
      headers: {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "Lakeside GitHub Review MCP",
        ...(credential && { Authorization: `Bearer ${credential}` })
      },
      redirect: "error", signal: AbortSignal.timeout(12000)
    });
    if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status} while reading this PR`);
    return response.json();
  }

  function credentialFor(messageId) {
    return messageId && authorizeRead ? authorizeRead(messageId) : token;
  }

  function identify(url) {
    const parsed = PR.exec(url);
    if (!parsed || parsed[1].toLowerCase() !== organization.toLowerCase() ||
      [".", ".."].includes(parsed[2]) || Number(parsed[3]) < 1) {
      throw new Error("Use a GitHub pull request URL from the configured organization");
    }
    const repo = `${parsed[1]}/${parsed[2]}`;
    return { pull: `/repos/${repo}/pulls/${Number(parsed[3])}`, repo };
  }

  async function current(pull, sha, credential) {
    const pr = await get(pull, credential);
    if (sha && pr.head?.sha !== sha) throw new Error("The PR head changed. Read the PR again before continuing");
    if (!SHA.test(pr.head?.sha) || !SHA.test(pr.base?.sha)) throw new Error("GitHub did not return valid PR revisions");
    return pr;
  }

  function remember(key, entry) {
    if (snapshots.size >= 24) snapshots.delete(snapshots.keys().next().value);
    snapshots.set(key, entry);
  }

  async function fileSnapshot(pull, sha, credential) {
    const key = `${pull}:${sha}:${Boolean(credential)}`;
    const cached = snapshots.get(key);
    if (cached?.expires > now()) return cached;
    const pr = await current(pull, sha, credential);
    const files = [];
    for (let page = 1; page <= MAX_PAGES && files.length < pr.changed_files; page++) {
      const result = await get(`${pull}/files?per_page=100&page=${page}`, credential);
      if (result.length === 0) break;
      files.push(...result);
      if (result.length < 100) break;
    }
    const end = await current(pull, sha, credential);
    if (end.base.sha !== pr.base.sha || end.changed_files !== pr.changed_files) {
      throw new Error("The PR comparison changed. Read it again before continuing");
    }
    const snapshot = { pr, files, expires: now() + CACHE_MS };
    remember(key, snapshot);
    return snapshot;
  }

  async function checkSummaries(repo, runs, credential) {
    const failed = new Set(runs.filter(run => run.conclusion === "failure" &&
      Number.isSafeInteger(run.id) && run.output?.annotations_count > 0).slice(0, 10));
    return Promise.all(runs.map(async run => {
      const summary = { name: run.name, status: run.status, conclusion: run.conclusion };
      if (!failed.has(run)) return summary;
      try {
        const annotations = await get(`/repos/${repo}/check-runs/${run.id}/annotations?per_page=30`, credential);
        const failures = annotations.filter(note => note.annotation_level === "failure");
        const sourceFailures = failures.filter(note => note.path !== ".github");
        return { ...summary, failures: (sourceFailures.length ? sourceFailures : failures).slice(0, 4)
          .map(note => ({ path: note.path, line: note.start_line, message: note.message?.slice(0, 600) })) };
      } catch {
        return { ...summary, failure_details_unavailable: true };
      }
    }));
  }

  return {
    async overview(url, messageId) {
      const { pull, repo } = identify(url);
      const credential = await credentialFor(messageId);
      const initial = await current(pull, undefined, credential);
      const sha = initial.head.sha;
      const [{ pr, files }, reviews, checks] = await Promise.all([
        fileSnapshot(pull, sha, credential),
        get(`${pull}/reviews?per_page=50`, credential),
        get(`/repos/${repo}/commits/${sha}/check-runs?per_page=100`, credential)
      ]);
      return {
        url: pr.html_url, title: pr.title, state: pr.merged ? "merged" : pr.state, draft: pr.draft,
        head: sha, base: pr.base.ref, author: pr.user?.login, merged_at: pr.merged_at,
        merge_commit: pr.merged ? pr.merge_commit_sha : undefined,
        description: pr.body?.slice(0, 3600),
        file_count: pr.changed_files, omitted_files: Math.max(0, pr.changed_files - files.length),
        files: files.map(f => ({ path: f.filename, status: f.status, additions: f.additions, deletions: f.deletions })),
        checks: await checkSummaries(repo, checks.check_runs || [], credential),
        recent_reviews: reviews.slice(-5).map(r => ({
          author: r.user?.login, head: r.commit_id, state: r.state, url: r.html_url, body: r.body?.slice(0, 3200)
        }))
      };
    },
    hasReadChanges(url, sha, base, messageId) {
      const { pull } = identify(url);
      const progress = diffProgress.get(`${pull}:${sha}:${messageId}`);
      return progress?.base === base && progress.complete;
    },
    async changes(url, sha, paths, offset = 0, messageId) {
      const { pull } = identify(url);
      const { files, pr } = await fileSnapshot(pull, sha, await credentialFor(messageId));
      const selected = paths?.length ? paths.map(path => {
        const file = files.find(item => item.filename === path);
        if (!file) throw new Error(`No changed file named ${path}`);
        return file;
      }) : files;
      const segments = selected.map(f => f.patch
        ? `\n--- ${f.filename} (${f.status}) ---\n${f.patch}\n`
        : `\n--- ${f.filename} (${f.status}) ---\nGitHub omitted the patch. Read the pinned source file when needed.\n`);
      const diff = segments.join("");
      const next = offset + MAX_TEXT < diff.length ? offset + MAX_TEXT : null;
      if (messageId && !paths?.length && files.length === pr.changed_files) {
        const key = `${pull}:${sha}:${messageId}`;
        const earlier = diffProgress.get(key);
        const expected = earlier?.base === pr.base.sha ? earlier.next : 0;
        if (offset === expected) {
          if (diffProgress.size >= 24 && !diffProgress.has(key)) {
            diffProgress.delete(diffProgress.keys().next().value);
          }
          diffProgress.set(key, { base: pr.base.sha, next, complete: next === null });
        }
      }
      return { head: sha, base: pr.base.sha, text: diff.slice(offset, offset + MAX_TEXT), next };
    },
    async source(url, sha, file, revision = "head", offset = 0, messageId) {
      const { pull, repo } = identify(url);
      const credential = await credentialFor(messageId);
      const { pr } = await fileSnapshot(pull, sha, credential);
      const parts = file.split("/");
      if (parts.some(part => !part || part === "." || part === ".." || part.includes("\\") || /[\x00-\x1f]/.test(part))) {
        throw new Error("Use a repository-relative file path");
      }
      const selected = revision === "base" ? pr.base : pr.head;
      const remote = selected.repo?.full_name || repo;
      if (!/^[\w.-]+\/[\w.-]+$/.test(remote) || remote.split("/").some(part => part === "." || part === "..")) {
        throw new Error("GitHub did not return a valid source repository");
      }
      const inOrganization = remote.split("/")[0].toLowerCase() === organization.toLowerCase();
      const data = await get(`/repos/${remote}/contents/${parts.map(encodeURIComponent).join("/")}?ref=${selected.sha}`,
        inOrganization ? credential : undefined);
      if (data.type !== "file" || data.encoding !== "base64") throw new Error("GitHub did not return a text file");
      const content = Buffer.from(data.content, "base64").toString("utf8");
      return { file, ref: selected.sha, text: content.slice(offset, offset + MAX_TEXT),
        next: offset + MAX_TEXT < content.length ? offset + MAX_TEXT : null };
    }
  };
}

function registerGitHubReview(server, review) {
  function tool(name, description, schema, perform) {
    server.tool(name, description, schema, async args => {
      try {
        return { content: [{ type: "text", text: JSON.stringify(await perform(args)) }] };
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: error.message }] };
      }
    });
  }
  const url = z.string().max(250).describe("Canonical GitHub pull request URL");
  const head = z.string().regex(SHA).describe("Exact PR head from read_pull_request");
  const offset = z.number().int().min(0).optional();
  const message_id = z.string().regex(SNOWFLAKE).optional().describe("Triggering Discord Developer message ID. Required for private PRs and conditional merges.");
  tool("read_pull_request", "Read a live GitHub PR with its exact head, state, checks, failure annotations, prior reviews and changed file list.",
    { url, message_id }, args => review.overview(args.url, args.message_id));
  tool("read_pull_request_changes", "Read the actual PR diff at the supplied head. Use the returned next offset to continue. Pass paths to focus on specific changed files.",
    { url, head, paths: z.array(z.string().max(400)).max(25).optional(), offset, message_id },
    args => review.changes(args.url, args.head, args.paths, args.offset, args.message_id));
  tool("read_pull_request_file", "Read a source file at the PR head or the base revision. Use the returned next offset to continue.",
    { url, head, file: z.string().min(1).max(400), revision: z.enum(["head", "base"]).optional(), offset, message_id },
    args => review.source(args.url, args.head, args.file, args.revision, args.offset, args.message_id));
}

module.exports = { createGitHubReview, registerGitHubReview };
