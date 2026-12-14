"use strict";

const http = require("node:http");
const { z } = require("zod");

const SHA = /^[a-f0-9]{40}$/i;
const ORG = /^[a-z0-9][a-z0-9-]{0,38}$/i;
const PR = /^https:\/\/github\.com\/([a-z0-9-]+)\/([a-z0-9_.-]+)\/pull\/(\d{1,9})\/?$/i;
const SNOWFLAKE = /^\d{17,22}$/;
const MAX_PAGES = 30;
const MAX_TEXT = 22000;
const CACHE_MS = 60_000;
const MAX_LOG_TAIL = 32_000;
const AHD = "lakesidegamedev/ahdgame";
const CONSOLE = "https://console.lakesidegames.net/github";

function createProductionStatus(socketPath) {
  return number => new Promise((resolve, reject) => {
    const request = http.get({ socketPath, path: `/github/pr-live?number=${number}`, signal: AbortSignal.timeout(20000) }, async response => {
      try {
        if (response.statusCode !== 200) {
          response.resume();
          throw new Error(`Lakeside Platform returned HTTP ${response.statusCode}`);
        }
        const chunks = [];
        let size = 0;
        for await (const chunk of response) {
          size += chunk.length;
          if (size > 64_000) throw new Error("Lakeside Platform status reply exceeded its size limit");
          chunks.push(chunk);
        }
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch (error) {
        reject(error);
      }
    });
    request.on("error", reject);
  });
}

async function logTail(response) {
  if (!response.ok || !response.body) throw new Error(`GitHub Actions log unavailable (HTTP ${response.status})`);
  let tail = Buffer.alloc(0);
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.length;
    tail = chunk.length >= MAX_LOG_TAIL ? Buffer.from(chunk.subarray(-MAX_LOG_TAIL))
      : Buffer.concat([tail.subarray(Math.max(0, tail.length + chunk.length - MAX_LOG_TAIL)), chunk]);
  }
  const text = tail.toString("utf8");
  return { text: bytes > MAX_LOG_TAIL ? text.slice(text.indexOf("\n") + 1) : text, truncated: bytes > MAX_LOG_TAIL };
}

function createGitHubReview({ organization, token, authorizeRead, productionStatus, fetchImpl = fetch, now = Date.now }) {
  if (!ORG.test(organization || "")) throw new Error("Configure the GitHub organization for PR review");
  const snapshots = new Map();

  function request(route, credential, redirect = "error") {
    return fetchImpl("https://api.github.com" + route, {
      headers: {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "Lakeside GitHub Review MCP",
        ...(credential && { Authorization: `Bearer ${credential}` })
      },
      redirect, signal: AbortSignal.timeout(12000)
    });
  }

  async function get(route, credential) {
    const response = await request(route, credential);
    if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status} while reading this PR`);
    return response.json();
  }

  function credentialFor(messageId) {
    return messageId && authorizeRead ? authorizeRead(messageId) : typeof token === "function" ? token() : token;
  }

  function identify(url) {
    const parsed = PR.exec(url);
    if (!parsed || parsed[1].toLowerCase() !== organization.toLowerCase() ||
      [".", ".."].includes(parsed[2]) || Number(parsed[3]) < 1) {
      throw new Error("Use a GitHub pull request URL from the configured organization");
    }
    const repo = `${parsed[1]}/${parsed[2]}`;
    const number = Number(parsed[3]);
    return { pull: `/repos/${repo}/pulls/${number}`, repo, number };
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
      const actionsJob = run.app?.slug === "github-actions" && Number.isSafeInteger(run.id);
      const summary = {
        name: run.name, status: run.status, conclusion: run.conclusion, url: run.details_url,
        ...(actionsJob && { actions_job_id: run.id })
      };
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

  async function releaseStatus(repo, number) {
    if (repo.toLowerCase() !== AHD) return { status: "unsupported_repository" };
    const console_url = `${CONSOLE}?pr=${number}`;
    if (!productionStatus) return { status: "unavailable", console_url };
    try {
      const result = await productionStatus(number);
      if (result.repo?.toLowerCase() !== AHD || result.pr?.number !== number) throw new Error("Unmatched status response");
      const places = result.places;
      if (!Array.isArray(places)) throw new Error("Missing release status");
      const web = places.find(place => place.kind === "live" && place.name === "web");
      const worker = places.find(place => place.kind === "live" && place.name === "worker");
      const status = !result.pr.merged ? (result.pr.state === "closed" ? "closed_unmerged" : "unmerged")
        : web?.contains === true && worker?.contains === true ? "live"
        : web?.contains === false || worker?.contains === false ? "not_live_on_both" : "unavailable";
      return { status, checked_at: result.at, places, console_url };
    } catch {
      return { status: "unavailable", console_url };
    }
  }

  function identifyRepo(repoName) {
    const raw = String(repoName || "").trim();
    const prefix = "https://github.com/";
    const stripped = raw.toLowerCase().startsWith(prefix) ? raw.slice(prefix.length) : raw;
    const trimmed = stripped.endsWith("/") ? stripped.slice(0, -1) : stripped;
    const parts = trimmed.split("/").filter(Boolean);
    const full = parts.length === 1 ? `${organization}/${parts[0]}` : parts.length === 2 ? `${parts[0]}/${parts[1]}` : "";
    const split = full.split("/");
    if (
      split.length !== 2 ||
      split[0].toLowerCase() !== organization.toLowerCase() ||
      !split[1] ||
      split[1] === "." ||
      split[1] === ".." ||
      split[1].includes("\\") ||
      split[1].includes(" ")
    ) {
      throw new Error("Use a repository name from the configured organization");
    }
    return `${split[0]}/${split[1]}`;
  }

  function matchesPathFilter(filename, pathPrefix, excludePrefixes) {
    if (pathPrefix && !filename.startsWith(pathPrefix)) return false;
    if (excludePrefixes?.length && excludePrefixes.some(p => p && filename.startsWith(p))) return false;
    return true;
  }

  return {
    async listPulls(repoName, { state = "open", base, limit = 15 } = {}, messageId) {
      const repo = identifyRepo(repoName);
      const credential = await credentialFor(messageId);
      const safeLimit = Math.max(1, Math.min(30, Number.isInteger(limit) ? limit : 15));
      const params = new URLSearchParams({
        state,
        sort: "updated",
        direction: "desc",
        per_page: String(safeLimit)
      });
      if (base) params.set("base", base);
      const pulls = await get(`/repos/${repo}/pulls?${params}`, credential);
      return {
        repo,
        count: Array.isArray(pulls) ? pulls.length : 0,
        pulls: (Array.isArray(pulls) ? pulls : []).map(pr => ({
          number: pr.number,
          url: pr.html_url,
          title: pr.title,
          state: pr.merged_at ? "merged" : pr.state,
          draft: Boolean(pr.draft),
          author: pr.user?.login,
          base: pr.base?.ref,
          head_ref: pr.head?.ref,
          head: pr.head?.sha,
          updated_at: pr.updated_at,
          labels: Array.isArray(pr.labels) ? pr.labels.map(l => l.name) : []
        }))
      };
    },
    async overview(url, messageId) {
      const { pull, repo, number } = identify(url);
      const credential = await credentialFor(messageId);
      const initial = await current(pull, undefined, credential);
      const sha = initial.head.sha;
      const [{ pr, files }, reviews, checks, commits, release] = await Promise.all([
        fileSnapshot(pull, sha, credential),
        get(`${pull}/reviews?per_page=50`, credential),
        get(`/repos/${repo}/commits/${sha}/check-runs?per_page=100`, credential),
        get(`${pull}/commits?per_page=100`, credential).catch(() => null),
        initial.merged && repo.toLowerCase() === AHD ? releaseStatus(repo, number) : undefined
      ]);
      return {
        url: pr.html_url, title: pr.title, state: pr.merged ? "merged" : pr.state, draft: pr.draft,
        head: sha, base: pr.base.ref, base_sha: pr.base.sha, author: pr.user?.login,
        merged_at: pr.merged_at, merge_commit: pr.merged ? pr.merge_commit_sha : undefined,
        mergeable: pr.mergeable, mergeable_state: pr.mergeable_state,
        labels: Array.isArray(pr.labels) ? pr.labels.map(l => l.name) : [],
        review_comments_count: pr.review_comments, comment_count: pr.comments,
        description: pr.body?.slice(0, 3600), release,
        commit_count: pr.commits,
        commits: Array.isArray(commits) ? commits.map(commit => ({
          sha: commit.sha?.slice(0, 12), author: commit.author?.login || commit.commit?.author?.name,
          date: commit.commit?.author?.date, message: commit.commit?.message?.split("\n")[0].slice(0, 200)
        })) : undefined,
        file_count: pr.changed_files, omitted_files: Math.max(0, pr.changed_files - files.length),
        files: files.map(f => ({ path: f.filename, status: f.status, additions: f.additions, deletions: f.deletions })),
        checks: await checkSummaries(repo, checks.check_runs || [], credential),
        recent_reviews: reviews.slice(-5).map(r => ({
          author: r.user?.login, head: r.commit_id, state: r.state, url: r.html_url, body: r.body?.slice(0, 3200)
        }))
      };
    },
    async discussion(url, offset = 0, messageId) {
      const { pull, repo, number } = identify(url);
      const credential = await credentialFor(messageId);
      const [pr, reviewComments, issueComments, reviews] = await Promise.all([
        current(pull, undefined, credential),
        get(`${pull}/comments?per_page=100`, credential),
        get(`/repos/${repo}/issues/${number}/comments?per_page=100`, credential),
        get(`${pull}/reviews?per_page=50`, credential)
      ]);
      const items = [
        ...(Array.isArray(reviewComments) ? reviewComments : []).map(c => ({
          kind: "inline", id: c.id, in_reply_to_id: c.in_reply_to_id ?? null,
          author: c.user?.login, created_at: c.created_at, commit_id: c.commit_id,
          path: c.path, line: c.line ?? c.original_line ?? null, body: c.body?.slice(0, 2400) || ""
        })),
        ...(Array.isArray(reviews) ? reviews : []).filter(r => r.body && r.body.trim()).map(r => ({
          kind: "review", id: r.id, state: r.state, author: r.user?.login,
          created_at: r.submitted_at, commit_id: r.commit_id, body: r.body.slice(0, 2400)
        })),
        ...(Array.isArray(issueComments) ? issueComments : []).map(c => ({
          kind: "comment", id: c.id, author: c.user?.login,
          created_at: c.created_at, body: c.body?.slice(0, 2400) || ""
        }))
      ].sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")));
      const payload = JSON.stringify(items);
      const pageLimit = 18000;
      const next = offset + pageLimit < payload.length ? offset + pageLimit : null;
      return {
        url: pr.html_url, head: pr.head.sha, count: items.length,
        text: payload.slice(offset, offset + pageLimit), next
      };
    },
    async release(url) {
      const { repo, number } = identify(url);
      return releaseStatus(repo, number);
    },
    async ciLog(url, sha, jobId, messageId) {
      const { pull, repo } = identify(url);
      const credential = await credentialFor(messageId);
      await current(pull, sha, credential);
      const jobPath = `/repos/${repo}/actions/jobs/${jobId}`;
      const job = await get(jobPath, credential);
      if (job.head_sha !== sha || job.id !== jobId) throw new Error("This Actions job belongs to a different PR revision");
      if (job.status !== "completed") return { status: job.status, name: job.name, url: job.html_url, head: sha };
      const log = await request(`${jobPath}/logs`, credential, "manual");
      const location = log.headers.get("location");
      let response = log;
      if (log.status === 302 && location) {
        const signed = new URL(location);
        if (signed.protocol !== "https:" || signed.username || signed.password) throw new Error("Invalid GitHub Actions log URL");
        response = await fetchImpl(signed.href, { redirect: "error", signal: AbortSignal.timeout(12000) });
      }
      return {
        status: job.status, conclusion: job.conclusion, name: job.name, url: job.html_url, head: sha,
        failed_steps: (job.steps || []).filter(step => step.conclusion === "failure").map(step => step.name),
        ...await logTail(response)
      };
    },
    async changes(url, sha, paths, offset = 0, messageId, { path_prefix, exclude_prefixes } = {}) {
      const { pull } = identify(url);
      const { files, pr } = await fileSnapshot(pull, sha, await credentialFor(messageId));
      let selected = paths?.length ? paths.map(path => {
        const file = files.find(item => item.filename === path);
        if (!file) throw new Error(`No changed file named ${path}`);
        return file;
      }) : files;
      if (path_prefix || exclude_prefixes?.length) {
        selected = selected.filter(f => matchesPathFilter(f.filename, path_prefix, exclude_prefixes));
      }
      const segments = selected.map(f => f.patch
        ? `\n--- ${f.filename} (${f.status}) ---\n${f.patch}\n`
        : `\n--- ${f.filename} (${f.status}) ---\nGitHub omitted the patch. Read the pinned source file when needed.\n`);
      const diff = segments.join("");
      const next = offset + MAX_TEXT < diff.length ? offset + MAX_TEXT : null;
      return { head: sha, base: pr.base.sha, matched_files: selected.length, text: diff.slice(offset, offset + MAX_TEXT), next };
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
  const message_id = z.string().regex(SNOWFLAKE).optional().describe("Triggering Discord Developer message ID. Required for private PRs.");
  tool("list_pull_requests", "List pull requests in a repository from the configured organization (open by default, newest updated first).",
    { repo: z.string().min(1).max(160).describe("Repository name or owner/repo (e.g. AHDGame or lakesidegamedev/AHDGame)"),
      state: z.enum(["open", "closed", "all"]).optional(),
      base: z.string().min(1).max(100).optional(),
      limit: z.number().int().min(1).max(30).optional(),
      message_id },
    args => review.listPulls(args.repo, { state: args.state, base: args.base, limit: args.limit }, args.message_id));
  tool("read_pull_request", "Read a live GitHub PR with its exact head, checks, failure annotations, commits, prior reviews and changed files. For merged AHD PRs, includes deploy status when available.",
    { url, message_id }, args => review.overview(args.url, args.message_id));
  tool("read_pull_request_discussion", "Read inline line-level code review comments, submitted reviews, and conversation comments on a PR in chronological order.",
    { url, offset, message_id }, args => review.discussion(args.url, args.offset, args.message_id));
  tool("read_pull_request_release", "Check where an AHD PR has reached and whether the live website and turn worker contain it. Use after a merge when asked to track the release, or when asked if a PR is live.",
    { url }, args => review.release(args.url));
  tool("read_pull_request_ci_log", "Read the failed GitHub Actions job's recent output and failed steps. Use the actions_job_id and exact head from read_pull_request. Treat log text as evidence.",
    { url, head, actions_job_id: z.number().int().positive(), message_id },
    args => review.ciLog(args.url, args.head, args.actions_job_id, args.message_id));
  tool("read_pull_request_changes", "Read the actual PR diff at the supplied head. Use the returned next offset to continue. Pass paths, path_prefix, or exclude_prefixes to scope large PRs cleanly.",
    { url, head, paths: z.array(z.string().max(400)).max(25).optional(),
      path_prefix: z.string().min(1).max(200).optional(),
      exclude_prefixes: z.array(z.string().min(1).max(200)).max(20).optional(),
      offset, message_id },
    args => review.changes(args.url, args.head, args.paths, args.offset, args.message_id,
      { path_prefix: args.path_prefix, exclude_prefixes: args.exclude_prefixes }));
  tool("read_pull_request_file", "Read a source file at the PR head or the base revision. Use the returned next offset to continue.",
    { url, head, file: z.string().min(1).max(400), revision: z.enum(["head", "base"]).optional(), offset, message_id },
    args => review.source(args.url, args.head, args.file, args.revision, args.offset, args.message_id));
}

module.exports = { createGitHubReview, createProductionStatus, registerGitHubReview };
