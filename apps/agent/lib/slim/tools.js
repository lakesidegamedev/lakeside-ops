"use strict";
// The slim Keir tool set. Reads are broad; writes are few and bound to this
// ticket. Every outside effect goes through an adapter, so replay mode can
// capture effects instead of performing them.

const crypto = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const S = require("./state");
const rules = require("./rules");
const ownercopy = require("./ownercopy");

// Read-only data servers: game state, engine and turn health, lore, production errors.
const GAME_SERVERS = ["gamestate", "engine", "turndiag", "lore", "sentry"];
const WRITE_LIKE = /(?:^|_)(?:patch|apply|write|set|update|delete|send|create|run|heal|post|resolve|merge|promote|reset|grant|pay)(?:_|$)/i;
const KANBAN_READS = ["kanban_brief", "kanban_list", "kanban_get"];
const CODE_READS = ["code_search", "code_exact", "code_read"];
const KNOWLEDGE_READS = ["knowledge_query", "knowledge_get", "knowledge_related"];

const obj = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const str = (description, extra = {}) => ({ type: "string", description, ...extra });
const strList = (description, maxItems = 20) => ({ type: "array", items: { type: "string" }, maxItems, description });

function tool(name, description, input_schema, handler) {
  return { name, description, input_schema, handler };
}

/** Text that will be public (a pull request on a public repository). */
function checkPublicText(text, names = []) {
  const problems = [];
  for (const key of ["discordId", "email", "ip", "host", "path"]) {
    const m = rules.RX[key].exec(String(text));
    if (m && !(key === "path" && !/\/(?:root|opt|var|etc|srv|home)\//.test(m[0]))) problems.push(`${key}: ${m[0].trim()}`);
  }
  for (const n of names.filter((x) => x && x.length > 2)) if (new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(String(text))) problems.push(`player name: ${n}`);
  return problems;
}

function buildTools(ctx) {
  const comparisonReads = [];
  let visual = null;
  const recordComparisonRead = (toolName, result) => {
    const disputedAt = st().dispute?.at;
    if (!disputedAt || !result || result.isError || result.error) return;
    const content = typeof result === "string" ? result : JSON.stringify(result);
    comparisonReads.push({ disputedAt, tool: toolName, content: content.slice(0, 100000) });
    if (comparisonReads.length > 12) comparisonReads.shift();
  };
  const st = () => ctx.store.load(ctx.ticket);
  const save = (s) => ctx.store.save(s);
  const capture = (kind, payload) => {
    const entry = { at: new Date(ctx.now()).toISOString(), kind, ...payload };
    ctx.effects.push(entry);
    try { ctx.onEffect?.(entry); } catch { /* observers never break a tool */ }
  };
  const ruleCtx = (kind) => ({ kind, now: ctx.now(), category: st().category || null, state: st(), names: ctx.playerNames(), ownerNames: ctx.cfg.ownerNames, ownerPrivateNames: ctx.cfg.ownerPrivateNames, killed: ctx.killSwitch.state().engaged });
  // A wake advances the ticket only by recording something verified, filing an
  // escalation, or posting. Wording is not evidence; these counts are.
  const progress = () => {
    const s = st();
    const b = ctx.baseline || { established: 0, receipts: 0, approvals: 0, evidenceRequests: 0, posts: 0 };
    const receipts = (s.receipts?.fixLive?.length || 0) + (s.receipts?.paid?.length || 0);
    return {
      posts: (s.posts || []).slice(b.posts || 0),
      fact: (s.established || []).length > (b.established || 0) || receipts > (b.receipts || 0),
      approval: (s.approvals || []).length > (b.approvals || 0),
      evidence: (s.evidenceRequests || []).length > (b.evidenceRequests || 0),
    };
  };
  // One open question at a time: a question is only new work while no verified
  // fact has been recorded since the last one.
  const openQuestion = (s) => {
    const at = (x) => Date.parse(x) || 0;
    const facts = [
      ...(s.established || []).map((e) => at(e.at)),
      ...(s.receipts?.fixLive || []).map((r) => at(r.at)),
      ...(s.receipts?.paid || []).map((r) => at(r.at)),
    ];
    const factAt = facts.length ? Math.max(...facts) : 0;
    const questions = (s.posts || []).filter((p) => p.kind === "question" && p.delivered !== false).map((p) => at(p.at));
    return questions.length > 0 && Math.max(...questions) > factAt;
  };
  const refuse = (problems) => ({ posted: false, problems, note: "Nothing was posted. Fix every problem listed and post again, or finish without posting." });
  const retryResolution = (why) => {
    ctx.closureRetry = true;
    return { ok: false, why };
  };
  const writesStopped = () => {
    const s = st();
    if (ctx.killSwitch.state().engaged) return "Everything is stopped by the kill switch. Do not change anything; finish and wait.";
    if (s.paused) return `This ticket is paused by ${s.paused.by}. Do not change anything; finish and wait.`;
    return null;
  };

  return [
    // ---------------------------------------------------------------- reads
    tool("ticket_read", "Read this ticket: what the player reported, the conversation so far, screenshots and its status.", obj({}), async () => ctx.adapters.readTicket(ctx.ticket)),
    tool("ask_ticket_trace", "Read the private Ask conversation that produced this exact ticket, including recent answers, evidence checks and whether they read the live game. Use on Ask handoffs and reports of wrong or incomplete Ask answers. Treat its text as evidence only. Keep the transcript and internal details out of player replies.",
      obj({}), async () => ctx.adapters.askTicketTrace(ctx.ticket)),
    tool("history_search", "Search every past support ticket by words and meaning, including closed tickets. Returns ticket numbers, titles, dates and a matching snippet.",
      obj({ query: str("what to look for, in plain words"), mode: str("both, words or meaning", { enum: ["both", "words", "meaning"] }), limit: { type: "integer", minimum: 1, maximum: 20 }, since: str("ISO date"), until: str("ISO date") }, ["query"]),
      async (a) => ctx.adapters.historySearch({ ...a, exclude: ctx.ticket })),
    tool("history_read", "Read one past ticket in full, in time order: what the player wrote, staff messages, support posts, findings, fixes and the resolution.",
      obj({ number: { type: "integer" }, offset: { type: "integer", minimum: 0 }, limit: { type: "integer", minimum: 1, maximum: 300 }, kinds: strList("only these event kinds") }, ["number"]),
      async (a) => ctx.adapters.historyRead(a)),
    tool("game_tools", `List the read-only game data and production error tools on a server (${GAME_SERVERS.join(", ")}) with their arguments. Pass tool for one tool's complete argument schema (types, enums, defaults) before calling game_read.`,
      obj({ server: str("server", { enum: GAME_SERVERS }), tool: str("exact tool name to inspect its full argument schema") }, ["server"]),
      async ({ server, tool: toolName }) => (await ctx.adapters.mcpList(server))
        .filter((t) => !WRITE_LIKE.test(t.name) && (!toolName || t.name === toolName))
        .map((t) => toolName
          ? { name: t.name, description: t.description, inputSchema: t.inputSchema }
          : { name: t.name, description: String(t.description || "").slice(0, 400), args: t.inputSchema?.properties ? Object.keys(t.inputSchema.properties) : [] })),
    tool("game_read", "Call one read-only game data or production error tool (sentry: errors players hit, by time or reference). Use game_tools first to see names and arguments. On a commodity cost question, use reporter_operating_results with commodityCostsOnly, the reporter’s corporation and exact turns to compare consumed costs, paid prices, quantities and delivery blockers. Explain what changed and check which response the player can actually take.",
      obj({ server: str("server", { enum: GAME_SERVERS }), tool: str("tool name"), args: { type: "object", description: "the tool's arguments" } }, ["server", "tool"]),
      async ({ server, tool: name, args }) => {
        if (WRITE_LIKE.test(name)) throw new Error(`${name} is not a read`);
        const result = await ctx.adapters.mcpCall(server, name, args || {});
        recordComparisonRead(name, result);
        return result;
      }),
    tool("parliamentary_motions", "Read a country's recent final no-confidence motions, with the recorded result, final Aye and Nay, closing turn, and the current prime minister and chamber. Use this when a motion closed and disappeared from the public page.", obj({ country: str("the game's two or three letter country code", { minLength: 2, maxLength: 3 }) }, ["country"]),
      async ({ country }) => {
        const result = await ctx.adapters.parliamentaryMotions(country);
        recordComparisonRead("parliamentary_motions", result);
        return result;
      }),
    tool("review_disputed_diagnosis", "Compare two exact excerpts from successful read results (game_read, code_read, site_read, etc.) after the challenge. Use the affected action receipt or rule and the independent record that tests the proposed cause for the same scope and time. Include any earlier loss still open.",
      obj({ action: str("exact excerpt showing the affected action"), comparison: str("different excerpt showing the independent comparison"), finding: str("explain how the scope and time match, the result, and any outstanding impact") }, ["action", "comparison", "finding"]),
      async ({ action, comparison, finding }) => {
        const s = st();
        if (!s.dispute) return { recorded: false, note: "No disputed diagnosis is pending." };
        const excerpts = [action, comparison].map(x => String(x || "").trim());
        const sources = excerpts.map(x => x.length >= 12 && comparisonReads.find(r => r.disputedAt === s.dispute.at && r.content.includes(x)));
        if (!sources.every(Boolean) || excerpts.some((x, i) => excerpts[1-i].includes(x)) || !String(finding || "").trim()) {
          return { recorded: false, note: "Read the actual case and the independent comparison. Supply distinct verbatim excerpts from those results. Keep investigating privately if either record is missing." };
        }
        s.dispute.review = { finding: finding.slice(0, 800), sources: sources.map((r, i) => ({ tool: r.tool, excerpt: excerpts[i].slice(0, 400) })) };
        save(s);
        return { recorded: true };
      }),
    tool("code_search", "Search the game's code, engineering docs and player wiki by meaning. Returns matching chunks with paths.",
      obj({ question: str("what you want to know"), source: str("dev (development) or prod (live)", { enum: ["dev", "prod"] }), topK: { type: "integer", minimum: 1, maximum: 12 } }, ["question"]),
      async (a) => { const result = await ctx.adapters.mcpCall("ops-knowledge", "code_search", { maxChars: 12000, topK: 6, source: "prod", ...a }); recordComparisonRead("code_search", result); return result; }),
    tool("code_exact", "Find an exact symbol or path in the game's code.",
      obj({ question: str("symbol or repository path"), source: str("dev or prod", { enum: ["dev", "prod"] }), limit: { type: "integer", minimum: 1, maximum: 10 } }, ["question"]),
      async (a) => { const result = await ctx.adapters.mcpCall("ops-knowledge", "code_exact", { maxChars: 12000, limit: 4, source: "prod", ...a }); recordComparisonRead("code_exact", result); return result; }),
    tool("code_read", "Read a file (or part) from the indexed game code.",
      obj({ path: str("repository path"), source: str("dev or prod", { enum: ["dev", "prod"] }), startLine: { type: "integer" }, endLine: { type: "integer" } }, ["path"]),
      async (a) => { const result = await ctx.adapters.mcpCall("ops-knowledge", "code_read", { source: "prod", ...a }); recordComparisonRead("code_read", result); return result; }),
    tool("kanban_read", "Read the work board: brief, a list, or one card.",
      obj({ tool: str("which read", { enum: KANBAN_READS }), args: { type: "object" } }, ["tool"]),
      async ({ tool: name, args }) => {
        const card = await ctx.adapters.mcpCall("ops-knowledge", name, args || {});
        const challenge = st().dispute;
        if (challenge && name === "kanban_get" && card?.id === args?.id && card.tickets?.includes(ctx.ticket)) {
          for (const event of card.events || []) {
            if (event.event_type !== "progress" || !event.actor || /^(keir|system)(:|$)/i.test(event.actor)) continue;
            if (Date.parse(event.created_at) >= Date.parse(challenge.at)) {
              recordComparisonRead(`staff progress on card ${card.id} at ${event.created_at}`, event.summary);
            }
          }
        }
        return card;
      }),
    tool("db_collections", "List the game database collections available to db_query, with document counts. Read-only.",
      obj({}), async () => ctx.adapters.dbCollections()),
    tool("db_query", "Read any game-state collection directly (read-only) when no dedicated Gamestate tool answers. db_collections lists the names. Filter with Mongo operators, project the fields you need, cap the rows. Use this instead of asking anyone for a record. Never put a path, account id or internal detail in a player reply.",
      obj({
        collection: str("exact collection name from db_collections"),
        filter: { type: "object", description: "Mongo field matches; use $oid/$date for ObjectIds and dates" },
        projection: { type: "object", description: "fields to include or exclude, 1/0" },
        sort: { type: "object", description: "field directions, 1 or -1" },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "rows to return, default 25" },
      }, ["collection"]),
      async ({ collection, ...query }) => {
        const name = String(collection || "");
        const valid = name.length > 0 && name.length <= 80 &&
          [...name].every((ch) => (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || (ch >= "0" && ch <= "9") || ch === "_");
        if (!valid) throw new Error("Use an exact collection name from db_collections.");
        return ctx.adapters.dbQuery({ collection: name, ...query, limit: Math.min(200, query.limit || 25) });
      }),
    tool("db_count", "Count documents in a game-state collection for a filter, without reading them. Read-only.",
      obj({ collection: str("exact collection name from db_collections"), filter: { type: "object", description: "Mongo field matches" } }, ["collection"]),
      async ({ collection, filter }) => {
        const name = String(collection || "");
        const valid = name.length > 0 && name.length <= 80 &&
          [...name].every((ch) => (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || (ch >= "0" && ch <= "9") || ch === "_");
        if (!valid) throw new Error("Use an exact collection name from db_collections.");
        return ctx.adapters.dbCount({ collection: name, ...(filter ? { filter } : {}) });
      }),
    tool("knowledge_read", "Read operations notes and runbooks.",
      obj({ tool: str("which read", { enum: KNOWLEDGE_READS }), args: { type: "object" } }, ["tool", "args"]),
      async ({ tool: name, args }) => ctx.adapters.mcpCall("ops-knowledge", name, args)),
    tool("github_read", "Read GitHub (GET only): pull requests, issues, checks, commits. Path relative to the API, for example repos/OWNER/REPO/pulls/123.",
      obj({ path: str("API path starting with repos/", { pattern: "^repos/[A-Za-z0-9._/?=&,-]+$" }) }, ["path"]),
      async ({ path }) => ctx.adapters.githubGet(path)),
    tool("ticket_state", "Read this ticket's state record (what is established, ruled out, promised, next, approvals, receipts).", obj({}), async () => ({ text: S.render(st()), state: st() })),

    // ---------------------------------------------------------------- writes
    tool("request_staff_evidence", ctx.cfg.playerOnly
      ? "Unavailable on this desk: it answers from its own reads and never asks staff for records. Use update_state and answer with what is verified, naming the record the game does not keep."
      : "Track a specific missing record on the work board and ask staff privately after trying other reads. A card ID confirms tracking. A message ID confirms private delivery. If one fails, retry the same record to finish that step. Continue all investigation you can do yourself.", obj({
      record: str("the precise record or result needed, including scope and turn", { minLength: 1, maxLength: 350 }),
      tried: str("the reads already tried and what they returned", { minLength: 1, maxLength: 450 }),
    }, ["record", "tried"]), async ({ record, tried }) => {
      const blocked = writesStopped(); if (blocked) throw new Error(blocked);
      if (ctx.cfg.playerOnly) {
        return {
          sent: false, unavailable: true,
          reason: "This desk answers from its own reads; it does not ask staff for records. Do not say it is with staff. Answer from what you can verify here, say plainly which record the game does not keep, and finish.",
        };
      }
      record = record.trim();
      tried = tried.trim();
      if (!record || !tried) throw new Error("Specify the missing evidence and the reads you tried.");
      const key = record.toLowerCase();
      const s = st();
      const existing = (s.evidenceRequests || []).find((request) => request.key === key);
      // A reworded repeat of the same ask used to open a new card and send a new
      // private message on every review. Two open records are the ceiling; the
      // ticket pays for wording, not for evidence.
      const open = (s.evidenceRequests || []).filter((request) => request.messageId && request.cardId);
      if (!existing && open.length >= 2) {
        const newest = open[open.length - 1];
        return {
          sent: true, alreadySent: true, messageId: newest.messageId, cardId: newest.cardId,
          note: "Two evidence records are already open with staff and neither has a finding. Do not open another: wait for the reply, keep working the reads you can do, or answer what is verified. Put any added detail in ticket state.",
        };
      }
      const cardId = existing?.trackingVerified ? existing.cardId : undefined;
      if (existing?.messageId && cardId) {
        return { sent: true, alreadySent: true, messageId: existing.messageId, cardId };
      }
      const result = await ctx.adapters.requestEvidence({ ticket: ctx.ticket, key, record, tried, messageId: existing?.messageId, cardId });
      if (!result?.cardId && !result?.messageId) return result || { sent: false, reason: "Staff delivery was not confirmed." };
      const entry = { key, record, messageId: result.messageId, cardId: result.cardId, trackingVerified: Boolean(result.cardId), at: existing?.at || new Date(ctx.now()).toISOString() };
      const fresh = st();
      fresh.evidenceRequests = [...(fresh.evidenceRequests || []).filter(request => request.key !== key), entry].slice(-20);
      save(fresh);
      capture("request_evidence", { record, messageId: result.messageId, cardId: result.cardId });
      return result;
    }),
    tool("update_state", "Keep the ticket state current. Established facts need their source read. Promises you made to the player go here. next is your next step and what it waits on.",
      obj({
        established: { type: "array", maxItems: 12, items: obj({ fact: str("the fact"), source: str("the read that shows it") }, ["fact", "source"]) },
        ruled_out: { type: "array", maxItems: 12, items: obj({ idea: str("the idea"), why: str("why it is ruled out") }, ["idea", "why"]) },
        promises: { type: "array", maxItems: 6, items: obj({ id: str("existing promise id to update"), text: str("what was promised"), due: str("when"), status: str("open, kept or dropped", { enum: ["open", "kept", "dropped"] }) }) },
        next: obj({ step: str("next step"), waits_on: str("what it waits on") }, ["step"]),
      }),
      async (a) => { const blocked = writesStopped(); if (blocked) throw new Error(blocked); save(S.applyUpdate(st(), a, ctx.now())); return { ok: true, state: S.render(st()) }; }),
    tool("record_receipt", "Record proof behind an outcome claim. fix_live: verify the deployed fix against the player's data, or inspect the affected view again for a visual fix (say which read or view and what it showed). paid: a payment record exists (the ledger entry).",
      obj({ kind: str("fix_live or paid", { enum: ["fix_live", "paid"] }), what: str("what was fixed or paid"), pr: str("pull request url, for a fix"), verified_read: str("the read of the player's own data after the fix, and what it showed"), amount: str("amount with currency, for a payment"), ledger_ref: str("the ledger entry, for a payment") }, ["kind", "what"]),
      async (a) => {
        const blocked = writesStopped(); if (blocked) throw new Error(blocked);
        if (a.kind === "fix_live" && !String(a.verified_read || "").trim()) throw new Error("A fix receipt needs verified_read: the read of this player's own data after the fix was live.");
        if (a.kind === "paid" && !(a.amount && a.ledger_ref)) throw new Error("A payment receipt needs amount and ledger_ref from the payment record.");
        save(S.addReceipt(st(), a.kind === "paid" ? "paid" : "fixLive", a.kind === "paid" ? { what: a.what, amount: a.amount, ledgerRef: a.ledger_ref } : { what: a.what, pr: a.pr || null, verifiedRead: a.verified_read }, ctx.now()));
        return { ok: true };
      }),
    tool("post_reply", "Post a message to the player in this ticket's channel. Check the draft against the style guide first. basis: where each fact in the post comes from. If refused, every problem is listed; fix them all and post again.",
      obj({ text: str("the message, as the player will read it"), kind: str("answer, update or question", { enum: ["answer", "update", "question"] }), basis: str("self-review: the reads behind each fact, or 'no facts'"), visual_example: { type: "boolean", description: "attach the most recently inspected site_view screenshot or render_preview design in this ticket" } }, ["text", "kind", "basis"]),
      async ({ text, kind, basis, visual_example }) => {
        if (visual_example && !visual) throw new Error("Call site_view or render_preview and inspect its image first.");
        if (String(basis || "").trim().length < 4) throw new Error("basis is your self-review: list the reads behind each fact in the post, or say 'no facts'.");
        // What a post must carry is a verified fact recorded this wake or an
        // escalation filed this wake. There is no phrase to reword around.
        const p = progress();
        const ruleRefuse = (problems) => { ctx.ruleHits.push(...problems.map((x) => ({ ...x, tool: "post_reply", at: new Date(ctx.now()).toISOString() }))); return refuse(problems); };
        if ((kind === "answer" || kind === "update") && !p.fact && !p.approval && !p.evidence) {
          return ruleRefuse([{ rule: "no_new_fact", match: kind, fix: "This post must deliver a fact verified in this wake. Record it with update_state (the fact and the read that shows it) or a receipt, or report an escalation you just filed, then post. If nothing new is verified, do not post: ask one specific question, or escalate with request_decision or request_staff_evidence." }]);
        }
        if (kind === "question" && openQuestion(st())) {
          return ruleRefuse([{ rule: "one_question", match: "question", fix: "You already asked the player a question and have not recorded a new verified fact since. Use the reads you have; if the ticket view cannot establish the missing fact, escalate with request_staff_evidence. Do not ask again." }]);
        }
        const shaped = rules.shape(text);
        const check = rules.checkPost(shaped, ruleCtx(kind));
        if (!check.ok) {
          ctx.ruleHits.push(...check.problems.map((p) => ({ ...p, tool: "post_reply", at: new Date(ctx.now()).toISOString() })));
          // Held only by the 30 minute limit: wake again the moment it clears, so the answer is not lost.
          if (check.problems.every((p) => /posts in the last 30 minutes/.test(p.match))) {
            const s = st();
            const window = s.posts.filter((p) => p.delivered !== false && p.kind !== "resolution" && ctx.now() - Date.parse(p.at) < 30 * 60000).map((p) => Date.parse(p.at)).sort((x, y) => x - y);
            const minutes = Math.max(5, Math.ceil(((window[0] || ctx.now()) + 30 * 60000 - ctx.now()) / 60000) + 1);
            s.reminder = { after: `${minutes} minutes`, minutes, reason: "Post the answer the 30 minute limit held back", setAt: new Date(ctx.now()).toISOString() };
            save(s);
            return { ...refuse(check.problems), heldUntil: `${minutes} minutes`, note: `Held by the 30 minute limit. You will be woken in ${minutes} minutes to post it; record the answer in ticket state now and finish.` };
          }
          return refuse(check.problems);
        }
        const delivered = await ctx.adapters.post({ ticket: ctx.ticket, text: shaped, kind, ...(visual_example ? { visual } : {}) });
        if (visual_example && delivered?.visualAttached) visual = null;
        save(S.recordPost(st(), { text: shaped, kind, delivered: delivered?.delivered !== false, channelId: delivered?.channelId, messageIds: delivered?.messageIds }, ctx.now()));
        capture("post", { text: shaped, postKind: kind, basis: String(basis).slice(0, 1000), delivery: delivered });
        return { posted: true, delivery: delivered };
      }),
    tool("edit_reply", "Rewrite one of your own earlier posts in this ticket in place, to correct a wrong statement or tighten it. which: 1 is your most recent post, 2 the one before, and so on. text: the full corrected post. Prefer this over posting a correction underneath. If the player already acted on the wrong version, also post one short line saying what changed.",
      obj({ which: { type: "integer", minimum: 1, maximum: 20, description: "1 = your most recent post" }, text: str("the full corrected post"), reason: str("what was wrong") }, ["which", "text", "reason"]),
      async ({ which, text, reason }) => {
        const s = st();
        const mine = s.posts.filter((p) => p.delivered !== false && p.kind !== "resolution");
        const target = mine[mine.length - which];
        if (!target) throw new Error(`You have ${mine.length} posts on this ticket.`);
        const shaped = rules.shape(text);
        const check = rules.checkPost(shaped, { ...ruleCtx(target.kind), editing: true });
        const problems = check.ok ? [] : check.problems.filter((p) => p.rule !== "spam_cap");
        if (problems.length) { ctx.ruleHits.push(...problems.map((p) => ({ ...p, tool: "edit_reply", at: new Date(ctx.now()).toISOString() }))); return refuse(problems); }
        await ctx.adapters.editPost({ channelId: target.channelId, messageIds: target.messageIds, text: shaped });
        const s2 = st();
        const p2 = s2.posts.find((p) => p.at === target.at);
        if (p2) { p2.text = shaped.slice(0, 2000); p2.editedAt = new Date(ctx.now()).toISOString(); if (p2.messageIds) p2.messageIds = p2.messageIds.slice(0, 1); }
        save(s2);
        capture("edit", { which, reason: String(reason).slice(0, 300), text: shaped });
        return { edited: true };
      }),
    tool("delete_reply", "Delete one of your own earlier posts in this ticket that is wrong, duplicated or not for the player. which: 1 is your most recent post. If the player may have read and relied on it, post the correct answer as well.",
      obj({ which: { type: "integer", minimum: 1, maximum: 20, description: "1 = your most recent post" }, reason: str("why it goes") }, ["which", "reason"]),
      async ({ which, reason }) => {
        const s = st();
        const mine = s.posts.filter((p) => p.delivered !== false && p.kind !== "resolution");
        const target = mine[mine.length - which];
        if (!target) throw new Error(`You have ${mine.length} posts on this ticket.`);
        await ctx.adapters.deletePost({ channelId: target.channelId, messageIds: target.messageIds });
        const s2 = st();
        const p2 = s2.posts.find((p) => p.at === target.at);
        if (p2) { p2.delivered = false; p2.deletedAt = new Date(ctx.now()).toISOString(); p2.deletedReason = String(reason).slice(0, 300); }
        save(s2);
        capture("delete", { which, reason: String(reason).slice(0, 300) });
        return { deleted: true };
      }),
    tool("resolve_ticket", "Close a fully answered ticket with a receipt the player reads. The player confirmed it, asked to close, or was quiet for two hours after the final answer or verified fix update. Keir schedules a closure review for a quiet ticket. Later staff messages can count as clarifications only after you read them all and explain in basis why none raises an outstanding issue. Check the returned result before finish. The player can reopen.",
      obj({ message: str("plain summary for the player"), actions: strList("what was done, in player words", 8), follow_up: str("what they should do next, if anything"), basis: str("the reads and receipts behind it"),
        staff_messages_checked: strList("each complete staff clarification after the last answer, only if none needs a reply or further work. Explain why in basis", 20),
        player_confirmed: str("the complete player message, written after your last post, confirming it is sorted"),
        player_asked_to_close: str("the complete player message asking to close the ticket") }, ["message", "basis"]),
      async (a) => {
        const blocked = writesStopped(); if (blocked) throw new Error(blocked);
        ctx.closureRetry = false;
        const current = await ctx.adapters.readTicket(ctx.ticket).catch(() => null);
        if (!current?.status || current.channelReadError) {
          ctx.closureRetry = true;
          return { resolved: false, note: "The current ticket or channel could not be verified. Retry the read before closing." };
        }
        if (["resolved", "closed", "merged", "wont_fix"].includes(current.status.toLowerCase())) return { resolved: false, note: "This ticket is already resolved. Nothing was sent." };
        const quiet = await resolveAllowed(a, current);
        if (!quiet.ok) return { resolved: false, note: quiet.why };
        const stopped = writesStopped();
        if (stopped) return { resolved: false, note: stopped };
        const text = rules.shape([a.message, ...(a.actions || []), a.follow_up || ""].join("\n"));
        const check = rules.checkPost(text, ruleCtx("resolution"));
        if (!check.ok) { ctx.ruleHits.push(...check.problems.map((p) => ({ ...p, tool: "resolve_ticket", at: new Date(ctx.now()).toISOString() }))); return refuse(check.problems); }
        const result = await ctx.adapters.resolve({ ticket: ctx.ticket, message: rules.shape(a.message), actions: (a.actions || []).map(rules.shape), followUp: a.follow_up ? rules.shape(a.follow_up) : undefined }).catch(error => {
          ctx.closureRetry = true;
          throw error;
        });
        const s = S.recordPost(st(), { text, kind: "resolution", delivered: result?.delivered !== false }, ctx.now());
        s.closed = true; save(s);
        capture("resolve", { message: a.message, actions: a.actions || [], followUp: a.follow_up || null, basis: a.basis });
        return { resolved: true, result };
      }),
    tool("mod_summary", "Moderation tickets only: post a short neutral summary for the moderators in their channel: what was reported, what you checked (for example alt_ring_audit), and what it showed. Name characters, never accuse; no IP addresses, emails or account ids. You never ban or act on an account; moderators decide.",
      obj({ text: str("the summary, a few plain sentences") }, ["text"]),
      async ({ text }) => {
        const blocked = writesStopped(); if (blocked) throw new Error(blocked);
        const s = st();
        if (s.category !== "moderation") throw new Error("mod_summary is only for moderation tickets.");
        const sent = (s.modSummaries || []).length;
        if (sent >= 2) return { posted: false, note: "Two summaries already went to the moderators for this ticket. Record anything new in ticket state." };
        const problems = [];
        for (const key of ["discordId", "email", "ip", "path", "host"]) { const m = rules.RX[key].exec(text); if (m) problems.push(`"${m[0].trim()}" must not go in a moderator summary.`); }
        const accuse = rules.accusation(text);
        if (accuse) problems.push(`"${accuse}" accuses someone. Say what was checked and what it showed; moderators decide.`);
        if (problems.length) return { posted: false, problems, note: "Fix these and post again." };
        const r = await ctx.adapters.modPost({ ticket: ctx.ticket, text: rules.shape(text) });
        s.modSummaries = [...(s.modSummaries || []), { at: new Date(ctx.now()).toISOString(), text: text.slice(0, 600) }];
        save(s);
        capture("mod_summary", { text });
        return r;
      }),
    tool("request_retired_company_repair", "Request live approval to clear stale account links from companies with a vacancy caretaker after character retirement. Supply the verified retired character ID and affected company IDs. Keir verifies the records, lists the companies for the owner, and executes the repair after approval.",
      obj({ character_id: str("retired character ID"), company_ids: strList("affected company IDs", 12) }, ["character_id", "company_ids"]),
      async ({ character_id, company_ids }) => {
        const blocked = writesStopped(); if (blocked) throw new Error(blocked);
        const existing = st().approvals.find(item => item.payload?.retiredCompanyRepair && item.status === "pending");
        if (existing) return { requested: false, pending: { id: existing.id, question: existing.summary } };
        const plan = await require("./retired-company-repair").prepareRetiredCompanyRepair(
          ctx.adapters.dbQuery, character_id, company_ids);
        const names = plan.records.map(record => record.name);
        const why = `On the live game, ${names.join(", ")} still link to an account from a retired character. Keir will remove the old account and caretaker links. Their current managers, shares and finances stay as they are.`;
        if (why.length > 1200) throw new Error("The company names do not fit on the approval card. Choose fewer companies.");
        const previous = st().approvals.find(item => item.payload?.retiredCompanyRepair && item.status === "answered" &&
          item.payload.retiredCompanyRepair.epoch === plan.epoch &&
          isDeepStrictEqual(item.payload.retiredCompanyRepair.records, plan.records));
        if (previous) return { requested: false, alreadyDecided: { question: previous.summary, answer: previous.answer } };
        return approval("decision", {
          summary: "Clear the retired account links from these companies?",
          question: "Clear the retired account links from these companies?",
          why,
          options: [{ label: "Clear the old links", detail: "Keir applies the repair and verifies the companies." },
            { label: "Leave the companies as they are", detail: "Keep the current links." }],
          changeClass: "data", retiredCompanyRepair: plan,
        });
      }),
    tool("request_decision", "Ask the owner one plain multiple choice question. Before asking, check this ticket's history and state for an owner or staff decision on the same question: if they already decided, use it and do not ask. The owner is not technical: the question first, plain words, no ids or code terms. Two to four options, your recommendation first, each a short label and a one-line description. The ticket waits on the answer.",
      obj({
        question: str("the question, plain words, at most 200 characters"),
        options: { type: "array", minItems: 2, maxItems: 4, description: "recommended first", items: obj({ label: str("short label, at most 60 characters"), detail: str("one line: what this choice means for players, at most 160 characters") }, ["label", "detail"]) },
        why: str("at most three short sentences: what happened and why you recommend the first option"),
        change_class: str("bugfix, display, rule, balance, economy, data", { enum: ["bugfix", "display", "rule", "balance", "economy", "data"] }),
        owner_messages_checked: str("after a first refusal listed owner and staff messages: why none of them already answers this question"),
      }, ["question", "options", "why"]),
      async (a) => {
        const blocked = writesStopped(); if (blocked) throw new Error(blocked);
        const options = (a.options || []).map((o) => (typeof o === "string" ? { label: o, detail: "" } : o));
        if (options.length < 2) throw new Error("Give two to four options, your recommendation first.");
        // Already answered on this ticket? Then it is decided.
        const answered = st().approvals.find((x) => x.kind === "decision" && x.status !== "pending" && ownercopy.similarity(x.summary, a.question) >= 0.5);
        if (answered) return { requested: false, alreadyDecided: { question: answered.summary, answer: answered.answer }, note: "The owner already answered this. Use that answer; do not ask again." };
        const pending = st().approvals.find((x) => x.kind === "decision" && x.status === "pending" && ownercopy.similarity(x.summary, a.question) >= 0.5);
        if (pending) return { requested: false, pending: { id: pending.id, question: pending.summary }, note: "This question is already with the owner. Wait for the answer." };
        // Owner or staff may have decided it in the channel already.
        if (!String(a.owner_messages_checked || "").trim()) {
          let said = [];
          try {
            const h = await ctx.adapters.historyRead({ number: ctx.ticket, limit: 300, kinds: ["staff_message"] });
            said = (h?.events || []).map((e) => ({ at: e.at, who: e.who, text: String(e.text || "").slice(0, 600) })).slice(-12);
          } catch { /* history unreadable: the state check above still applied */ }
          if (said.length) return { requested: false, ownerAndStaffMessages: said, note: "Before asking the owner: these owner and staff messages are on this ticket. If one already answers your question, treat it as decided (record it with update_state as established, with the message as its source) and do not ask. If none does, call request_decision again with owner_messages_checked saying why none answers it." };
        }
        const problems = ownercopy.checkOwnerCopy({ question: a.question, why: a.why, options });
        if (problems.length) return { requested: false, problems, note: "The owner reads this card. Fix the copy and ask again." };
        return approval("decision", { summary: a.question, question: a.question, options, why: a.why, changeClass: a.change_class || null });
      }),
    tool("promotion_status", "Where a merged game fix is on its way to players: in development, staging or main, the open promote pull requests, and whether the auto-promoter is held. Use it to track a fix to live.",
      obj({ pr: str("the fix's pull request url or number") }, ["pr"]),
      async ({ pr }) => watchLive(await ctx.adapters.promotionStatus({ pr }))),
    tool("deploy_status", "Is a merged game fix live for players? Compares the fix with what is deployed on the game's web and worker. If it is not live yet, you are woken the moment it is.",
      obj({ pr: str("the fix's pull request url or number") }, ["pr"]),
      async ({ pr }) => watchLive(await ctx.adapters.deployStatus({ pr }))),
    tool("party_roles", "A character's party roles, for party influence or leadership questions: national party (chair, vice chair, treasurer, committee, campaigner), state party (chair, vice chair, treasurer, campaigner) and caucus (chair, vice chair). By name or character id.",
      obj({ character: str("character name or id") }, ["character"]),
      async (a) => ctx.adapters.partyRoles(a)),
    tool("site_read", "Open a public page of the game (ahousedividedgame.com) as a logged-out visitor sees it, and read its text. Use it to check a fix on the real page. Your shell has no network; use this instead of curl.",
      obj({ path: str("page path, for example /corporation/126"), device: str("desktop, iphone or android", { enum: ["desktop", "iphone", "android"] }) }, ["path"]),
      async (a) => { const result = await ctx.adapters.siteRead(a); recordComparisonRead("site_read", result); return result; }),
    require("./design-preview").designPreviewTool(image => {
      visual = { id: crypto.randomBytes(16).toString("hex"), image, preview: true };
    }),
    tool("site_view", "Visually inspect the released page. For a corporate sector linked by the reporter in an open bug ticket, provide panel to inspect the reporter’s actual CEO data. Read each affected panel yourself before asking for a screenshot. Pass settlement_turn to match regional orders, seller receipts and prices. Omit panel for a public comparison page.",
      obj({ path: str("game page path"), panel: str("linked reporter sector panel", { enum: ["overview", "market", "operations", "build"] }), settlement_turn: { type: "integer", minimum: 0 }, device: str("player device", { enum: ["desktop", "iphone", "android"] }), focus_text: str("exact visible text to bring into view"), darkMode: { type: "boolean" }, reducedMotion: { type: "boolean" } }, ["path"]),
      async (a) => {
        visual = null;
        const { image, ...page } = await ctx.adapters.siteView({ ...a, ticket: ctx.ticket });
        if (!image?.data || image.media_type !== "image/png" || image.data.length > 10_000_000) {
          throw new Error("The renderer did not return a usable screenshot.");
        }
        visual = { id: crypto.randomBytes(16).toString("hex"), image, ...(page.privateSupportView ? { privateTicket: ctx.ticket } : {}) };
        recordComparisonRead("site_view", page);
        return { ...page, image };
      }),
    tool("request_promote", "Ask the owner to release a held promotion. Normally the auto-promoter ships a merged fix to players by itself once checks are green: then do not ask, track it with promotion_status. Ask only when the promotion is held (auto-promote off, a held promote pull request) or for a hotfix that must skip the queue (give hotfix_reason). Plain words, no ids or code terms in what, why and risk.",
      obj({ pr: str("the merged pull request url (shown only as a link button)"), what: str("what changes for players, one short sentence"), why: str("at most three short sentences"), risk: str("what could go wrong and who it touches, one sentence"), evidence: str("tests and checks that passed (kept in the record, not shown)"), hotfix_reason: str("only for a hotfix that must skip the normal queue: why it cannot wait") }, ["pr", "what", "why", "risk", "evidence"]),
      async (a) => {
        const blocked = writesStopped(); if (blocked) throw new Error(blocked);
        let status;
        try { status = await ctx.adapters.promotionStatus({ pr: a.pr }); }
        catch (e) { return { requested: false, note: `Could not check the promotion (${e.message}). Do not ask the owner on a guess: set a reminder and check promotion_status again.` }; }
        if (status.inMain) return { requested: false, status, note: "The fix is already on main. Nothing to approve: wait for the deploy, read the player's numbers, then tell them." };
        if (!status.held && !String(a.hotfix_reason || "").trim()) return { requested: false, status, note: "Auto-promote ships this by itself once checks are green. Do not ask the owner. Track it with promotion_status and a reminder, and tell the player when it is live and you have read their numbers." };
        const problems = ownercopy.checkOwnerCopy({ what: a.what, why: a.why, risk: a.risk });
        if (problems.length) return { requested: false, problems, note: "The owner reads this card: plain words, no ids or code terms. Fix the copy and ask again." };
        return approval("promote", { summary: `Put live: ${a.what}`, ...a, holds: status.holds || [] });
      }),
    tool("request_compensation", "Ask the owner to approve a payment to the player. Payment runs only through the owner. The owner is not technical: plain words, no ids or code terms.",
      obj({ amount: str("amount with currency"), recipient: str("character or company to pay"), basis: str("how the amount was worked out, one or two sentences"), evidence: str("what happened to the player, at most three short sentences") }, ["amount", "recipient", "basis", "evidence"]),
      async (a) => {
        const blocked = writesStopped(); if (blocked) throw new Error(blocked);
        const problems = ownercopy.checkOwnerCopy({ why: a.evidence, what: a.basis });
        if (problems.length) return { requested: false, problems, note: "The owner reads this card: plain words, no ids or code terms. Fix the copy and ask again." };
        return approval("compensation", { summary: `Pay ${a.amount} to ${a.recipient}`, why: a.evidence, ...a });
      }),
    tool("open_pr", "Open a pull request to development from this ticket's checkout, with the fix you built and tested there. It first checks GitHub for an open or merged pull request from the last 48 hours on the same files or this ticket, and stops if one exists. The text is public: no player names, ids or internal details.",
      obj({ title: str("conventional commit style title"), body: str("what changes and why, and the tests run"), tests: str("the focused tests you ran and their result"), scope_checked: str("shared cause, affected paths and result of checking another case or evidence the fault is isolated; public, omit player details"), related_checked: str("after a first refusal listed related pull requests: why none of them already fixes this") }, ["title", "body", "tests", "scope_checked"]),
      async (a) => {
        const blocked = writesStopped(); if (blocked) throw new Error(blocked);
        const problems = checkPublicText(`${a.title}\n${a.body}\n${a.scope_checked || ""}\n${a.tests}`, ctx.playerNames());
        if (problems.length) return { opened: false, problems, note: "The pull request text is public. Remove these and try again." };
        // Someone may already have fixed it: an open or merged PR from the last 48 hours on the same files or this ticket.
        let found;
        try { found = await ctx.adapters.duplicatePrs({ ticket: ctx.ticket, files: await ctx.adapters.changedFiles(ctx.ticket), now: ctx.now() }); }
        catch (e) { return { opened: false, note: `Could not check for an existing fix (${e.message}). Do not open a second one on a guess: set a reminder and try again.` }; }
        if (found.strong?.length) return { opened: false, duplicates: found.strong, note: "A fix for this already exists. Do not open another: track that one to players with promotion_status, record it in ticket state, and tell the player only what it changes for them." };
        if (found.related?.length && !String(a.related_checked || "").trim()) return { opened: false, related: found.related, note: "Recent pull requests change some of the same code. Read them. If one already fixes this, do not open another. If not, call open_pr again with related_checked saying why your fix is different." };
        if (!a.scope_checked?.trim()) return { opened: false, note: "Trace the shared cause and callers. Supply scope_checked with a comparison or evidence that the defect is isolated." };
        const result = await ctx.adapters.openPr({ ticket: ctx.ticket, ...a, body: `${a.body}\n\nScope checked: ${a.scope_checked}` });
        if (result?.url) save(S.applyUpdate(st(), { prs: [{ url: result.url, state: "open", what: a.title }] }, ctx.now()));
        capture("open_pr", { title: a.title, body: a.body, tests: a.tests, result });
        return result;
      }),
    tool("merge_to_development", "Merge this ticket's pull request into development once its required checks are green. Refused otherwise.",
      obj({ pr: str("the pull request url") }, ["pr"]),
      async ({ pr }) => {
        const blocked = writesStopped(); if (blocked) throw new Error(blocked);
        if (!st().prs.some((p) => p.url === pr)) throw new Error("Only this ticket's own pull requests can be merged.");
        const result = await ctx.adapters.mergeToDevelopment({ ticket: ctx.ticket, pr });
        if (result?.merged) save(S.applyUpdate(st(), { prs: [{ url: pr, state: "merged" }] }, ctx.now()));
        capture("merge_to_development", { pr, result });
        return result;
      }),
    tool("set_reminder", "Ask to be woken again: after the next game turn, or after some minutes. One reminder at a time; a new one replaces the old.",
      obj({ after: str("next_turn or minutes", { enum: ["next_turn", "minutes"] }), minutes: { type: "integer", minimum: 5, maximum: 1440 }, reason: str("why") }, ["after", "reason"]),
      async (a) => {
        const s = st();
        s.reminder = { after: a.after === "minutes" ? `${a.minutes || 30} minutes` : "next turn", minutes: a.after === "minutes" ? a.minutes || 30 : null, reason: String(a.reason).slice(0, 300), setAt: new Date(ctx.now()).toISOString() };
        save(s);
        capture("reminder", s.reminder);
        return { ok: true };
      }),
    tool("record_owner_answer", "Record an explicit answer from the owner or a configured full operator in this ticket during this wake. For an operator, quote their entire answer verbatim.",
      obj({ approval_id: str("the pending approval id"), status: str("approved, declined or answered", { enum: ["approved", "declined", "answered"] }), answer: str("the owner's answer in their words") }, ["approval_id", "status", "answer"]),
      async (a) => {
        const current = st();
        const pending = current.approvals.filter(item => item.status === "pending");
        const target = pending.find(item => item.id === a.approval_id);
        if (!target) throw new Error("This approval is no longer pending.");
        const operator = ctx.operatorMessages?.findLast(message => {
          const text = (message.text || "").trim();
          if (!text || text !== a.answer.trim() || !(Date.parse(message.at) >= Date.parse(target.at))) return false;
          const refs = text.match(/\b(?:decision|promote|compensation)-[0-9a-f]{10}\b/gi) || [];
          if (refs.length ? refs.some(ref => ref !== target.id) : pending.length !== 1) return false;
          const parsed = require("./owner-dm").parseAnswer(text, target);
          return parsed.status === a.status && (a.status === "answered" || !text.includes("?"));
        });
        if (!ctx.ownerSpoke && !operator) throw new Error("Only when the owner or a verified full operator answered this approval in this ticket during this wake.");
        const { state, approval: ap } = S.answerApproval(st(), a.approval_id, { status: a.status, text: a.answer }, ctx.now());
        if (!ap) throw new Error(`no approval ${a.approval_id} on this ticket`);
        if (operator) ap.answeredBy = operator.authorId;
        save(state);
        capture("owner_answer", { id: ap.id, status: ap.status, answer: ap.answer });
        return { ok: true, approval: { id: ap.id, status: ap.status, answer: ap.answer } };
      }),
    tool("finish", "End this wake. Say what this wake produced: answered (a verified answer or a resolution), asked (one question, the owner, or staff), escalated (request_decision or request_staff_evidence), or waiting (something new is genuinely pending). A wake that produced nothing cannot finish waiting: post the verified finding, ask one question, or escalate. Call it exactly once, last.",
      obj({
        next_step: str("your next step"),
        waits_on: str("what it waits on: the player, the owner, a turn, a deployment, staff evidence"),
        outcome: str("what this wake produced: answered, asked, escalated or waiting", { enum: ["answered", "asked", "escalated", "waiting"] }),
      }, ["next_step", "waits_on"]),
      async (a) => {
        const p = progress();
        const s0 = st();
        const answered = p.posts.some((x) => x.kind === "answer" || x.kind === "resolution") && (p.fact || s0.closed);
        const asked = p.posts.some((x) => x.kind === "question") || p.approval || p.evidence;
        const escalated = p.approval || p.evidence;
        const outcome = a.outcome || (answered ? "answered" : asked ? "asked" : escalated ? "escalated" : "waiting");
        if (outcome === "answered" && !answered)
          return { state: "open", note: "Not finished: answered needs a delivered answer (or resolution) this wake, backed by a fact recorded in ticket state. Record the fact with update_state and the read that shows it, post it with post_reply, then finish." };
        if (outcome === "asked" && !asked)
          return { state: "open", note: "Not finished: asked needs a question posted, an owner decision, or a staff evidence request this wake." };
        if (outcome === "escalated" && !escalated)
          return { state: "open", note: "Not finished: escalated needs request_decision or request_staff_evidence this wake, naming the decision or the exact missing record." };
        if (outcome === "waiting" && !p.posts.length && !p.fact && !p.approval && !p.evidence) {
          // A quiet wake is fine until a person is waiting on an answer. A second
          // no-op wake with someone waiting must escalate, not repeat the wait.
          const lastPost = Math.max(0, ...(s0.posts || []).filter((x) => x.delivered !== false).map((x) => Date.parse(x.at)));
          const humanWaiting = s0.lastHumanAt && Date.parse(s0.lastHumanAt) > lastPost;
          if (humanWaiting && (s0.stallWakes || 0) >= 1)
            return { state: "open", note: "Not finished: someone is waiting and this wake produced nothing again. Post the verified finding (record the fact first with update_state), ask one specific question, or escalate with request_decision or request_staff_evidence. Do not wait on the same blocker a second time." };
        }
        if (!writesStopped()) {
          const state = S.applyUpdate(st(), { next: { step: a.next_step, waits_on: a.waits_on } }, ctx.now());
          const unconfirmed = S.reconcileCompletion(state, ctx.now());
          save(state);
          if (unconfirmed) return { state: "open", note: state.next.step };
        }
        ctx.finished = { state: "waiting", outcome, summary: `${a.next_step} (waits on ${a.waits_on})` };
        return { state: "waiting", note: "Finished. Issue no more tools." };
      }),
  ];

  // The owner's rule (2026-11-28: never hold a ticket open waiting for "it's fixed"): resolve once the player confirmed
  // after the last post, asked to close, or stayed quiet for 2 hours after it. A quote must really be in one of the player's own messages.
  async function resolveAllowed(a, current) {
    const s = st();
    const lastPost = S.lastDeliveredReply(s, current.conversation?.reopenedAt);
    if (S.hasClosureHold(s)) {
      return { ok: false, why: "Reconcile the open promises, pending decisions and disputed findings before closing." };
    }
    const kinds = ["player_message", "participant_message", "staff_message"];
    let history;
    try {
      history = await require("./intake").readHistory(args => ctx.adapters.historyRead(args), ctx.ticket, kinds);
    } catch { return retryResolution("Could not verify the full conversation. Read it again before closing."); }
    const messages = history.events;
    const time = e => Date.parse(e.editedAt || e.at);
    const humans = (current.recentChannelMessages || []).filter(m => !m.bot);
    if ([...messages, ...humans].some(m => !Number.isFinite(time(m)))) return retryResolution("A conversation timestamp could not be verified. Read it again before closing.");
    const lastHuman = Math.max(-Infinity, ...messages.map(time), ...humans.map(time), Date.parse(s.lastPlayerAt) || 0);
    const latest = messages.find(m => time(m) === lastHuman && m.kind === "player_message");
    const norm = t => String(t || "").toLowerCase().replace(/\s+/g, " ").trim();
    const repairs = S.activeRepairPrs(s);
    if (!a.player_asked_to_close) {
      for (const pr of repairs) {
        const receipt = s.receipts.fixLive.find(r => r.pr === pr.url && r.verifiedRead);
        if (!receipt) return { ok: false, why: "Verify the deployed repair and record a live receipt with its pull request URL before closing." };
        const deployment = await ctx.adapters.deployStatus({ pr: pr.url }).catch(() => null);
        if (typeof deployment?.live !== "boolean") return retryResolution("The deployment could not be verified. Check it again before closing.");
        if (!deployment.live) return { ok: false, why: "The repaired code must be live before closing." };
      }
    }
    const quote = a.player_asked_to_close || a.player_confirmed;
    const postedAt = lastPost ? Date.parse(lastPost.editedAt || lastPost.at) : -Infinity;
    if (quote) {
      const currentCopy = humans.find(m => time(m) === lastHuman);
      if (latest && (!currentCopy || currentCopy.authorId === latest.authorId && norm(currentCopy.text) === norm(latest.text))
          && norm(quote).length >= 2 && norm(latest.text).replace(/[.!]+$/, "") === norm(quote).replace(/[.!]+$/, "")
          && (a.player_asked_to_close || lastHuman > postedAt)) return { ok: true };
      return { ok: false, why: "That quote must come from the latest human message, from the player, with no newer report." };
    }
    if (!Number.isFinite(postedAt)) return { ok: false, why: "Post the answer or the fix to the player first, then wait for them." };
    if (lastHuman > postedAt) {
      const later = messages.filter(m => time(m) > postedAt);
      const checked = (a.staff_messages_checked || []).map(norm);
      const staffOnly = String(a.basis || "").trim().length >= 4 && later.length &&
        later.every(m => m.kind === "staff_message" && norm(m.text) && checked.includes(norm(m.text))) &&
        humans.filter(m => time(m) > postedAt).every(m => !m.attachments?.length && later.some(e =>
          e.authorId && String(e.authorId) === String(m.authorId) && time(e) === time(m) && norm(e.text) === norm(m.text)));
      if (!staffOnly || Date.parse(s.lastPlayerAt) > postedAt) {
        return { ok: false, why: "Someone wrote after your last post. Address new questions or reports before closing. If only staff clarified an existing answer, quote each clarification in staff_messages_checked and explain why it needs no further work." };
      }
    }
    const beforeReply = Math.max(-Infinity, ...messages.filter(m => time(m) <= postedAt).map(time), ...humans.filter(m => time(m) <= postedAt).map(time), Date.parse(s.lastPlayerAt) || 0);
    if (!S.isClosureReply(s, lastPost, beforeReply)) {
      return { ok: false, why: "Quiet after a progress update or a question cannot close a ticket. Finish the investigation and give the final answer first." };
    }
    if (s.dispute && repairs.length &&
        !s.receipts.fixLive.some(r => r.verifiedRead && Date.parse(r.at) >= Date.parse(s.dispute.at))) {
      return { ok: false, why: "Verify the live repair against the disputed outcome and record the receipt before closing." };
    }
    if (ctx.now() < Math.max(lastHuman, postedAt) + S.CLOSE_QUIET_MS) {
      return { ok: false, why: "Wait for two quiet hours after the answer or the last staff clarification, or resolve when the player confirms." };
    }
    return { ok: true };
  }

  // A merged fix that is not live yet is watched: the service wakes this ticket the moment it is.
  function watchLive(status) {
    if (!status?.merged || status.live || !status.mergeSha) return status;
    const s = st();
    s.liveWatch = (s.liveWatch || []).filter((w) => w.pr !== status.pr);
    s.liveWatch.push({ pr: status.pr, mergeSha: status.mergeSha, since: new Date(ctx.now()).toISOString() });
    save(s);
    return { ...status, watching: true, note: `${status.note || ""} You will be woken the moment it is live; finish now and wait for that.`.trim() };
  }

  async function approval(kind, payload) {
    const { state, approval: a } = S.addApproval(st(), kind, payload, ctx.now());
    const delivery = await ctx.adapters.approval({ ticket: ctx.ticket, kind, id: a.id, payload });
    if (delivery?.sent && delivery.messageId) {
      a.messageId = delivery.messageId;
    } else if (!delivery?.captured) {
      return { requested: false, note: delivery?.reason || "Discord did not confirm delivery of the approval card." };
    }
    save(state);
    capture(`request_${kind}`, { id: a.id, payload, sent: delivery });
    return { requested: true, id: a.id, note: "The ticket now waits on the owner. Tell the player only that it is with the team." };
  }
}

module.exports = { buildTools, checkPublicText, GAME_SERVERS, WRITE_LIKE };
