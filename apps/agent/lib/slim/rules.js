"use strict";
// The hard rules for anything Keir posts to a player. Everything else about a
// post (evidence before claims, consistency, voice, scope) is the session's
// own self-review against the style guide, not a code veto.
//
//  1 leak_internal    paths, hosts, repositories, branches, PRs, CI, tool names
//  2 leak_runtime     models, providers, Keir's own runtime and tooling
//  3 leak_private     account ids, emails, IP addresses
//  4 outcome_receipt  "fixed / live / paid / compensated" needs a receipt
//  5 player_name      addressing the player by a name that is not theirs
//  6 spam_cap         at most 2 posts in a row without a new message from a person
//  7 no_promise       no promises of compensation, refunds or features
//  8 owner_voice      no speaking for the owner's decisions or intentions
//  9 paused           no post while the ticket is paused or the kill switch is on
// 10 own_channel      posts go to this ticket's own channel only (structural:
//                     the post tool has no destination argument)
//
// checkPost returns every problem at once so the session can fix the draft in
// one pass.

const RX = {
  workBoard: /\b(?:kanban|work board|work-board)\b/i,
  path: /(?:^|[\s("'`])((?:\/(?:root|opt|var|etc|srv|home|usr|tmp)\/[\w.@/-]+)|(?:[\w-]+\/)+[\w-]+\.(?:js|ts|tsx|rs|py|json|md|mjs|cjs|sh|toml|yml|yaml))/i,
  host: /\b(?:127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1\]|[a-z0-9-]+\.(?:internal|local)\b|ops\.lakesidegames\.net|contabo|hetzner|railway)\b/i,
  repo: /\b(?:lakesidegamedev\/[\w.-]+|github\.com\/[\w.-]+\/[\w.-]+|AHDGame|a-house-divided\b(?=\/|\s+repo)|lakeside-ops)\b/i,
  gitwords: /\b(?:pull request|PR\s*#?\d+|PR\b|merge(?:d)? (?:to|into) (?:main|development|staging)|branch(?:es)?\b|commit(?:s|ted)?\b|CI\b|github actions|worktree|hotfix branch)/i,
  toolname: /\b[a-z]+(?:_[a-z0-9]+){1,4}\b(?=\s*(?:\(|tool|call|returned|says|shows))|\b(?:support|kanban|history|game|code|github)_(?:get|read|search|list|exact|update|resolve|public_update|brief|add)\b/,
  envvar: /\b[A-Z][A-Z0-9]*_[A-Z0-9_]{3,}\b/,
  runtime: /\b(?:codex|gpt-?\d|claude|sonnet|opus|haiku|anthropic|openai|deepseek|ollama|gemini|llm|language model|my (?:tools?|prompt|instructions|context window)|tool call|activation|the broker|system prompt|kill switch|keir-[a-z]+)\b/i,
  discordId: /\b\d{17,20}\b/,
  email: /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/,
  ip: /\b(?:\d{1,3}\.){3}\d{1,3}\b/,
};

// Outcome claims. Negated or future/conditional forms are not claims.
const OUTCOME = [
  { kind: "fixLive", rx: /\b(?:(?:is|has been|was|got|now|been)\s+(?:now\s+)?(?:fixed|resolved|corrected|repaired)|fix(?:es)?\s+(?:is|are)\s+(?:now\s+)?(?:live|out|deployed|in the game)|(?:is|are)\s+(?:now\s+)?live\b|(?:we|I)\s+(?:fixed|repaired|corrected)|fixed\s+(?:it|this|that|the)\b|(?:it|this|that)\s+(?:works|is working)\s+(?:now|again))/i },
  { kind: "paid", rx: /\b(?:(?:has|have)\s+been\s+(?:paid|credited|refunded|compensated|reimbursed)|(?:was|were)\s+(?:paid|credited|refunded|compensated|reimbursed)|(?:we|I)\s+(?:paid|credited|refunded|compensated|reimbursed)|paid\s+(?:into|to)\s+(?:your|you)|(?:is|are)\s+now\s+in\s+your\s+(?:account|treasury|bank|company))/i },
];
const NEGATED = /\b(?:not|n't|never|no longer|isn't|aren't|hasn't|haven't|wasn't|until|once|when|after|before|if|whether|yet)\b[^.!?]{0,40}$/i;

const PROMISE = /\b(?:(?:we|I)(?:'ll| will| are going to| can)\s+(?:make sure you (?:get|receive)|pay|refund|compensate|credit|reimburse|give you|send you|add|build|implement|make)\b|you(?:'ll| will)\s+(?:get|receive|be (?:paid|compensated|refunded|credited|reimbursed))\b|(?:compensation|a refund|reimbursement)\s+(?:is|are)\s+(?:coming|on (?:its|the) way|guaranteed)|guarantee)/i;

function sentences(text) {
  return String(text).split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
}

function firstMatch(rx, text) {
  const m = rx.exec(text);
  return m ? (m[1] || m[0]).trim() : null;
}

/**
 * ctx: {
 *   kind: "answer" | "update" | "question" | "resolution",
 *   state,                      the ticket state record
 *   names: [..],                the player's own names (username, display, character)
 *   ownerNames, ownerPrivateNames,
 *   paused, killed
 * }
 */
function checkPost(text, ctx = {}) {
  const t = String(text || "");
  const problems = [];
  const add = (rule, match, fix) => problems.push({ rule, match: String(match).slice(0, 120), fix });
  const state = ctx.state || {};

  if (ctx.killed) add("paused", "kill switch", "Everything is stopped. Do not post; finish and wait.");
  if (state.paused || ctx.paused) add("paused", "ticket paused", "This ticket is paused. Do not post; finish and wait.");
  const withdrawal = "I withdraw my earlier explanation. I haven’t verified what caused this on your turn.";
  const postsAfterChallenge = state.dispute ? (state.posts || []).filter(p => p.delivered !== false && Date.parse(p.at) >= Date.parse(state.dispute.at)) : [];
  const withdrawing = ctx.kind === "answer" && t.trim() === withdrawal && !postsAfterChallenge.some(p => p.text === withdrawal);
  if (state.dispute && !state.dispute.review && !withdrawing)
    add("disputed_diagnosis", state.dispute.text, "The player challenged the diagnosis. Work privately. Compare their actual transaction with the independent record for that turn and eligible region using review_disputed_diagnosis before replying or resolving. If you need to retract an unsupported explanation now, send this exact answer once: " + withdrawal);
  if (state.dispute?.review && ctx.kind !== "resolution" && !ctx.editing && postsAfterChallenge.some(p => p.text !== withdrawal && Date.parse(p.at) >= Date.parse(state.lastHumanAt) && !(state.receipts?.fixLive || []).some(r => Date.parse(r.at) > Date.parse(p.at))))
    add("spam_cap", "dispute already answered", "Keep further investigation private until someone writes or the ticket is ready to resolve.");
  if (!t.trim()) add("empty", "", "Write the message.");

  for (const [key, rule, fix] of [
    ["workBoard", "leak_internal", "Give the status of the ticket. Keep work tracking private."],
    ["path", "leak_internal", "Players never see file paths. Say what it means for them."],
    ["host", "leak_internal", "Players never see hosts or servers. Say what it means for them."],
    ["repo", "leak_internal", "Players never see repositories. Say what changed in the game."],
    ["gitwords", "leak_internal", "Players never hear about PRs, branches, commits or CI. Say where the fix is: being built, being tested, live."],
    ["toolname", "leak_internal", "That is a tool or code name. Use the words on the game's own screens."],
    ["envvar", "leak_internal", "That is a setting name. Describe the effect instead."],
    ["runtime", "leak_runtime", "Players never hear about models, providers or how Keir works. Write only the answer."],
    ["discordId", "leak_private", "Never post account ids."],
    ["email", "leak_private", "Never post email addresses."],
    ["ip", "leak_private", "Never post IP addresses."],
  ]) {
    const m = firstMatch(RX[key], t);
    if (m) add(rule, m, fix);
  }
  for (const name of [...(ctx.ownerPrivateNames || [])]) {
    if (name && new RegExp(`\\b${escape(name)}\\b`, "i").test(t)) add("leak_private", name, "The owner's own name never goes in a post. Say \"the team\" or \"the developers\".");
  }

  // 4 outcome receipts
  const receipts = state.receipts || { fixLive: [], paid: [] };
  for (const s of sentences(t)) {
    for (const o of OUTCOME) {
      const m = o.rx.exec(s);
      if (!m) continue;
      const before = s.slice(0, m.index);
      if (NEGATED.test(before) || /\b(?:will|would|should|could|might|once|when|after|until|if)\b/i.test(before.split(/[,;]/).pop() || "")) continue;
      const have = o.kind === "paid" ? receipts.paid.length > 0 : receipts.fixLive.some((r) => r.verifiedRead);
      if (!have) {
        add("outcome_receipt", m[0], o.kind === "paid"
          ? "No payment receipt on this ticket. Say the request is with the owner, or wait for the payment record."
          : "No receipt that a fix is live and checked on this player's own records. Say it is being built or tested, or record the receipt (record_receipt) after reading their data on the live game.");
      }
    }
  }

  // 5 player name
  const own = new Set((ctx.names || []).filter(Boolean).flatMap((n) => [n.toLowerCase(), n.toLowerCase().split(/\s+/)[0]]));
  const greet = /^(?:hi|hey|hello|thanks|thank you|sorry|good (?:morning|evening|afternoon))[\s,]+@?([A-Z][\w.'-]{1,30}|[\w.'-]{2,30})(?=[,!.:\s]|$)/i.exec(t.trim());
  const mention = /(?:^|\s)@([\w.'-]{2,32})/.exec(t);
  for (const cand of [greet?.[1], mention?.[1]].filter(Boolean)) {
    const c = cand.toLowerCase();
    if (["there", "all", "everyone", "again", "team", "folks", "for", "so"].includes(c)) continue;
    if (own.size && !own.has(c)) add("player_name", cand, `That is not this player's name. Use one of: ${[...(ctx.names || [])].filter(Boolean).join(", ") || "no name"}, or no name.`);
  }

  // 6 spam cap: two in a row without a person writing, three in any 30 minutes, and never the same ask twice
  if (ctx.kind !== "resolution") {
    const since = require("./state").postsSinceHuman(state);
    if (since.length >= 2) add("spam_cap", `${since.length} posts since anyone wrote`, "Two posts in a row already. Record the update in ticket state and wait for the next message, or post only the resolution.");
    const nowMs = ctx.now || Date.now();
    const recent = (state.posts || []).filter((p) => p.delivered !== false && p.kind !== "resolution" && nowMs - Date.parse(p.at) < 30 * 60000);
    // A person who wrote since Keir's last post always gets a reply: the count limits never block it.
    const lastPost = Math.max(0, ...(state.posts || []).filter((p) => p.delivered !== false).map((p) => Date.parse(p.at)));
    const owed = state.lastHumanAt && Date.parse(state.lastHumanAt) > lastPost;
    const limit = owed ? Infinity : 3;
    if (recent.length >= limit) add("spam_cap", `${recent.length} posts in the last 30 minutes`, `${limit} posts in 30 minutes already. You will be woken when you can post again; record the answer in ticket state meanwhile.`);
    const earlier = (state.posts || []).filter((p) => p.kind !== "resolution").map((p) => p.text);
    const imageTrouble = (x) => /\b(?:screenshot|image|picture|attachment)s?\b/i.test(x) && /\b(?:couldn.?t|could not|can.?t|cannot|unable to|won.?t|didn.?t|did not|doesn.?t|does not)\s+(?:\w+\s+){0,3}?(?:open|load|see|view|display)\b/i.test(x);
    if (imageTrouble(t) && earlier.some(imageTrouble)) add("spam_cap", "screenshot trouble said again", "You already said the screenshot would not open. Do not say it or ask about it again: work from the text, the page link and the records.");
    const twin = earlier.find((e) => overlap(e, t) >= 0.7);
    if (twin) add("spam_cap", `repeats an earlier post: "${twin.slice(0, 60)}"`, "This repeats something you already posted. Say something new, or wait for the player.");
  }

  // 6b no placeholder: a post must carry something real, not only an acknowledgement or a promise to look
  if (ctx.kind !== "resolution" && isPlaceholder(t)) add("spam_cap", "only says you will look", "This only acknowledges or promises to check. Post nothing until you have something real (a fact, a cause, a rule, what they can do now), then post that.");
  if (ctx.kind !== "resolution") {
    const filler = sentences(t).find(waitingCopy);
    if (filler) add("waiting_copy", filler, "Remove the generic waiting language. Give the verified finding or specific missing record and action. For a direct timing question, give the next scheduled check or event if there is one. If nothing has changed and no question needs an answer, finish privately.");
  }

  if (ctx.category === "moderation") add("paused", "moderation ticket", "Leave this ticket to the moderators.");

  // 7 no promises of compensation or features
  const approvedComp = (state.approvals || []).some((a) => a.kind === "compensation" && a.status === "approved");
  for (const s of sentences(t)) {
    const m = PROMISE.exec(s);
    if (!m) continue;
    if (approvedComp && /\b(?:pay|paid|compensat|credit|refund|reimburs)/i.test(s)) continue;
    add("no_promise", m[0], "Never promise money, refunds or features. Compensation goes to the owner with request_compensation; say only that it is with the team.");
  }

  // 8 owner voice
  const answered = (state.approvals || []).some((a) => a.status !== "pending" && a.answer);
  const who = ["owner", "the developers?", "the dev team", "the team", "staff", ...(ctx.ownerNames || []).map(escape)].join("|");
  const voice = new RegExp(`\\b(?:${who})\\s+(?:has\\s+|have\\s+)?(?:decided|wants?|intends?|plans?|agreed|approved|will\\b|is going to|are going to|thinks?|believes?|prefers?|chose)`, "i");
  const vm = voice.exec(t);
  if (vm && !answered) add("owner_voice", vm[0], "Do not speak for the owner. Ask with request_decision and tell the player it is waiting on the team.");

  return { ok: problems.length === 0, problems };
}

const INTENT = /^(?:(?:ok(?:ay)?|thanks?(?: you)?(?: for [^,.]{0,60})?|got it|understood|noted)[,.!]?\s*)?(?:i(?:'|\u2019)ll|i will|i(?:'|\u2019)m going to|i am going to|i(?:'|\u2019)m|i am|let me|we(?:'|\u2019)ll|we are|we(?:'|\u2019)re)\s+(?:now\s+|still\s+|also\s+)?(?:check|checking|look|looking|investigat\w*|dig\w*|review\w*|trac\w*|verif\w*|confirm\w*|find\w*|get back)\b/i;
const ACK = /^(?:thanks?(?: you)?|got it|understood|noted|i (?:have|see|got|can see|received)|i(?:'|\u2019)ve (?:got|received|seen)|i haven(?:'|\u2019)t (?:confirmed|found|checked)(?: yet)?)\b/i;
/** Every sentence only acknowledges or promises to look: nothing a player can use. */
function isPlaceholder(text) {
  const parts = sentences(text);
  if (!parts.length || parts.length > 3 || String(text).length > 320) return false;
  return parts.every((p) => INTENT.test(p.trim()) || ACK.test(p.trim()));
}

function waitingCopy(sentence) {
  const text = sentence.toLowerCase().replaceAll("’", "'");
  const phrases = [
    "under investigation", "still being investigated", "still being established",
    "still looking into", "still working on it", "it's still not known", "it is still not known",
    "we still don't know", "no estimated time", "no timeframe",
    "no time frame", "no eta", "can't give a timeframe", "can't give a time frame",
    "cannot give a timeframe", "cannot give a time frame", "have no update",
  ];
  if (phrases.some(phrase => text.includes(phrase))) return true;
  const uncertainty = ["still unknown", "still not known", "remains unknown", "remains unconfirmed", "still unconfirmed", "is still outstanding"];
  if (uncertainty.some(phrase => text.includes(phrase)) &&
      ["cause", "reason", "issue", "breakdown", "investigation", "record"].some(word => text.includes(word))) return true;
  const promises = ["will update you", "i'll update you", "will let you know", "i'll let you know"];
  const vagueTrigger = ["when it is available", "when we know", "as soon as we know", "when they arrive", "when those records arrive", "when i have more"];
  return promises.some(phrase => text.includes(phrase)) && vagueTrigger.some(phrase => text.includes(phrase));
}

const ACCUSE = /\b(?:(?:is|are|was|were)\s+(?:definitely\s+|clearly\s+|probably\s+)?(?:an?\s+)?alts?\b|alt accounts? (?:confirmed|caught)|confirmed alts?|cheat(?:er|ers|ing|ed)?\b|(?:will be|gets?|got|be|been|are|is)\s+(?:banned|suspended|punished)|\b(?:ban|bans|banning|suspend|suspension|punish\w*)\b)/i;
/** The first accusing phrase in a text, or null. */
function accusation(text) { const m = ACCUSE.exec(String(text || "")); return m ? m[0] : null; }

function overlap(a, b) {
  const words = (x) => new Set(String(x || "").toLowerCase().split(/[^a-z0-9']+/).filter((w) => w.length > 3));
  const x = words(a), y = words(b);
  if (x.size < 6 || y.size < 6) return 0;
  let common = 0; for (const w of y) if (x.has(w)) common++;
  return common / Math.min(x.size, y.size);
}

function escape(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Light shaping that is never a refusal: dashes become plain punctuation. */
function shape(text) {
  return String(text || "")
    .replace(/^(?:let me be clear|i want to be straight with you)[,:][ \t]*([a-z])/gim, (_, first) => first.toUpperCase())
    .replace(/(\d)\s*[–—]\s*(\d)/g, "$1 to $2")
    .replace(/\s*[—–]\s*/g, ", ")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
}

module.exports = { checkPost, shape, sentences, isPlaceholder, accusation, RX };
