"use strict";

const { z } = require("zod");
const { createDiscordOriginVerifier, requestAge, REQUEST_WINDOW } = require("../../coordination/discord-intake");
const { OWNER, isAllowedRepo } = require("./staff-github");
const { requestText, workTarget, isFinishMerge } = require("./discord-pr-request");

const SHA = /^[a-f0-9]{40}$/i;
const PR = /^https:\/\/github\.com\/([a-z0-9-]+)\/([a-z0-9_.-]+)\/pull\/(\d{1,9})\/?$/i;
const SNOWFLAKE = /^\d{17,22}$/;
const AHD = "lakesidegamedev/ahdgame";
const AHD_CHECKS = ["verify", "dependency-review", "custom-rules"];
const PROMOTION_BASES = new Set(["main", "master", "staging", "production", "release"]);
const AHD_RELEASE_HOPS = new Set(["development->staging", "staging->main"]);
const MIGRATION_REGISTRY = "src/lib/migrations/registry.ts";
const STARTUP_MIGRATIONS = "src/lib/migrations/startupMigrations.ts";
const MAX_FILE_PAGES = 30;

function identify(url) {
  const match = PR.exec(url);
  if (!match || [".", ".."].includes(match[2]) || Number(match[3]) < 1) {
    throw new Error("Use a canonical GitHub pull request URL");
  }
  return { repo: `${match[1]}/${match[2]}`.toLowerCase(), number: Number(match[3]) };
}

function samePull(a, b) {
  const first = identify(a);
  const second = identify(b);
  return first.repo === second.repo && first.number === second.number;
}

function isPromotionMerge(repo, baseRef, files) {
  const base = String(baseRef || "").toLowerCase();
  if (repo !== AHD && PROMOTION_BASES.has(base)) return true;
  return files.some(file => String(file?.filename || "").startsWith(".github/workflows/"));
}

// AHDGame release promotes (development -> staging -> main) from the canonical
// repository. They need a Developer authorization like any merge, and always
// land as merge commits so the branches keep converging.
function isAhdRelease(repo, pr) {
  if (repo !== AHD) return false;
  const headRepo = String(pr.head?.repo?.full_name || AHD).toLowerCase();
  return headRepo === AHD && AHD_RELEASE_HOPS.has(`${pr.head?.ref}->${pr.base?.ref}`);
}

function isGrantId(value) {
  return typeof value === "string" && value.length >= 16 && value.length <= 64 &&
    [...value].every(c => "0123456789abcdef".includes(c));
}

function normalizeMergeText(text) {
  let out = "";
  const lower = String(text || "").toLowerCase();
  for (let i = 0; i < lower.length; i += 1) {
    const ch = lower[i];
    const isAlphaNum = (ch >= "a" && ch <= "z") || (ch >= "0" && ch <= "9");
    if (isAlphaNum || ch === "#" || ch === "/" || ch === "'") {
      out += ch;
    } else {
      out += " ";
    }
  }
  return out.split(" ").filter(Boolean).join(" ");
}

function isBulkMergeRequest(text) {
  const normalized = normalizeMergeText(text);
  const directBulkPhrases = [
    "mega merge",
    "megamerge",
    "bulk merge",
    "merge all",
    "merge every",
    "merge everything",
    "merge the rest",
    "merge remaining",
    "land all",
    "land remaining",
    "ship all",
    "ship remaining"
  ];
  if (directBulkPhrases.some(phrase => normalized.includes(phrase))) return true;
  const hasMergeWord = normalized.includes("merge") || normalized.includes("merged") || normalized.includes("merging");
  if (!hasMergeWord) return false;
  const bulkTargets = [
    "all prs",
    "all pr",
    "all green",
    "all ready",
    "all open",
    "all drafts",
    "all of them",
    "every pr",
    "everything ready",
    "everything green"
  ];
  return bulkTargets.some(target => normalized.includes(target));
}

function isReleaseApprovalRequest(text) {
  const normalized = normalizeMergeText(text);
  if (!normalized) return false;
  const negations = [
    "don't",
    "dont",
    "do not",
    "never",
    "hold",
    "wait",
    "not ready",
    "cancel",
    "stop",
    "reject",
    "block"
  ];
  if (negations.some(word => normalized.includes(word))) return false;
  const directPhrases = [
    "approve release",
    "approve the release",
    "approve prod",
    "approve production",
    "approve production release",
    "approve prod release",
    "approve staging",
    "approve staging to main",
    "approve batch",
    "approve the batch",
    "approve release batch",
    "promote release",
    "promote the release",
    "promote to main",
    "promote to prod",
    "promote to production",
    "promote staging",
    "promote staging to main",
    "ship release",
    "ship the release",
    "ship prod",
    "ship production",
    "ship staging",
    "ship the batch",
    "release it",
    "merge release",
    "merge the release",
    "merge staging",
    "merge staging to main",
    "push to main",
    "push release",
    "push the release"
  ];
  return directPhrases.some(phrase => normalized === phrase || normalized.includes(phrase));
}

function namedApproval(text, primaryRepo) {
  const lines = text.split("\n").map(line => line.trim()).filter(Boolean);
  if (!lines.length) return null;
  let line = lines.at(-1).toLowerCase();
  if (lines.length > 1 && (!line.startsWith("/approve ") ||
      lines.slice(0, -1).some(part => part.startsWith("`".repeat(3))))) return null;
  const prefix = ["/approve ", "approve ", "i approve "].find(value => line.startsWith(value));
  if (!prefix) return null;
  line = line.slice(prefix.length).trim();
  if (line.endsWith(".") || line.endsWith("!")) line = line.slice(0, -1);
  if (line.startsWith("pr ")) line = line.slice(3).trim();
  const [target, separator, head, ...rest] = line.split(" ").filter(Boolean);
  if (rest.length || (separator && (separator !== "at" || !head))) return null;
  const approvedHead = head?.replaceAll("`", "");
  if (approvedHead && (approvedHead.length < 7 || approvedHead.length > 40 ||
      [...approvedHead].some(ch => !"0123456789abcdef".includes(ch)))) return null;
  const number = target?.startsWith("#") ? target.slice(1) : target;
  const url = number && number.length <= 9 && [...number].every(ch => "0123456789".includes(ch))
    ? primaryRepo && `https://github.com/${primaryRepo}/pull/${number}`
    : target?.startsWith("<") && target.endsWith(">") ? target.slice(1, -1) : target;
  try {
    if (url) {
      identify(url);
      return { url, approvedHead };
    }
  } catch {
    return null;
  }
  return null;
}

function replyTargets(text, primaryRepo) {
  const clean = ["(", ")", "[", "]", "<", ">", ",", "`"]
    .reduce((value, ch) => value.replaceAll(ch, " "), String(text || ""));
  const targets = new Set();
  for (const word of clean.split(" ").flatMap(part => part.split("\n"))) {
    const trimmed = word.trim();
    const target = trimmed.endsWith(".") ? trimmed.slice(0, -1) : trimmed;
    const parsed = namedApproval("approve " + target, primaryRepo);
    if (parsed && (target.startsWith("#") || target.startsWith("https://"))) targets.add(parsed.url.toLowerCase().endsWith("/") ? parsed.url.toLowerCase().slice(0, -1) : parsed.url.toLowerCase());
  }
  return [...targets];
}

function replyEmbedTargets(reply, primaryRepo) {
  const targets = new Set(replyTargets(reply.content, primaryRepo));
  const embeds = Array.isArray(reply.embeds) ? reply.embeds : [];
  for (const embed of embeds) {
    for (const field of [embed?.url, embed?.title, embed?.description]) {
      for (const target of replyTargets(field, primaryRepo)) targets.add(target);
    }
  }
  return [...targets];
}

async function replyApproval(message, options) {
  const reply = message.referenced_message;
  if (reply?.author?.id !== options.botId || reply.channel_id !== message.channel_id) return null;
  const precedingId = reply.message_reference?.message_id;
  if (precedingId && precedingId !== message.id && options.discord && SNOWFLAKE.test(precedingId)) {
    const preceding = reply.referenced_message ??
      await options.discord(`/channels/${message.channel_id}/messages/${precedingId}`).catch(() => null);
    if (preceding?.id === precedingId && preceding.channel_id === message.channel_id &&
        preceding.author?.id === message.author.id && !preceding.edited_timestamp && !preceding.webhook_id &&
        !preceding.message_snapshots?.length) {
      const explicit = namedApproval(requestText(preceding, options.botId), options.primaryRepo);
      if (explicit) return explicit;
    }
  }
  const targets = replyEmbedTargets(reply, options.primaryRepo);
  return targets.length === 1 ? { url: targets[0] } : null;
}

function createDiscordMergeAuthorization({ botId, now = Date.now, verifyGrant, ...options }) {
  const verifiedOrigin = createDiscordOriginVerifier({ ...options, botId, allowReply: true });
  const primaryRepo = options.primaryRepo;
  const approvals = new Map();

  return async ({ url, head, message_id, grant_id, channel_id }) => {
    if (!message_id && grant_id) {
      if (!verifyGrant || !isGrantId(grant_id)) {
        throw new Error("The #dev-bot button grant expired or is invalid. Click the button again or reply in #dev-bot");
      }
      const grant = await verifyGrant(grant_id);
      return {
        receipt: `Discord Developer button grant ${grant.channel}/${grant_id} (${grant.developer})`,
        reviewRequired: false,
        explicitProposal: false,
        developer: grant.developer,
        requireExplicitProposal() {
          throw new Error("Promotion merges and workflow changes require a Developer reply to Andy's merge proposal");
        },
      };
    }
    const { message, origin } = await verifiedOrigin(message_id, channel_id);
    const age = requestAge(message_id, now());
    if (age < 0 || age > REQUEST_WINDOW * 8) {
      throw new Error("A recent Developer authorization is required to merge");
    }
    const written = requestText(message, botId);
    const writtenApproval = message.edited_timestamp || message.message_snapshots?.length
      ? null : namedApproval(written, primaryRepo);
    const continuation = /^(?:(?:what|how) about (?:this|that) one|same for this one)[?!:.]?\s+["“]([\s\S]+?)["”]?$/i.exec(written);
    const text = continuation ? continuation[1].trim() : written;
    const direct = /^(?:please\s+|go ahead and\s+|can you\s+|could you\s+)?merge\s+(?:pr\s+)?(<?https:\/\/github\.com\/[a-z0-9-]+\/[a-z0-9_.-]+\/pull\/\d{1,9}\/?>?|#?\d{1,9})(?:\s+at\s+`?([a-f0-9]{7,40})`?)?(?:\s+(?:now|please))?[.!]?$/i.exec(text);
    const reviewAndMerge = /^(?:please\s+)?(?:review\s+and\s+merge(?:\s+if\s+(?:good|ready|it looks good|checks pass))?|review,\s+grade,\s+if fixes are needed fix them yourself,\s+then merge\.?)(?:\s+(?:please|pls))?\s+(?:pr\s+)?(<?https:\/\/github\.com\/[a-z0-9-]+\/[a-z0-9_.-]+\/pull\/\d{1,9}\/?>?|#?\d{1,9})(?:\s+at\s+`?([a-f0-9]{7,40})`?)?[.!]?$/i.exec(text);
    const instruction = direct || reviewAndMerge;
    const finishAndMerge = isFinishMerge(text);
    const reviewRequired = Boolean(reviewAndMerge) || finishAndMerge;
    let authorizedUrl;
    let approvedHead;
    let explicitProposal = false;
    let bulkAuthorized = false;
    let releaseApprovalOnly = false;
    if (writtenApproval) {
      ({ url: authorizedUrl, approvedHead } = writtenApproval);
    } else if (instruction) {
      const target = instruction[1].replace(/^<|>$/g, "");
      authorizedUrl = /^#?\d+$/.test(target)
        ? `https://github.com/${primaryRepo}/pull/${target.replace("#", "")}`
        : target;
      approvedHead = instruction[2];
    } else if (finishAndMerge) {
      authorizedUrl = await workTarget(message, { botId, primaryRepo, discord: options.discord });
    } else if (/^(?:yes|approved?|approve it|go ahead|merge it|do it)[.!]?$/i.test(text)) {
      const reply = message.referenced_message;
      const inAllowedChannel = reply && (reply.channel_id === options.channelId || (origin.thread && reply.channel_id === origin.thread));
      if (reply?.author?.id === botId && inAllowedChannel) {
        const proposal = /^Approve merging (https:\/\/github\.com\/[a-z0-9-]+\/[a-z0-9_.-]+\/pull\/\d+) at `([a-f0-9]{40})`\?$/im
          .exec(reply.content);
        [, authorizedUrl, approvedHead] = proposal ?? [];
        explicitProposal = Boolean(authorizedUrl && approvedHead);
      }
    }
    if (!authorizedUrl && !message.edited_timestamp && !message.message_snapshots?.length) {
      const lower = text.toLowerCase();
      const request = lower.startsWith("i need you to ") ? lower.slice("i need you to ".length) : lower;
      const trimmedRequest = request.endsWith(".") || request.endsWith("!") ? request.slice(0, -1).trim() : request.trim();
      const shortAffirmativeReplies = new Set([
        "yes",
        "approve",
        "approved",
        "approve it",
        "approve release",
        "approve the release",
        "go ahead",
        "merge it",
        "merge it please",
        "ship it",
        "promote",
        "promote it",
        "release it",
        "do it"
      ]);
      const mergeReply = shortAffirmativeReplies.has(trimmedRequest) || request.startsWith("merge it,");
      if (mergeReply && !["don't", "dont", "do not", "wait", "hold", "never"].some(word => request.includes(word))) {
        const referenced = await replyApproval(message, { ...options, botId });
        if (referenced) ({ url: authorizedUrl, approvedHead } = referenced);
      }
    }
    if (!authorizedUrl) {
      const lower = text.toLowerCase();
      const trimmed = text.trim();
      const isQuestion = trimmed.endsWith("?");
      const hasMergeIntent = [
        "merge",
        "megamerge",
        "approve",
        "promote",
        "release",
        "ship it",
        "ship #",
        "ship pr",
        "ship all",
        "ship remaining",
        "ship release",
        "ship the release",
        "ship prod",
        "ship production",
        "ship staging",
        "land #",
        "land pr",
        "land it",
        "land all",
        "land remaining",
        "continue",
        "keep going",
        "go ahead",
        "do it"
      ].some(verb => lower.includes(verb));
      const hasNegation = [
        "don't merge",
        "dont merge",
        "do not merge",
        "never merge",
        "hold merge",
        "not ready to merge",
        "don't approve",
        "dont approve",
        "do not approve",
        "never approve",
        "don't promote",
        "dont promote",
        "do not promote",
        "never promote",
        "don't release",
        "dont release",
        "do not release",
        "never release",
        "hold release",
        "not ready to release"
      ].some(phrase => lower.includes(phrase));
      const quoted = [">", "“", '"', "`"].some(prefix => lower.startsWith(prefix));
      const descriptive = ["review this text:", "example:", "he said", "she said"].some(prefix => lower.startsWith(prefix));
      if (!isQuestion && !hasNegation && !quoted && !descriptive) {
        if (isReleaseApprovalRequest(text)) {
          authorizedUrl = url;
          releaseApprovalOnly = true;
        } else if (hasMergeIntent) {
          const targetInfo = identify(url);
          const numStr = String(targetInfo.number);
          const mentionsTarget = lower.includes(url.toLowerCase()) ||
            lower.includes(`#${numStr}`) ||
            lower.includes(`pull/${numStr}`) ||
            lower.split(" ").some(tok => tok.replaceAll(",", "").replaceAll(".", "").replaceAll("!", "").replaceAll("?", "") === numStr);
          if (mentionsTarget) {
            authorizedUrl = url;
          } else if (isBulkMergeRequest(text)) {
            authorizedUrl = url;
            bulkAuthorized = true;
          } else if (origin.thread && options.discord) {
            try {
              const starter = await options.discord(`/channels/${origin.channel || options.channelId}/messages/${origin.thread}`);
              const starterText = String(starter?.content || "");
              const starterLower = starterText.toLowerCase();
              if (starterLower.includes(url.toLowerCase()) ||
                  starterLower.includes(`#${numStr}`) ||
                  starterLower.includes(`pull/${numStr}`)) {
                authorizedUrl = url;
              } else if (isBulkMergeRequest(starterText)) {
                authorizedUrl = url;
                bulkAuthorized = true;
              }
            } catch {
              // Starter lookup failed; fall through to standard rejection.
            }
          }
        }
      }
    }
    if (!authorizedUrl || !samePull(authorizedUrl, url) ||
        (approvedHead && !head.startsWith(approvedHead.toLowerCase()))) {
      throw new Error("The verified Developer message does not authorize merging this PR revision");
    }
    const approvalKey = `${message_id}:${url.toLowerCase()}`;
    const pinHead = !reviewRequired && !approvedHead ? () => {
      const previous = approvals.get(approvalKey);
      if (previous && previous !== head) throw new Error("The authorized PR head changed");
      if (approvals.size >= 256 && !previous) approvals.delete(approvals.keys().next().value);
      approvals.set(approvalKey, head);
    } : undefined;
    return {
      receipt: `Discord Developer request ${origin.channel}/${origin.message}`,
      reviewRequired,
      pinHead,
      explicitProposal,
      bulkAuthorized,
      releaseApprovalOnly,
      requireExplicitProposal() {
        if (!explicitProposal) {
          throw new Error("Promotion merges and workflow changes require a Developer reply to Andy's merge proposal");
        }
      },
    };
  };
}

function createGitHubMerge({ organization, repositories = [], token, authorize, fetchImpl = fetch }) {
  if (!token || (organization ? !OWNER.test(organization) : !repositories.length) ||
      repositories.some(repo => !isAllowedRepo(repo, undefined, repositories))) {
    throw new Error("Configure GitHub merge credentials and allowed repositories");
  }

  async function request(route, method = "GET", body) {
    const response = await fetchImpl("https://api.github.com" + route, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${typeof token === "function" ? await token() : token}`,
        "Content-Type": "application/json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "Lakeside Staff GitHub MCP"
      },
      ...(body && { body: JSON.stringify(body) }),
      redirect: "error", signal: AbortSignal.timeout(12000)
    });
    const data = await response.json();
    if (!response.ok) {
      if (response.status === 403 && route.includes("/rules/branches/") &&
          data.message === "Upgrade to GitHub Pro or make this repository public to enable this feature.") {
        return [];
      }
      const detail = typeof data.message === "string" ? `: ${data.message.slice(0, 400)}` : "";
      throw new Error(`GitHub returned HTTP ${response.status}${detail}`);
    }
    return data;
  }

  return async (input, { inspect = false, releaseCard = false, productionCard = false } = {}) => {
    const { repo, number } = identify(input.url);
    if ((!inspect && !SHA.test(input.head)) || !isAllowedRepo(repo, organization, repositories)) {
      throw new Error("Use an allowed PR and its exact 40-character head");
    }
    const authorization = inspect ? undefined : await authorize({ ...input, head: input.head.toLowerCase() });
    const authority = authorization?.receipt ?? authorization;
    const api = `/repos/${repo}`;
    const pull = `${api}/pulls/${number}`;
    const pr = await request(pull);
    const head = inspect ? pr.head?.sha : input.head.toLowerCase();
    if (pr.head?.sha !== head) throw new Error("The PR head changed. Read the updated PR before merging");
    authorization?.pinHead?.();
    if (pr.merged) {
      return { status: "already_merged", url: pr.html_url, head, merge_commit: pr.merge_commit_sha };
    }
    const release = isAhdRelease(repo, pr);
    if (releaseCard || productionCard) {
      const state = { url: pr.html_url, head, title: pr.title };
      if (pr.state === "closed") return { ...state, status: "closed" };
      const eligible = productionCard
        ? release && pr.base?.ref === "main"
        : repo === AHD && pr.base?.ref === "development" && pr.head?.ref?.startsWith("andy/") &&
          pr.head?.repo?.full_name?.toLowerCase() === AHD;
      if (!eligible || !SHA.test(head)) {
        return { ...state, status: "outside_release_card_scope" };
      }
      if (pr.draft || pr.labels?.some(label => label.name === "hold") || pr.mergeable !== true) {
        return { ...state, status: "waiting_for_mergeable_pr" };
      }
    }
    if (pr.state !== "open" || pr.draft) throw new Error("The PR must be open and ready for review");
    if (pr.mergeable === false) throw new Error("GitHub reports this PR has merge conflicts");
    if (release && authorization?.bulkAuthorized) {
      throw new Error("Release promotes (development -> staging -> main) must be authorized individually, not via a bulk merge");
    }
    if (authorization?.releaseApprovalOnly && !release) {
      throw new Error("A general release approval only authorizes an AHDGame release promote (development -> staging -> main)");
    }
    if (repo === AHD && !release &&
        (pr.base.ref !== "development" || pr.head.ref === "staging" || pr.head.ref === "main")) {
      throw new Error("Andy merges AHDGame feature PRs into development, and release promotes development -> staging -> main");
    }
    const [rules, checks, repository, files] = await Promise.all([
      request(`${api}/rules/branches/${encodeURIComponent(pr.base.ref)}`),
      request(`${api}/commits/${head}/check-runs?per_page=100`),
      organization ? request(api) : null,
      request(`${pull}/files?per_page=100`)
    ]);
    const fileList = Array.isArray(files) ? files : [];
    let filesComplete = Array.isArray(files) && fileList.length < 100;
    if ((release || releaseCard) && fileList.length === 100) {
      for (let page = 2; page <= MAX_FILE_PAGES; page += 1) {
        const more = await request(`${pull}/files?per_page=100&page=${page}`);
        if (!Array.isArray(more)) break;
        fileList.push(...more);
        if (more.length < 100) {
          filesComplete = true;
          break;
        }
      }
    }
    const touchesRegistry = fileList.some(file => file?.filename === MIGRATION_REGISTRY);
    const touchesStartup = fileList.some(file => file?.filename === STARTUP_MIGRATIONS);
    const hasMigrations = touchesRegistry && !touchesStartup;
    if (releaseCard && (!filesComplete || isPromotionMerge(repo, pr.base.ref, fileList))) {
      return { status: "outside_release_card_scope", url: pr.html_url, head, title: pr.title };
    }
    if (!release && isPromotionMerge(repo, pr.base.ref, fileList)) {
      authorization?.requireExplicitProposal?.();
    }
    if (repository?.permissions?.push === false) throw new Error("The staff GitHub credential lacks write access to this repository");
    if (release && repository && repository.allow_merge_commit === false) {
      throw new Error("Release promotes need merge commits; enable allow_merge_commit on the repository first");
    }
    const mergeMethod = release ? "merge"
      : !repository || repository.allow_squash_merge ? "squash"
        : repository.allow_merge_commit ? "merge"
          : repository.allow_rebase_merge ? "rebase" : "squash";
    const required = new Set(repo === AHD ? AHD_CHECKS : []);
    for (const rule of rules) {
      if (rule.type === "required_status_checks") {
        for (const check of rule.parameters.required_status_checks) required.add(check.context);
      }
    }
    const blocked = [];
    for (const name of required) {
      const runs = checks.check_runs.filter(run => run.name === name).sort((a, b) => b.id - a.id);
      const latest = runs.find(run => run.conclusion !== "cancelled") || runs[0];
      if (latest?.status !== "completed" || latest.conclusion !== "success") {
        blocked.push({ name, state: latest?.conclusion || latest?.status || "missing" });
      }
    }
    if (blocked.length) return { status: "waiting_for_required_checks", url: pr.html_url, head, blocked };
    if (repo === AHD && !release) {
      const promotes = await request(`${api}/pulls?state=open&base=staging&head=lakesidegamedev%3Adevelopment&per_page=1`);
      if (promotes.length) {
        const promotion = promotes[0].html_url;
        if (inspect && releaseCard) return { status: "ready", url: pr.html_url, head, title: pr.title, promotion };
        return { status: "waiting_for_promotion", url: pr.html_url, head, promotion };
      }
    }
    if (inspect) {
      const ready = { status: "ready", url: pr.html_url, head, title: pr.title };
      if (productionCard) {
        if (hasMigrations) ready.migrationsPending = true;
        if (!filesComplete) ready.filesIncomplete = true;
      }
      return ready;
    }
    let mergeError;
    try {
      const merged = await request(`${pull}/merge`, "PUT", { sha: head, merge_method: mergeMethod });
      if (!merged.merged) mergeError = new Error("GitHub did not accept the merge");
    } catch (error) {
      mergeError = error;
    }
    const verified = await request(pull);
    if (!verified.merged || verified.head?.sha !== head || !SHA.test(verified.merge_commit_sha || "")) {
      throw mergeError ?? new Error("GitHub did not verify a merge of the requested head");
    }
    const result = {
      status: "merged", url: verified.html_url, head, base: verified.base.ref,
      merge_commit: verified.merge_commit_sha, merged_by: verified.merged_by?.login, authority
    };
    if (release) {
      result.release = `${pr.head.ref} -> ${pr.base.ref}`;
      if (pr.base.ref === "main" && hasMigrations) {
        result.migrations_pending =
          "This release adds migration registry entries. Nothing runs them on deploy: tell #dev-bot a Developer must run them between turns after the prod deploy (promote runbook step 7).";
      } else if (pr.base.ref === "main" && !filesComplete) {
        result.migrations_pending =
          "This release touched more files than GitHub returned; verify whether any migration registry entries need to run between turns after the prod deploy.";
      }
    }
    return result;
  };
}

function registerGitHubMerge(server, merge) {
  server.tool("merge_pull_request",
    "Execute an explicitly authorized staff PR merge. Call for a direct merge instruction, a multi-PR or bulk/mega-merge Developer message (for feature PRs into development), a Developer approval of your exact PR and head, or a #dev-bot button grant. Handles AHDGame feature PRs into development and release promotes (development -> staging, staging -> main, merged as merge commits). Checks GitHub's required checks and verifies the resulting merge commit. Waiting states are not merges; report any migrations_pending note to #dev-bot.",
    {
      url: z.string().max(250).describe("GitHub PR URL"),
      head: z.string().regex(SHA).describe("Full GitHub PR head SHA"),
      message_id: z.string().regex(SNOWFLAKE).optional().describe("Original triggering Discord Developer message ID"),
      channel_id: z.string().regex(SNOWFLAKE).optional().describe("Optional Discord channel or DM ID if the Developer message was sent outside #dev-bot / #dev-chat-4"),
      grant_id: z.string().min(16).max(64).optional().describe("Optional button grant ID from a #dev-bot button")
    }, async args => {
      try {
        return { content: [{ type: "text", text: JSON.stringify(await merge(args)) }] };
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: error.message }] };
      }
    });
}

module.exports = { createDiscordMergeAuthorization, createGitHubMerge, registerGitHubMerge, samePull };
