"use strict";
const { SKIP_CATEGORIES } = require("./intake");
// Outside effects for the slim Keir tools. Live adapters reach the support
// service, GitHub and the owner. Replay adapters read real data but capture
// every write, and hide anything that happened after the replay point.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { execFile } = require("node:child_process");

function run(cmd, args, { cwd, timeoutMs = 60000, input, env } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, { cwd, timeout: timeoutMs, maxBuffer: 8e6, env: { ...process.env, GH_PROMPT_DISABLED: "1", ...env } }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`${cmd} ${args[0]} failed: ${String(stderr || err.message).slice(-600)}`));
      resolve(stdout);
    });
    if (input !== undefined) child.stdin.end(input);
  });
}

const REQUIRED_CHECKS = ["verify", "dependency-review", "custom-rules"];

function shared({ mcp }) {
  return {
    mcpList: (server) => mcp.list(server),
    mcpCall: (server, tool, args) => mcp.call(server, tool, args, false),
    historySearch: (args) => mcp.call("support", "support_history_search", args, false),
    historyRead: (args) => mcp.call("support", "support_history_get", args, false),
    // The game database, read-only, through the same query tool operations uses.
    // heal_query cannot write, has no aggregation and rejects $where/$function.
    dbQuery: (args) => mcp.call("heal-ops", "heal_query", { env: "prod", ...args }, false),
    dbCount: (args) => mcp.call("heal-ops", "heal_count", { env: "prod", ...args }, false),
    dbCollections: () => mcp.call("heal-ops", "heal_collections", { env: "prod" }, false),
  };
}

/** Live: real posts, real PRs, real approval requests. Used only in live mode. */
async function discordApi(method, route, body) {
  const r = await fetch(`https://discord.com/api/v10${route}`, { method, headers: { Authorization: `Bot ${process.env.DISCORD_BOT_TOKEN}`, ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`discord ${method} ${r.status}`);
  return r.status === 204 ? null : r.json();
}

function createLiveAdapters({
  mcp, cfg = {}, ticketCheckout, notifyOwner, notifyEvidence,
  gh = (args, o) => run("gh", args, o),
  git = (args, o) => run("git", args, o),
  ssh = (args, o) => run("ssh", args, o),
  sqlite = (args, o) => run("sqlite3", args, o),
}) {
  async function writableTicket(ticket) {
    const record = await mcp.call("support", "support_get", { kind: "ticket", number: Number(ticket) }, false);
    if (Number(record?.number) !== Number(ticket) || !record.category) throw new Error("Could not verify ticket category before delivery.");
    if (SKIP_CATEGORIES.has(String(record.category).toLowerCase())) throw new Error("This ticket is handled by staff.");
    return record;
  }
  async function keirGitHubOptions() {
    const token = fs.readFileSync(cfg.githubReviewerEnvFile, "utf8").match(/^KEIR_GITHUB_TOKEN=(.+)$/m)?.[1]?.trim();
    if (!token) throw new Error("Keir's GitHub reviewer credential is unavailable.");
    const options = { timeoutMs: 30000, env: { GH_TOKEN: token } };
    const login = JSON.parse(await gh(["api", "user"], options)).login;
    if (login !== "keir-bot") throw new Error("GitHub reviewer identity is not Keir.");
    return options;
  }
  return {
    ...shared({ mcp }),
    async requestEvidence(input) {
      const ticket = await writableTicket(input.ticket);
      if (["closed", "resolved", "merged"].includes(String(ticket.status).toLowerCase())) {
        return { sent: false, reason: "The support ticket is closed." };
      }
      let { cardId, messageId } = input;
      let trackingError;
      if (!cardId) {
        const key = createHash("sha256").update(input.key).digest("hex").slice(0, 20);
        const alertKey = `keir-evidence:${input.ticket}:${key}`;
        const card = await mcp.call("ops-knowledge", "kanban_add", {
          product: "a-house-divided", area: "support", kind: "support", lane: "blocked",
          ticket: Number(input.ticket), ticket_role: "own", actor: "keir", assigned_to: "keir",
          alert_key: alertKey, force: true,
          title: `Ticket #${input.ticket} evidence: ${input.record.slice(0, 260)}`,
          detail: `${input.record}\n\nAlready checked: ${input.tried}\n\nPlease reply in the support ticket so Keir can continue as soon as the evidence arrives.`,
        }, true).catch(() => null);
        if (card?.alert?.key === alertKey && Number.isSafeInteger(card.id) && card.id > 0) cardId = card.id;
        if (!cardId) trackingError = "The work board did not confirm the evidence item.";
      }
      if (messageId) return { sent: true, messageId, cardId, trackingError };
      const delivery = await notifyEvidence?.({ ...input, cardId }).catch(() => null);
      return delivery?.sent
        ? { ...delivery, cardId, trackingError }
        : { sent: false, cardId, trackingError, reason: delivery?.reason || "Staff delivery was not confirmed." };
    },
    async parliamentaryMotions(country) {
      const countryId = country.trim().toUpperCase();
      if (countryId.length < 2 || countryId.length > 3 || [...countryId].some((letter) => letter < "A" || letter > "Z")) throw new Error("Use a two or three letter country code.");
      const query = (collection, filter, fields, limit, sort) => mcp.call("heal-ops", "heal_query", {
        env: "prod", collection, filter, projection: Object.fromEntries(fields.map((field) => [field, 1])), limit, ...(sort ? { sort } : {}),
      }, false).then((result) => {
        if (result?.ok !== true || !Array.isArray(result.docs)) throw new Error("The parliamentary record could not be read.");
        return result.docs.map((row) => Object.fromEntries(fields.map((field) => [field, row[field]])));
      });
      const [motions, government] = await Promise.all([
        query("noConfidenceVotes", { countryId, status: { $in: ["passed", "failed", "cancelled"] } },
          ["_id", "status", "targetPmName", "votesFor", "votesAgainst", "closesOnTurn", "closedAt"], 5, { closedAt: -1 }),
        query("governmentFormations", { _id: countryId },
          ["status", "pmName", "formedTurn", "totalSeats", "majorityThreshold"], 1),
      ]);
      return { countryId, motions, currentGovernment: government[0] || null };
    },
    async readTicket(n) {
      const t = await mcp.call("support", "support_get", { kind: "ticket", number: Number(n) }, false);
      const channelId = t.conversation?.channelId;
      let recentChannelMessages, channelReadError;
      if (channelId) {
        try {
          if (!/^\d+$/.test(channelId)) throw new Error("Invalid ticket channel");
          const rows = await discordApi("GET", `/channels/${channelId}/messages?limit=50`);
          recentChannelMessages = rows.reverse().map(m => ({
            at: m.timestamp, editedAt: m.edited_timestamp, authorId: m.author.id,
            author: m.author.global_name || m.author.username, bot: Boolean(m.author.bot || m.webhook_id),
            text: m.content, attachments: (m.attachments || []).map(a => a.filename),
          }));
        } catch { channelReadError = "Could not read the current ticket channel."; }
      }
      const count = (t._images || []).length;
      return { ...t, recentChannelMessages, channelReadError, ...(count ? { screenshots: `${count} screenshot(s) on this ticket; they are attached to your conversation as images` } : {}) };
    },
    /** The ticket's screenshots, as support_get returns them: [{ data (base64), mimeType }]. */
    async ticketImages(n) {
      const t = await mcp.call("support", "support_get", { kind: "ticket", number: Number(n) }, false);
      return t._images || [];
    },
    /** Read the Ask turns that preceded the draft for this exact ticket. */
    async askTicketTrace(ticket) {
      if (!cfg.askDbHost || !cfg.askDbPath) return { status: "unavailable" };
      const number = Number(ticket);
      if (!Number.isSafeInteger(number) || number <= 0) throw new Error("Invalid ticket number");
      if (!/^[a-z0-9][a-z0-9.-]*$/i.test(cfg.askDbHost) || !/^\/[a-z0-9_./-]+$/i.test(cfg.askDbPath))
        throw new Error("Invalid Ask trace configuration");
      const input = `
        WITH linked AS (
          SELECT p.user_key, p.created, json_extract(p.payload,'$.convId') AS conversation,
                 json_extract(p.payload,'$.surface') AS surface
          FROM pending_actions p
          WHERE p.state = 'done' AND json_extract(p.receipt,'$.kind') = 'ticket'
            AND json_extract(p.receipt,'$.number') = ${number}
          ORDER BY p.created DESC LIMIT 1
        )
        SELECT l.surface, substr(a.question,1,1500) AS question, substr(a.answer,1,3000) AS answer,
               a.ts AS at, a.used_mcp AS usedLiveData, a.cached,
               json_extract(a.validation,'$.issues') AS issues,
               json_extract(a.evidence,'$.tools') AS reads
        FROM linked l
        JOIN asks a ON a.user_key = l.user_key AND a.conv_id = l.conversation AND a.ts < l.created
        WHERE coalesce(a.model,'') != 'ask-action'
        ORDER BY a.ts DESC LIMIT 4;`;
      const options = { input, timeoutMs: 12000 };
      const sqliteArgs = ["-readonly", "-json", cfg.askDbPath];
      const raw = cfg.askDbHost === "local"
        ? await sqlite(sqliteArgs, options)
        : await ssh(["-o", "BatchMode=yes", "-o", "ConnectTimeout=5", "--", cfg.askDbHost,
          `sudo -n sqlite3 ${sqliteArgs.join(" ")}`], options);
      const turns = raw.trim() ? JSON.parse(raw) : [];
      return { status: turns.length ? "found" : "no_linked_turns", turns };
    },
    async githubUser(id) {
      if (!/^\d+$/.test(id)) throw Error("Invalid GitHub user ID.");
      return JSON.parse(await gh(["api","user/"+id]));
    },
    async githubGet(apiPath) {
      if (!/^repos\/[A-Za-z0-9._/?=&,-]+$/.test(apiPath)) throw new Error("GET paths under repos/ only");
      return JSON.parse(await gh(["api", "-X", "GET", apiPath], { timeoutMs: 30000 }));
    },
    async githubPages(apiPath) {
      if (!/^repos\/[A-Za-z0-9._/?=&,-]+$/.test(apiPath)) throw new Error("GET paths under repos/ only");
      const rows = await gh(["api", "--paginate", "--jq", ".[]", "-X", "GET", apiPath], { timeoutMs: 30000 });
      return rows.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
    },
    async rerunCheck(repository, job) {
      if (repository !== cfg.gameRepoSlug || !/^\d+$/.test(String(job))) throw new Error("Unknown check");
      await gh(["api", "-X", "POST", `repos/${repository}/actions/jobs/${job}/rerun`], { timeoutMs: 30000 });
    },
    async githubJobSteps(repository, job) {
      if (repository !== cfg.gameRepoSlug || !/^\d+$/.test(String(job))) throw new Error("Unknown check");
      return JSON.parse(await gh(["api", `repos/${repository}/actions/jobs/${job}`], { timeoutMs: 30000 })).steps || [];
    },
    projectBranch: require("./project-github").projectBranch({ cfg, gh, git, credentials: keirGitHubOptions }),
    async projectAccessReady(need) {
      const options = await keirGitHubOptions();
      const raw = await gh(["api","--include","repos/"+cfg.gameRepoSlug],options);
      const split = /\r?\n\r?\n/.exec(raw);
      if (!split) return false;
      const headers = raw.slice(0,split.index);
      const scopes = new Set((/^x-oauth-scopes:\s*([^\r\n]*)/im.exec(headers)?.[1] || "").split(",").map(s=>s.trim()));
      const repo = JSON.parse(raw.slice(split.index+split[0].length));
      return repo.full_name?.toLowerCase() === cfg.gameRepoSlug.toLowerCase() && repo.permissions?.push === true &&
        (scopes.has("repo") || (!repo.private && scopes.has("public_repo"))) && (need !== "workflow" || scopes.has("workflow"));
    },
    async searchProjectPrs(terms) {
      const words = String(terms || "").match(/[a-z0-9][a-z0-9_.-]*/gi) || [];
      if (!words.length || words.length > 10) throw Error("Supply up to ten distinctive title words.");
      const options = await keirGitHubOptions();
      const query = "repo:"+cfg.gameRepoSlug+" is:pr in:title "+words.join(" ");
      const result = JSON.parse(await gh(["api","-X","GET","search/issues","-f","q="+query,"-f","per_page=10","-f","sort=updated"],options));
      return result.items.map(pr=>({number:pr.number,title:pr.title,state:pr.state,merged:!!pr.pull_request?.merged_at,url:pr.html_url}));
    },
    async readRepositoryRecords(repository, resource, filters) {
      if (repository !== cfg.gameRepoSlug) throw Error("Unexpected repository.");
      const options = await keirGitHubOptions();
      const fields = Object.entries(filters).flatMap(([key,value]) => ["-f", key+"="+value]);
      return JSON.parse(await gh(["api","-X","GET","repos/"+repository+"/"+resource,...fields],options));
    },
    async organizationRepositories() {
      const org = cfg.gameRepoSlug.split("/")[0];
      const options = await keirGitHubOptions();
      const names = await gh(["api","--paginate","orgs/"+org+"/repos?per_page=100","--jq",".[] | select(.archived == false and .disabled == false) | .full_name"],options);
      return names.split(/\r?\n/).filter(Boolean);
    },
    forProjectRepository(repository,ticket) {
      return require("./project-repository").scopedProject({repository,ticket,cfg,gh,git,credentials:keirGitHubOptions,
        makeAdapters:options=>createLiveAdapters({mcp,notifyOwner,ssh,...options})});
    },
    async mergeProjectPr(number, head, verify, ticket) {
      const repository = await this.forProjectRepository(cfg.gameRepoSlug, ticket);
      return repository.adapters.mergeProjectPr(number, head, verify);
    },
    async projectPullRequest(ticket) {
      if (!Number.isSafeInteger(ticket) || ticket < 2 ** 52) throw new Error("Invalid project checkout");
      const [pr] = JSON.parse(await gh(["pr", "list", "-R", cfg.gameRepoSlug, "--head",
        `keir/ticket-${ticket}`, "--state", "all", "--limit", "1", "--json", "url"]));
      return pr?.url;
    },
    async githubJobFailure(repository, job) {
      if (repository !== cfg.gameRepoSlug || !/^\d+$/.test(String(job))) throw new Error("Unknown check");
      const log = await gh(["api", `repos/${repository}/actions/jobs/${job}/logs`], { timeoutMs: 30000 });
      return log.replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/)
        .filter((line) => /\bFAIL\s|##\[error\]|AssertionError|Error:|^[-+]\s+["']?producer/i.test(line))
        .slice(-55).join("\n").slice(0, 10000);
    },
    async githubReview({ repository, number, head, body, approve = false }) {
      if (repository !== cfg.gameRepoSlug || !Number.isSafeInteger(number) || number <= 0 ||
          !/^[a-f0-9]{40}$/.test(head)) throw new Error("Invalid GitHub review target.");
      const options = await keirGitHubOptions();
      return JSON.parse(await gh(["api", "-X", "POST", `repos/${repository}/pulls/${number}/reviews`,
        "-f", `commit_id=${head}`, "-f", `event=${approve ? "APPROVE" : "COMMENT"}`, "-f", `body=${body}`], options));
    },
    async repairOwnDisclosure({ repository, number, head, job }) {
      if (repository !== cfg.gameRepoSlug || !Number.isSafeInteger(number) || number <= 0 ||
          !/^[a-f0-9]{40}$/.test(head) || !/^\d+$/.test(String(job))) throw new Error("Invalid disclosure repair target.");
      const options = await keirGitHubOptions();
      const route = `repos/${repository}/pulls/${number}`;
      const pr = JSON.parse(await gh(["api", "-X", "GET", route], options));
      const { hasDisclosure, withDisclosure } = require("../operator/prdisclosure");
      if (pr.user?.login !== "keir-bot" || pr.state !== "open" || pr.head?.sha !== head || hasDisclosure(pr.body)) return false;
      const body = withDisclosure(pr.body);
      const updated = JSON.parse(await gh(["api", "-X", "PATCH", route, "-f", `body=${body}`], options));
      if (updated.body !== body) throw new Error("GitHub did not confirm the disclosure repair.");
      await gh(["api", "-X", "POST", `repos/${repository}/actions/jobs/${job}/rerun`], { timeoutMs: 30000 });
      return true;
    },
    async post({ ticket, text, visual }) {
      const record = await writableTicket(ticket);
      const args = { kind: "ticket", number: Number(ticket), message: text, deliver: true, update_kind: "progress", delivery_mode: "reply" };
      if (visual) {
        const channel = record?.conversation?.channelId;
        if (Number(record?.number) !== Number(ticket) || !/^\d{16,20}$/.test(channel || "")) {
          throw new Error("Cannot verify the ticket channel for this screenshot.");
        }
        if (visual.privateTicket !== undefined) {
          if (visual.privateTicket !== Number(ticket) || record.category !== "bug" ||
              !["open", "triaging", "assessed", "in_progress"].includes(record.status)) {
            throw new Error("Reporter screenshots belong in their original open bug ticket.");
          }
          const target = await discordApi("GET", `/channels/${channel}`);
          const hiddenFromEveryone = target.permission_overwrites?.some((entry) =>
            entry.type === 0 && entry.id === target.guild_id && (BigInt(entry.deny) & 1024n) !== 0n);
          if (target.id !== channel || !target.guild_id || !(target.type === 12 || (target.type === 0 && hiddenFromEveryone))) {
            throw new Error("Could not verify a private ticket channel for this reporter screenshot.");
          }
        }
        const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "keir-page-"));
        const file = path.join(workdir, visual.preview ? "design-preview.png" : "page.png");
        const key = `keir-${visual.id.slice(0, 24)}`;
        try {
          fs.writeFileSync(file, Buffer.from(visual.image.data, "base64"), { mode: 0o600 });
          require("../operator/evidencedelivery").writeManifest(cfg, { id: `slim-ui-${ticket}` }, {
            presentation: visual.id, ticket, channel, visibility: "ticket", files: [{ path: file }],
          }, key, Date.now());
        } finally { fs.rmSync(workdir, { recursive: true, force: true }); }
        args.evidence = visual.id;
        args.update_key = key;
      }
      const r = await mcp.call("support", "support_public_update", args, true);
      const d = r?.delivery?.delivery || r?.delivery || {};
      const parts = Array.isArray(d.parts) ? d.parts.map((p) => p.id).filter(Boolean) : [];
      return { delivered: r?.delivery?.status !== "failed", status: r?.delivery?.status || null, channelId: d.channelId || d.channel || null, messageIds: parts.length ? parts : (d.messageId ? [d.messageId] : []),
        ...(visual ? { visualAttached: r?.delivery?.evidence?.status === "attached" } : {}) };
    },
    /** Rewrite one of Keir's own posted messages in place. Extra parts of a split post are removed. */
    async editPost({ channelId, messageIds, text }) {
      if (!channelId || !messageIds?.length) throw new Error("That post has no message on record to edit.");
      await discordApi("PATCH", `/channels/${channelId}/messages/${messageIds[0]}`, { content: String(text).slice(0, 1990) });
      for (const id of messageIds.slice(1)) await discordApi("DELETE", `/channels/${channelId}/messages/${id}`).catch(() => {});
      return { edited: true };
    },
    /** Delete one of Keir's own posted messages (every part). */
    async deletePost({ channelId, messageIds }) {
      if (!channelId || !messageIds?.length) throw new Error("That post has no message on record to delete.");
      for (const id of messageIds) await discordApi("DELETE", `/channels/${channelId}/messages/${id}`).catch((e) => { if (!/404/.test(e.message)) throw e; });
      return { deleted: true };
    },
    async resolve({ ticket, message, actions, followUp }) {
      await writableTicket(ticket);
      const r = await mcp.call("support", "support_resolve", { number: Number(ticket), message, actions, ...(followUp ? { followUp } : {}), source: "agent", attribution: { agent: "keir", evidence: "slim Keir session" } }, true);
      const status = String(r?.status || r?.ticket_status || "").toLowerCase();
      if (!r?.ok || Number(r.number) !== Number(ticket) || !["resolved", "closed"].includes(status)) throw new Error("Support did not confirm the ticket was closed.");
      return { delivered: r.notification?.status !== "failed", status };
    },
    async approval({ ticket, kind, id, payload }) {
      return notifyOwner
        ? notifyOwner({ ticket, kind, id, payload })
        : { sent: false, reason: "No owner channel configured." };
    },
    async openPr({ ticket, title, body, tests, draft = false }) {
      const cwd = ticketCheckout(ticket);
      const branch = `keir/ticket-${Number(ticket)}`;
      // Host Git must not execute hooks from a model-writable worktree.
      const checkoutGit = args => git(["-C", cwd, ...(cfg.provider && cfg.provider !== "codex" ? ["-c", "core.hooksPath=/dev/null"] : []), ...args]);
      await checkoutGit(["checkout", "-B", branch]);
      // node_modules is a link to the shared install and gitignored; it is never part of a fix.
      await checkoutGit(["add", "-A"]);
      const staged = (await checkoutGit(["diff", "--cached", "--name-only"])).split("\n").filter(Boolean);
      if (staged.some((f) => f === "node_modules" || f.startsWith("node_modules/"))) throw new Error("node_modules must not be committed.");
      if (staged.length) await checkoutGit(["commit", "-m", `${title}\n\n${body}\n\nTests: ${tests}`]);
      const base = cfg.projectBase || "development";
      const changes = await checkoutGit(["diff", "--name-only", "origin/"+base+"...HEAD"]);
      if (!changes.trim()) throw new Error("Nothing to publish: the branch has no changes against development.");
      // A normal push recreates deleted branches and refuses to overwrite divergent remote work.
      const credentials = draft ? await keirGitHubOptions() : {};
      let head = branch;
      if (draft) {
        let destination = "origin";
        const origin = new URL((await checkoutGit(["remote", "get-url", "origin"])).trim());
        if (origin.protocol !== "https:" || origin.hostname !== "github.com" || origin.pathname.replace(/^\//,"").replace(/\.git$/,"").toLowerCase() !== cfg.gameRepoSlug.toLowerCase()) throw new Error("Keir draft PRs require the HTTPS GitHub origin.");
        if (cfg.publicForkBase) {
          const base = cfg.publicForkBase;
          const forkName = "keir-bot/" + base.name;
          let fork;
          try { fork = JSON.parse(await gh(["api","repos/" + forkName], credentials)); }
          catch (error) {
            if (!/404|Not Found/i.test(error.message)) throw error;
            fork = JSON.parse(await gh(["api","-X","POST","repos/" + cfg.gameRepoSlug + "/forks"], credentials));
          }
          if (fork.full_name?.toLowerCase() !== forkName.toLowerCase() || !fork.fork ||
              (fork.parent?.id !== base.id && fork.source?.id !== base.network))
            throw Error("GitHub did not confirm Keir's fork belongs to this project.");
          destination = "https://github.com/" + fork.full_name + ".git";
          head = "keir-bot:" + branch;
        }
        await git(["-C", cwd, "-c", "core.hooksPath=/dev/null", "-c", "credential.helper=",
          "-c", "credential.helper=!gh auth git-credential", "push", destination, "HEAD:refs/heads/" + branch], credentials);
      } else {
        await checkoutGit(["push", "-u", "origin", branch]);
      }
      const existing = JSON.parse(await gh(["pr", "list", "-R", cfg.gameRepoSlug, "--base", base, "--head", branch, "--state", "open", "--limit", "1", "--json", "url"], { cwd }));
      if (existing.length) return { opened: true, url: existing[0].url };
      const description = draft && cfg.gameRepoSlug?.toLowerCase() === "lakesidegamedev/ahdgame"
        ? require("../operator/prdisclosure").withDisclosure(body) : body;
      const url = (await gh(["pr", "create", "-R", cfg.gameRepoSlug, "--base", base, "--head", head, "--title", title, "--body", `${description}\n\nTests: ${tests}`, ...(draft ? ["--draft"] : [])], { cwd, ...credentials })).trim().split("\n").pop();
      return { opened: true, url };
    },
    /**
     * Where a merged game fix is on its way to players, and whether the
     * auto-promoter (development -> staging -> main on green) is held for it.
     */
    async promotionStatus({ pr }) {
      const R = cfg.gameRepoSlug;
      const n = Number(String(pr).match(/\/pull\/(\d+)/)?.[1] || pr);
      if (!n) throw new Error("Give the fix's pull request url or number");
      const fix = JSON.parse(await gh(["api", `repos/${R}/pulls/${n}`]));
      const out = { pr: n, merged: Boolean(fix.merged), mergeSha: fix.merge_commit_sha || null, base: fix.base?.ref, inDevelopment: false, inStaging: false, inMain: false, autoPromote: { enabled: true, reasons: [] }, promotePrs: [], holds: [] };
      const off = fs.existsSync(cfg.autoPromoteOffFile);
      let timer = "unknown"; try { timer = (await run("systemctl", ["is-active", cfg.autoPromoteTimer])).trim(); } catch (e) { timer = "inactive"; }
      if (off) out.autoPromote.reasons.push("the auto-promote off switch is set");
      if (timer !== "active") out.autoPromote.reasons.push(`the auto-promote timer is ${timer}`);
      out.autoPromote.enabled = out.autoPromote.reasons.length === 0;
      if (!fix.merged) { out.note = "The fix is not merged yet; promotion starts after it merges into development."; return out; }
      const contains = async (branch) => {
        try { const c = JSON.parse(await gh(["api", `repos/${R}/compare/${branch}...${fix.merge_commit_sha}`, "--jq", "{status: .status}"])); return ["behind", "identical"].includes(c.status); } catch { return false; }
      };
      [out.inDevelopment, out.inStaging, out.inMain] = [await contains("development"), await contains("staging"), await contains("main")];
      if (out.inMain) {
        out.deploy = await require("./deploy").liveStatus({ repo: cfg.gameRepo, releasesFile: cfg.deployReleasesFile, mergeSha: fix.merge_commit_sha });
        out.live = out.deploy.live;
        out.note = out.live
          ? "The fix is live on the game (web and worker both contain it). Read the player's own data now, record the receipt, then tell them."
          : "The fix is on main and waits for the next deploy. You will be woken the moment it is live.";
        return out;
      }
      const hop = out.inStaging ? { base: "main", head: "staging" } : { base: "staging", head: "development" };
      const open = JSON.parse(await gh(["api", `repos/${R}/pulls?state=open&base=${hop.base}&head=${R.split("/")[0]}:${hop.head}`]));
      let heldCards = [];
      try { heldCards = ((await mcp.call("ops-knowledge", "kanban_list", { product: "ahd", q: "Auto-promote held", limit: 50 }, false)).items || []).map((c) => String(c.title || "")); } catch { /* board unreadable */ }
      for (const p of open) {
        const full = JSON.parse(await gh(["api", `repos/${R}/pulls/${p.number}`]));
        const runs = JSON.parse(await gh(["api", `repos/${R}/commits/${full.head.sha}/check-runs?per_page=100`])).check_runs || [];
        const failed = REQUIRED_CHECKS.filter((c) => runs.some((r) => r.name === c && r.status === "completed" && !["success", "skipped", "neutral"].includes(r.conclusion)));
        const reasons = [];
        if (full.draft) reasons.push("draft");
        if ((full.labels || []).some((l) => l.name === "hold")) reasons.push("labelled hold");
        if (full.mergeable_state === "dirty") reasons.push("has conflicts");
        if (failed.length) reasons.push(`required checks failed: ${failed.join(", ")}`);
        const card = heldCards.find((t) => t.includes(full.head.sha.slice(0, 12)));
        if (card) reasons.push(`held card: ${card}`);
        out.promotePrs.push({ number: p.number, from: hop.head, to: hop.base, url: full.html_url, reasons });
        out.holds.push(...reasons.map((r) => `${hop.head} to ${hop.base} #${p.number}: ${r}`));
      }
      if (!out.autoPromote.enabled) out.holds.unshift(...out.autoPromote.reasons);
      out.held = out.holds.length > 0;
      out.note = out.held ? "The promotion is held; the owner can release it with request_promote." : "Auto-promote will ship this by itself once the required checks are green. Track it with promotion_status and a reminder; do not ask the owner.";
      return out;
    },
    /** Files the ticket changed and whose contents still differ from development. */
    async changedFiles(ticket) {
      const cwd = ticketCheckout(ticket);
      const base = (await git(["-C", cwd, "merge-base", "HEAD", "origin/development"])).trim();
      const names = (output) => output.split("\0").filter((file) => file && file !== "node_modules");
      const [branchDiff, developmentDiff, untracked] = await Promise.all([
        git(["-C", cwd, "diff", "--name-only", "-z", base]),
        git(["-C", cwd, "diff", "--name-only", "-z", "origin/development"]),
        git(["-C", cwd, "ls-files", "-z", "--others", "--exclude-standard"]),
      ]);
      const pending = new Set(names(developmentDiff));
      return [...new Set([...names(branchDiff).filter((file) => pending.has(file)), ...names(untracked)])];
    },
    /**
     * Open or merged pull requests from the last 48 hours that may already fix this: { strong, related }.
     * strong: mentions the ticket, or shares most of its code files (overlap over the union of both
     * PRs' code files at least 0.4; tests and notes ignored). related: shares any code file.
     * Release promotions (from development or staging) are not fixes and are skipped.
     */
    async duplicatePrs({ ticket, files, now = Date.now() }) {
      const R = cfg.gameRepoSlug;
      const since = now - 48 * 3600000;
      const code = (list) => list.filter((f) => !/(?:\.test\.|\.spec\.|(?:^|\/)__tests__\/|\.md$|^content\/changelog\/)/.test(f));
      const mine = code(files || []);
      const pulls = JSON.parse(await gh(["api", `repos/${R}/pulls?state=all&sort=updated&direction=desc&per_page=60`]));
      const mention = new RegExp(`(?:#|ticket\\s*)${Number(ticket)}\\b`, "i");
      const strong = [], related = [];
      for (const p of pulls) {
        if (Date.parse(p.updated_at) < since) break;
        if (["development", "staging", `keir/ticket-${Number(ticket)}`].includes(p.head?.ref)) continue;
        const merged = Boolean(p.merged_at);
        if (p.state === "closed" && !merged) continue;
        const entry = { number: p.number, url: p.html_url, state: merged ? "merged" : "open", title: p.title, why: [] };
        if (mention.test(`${p.title}\n${p.body || ""}`)) entry.why.push("mentions this ticket");
        let share = 0;
        if (mine.length) {
          const theirs = code(JSON.parse(await gh(["api", `repos/${R}/pulls/${p.number}/files?per_page=100`, "--jq", "[.[].filename]"])));
          const same = theirs.filter((f) => mine.includes(f));
          share = same.length / new Set([...mine, ...theirs]).size;
          if (same.length) entry.why.push(`changes the same code: ${same.slice(0, 5).join(", ")}`);
        }
        if (entry.why.includes("mentions this ticket") || share >= 0.4) strong.push(entry);
        else if (entry.why.length) related.push(entry);
      }
      return { strong, related };
    },
    /** Is a merged game fix live on production (web and worker)? */
    async deployStatus({ pr }) {
      const R = cfg.gameRepoSlug;
      const n = Number(String(pr).match(/\/pull\/(\d+)/)?.[1] || pr);
      const fix = JSON.parse(await gh(["api", `repos/${R}/pulls/${n}`]));
      if (!fix.merged) return { pr: n, merged: false, live: false, note: "Not merged yet." };
      return { pr: n, merged: true, ...(await require("./deploy").liveStatus({ repo: cfg.gameRepo, releasesFile: cfg.deployReleasesFile, mergeSha: fix.merge_commit_sha })) };
    },
    /** A public game page as a logged-out visitor sees it, rendered on the host (old Keir's page viewer). */
    async siteRead(input) {
      const r = await require("../operator/pageview").render(input);
      return { title: r.title, url: r.url, device: r.device, text: r.text, note: r.note };
    },
    async siteView(input) {
      if (input.panel) return require("../operator/ticket-sector-view").inspect(input.ticket, input, { envFile: cfg.ticketViewEnvFile });
      const result = await require("../operator/pageview").render(input);
      const url = new URL(result.url);
      if (url.protocol !== "https:" || !["www.ahousedividedgame.com", "ahousedividedgame.com"].includes(url.hostname)) {
        throw new Error("The page left the public game site.");
      }
      return result;
    },
    /** A summary for the moderators' channel. */
    async modPost({ text }) {
      if (!cfg.modChannel) throw new Error("The moderators' channel is not configured.");
      await mcp.call("discord", "discord_send", { channel: cfg.modChannel, content: text.slice(0, 1900) }, true);
      return { posted: true };
    },
    /**
     * A character's party roles: national party (chair, vice chair, treasurer, committee, campaigner), state party
     * (chair, vice chair, treasurer, campaigner) and caucus (chair, vice chair). Fixed read-only queries through
     * heal_query on Keir's read token; nothing else of the database is reachable from here.
     */
    async partyRoles({ character }) {
      const q = (collection, filter, projection, limit = 50) => mcp.call("heal-ops", "heal_query", { env: "prod", collection, filter, projection, limit }, false);
      return partyRolesFrom(q, character);
    },
    async mergeToDevelopment({ pr, author, head, assertLive }) {
      const n = Number(String(pr).match(/\/pull\/(\d+)/)?.[1]);
      if (!n) throw new Error("Not a pull request url");
      const info = JSON.parse(await gh(["api", `repos/${cfg.gameRepoSlug}/pulls/${n}`]));
      if (info.base?.ref !== "development") throw new Error("Only pull requests into development can be merged here.");
      if (author && (String(info.user?.id) !== author || info.head?.sha !== head || info.state !== "open")) {
        return { merged: false, note: "The PR changed since the request. Confirm its current revision before merging." };
      }
      if (author && info.draft) {
        const options = await keirGitHubOptions();
        assertLive();
        await gh(["pr", "ready", String(n), "-R", cfg.gameRepoSlug], options);
        return { merged: false, retry: true, note: "I marked the pull request ready for review." };
      }
      const runs = JSON.parse(await gh(["api", `repos/${cfg.gameRepoSlug}/commits/${info.head.sha}/check-runs?per_page=100`])).check_runs || [];
      const latest = new Map(runs.slice().sort((a, b) => a.id - b.id).map(run => [run.name, run]));
      const missing = REQUIRED_CHECKS.filter(name => latest.get(name)?.conclusion !== "success" || latest.get(name)?.status !== "completed");
      if (missing.length) {
        const failed = missing.some(name => latest.get(name)?.status === "completed");
        return { merged: false, retry: !failed, waiting: missing, note: `Required checks ${failed ? "need attention" : "are pending"}: ${missing.join(", ")}.` };
      }
      if (author && (info.mergeable !== true || info.mergeable_state !== "clean")) {
        const state = info.mergeable_state || "unknown";
        return { merged: false, retry: state === "unknown", note: `GitHub reports the merge state as ${state}.` };
      }
      const owner = cfg.gameRepoSlug.split("/")[0];
      const promotions = JSON.parse(await gh(["api", `repos/${cfg.gameRepoSlug}/pulls?state=open&base=staging&head=${owner}:development`]));
      if (!Array.isArray(promotions)) throw new Error("Could not verify the development promotion queue.");
      if (promotions.length) return { merged: false, retry: true, waiting: ["development to staging"], promotion: promotions[0].number, note: "The active promotion is holding the merge." };
      const options = author ? await keirGitHubOptions() : undefined;
      if (author) assertLive();
      const raw = await gh(["api", "-X", "PUT", `repos/${cfg.gameRepoSlug}/pulls/${n}/merge`, "-f", "merge_method=squash", "-f", `sha=${info.head.sha}`], options);
      if (!author) return { merged: true };
      const receipt = JSON.parse(raw);
      if (!receipt.merged || !/^[a-f0-9]{40}$/.test(receipt.sha || "")) throw new Error("GitHub did not confirm the requested merge.");
      return { merged: true, sha: receipt.sha };
    },
  };
}

/**
 * Replay: the ticket as it was at `cursor` (an ISO time). Reads of this
 * ticket and of other tickets stop at the cursor; reads that only exist with
 * hindsight (the work board, notes, GitHub, the code index, which follow
 * today's code) are closed. Game data is today's, which the report says.
 * Every write is captured and answered as if it worked.
 */
function createReplayAdapters({ mcp, ticket, getCursor, history }) {
  const before = (at) => Date.parse(at) <= Date.parse(getCursor());
  const closed = (what) => async () => { throw new Error(`${what} is not available right now.`); };
  return {
    ...shared({ mcp }),
    async readTicket(n) {
      if (Number(n) !== Number(ticket)) throw new Error("Only this ticket");
      const events = (history.events || []).filter((e) => before(e.at));
      const talk = events.filter((e) => /_message$/.test(e.kind) && e.kind !== "system_message").map((e) => ({ at: e.at, who: e.who, text: e.text }));
      return { number: ticket, title: history.title, category: history.category, reporter: history.reporter, character: history.character, opened: history.opened, status: "open", conversation: talk };
    },
    async historySearch(args) {
      const cursorDay = String(getCursor()).slice(0, 10);
      const r = await mcp.call("support", "support_history_search", { ...args, until: args.until && args.until < cursorDay ? args.until : cursorDay, exclude: ticket }, false);
      // A ticket opened before the cursor may have closed after it: show what was known then.
      if (Array.isArray(r?.results)) for (const x of r.results) if (x.closed && !before(x.closed)) { x.closed = null; x.status = "open"; x.snippet = "(still open at this time)"; }
      return r;
    },
    async historyRead(args) {
      const r = await mcp.call("support", "support_history_get", args, false);
      if (r?.opened && !before(r.opened)) throw new Error(`ticket #${args.number} has no history`);
      if (Array.isArray(r?.events)) r.events = r.events.filter((e) => before(e.at));
      if (r?.closed && !before(r.closed)) { r.closed = null; r.status = "open"; }
      return r;
    },
    githubGet: closed("GitHub"),
    askTicketTrace: closed("Ask answer trace"),
    promotionStatus: closed("Promotion status"),
    ticketImages: async () => [],
    partyRoles: closed("Party roles"),
    parliamentaryMotions: closed("Current parliamentary records"),
    requestEvidence: async () => ({ sent: true, messageId: "replay-evidence", cardId: 1, captured: true }),
    modPost: async () => ({ posted: true, status: "captured" }),
    deployStatus: closed("Deploy status"),
    siteRead: closed("The public site"),
    siteView: closed("A current screenshot cannot be replayed as historical evidence"),
    changedFiles: async () => [],
    duplicatePrs: async () => ({ strong: [], related: [] }),
    mcpCall: async (server, tool, args) => {
      if (server === "ops-knowledge") throw new Error("That index is not available right now; read the code in your checkout with the shell instead.");
      return mcp.call(server, tool, args, false);
    },
    post: async ({ visual } = {}) => ({ delivered: true, status: "captured", channelId: "replay", messageIds: ["replay"], ...(visual ? { visualAttached: false } : {}) }),
    editPost: async () => ({ edited: true, captured: true }),
    deletePost: async () => ({ deleted: true, captured: true }),
    resolve: async () => ({ delivered: true, status: "captured" }),
    approval: async () => ({ recorded: true, sent: false, captured: true }),
    openPr: async ({ ticket: n }) => ({ opened: true, url: `https://example.invalid/replay/ticket-${n}/pull`, captured: true }),
    mergeToDevelopment: async () => ({ merged: false, captured: true, note: "Recorded. The checks run on their own; set a reminder to come back." }),
  };
}

/** party_roles over a query function q(collection, filter, projection, limit) -> { docs }. */
async function partyRolesFrom(q, character) {
  const who = String(character || "").trim();
  if (!who) throw new Error("Give a character name or id.");
  const byId = /^[a-f0-9]{24}$/i.test(who);
  const found = await q("characters", byId ? { $expr: { $eq: [{ $toString: "$_id" }, who.toLowerCase()] } } : { name: who }, { name: 1, party: 1 }, 2);
  const ch = (found.docs || [])[0];
  if (!ch) return { found: false, note: `No character named ${who}.` };
  const id = String(ch._id);
  const is = (field) => ({ $eq: [{ $toString: `$${field}` }, id] });
  const inList = (field) => ({ $in: [id, { $map: { input: { $ifNull: [`$${field}`, []] }, as: "x", in: { $toString: "$$x" } } }] });
  const [national, state, caucus] = await Promise.all([
    q("politicalParties", { $expr: { $or: [is("chairId"), is("viceChairId"), is("treasurerId"), inList("committeeIds"), inList("campaignerIds")] } }, { name: 1, countryId: 1, chairId: 1, viceChairId: 1, treasurerId: 1, committeeIds: 1, campaignerIds: 1 }),
    q("statePartyOrg", { $expr: { $or: [is("chairId"), is("viceChairId"), is("treasurerId"), is("campaignerId")] } }, { stateId: 1, partyId: 1, chairId: 1, viceChairId: 1, treasurerId: 1, campaignerId: 1 }),
    q("caucuses", { $expr: { $or: [is("chairId"), is("viceChairId")] } }, { name: 1, partyId: 1, chairId: 1, viceChairId: 1, disbandedAt: 1 }),
  ]);
  const roleOf = (d, fields) => fields.filter(([f]) => (Array.isArray(d[f]) ? d[f].map(String).includes(id) : String(d[f]) === id)).map(([, label]) => label);
  const roles = [
    ...(national.docs || []).flatMap((d) => roleOf(d, [["chairId", "chair"], ["viceChairId", "vice chair"], ["treasurerId", "treasurer"], ["committeeIds", "committee member"], ["campaignerIds", "campaigner"]]).map((role) => ({ level: "national party", party: d.name, country: d.countryId, role }))),
    ...(state.docs || []).flatMap((d) => roleOf(d, [["chairId", "chair"], ["viceChairId", "vice chair"], ["treasurerId", "treasurer"], ["campaignerId", "campaigner"]]).map((role) => ({ level: "state party", state: d.stateId, party: d.partyId, role }))),
    ...(caucus.docs || []).filter((d) => !d.disbandedAt).flatMap((d) => roleOf(d, [["chairId", "chair"], ["viceChairId", "vice chair"]]).map((role) => ({ level: "caucus", caucus: d.name, party: d.partyId, role }))),
  ];
  return { found: true, character: ch.name, party: ch.party ?? null, roles, note: roles.length ? null : "No party, state party or caucus role." };
}

module.exports = { partyRolesFrom, createLiveAdapters, createReplayAdapters, REQUIRED_CHECKS, run };
