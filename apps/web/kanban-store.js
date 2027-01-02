"use strict";

// kanban-store.js: the product kanban (admin page + agent MCP tools).
//
// One SQLite file shared by two processes: the dashboard (page and REST API)
// and the ops-knowledge MCP (agent tools). better-sqlite3 is synchronous and
// WAL mode lets both open the same file safely. The path comes from
// OPS_KANBAN_DB so both units point at the same database; the default keeps a
// development checkout self-contained.
//
// Lanes: now | next | blocked | backlog are the open board; done holds closed
// work so history survives. "Needs owner" is a flag, not a lane: the board
// pulls flagged items out of their lane into one section so owner decisions
// are never scattered. "Stale" is derived: an item in `now` with no update for
// STALE_DAYS days, one whose assignee has reported no progress for
// ACTIVITY_HOURS ("no recent activity"), or one explicitly flagged
// (stale_flagged_at). Any update clears the explicit flag.
//
// Sources: a card can name what it was raised from, and closes with it:
// support tickets (ticket_refs, and ticket_role: the ticket's own work or a
// follow-up), pull requests (pr_refs; still_owed says what remains after the
// merge) and an alert condition (alert_key, alert_check). kanban-tickets.js
// reads the sources' live state and runs reconcile, one pass with one
// history format for all three.
//
// Counters: Keir's automatic tool-gap and failure counts are not cards. A
// kanban_add or work_report that is exactly one of those is recorded in the
// counter list (kanban-counters.js) and answered with a success the caller
// already handles; nothing on the board changes.

const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { ticketNumbersFromText, ticketNumbersFromDetail, ticketOwnForm, normalizeTicketInput } = require("./ticket-refs");
const sources = require("./kanban-sources");
const { counterFromAdd, counterFromReport, createCounters } = require("./kanban-counters");

// inbox: filed but not picked up (automatic intake). next: committed, has an owner.
const OPEN_LANES = ["now", "next", "blocked", "inbox", "backlog"];
const LANES = [...OPEN_LANES, "done"];
const IMPACTS = ["high", "medium", "low"];
const REPORT_EVENTS = ["started", "progress", "blocked", "decision_requested", "completed"];
const STALE_DAYS = 5;
// Board hygiene (owner, 2026-11-03, updated 2026-12-18).
const RELEASE_DAYS = 3;     // Now cards with no update for this long go back to Next
const EXPIRE_DAYS = 90;     // untouched local backlog cards close as expired
const INBOX_AFTER_DAYS = 1; // unassigned, untouched Next cards fall back to Inbox
const NEXT_UNOWNED_DAYS = 3; // released/unowned Next cards quiet this long fall back to Inbox
const ALERT_EXPIRE_DAYS = 14; // untouched alert cards in inbox/backlog close as expired
const INBOX_EXPIRE_DAYS = 30; // untouched non-project local inbox cards close as expired
const WIP_CAP = Number(process.env.KANBAN_WIP_CAP || 3);
const WIP_EXEMPT = /^(keir|system|github-sync)\b/;
const MONITOR_EVENT_EVERY_MS = 60 * 60_000;
// "Assigned" means a live session (owner, 2026-11-21): a Now card whose
// assignee has reported nothing for this long shows "no recent activity" and
// the ticket reconcile pass moves it back to Next with the assignee cleared.
const ACTIVITY_HOURS = 24;
const HOUR_MS = 3_600_000;
// A card linked to a support ticket is either the ticket's own work or
// question (it ends when the ticket does) or a follow-up that outlives it.
const TICKET_ROLES = ["own", "follow_up"];
const RECONCILE_LIMIT = 50;
// A monitor reporting a condition again this soon after its card closed
// reopens that card instead of filing a new one.
const ALERT_REOPEN_HOURS = 72;
// Lane health: a card with no activity for this long counts as parked.
const PARKED_DAYS = 14;
// Grouping: a card is a project (multi-step program, may have child cards),
// an issue (something broken or owed: a bug, a ticket follow-up, a release
// step) or an idea (a proposal nobody has committed to). Areas group cards
// inside a product.
const CLASSES = ["project", "issue", "idea"];
const AREAS = {
  "a-house-divided": { economy: "Economy & markets", politics: "Elections & politics", turns: "Turn engine & performance", apps: "Apps & native clients", web: "Web pages & UI", support: "Player tickets & support", releases: "Releases & deploys", keir: "Keir", infra: "Infrastructure & tooling", world: "Worlds, seeds & resets" },
  "lakeside-mcp": { keir: "Keir", capabilities: "MCP tools & reads", ops: "Ops & tooling", ask: "Ask" },
  "corporate-warfare": { game: "Game", platforms: "Platforms & release" },
  "margin-of-victory": { game: "Game", platforms: "Platforms & release" },
  metroforge: { game: "Game", platforms: "Platforms & release" },
  "grand-century": { game: "Game", platforms: "Platforms & release" },
  verdigris: { game: "Game" },
  foreshore: { game: "Game" },
};
function areaFor(product, area) {
  const a = String(area || "").trim().toLowerCase();
  if (!a) return null;
  const table = AREAS[product] || { game: "Game" };
  if (!(a in table)) throw badInput(`area for ${product} must be one of ${Object.keys(table).join(", ")}`);
  return a;
}
function classFor(value) {
  const c = String(value || "").trim().toLowerCase();
  if (!c) return null;
  if (!CLASSES.includes(c)) throw badInput(`class must be one of ${CLASSES.join(", ")}`);
  return c;
}
// Fixed kind vocabulary; synonyms map onto it.
const KINDS = ["bug", "feature", "ops", "balance", "support", "capability", "audit", "task", "monitor"];
const KIND_SYNONYMS = { issue: "bug", defect: "bug", enhancement: "feature", operations: "ops", infra: "ops", infrastructure: "ops", economy: "balance", ticket: "support", research: "audit", investigation: "audit", chore: "task", docs: "task" };
function normalizeKind(kind) {
  const k = String(kind || "").trim().toLowerCase();
  if (!k) return "task";
  if (KINDS.includes(k)) return k;
  return KIND_SYNONYMS[k] || "task";
}
// One name per agent: "claude-opus-5-5", "Claude", "opus" all become "claude".
// A session suffix after ":" or "#" is kept so parallel sessions stay apart.
function normalizeActor(actor) {
  const raw = String(actor || "").trim();
  if (!raw) return "";
  if (/@/.test(raw)) return raw.slice(0, 120);
  const [base, ...rest] = raw.split(/[:#]/);
  const b = base.toLowerCase();
  if (/^platform-agents|token|^agent$/.test(b)) return "";
  const name = /^(claude|opus|sonnet|haiku|fable)/.test(b) ? "claude" : /^(codex|gpt)/.test(b) ? "codex" : /^keir/.test(b) ? "keir"
    : /^muse/.test(b) ? "muse" : /^(deepseek|ds-|opencode)/.test(b) ? "deepseek" : b.replace(/[^a-z0-9._-]+/g, "-").slice(0, 40);
  const session = rest.join(":").replace(/[^\w.-]+/g, "").slice(0, 40);
  return session ? `${name}:${session}` : name;
}
// Owner decisions are asked in chat, never filed as cards.
function isDecisionTitle(title) {
  return /^(decision|owner decision|ask (the )?owner)\b/i.test(title) || /\b(or hold|approve|should (we|i)|merge or)\b[^?]*\?\s*$/i.test(title);
}
function looksLikeJson(text) {
  const t = String(text || "").trim();
  return /^[{[]/.test(t) || /^\w[\w ]{0,30}:\s*\{/.test(t) || /"\w+":/.test(t.slice(0, 80));
}
const STOP = new Set(["a", "an", "the", "for", "to", "of", "and", "in", "on", "with", "without", "is", "be"]);
function titleTokens(title) {
  return new Set(String(title || "").toLowerCase().replace(/[^a-z0-9#]+/g, " ").split(" ").filter((w) => w && !STOP.has(w)));
}
function titleRefs(title) {
  return (String(title || "").match(/(?:ticket\s*|#)(\d{2,6})/gi) || []).map((m) => m.replace(/\D/g, ""));
}
function similar(a, b) {
  const A = titleTokens(a), B = titleTokens(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter += 1;
  return inter / (A.size + B.size - inter);
}
const DAY_MS = 86_400_000;

// Ticket links. A card the caller linked explicitly keeps its link; one read
// from its own words is re-read when the title or detail changes.
const FOLLOW_UP_RE = /^\s*follow[- ]?up\b|\bfollow[- ]?up from (?:a )?closed (?:ticket|incident)\b/i;
function followUpTitle(title) {
  return FOLLOW_UP_RE.test(String(title || ""));
}
// A card ends with its ticket only when it is the ticket's own status or
// question and nothing else: its caller said so (ticket_role own, recorded as
// ticket_role_by "caller"), or it is one of the enumerated forms in
// ticket-refs.js OWN_FORMS naming that same ticket (ticket_role_by "form").
// Everything else that names a ticket is a follow-up: a developer handoff
// ("Raised by Keir from ticket N") is filed precisely because work outlives
// the player's ticket, so a link read from a card's words never closes it.
function ownFormFor(title, refs) {
  const n = ticketOwnForm(title);
  return n !== null && refs.length === 1 && refs[0] === n && !followUpTitle(title);
}
function closesWithTicket(row) {
  const refs = parseTicketRefs(row && row.ticket_refs);
  if (!refs.length || row.ticket_role !== "own") return false;
  if (row.ticket_role_by === "caller") return true;
  return row.ticket_role_by === "form" && ownFormFor(row.title, refs);
}
// Kind and class no longer matter: every inferred link is a follow-up unless
// the title is an own form.
function inferTicketLink(title, detail) {
  const refs = [...ticketNumbersFromText(title)];
  for (const n of ticketNumbersFromDetail(detail)) if (!refs.includes(n)) refs.push(n);
  if (!refs.length) return { refs, role: null, by: null };
  const own = ownFormFor(title, refs);
  return { refs, role: own ? "own" : "follow_up", by: own ? "form" : null };
}
function parseTicketRefs(value) {
  try {
    const list = JSON.parse(value || "[]");
    return Array.isArray(list) ? list.filter((n) => Number.isSafeInteger(n) && n > 0) : [];
  } catch {
    return [];
  }
}
function ticketRoleFor(value) {
  if (value === undefined || value === null || value === "") return null;
  const v = String(value).trim().toLowerCase().replace(/[\s-]+/g, "_");
  const role = v === "followup" ? "follow_up" : v === "ticket" || v === "ticket_own" ? "own" : v;
  if (!TICKET_ROLES.includes(role)) throw badInput(`ticket_role must be one of ${TICKET_ROLES.join(", ")} (own: the ticket's own work, ends with it; follow_up: work that outlives the ticket)`);
  return role;
}
// Cards that predate the link (or were scanned before) get one, read
// conservatively from their title and detail. Runs on every open; only rows
// never scanned are touched, so it is cheap after the first run.
function backfillTicketRefs(db) {
  const rows = db.prepare("SELECT id, title, detail FROM kanban_items WHERE ticket_refs IS NULL").all();
  if (!rows.length) return 0;
  const set = db.prepare("UPDATE kanban_items SET ticket_refs = ?, ticket_role = ?, ticket_role_by = ?, ticket_link = ? WHERE id = ?");
  db.transaction(() => {
    for (const row of rows) {
      const { refs, role, by } = inferTicketLink(row.title, row.detail);
      set.run(JSON.stringify(refs), role, by, refs.length ? "inferred" : null, row.id);
    }
  })();
  return rows.length;
}
// Pull request and alert links for cards that predate them, read
// conservatively (kanban-sources.js): a pull request only when the title
// names exactly one and the evidence link is that one; an alert only from a
// known monitor's exact title form, using the card's creator.
function backfillSourceRefs(db) {
  const rows = db.prepare("SELECT id, title, detail, evidence_url, lane, github_repo FROM kanban_items WHERE pr_refs IS NULL").all();
  if (!rows.length) return 0;
  const creator = db.prepare("SELECT actor FROM kanban_events WHERE item_id = ? AND event_type = 'created' ORDER BY id LIMIT 1");
  const set = db.prepare("UPDATE kanban_items SET pr_refs = ?, pr_link = ?, alert_key = COALESCE(alert_key, ?), alert_check = COALESCE(alert_check, ?), alert_link = COALESCE(alert_link, ?), alert_last_at = COALESCE(alert_last_at, CASE WHEN ? IS NOT NULL THEN created_at END) WHERE id = ?");
  db.transaction(() => {
    for (const row of rows) {
      const prs = row.github_repo ? [] : sources.inferPullRequest(row);
      const by = (creator.get(row.id) || {}).actor;
      const alert = by ? sources.alertForCard(row, by) : null;
      set.run(JSON.stringify(prs), prs.length ? "inferred" : null, alert ? alert.key : null, alert ? alert.check : null, alert ? "inferred" : null, alert ? alert.key : null, row.id);
    }
  })();
  return rows.length;
}
function prLabel(refs) {
  return refs.map((r) => `pull request ${r.repo}#${r.number}`).join(", ");
}

function shortDay(value, at = Date.now()) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  const day = d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  return new Date(at).getUTCFullYear() === d.getUTCFullYear() ? day : `${day} ${d.getUTCFullYear()}`;
}
// "Ticket 1852 was closed on 17 Nov (Fixed. The free technology ...)."
function ticketClosedSentence(number, status, at) {
  const day = status && status.closed_at ? shortDay(status.closed_at, at) : null;
  const merged = status && status.merged_into != null ? `, merged into ticket ${status.merged_into}` : "";
  const how = status && status.resolution ? ` (${String(status.resolution).replace(/\s+/g, " ").trim().slice(0, 200).replace(/[.!?]+$/, "")})` : "";
  return `Ticket ${number} was closed${day ? ` on ${day}` : ""}${merged}${how}.`;
}

// When the assignee last showed signs of life: the last progress report, else
// when the card was created (add with start:true records progress from now on).
function activityAt(row) {
  const at = Date.parse(row.last_progress_at || row.created_at);
  return Number.isFinite(at) ? at : null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS kanban_products (
  slug        TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  aliases     TEXT NOT NULL DEFAULT '[]',
  mode        TEXT NOT NULL DEFAULT 'building',
  health      TEXT NOT NULL DEFAULT 'on_track',
  product_url TEXT,
  archived    INTEGER NOT NULL DEFAULT 0,
  sort_order  INTEGER NOT NULL DEFAULT 0
);
-- Same shape the dashboard's project registry reads (slug, name, mode, health,
-- product_url, archived), so portfolio.hubDbPath can point at this file.
CREATE VIEW IF NOT EXISTS products AS
  SELECT slug, name, mode, health, product_url, archived FROM kanban_products;

CREATE TABLE IF NOT EXISTS kanban_items (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  product          TEXT NOT NULL REFERENCES kanban_products(slug),
  title            TEXT NOT NULL,
  detail           TEXT NOT NULL DEFAULT '',
  lane             TEXT NOT NULL DEFAULT 'backlog' CHECK (lane IN ('now','next','blocked','inbox','backlog','done')),
  impact           TEXT NOT NULL DEFAULT 'medium' CHECK (impact IN ('high','medium','low')),
  kind             TEXT NOT NULL DEFAULT 'task',
  needs_owner      INTEGER NOT NULL DEFAULT 0,
  assigned_to      TEXT,
  progress_summary TEXT NOT NULL DEFAULT '',
  last_progress_at TEXT,
  evidence_url     TEXT,
  source           TEXT NOT NULL DEFAULT 'local' CHECK (source IN ('local','github')),
  github_repo      TEXT,
  github_number    INTEGER,
  github_url       TEXT,
  github_state     TEXT,
  github_labels    TEXT,
  github_synced_at TEXT,
  stale_flagged_at TEXT,
  legacy_hub_id    INTEGER,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  closed_at        TEXT,
  area             TEXT,
  class            TEXT,
  parent_id        INTEGER,
  ticket_refs      TEXT,
  ticket_role      TEXT,
  ticket_link      TEXT,
  pr_refs          TEXT,
  pr_link          TEXT,
  owed_after_merge TEXT,
  alert_key        TEXT,
  alert_check      TEXT,
  alert_link       TEXT,
  alert_last_at    TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS kanban_items_github ON kanban_items(github_repo, github_number) WHERE github_repo IS NOT NULL;
CREATE INDEX IF NOT EXISTS kanban_items_lane ON kanban_items(lane, updated_at);
CREATE INDEX IF NOT EXISTS kanban_items_product ON kanban_items(product, lane);

-- Ids that were folded into another item (duplicates merged at import, or
-- later). Lookups by an alias id resolve to the surviving item.
CREATE TABLE IF NOT EXISTS kanban_item_aliases (
  alias_id INTEGER PRIMARY KEY,
  item_id  INTEGER NOT NULL REFERENCES kanban_items(id) ON DELETE CASCADE,
  reason   TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS kanban_events (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id         INTEGER REFERENCES kanban_items(id) ON DELETE SET NULL,
  product         TEXT NOT NULL,
  event_type      TEXT NOT NULL,
  actor           TEXT NOT NULL DEFAULT 'system',
  summary         TEXT NOT NULL DEFAULT '',
  evidence_url    TEXT,
  idempotency_key TEXT UNIQUE,
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS kanban_events_item ON kanban_events(item_id, created_at DESC);
CREATE INDEX IF NOT EXISTS kanban_events_created ON kanban_events(created_at DESC);

CREATE TABLE IF NOT EXISTS kanban_github_sources (
  repo         TEXT PRIMARY KEY,
  product      TEXT NOT NULL REFERENCES kanban_products(slug),
  enabled      INTEGER NOT NULL DEFAULT 1,
  last_sync_at TEXT,
  last_error   TEXT
);
`;

function defaultDbPath(env = process.env) {
  return path.resolve(env.OPS_KANBAN_DB || path.join(__dirname, "data", "kanban.db"));
}

function badInput(message) {
  const error = new Error(message);
  error.code = "BAD_INPUT";
  return error;
}

function clean(value, max) {
  if (value == null) return null;
  const text = String(value).trim();
  return text ? text.slice(0, max) : null;
}

function normalizeKey(value) {
  return String(value || "").trim().toLowerCase().replace(/^[\w.-]+\//, "").replace(/[\s_]+/g, "-");
}

// Historical issue references must resolve to the same kanban item after a transfer.
const TRANSFERRED_REPOS = new Map([
  "AHDGame", "AHDClient", "AHDNative", "a-house-divided", "ahd-client",
  "ahd-android", "adhd-bot", "MOVGame", "MOVGame-native", "metroforge",
  "metroforge-native", "grand-century", "verdigris", "foreshore", "rialto",
  "lakeside-ops", "lakeside-code", "lakeside-operator", "LSGD-ops-dash", "ask",
].map((name) => [name.toLowerCase(), name]));
TRANSFERRED_REPOS.set("ahd-sim", "MOVGame");

function canonicalGithubRepo(repo) {
  const [owner, name] = repo.split("/");
  if (!name) return repo;
  if (!["egg3901", "lakesidegamedev"].includes(owner.toLowerCase())) return repo;
  const canonical = TRANSFERRED_REPOS.get(name.toLowerCase());
  return canonical ? `lakesidegamedev/${canonical}` : repo;
}
sources.setRepoCanonicalizer(canonicalGithubRepo);

// Accepts "lakesidegamedev/AHDGame#123", "https://github.com/Egg3901/AHDGame/issues/123",
// or { repo, number }. Returns { repo, number, url } or null.
function parseGithubRef(input) {
  if (!input) return null;
  if (typeof input === "object" && input.repo && input.number) {
    const number = Number(input.number);
    if (!Number.isInteger(number) || number <= 0) throw badInput("github number must be a positive integer");
    const repo = canonicalGithubRepo(String(input.repo).trim());
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw badInput("github repo must look like owner/name");
    return { repo, number, url: `https://github.com/${repo}/issues/${number}` };
  }
  const text = String(input).trim();
  const url = text.match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/(\d+)\b/);
  if (url) {
    const repo = canonicalGithubRepo(url[1]);
    return { repo, number: Number(url[2]), url: text.split(/[?#]/)[0].replace(`/${url[1]}/`, `/${repo}/`) };
  }
  const short = text.match(/^([\w.-]+\/[\w.-]+)#(\d+)$/);
  if (short) {
    const repo = canonicalGithubRepo(short[1]);
    return { repo, number: Number(short[2]), url: `https://github.com/${repo}/issues/${short[2]}` };
  }
  throw badInput(`unrecognized GitHub reference "${text}" (use owner/repo#N or an issue URL)`);
}

function checkUrl(value, field) {
  const url = clean(value, 2000);
  if (url && !/^https?:\/\//i.test(url)) throw badInput(`${field} must be an http(s) URL`);
  return url;
}

function laneForLabels(labels) {
  const names = new Set(labels.map((label) => String(label).toLowerCase()));
  if (names.has("blocked")) return "blocked";
  if (names.has("in progress") || names.has("in-progress") || names.has("doing")) return "now";
  return "backlog";
}

function kindForLabels(labels) {
  const names = labels.map((label) => String(label).toLowerCase());
  if (names.includes("enhancement") || names.includes("feature")) return "feature";
  if (names.includes("balance")) return "balance";
  return "bug";
}
function issueExcerpt(body) {
  const t = String(body || "").replace(/<!--[\s\S]*?-->/g, "").replace(/\r/g, "").trim();
  return t.length > 500 ? `${t.slice(0, 497)}...` : t;
}

function impactForLabels(labels) {
  const names = labels.map((label) => String(label).toLowerCase());
  if (names.some((name) => /critical|urgent|p0|p1|high priority/.test(name))) return "high";
  if (names.some((name) => /low priority|p3|p4/.test(name))) return "low";
  return "medium";
}

const execFileAsync = promisify(execFile);
const GH_BIN = process.env.GH_BIN || "gh";

async function ghJson(args, run = execFileAsync) {
  const { stdout } = await run(GH_BIN, args, { timeout: 120_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, HOME: process.env.HOME || "/root" } });
  return JSON.parse(stdout);
}

async function fetchOpenIssues(repo, run) {
  return ghJson(["issue", "list", "--repo", repo, "--state", "open", "--limit", "1000", "--json", "number,title,url,labels,updatedAt,body"], run);
}

async function fetchIssueState(repo, number, run) {
  const issue = await ghJson(["api", `repos/${repo}/issues/${number}`], run);
  return { state: String(issue.state || "").toLowerCase(), title: issue.title, url: issue.html_url, labels: (issue.labels || []).map((l) => l.name) };
}

// Older databases were created before the inbox lane existed. SQLite cannot
// alter a CHECK constraint, so rebuild the table once (the documented
// create-copy-drop-rename sequence, foreign keys off for the swap).
function migrateLanes(db) {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'kanban_items'").get();
  if (!row || row.sql.includes("'inbox'")) return false;
  const create = /CREATE TABLE IF NOT EXISTS kanban_items \(([\s\S]*?)\n\);/.exec(SCHEMA)[0]
    .replace("CREATE TABLE IF NOT EXISTS kanban_items (", "CREATE TABLE kanban_items_new (");
  db.pragma("foreign_keys = OFF");
  try {
    db.transaction(() => {
      db.exec(create);
      db.exec("INSERT INTO kanban_items_new SELECT * FROM kanban_items");
      db.exec("DROP TABLE kanban_items");
      db.exec("ALTER TABLE kanban_items_new RENAME TO kanban_items");
    })();
  } finally {
    db.pragma("foreign_keys = ON");
  }
  db.exec(SCHEMA);
  return true;
}

function openKanban(dbPath = defaultDbPath(), { now = () => new Date() } = {}) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const Database = require("better-sqlite3");
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  db.exec(SCHEMA);
  migrateLanes(db);
  const cols = new Set(db.prepare("PRAGMA table_info(kanban_items)").all().map((c) => c.name));
  if (!cols.has("area")) db.exec("ALTER TABLE kanban_items ADD COLUMN area TEXT");
  if (!cols.has("class")) db.exec("ALTER TABLE kanban_items ADD COLUMN class TEXT");
  if (!cols.has("parent_id")) db.exec("ALTER TABLE kanban_items ADD COLUMN parent_id INTEGER");
  // Ticket link: ticket_refs is a JSON array of ticket numbers ('[]' once a
  // card has been scanned and names none), ticket_role own | follow_up,
  // ticket_link explicit (given by the caller) | inferred (read from the text).
  if (!cols.has("ticket_refs")) db.exec("ALTER TABLE kanban_items ADD COLUMN ticket_refs TEXT");
  if (!cols.has("ticket_role")) db.exec("ALTER TABLE kanban_items ADD COLUMN ticket_role TEXT");
  if (!cols.has("ticket_link")) db.exec("ALTER TABLE kanban_items ADD COLUMN ticket_link TEXT");
  // Who made a card the ticket's own work: "caller" (ticket_role own sent
  // explicitly) or "form" (an OWN_FORMS title). Rows linked before this
  // column existed had "own" inferred from their words; they are re-read
  // once, so only an own form keeps "own".
  if (!cols.has("ticket_role_by")) {
    db.exec("ALTER TABLE kanban_items ADD COLUMN ticket_role_by TEXT");
    const set = db.prepare("UPDATE kanban_items SET ticket_role = ?, ticket_role_by = ? WHERE id = ?");
    db.transaction(() => {
      for (const row of db.prepare("SELECT id, title, ticket_refs FROM kanban_items WHERE ticket_refs IS NOT NULL AND ticket_refs != '[]'").all()) {
        const refs = parseTicketRefs(row.ticket_refs);
        if (!refs.length) continue;
        const own = ownFormFor(row.title, refs);
        set.run(own ? "own" : "follow_up", own ? "form" : null, row.id);
      }
    })();
  }
  // Pull request and alert sources (same pattern: '[]' once scanned).
  for (const col of ["pr_refs", "pr_link", "owed_after_merge", "alert_key", "alert_check", "alert_link", "alert_last_at"]) {
    if (!cols.has(col)) db.exec(`ALTER TABLE kanban_items ADD COLUMN ${col} TEXT`);
  }
  db.exec("CREATE INDEX IF NOT EXISTS kanban_items_alert ON kanban_items(alert_key) WHERE alert_key IS NOT NULL");
  backfillTicketRefs(db);
  backfillSourceRefs(db);
  // What each reconcile run did or, when it only reported, would have done.
  // The timer is report-only by default, so this is where a person reads
  // its proposals before automatic apply is turned on.
  db.exec(`CREATE TABLE IF NOT EXISTS kanban_reconcile_runs (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    trigger    TEXT NOT NULL,
    dry_run    INTEGER NOT NULL,
    changed    INTEGER NOT NULL,
    summary    TEXT NOT NULL,
    changes    TEXT NOT NULL
  )`);

  const iso = () => now().toISOString();

  function products({ includeArchived = false } = {}) {
    return db.prepare(`SELECT slug, name, aliases, mode, health, product_url, archived FROM kanban_products ${includeArchived ? "" : "WHERE archived = 0"} ORDER BY sort_order, name`)
      .all().map((row) => ({ ...row, aliases: JSON.parse(row.aliases || "[]"), archived: Boolean(row.archived) }));
  }

  function upsertProduct({ slug, name, aliases = [], mode, health, product_url, archived = false, sort_order = 0 }) {
    db.prepare(`INSERT INTO kanban_products (slug, name, aliases, mode, health, product_url, archived, sort_order)
      VALUES (@slug, @name, @aliases, @mode, @health, @product_url, @archived, @sort_order)
      ON CONFLICT(slug) DO UPDATE SET name = excluded.name, aliases = excluded.aliases, mode = excluded.mode,
        health = excluded.health, product_url = excluded.product_url, archived = excluded.archived, sort_order = excluded.sort_order`)
      .run({ slug, name, aliases: JSON.stringify(aliases), mode: mode || "building", health: health || "on_track", product_url: product_url || null, archived: archived ? 1 : 0, sort_order });
  }

  // Slug, display name, or any alias, case-insensitive. "Egg3901/AHDGame"
  // drops the owner prefix first.
  function resolveProduct(input, { required = true } = {}) {
    if (input == null || input === "") {
      if (required) throw badInput("product is required");
      return null;
    }
    const key = normalizeKey(input);
    for (const product of products({ includeArchived: true })) {
      const names = [product.slug, product.name, ...product.aliases].map(normalizeKey);
      if (names.includes(key)) return product.slug;
    }
    throw badInput(`unknown product "${input}". Known: ${products().map((p) => `${p.slug} (${p.aliases.join(", ") || "no aliases"})`).join("; ")}`);
  }

  function resolveId(id) {
    const n = Number(id);
    if (!Number.isInteger(n) || n <= 0) throw badInput("id must be a positive integer");
    if (db.prepare("SELECT 1 FROM kanban_items WHERE id = ?").get(n)) return n;
    const alias = db.prepare("SELECT item_id FROM kanban_item_aliases WHERE alias_id = ?").get(n);
    if (alias) return alias.item_id;
    const error = new Error(`item ${n} not found`);
    error.code = "NOT_FOUND";
    throw error;
  }

  function present(row, { full = false, at = now().getTime() } = {}) {
    const updated = Date.parse(row.updated_at);
    const ageDays = Number.isFinite(updated) ? Math.floor((at - updated) / DAY_MS) : null;
    const staleByAge = row.lane === "now" && ageDays != null && ageDays >= STALE_DAYS;
    const active = activityAt(row);
    const quietHours = active == null ? null : Math.floor((at - active) / HOUR_MS);
    // The assignee of a Now card has reported nothing for a day: the card no
    // longer shows someone working it right now.
    const quiet = row.lane === "now" && row.kind !== "monitor" && Boolean(row.assigned_to) && quietHours != null && quietHours >= ACTIVITY_HOURS;
    const quietText = quiet ? `no recent activity: ${row.assigned_to} has reported nothing for ${quietHours >= 48 ? `${Math.floor(quietHours / 24)} days` : `${quietHours} hours`}` : null;
    const tickets = parseTicketRefs(row.ticket_refs);
    const prs = sources.parsePrRefs(row.pr_refs);
    const item = {
      id: row.id,
      product: row.product,
      title: row.title,
      lane: row.lane,
      impact: row.impact,
      kind: row.kind,
      needs_owner: Boolean(row.needs_owner),
      stale: Boolean(row.stale_flagged_at) || staleByAge || quiet,
      stale_reason: row.stale_flagged_at ? `flagged ${row.stale_flagged_at.slice(0, 10)}` : quiet ? quietText : staleByAge ? `no update in ${ageDays} days` : null,
      assigned_to: row.assigned_to || null,
      activity: quiet ? "no recent activity" : null,
      progress_summary: row.progress_summary || "",
      last_progress_at: row.last_progress_at || null,
      last_activity_at: active == null ? null : new Date(active).toISOString(),
      tickets,
      ticket_role: tickets.length ? (row.ticket_role || "follow_up") : null,
      ticket_link: tickets.length ? (row.ticket_link || "inferred") : null,
      ...(tickets.length ? { closes_with_ticket: closesWithTicket(row) } : {}),
      pull_requests: prs.map((r) => `${r.repo}#${r.number}`),
      ...(prs.length ? { pull_request_link: row.pr_link || "inferred" } : {}),
      ...(row.owed_after_merge ? { still_owed: row.owed_after_merge } : {}),
      alert: row.alert_key ? { key: row.alert_key, check: row.alert_check || null, link: row.alert_link || "inferred", last_reported_at: row.alert_last_at || null } : null,
      sources: [
        ...tickets.map((n) => ({ kind: "ticket", ref: String(n), role: row.ticket_role || "follow_up" })),
        ...prs.map((r) => ({ kind: "pull_request", ref: `${r.repo}#${r.number}` })),
        ...(row.alert_key ? [{ kind: "alert", ref: row.alert_key }] : []),
      ],
      evidence_url: row.evidence_url || null,
      source: row.source,
      github: row.github_repo ? { repo: row.github_repo, number: row.github_number, url: row.github_url, state: row.github_state } : null,
      created_at: row.created_at,
      updated_at: row.updated_at,
      age_days: ageDays,
      closed_at: row.closed_at || null,
      area: row.area || null,
      class: row.class || null,
      parent_id: row.parent_id || null,
    };
    if (full) {
      item.detail = row.detail;
      item.github_labels = row.github_labels ? JSON.parse(row.github_labels) : [];
      item.legacy_hub_id = row.legacy_hub_id || null;
    } else {
      item.detail_excerpt = row.detail.length > 280 ? `${row.detail.slice(0, 277)}...` : row.detail;
    }
    return item;
  }

  function rowById(id) {
    return db.prepare("SELECT * FROM kanban_items WHERE id = ?").get(id);
  }

  function logEvent({ item_id, product, event_type, actor = "system", summary = "", evidence_url = null, idempotency_key = null, created_at = iso() }) {
    db.prepare(`INSERT INTO kanban_events (item_id, product, event_type, actor, summary, evidence_url, idempotency_key, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(item_id, product, event_type, actor, summary, evidence_url, idempotency_key, created_at);
  }

  const QUIET_SQL = `(lane = 'now' AND kind != 'monitor' AND assigned_to IS NOT NULL AND assigned_to != '' AND (julianday(?) - julianday(COALESCE(last_progress_at, created_at))) * 24 >= ${ACTIVITY_HOURS})`;
  const STALE_SQL = `(stale_flagged_at IS NOT NULL OR (lane = 'now' AND julianday(?) - julianday(updated_at) >= ${STALE_DAYS}) OR ${QUIET_SQL})`;

  function list({ product, lane, lanes, stale, needs_owner, include_done = false, q, source, assigned_to, kind, include_monitors = true, area, class: cls, parent_id, limit = 200 } = {}) {
    const where = [];
    const params = [];
    if (product) { where.push("product = ?"); params.push(resolveProduct(product)); }
    const laneList = lanes || (lane ? [lane] : null);
    if (laneList) {
      for (const l of laneList) if (!LANES.includes(l)) throw badInput(`lane must be one of ${LANES.join(", ")}`);
      where.push(`lane IN (${laneList.map(() => "?").join(",")})`);
      params.push(...laneList);
    } else if (!include_done) {
      where.push("lane != 'done'");
    }
    if (stale === true) { where.push(STALE_SQL); params.push(iso(), iso()); }
    if (stale === false) { where.push(`NOT ${STALE_SQL}`); params.push(iso(), iso()); }
    if (needs_owner === true) where.push("needs_owner = 1");
    if (needs_owner === false) where.push("needs_owner = 0");
    if (source) { where.push("source = ?"); params.push(source); }
    if (assigned_to) { where.push("(assigned_to = ? OR assigned_to LIKE ?)"); const a = normalizeActor(assigned_to) || assigned_to; params.push(a, `${a}:%`); }
    if (kind) { where.push("kind = ?"); params.push(normalizeKind(kind)); }
    if (!include_monitors) where.push("kind != 'monitor'");
    if (area) { where.push("area = ?"); params.push(String(area).toLowerCase()); }
    if (cls) { where.push("class = ?"); params.push(classFor(cls)); }
    if (parent_id) { where.push("parent_id = ?"); params.push(Number(parent_id)); }
    if (q) { where.push("(title LIKE ? OR detail LIKE ? OR progress_summary LIKE ?)"); const like = `%${q}%`; params.push(like, like, like); }
    const max = Math.min(Math.max(Number(limit) || 200, 1), 1000);
    const rows = db.prepare(`SELECT * FROM kanban_items ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY CASE lane WHEN 'now' THEN 0 WHEN 'blocked' THEN 1 WHEN 'next' THEN 2 WHEN 'inbox' THEN 3 WHEN 'backlog' THEN 4 ELSE 5 END,
        CASE impact WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, updated_at DESC LIMIT ?`).all(...params, max + 1);
    const at = now().getTime();
    const truncated = rows.length > max;
    return { items: rows.slice(0, max).map((row) => present(row, { at })), truncated, ...(truncated ? { hint: "More items match. Narrow with product, lane, assigned_to or q, or raise limit." } : {}),
      lanes: laneHealth(product ? resolveProduct(product) : null) };
  }

  function get(id, { events = 25 } = {}) {
    const realId = resolveId(id);
    const item = present(rowById(realId), { full: true });
    item.aliases = db.prepare("SELECT alias_id, reason FROM kanban_item_aliases WHERE item_id = ?").all(realId);
    item.children = db.prepare("SELECT id, title, lane FROM kanban_items WHERE parent_id = ? ORDER BY CASE lane WHEN 'done' THEN 1 ELSE 0 END, id").all(realId);
    item.events = db.prepare("SELECT event_type, actor, summary, evidence_url, created_at FROM kanban_events WHERE item_id = ? ORDER BY created_at DESC, id DESC LIMIT ?").all(realId, events);
    return item;
  }

  // Open Now cards (not monitors) held by one actor.
  function heldBy(actor, exceptId = 0) {
    if (!actor) return [];
    return db.prepare("SELECT id, title FROM kanban_items WHERE lane = 'now' AND kind != 'monitor' AND assigned_to = ? AND id != ?").all(actor, exceptId);
  }
  function checkWip(actor, { force, exceptId = 0 } = {}) {
    if (force || !actor || WIP_EXEMPT.test(actor) || /@/.test(actor)) return;
    const held = heldBy(actor, exceptId);
    if (held.length >= WIP_CAP) {
      throw badInput(`${actor} already holds ${held.length} cards in progress (cap ${WIP_CAP}): ${held.map((h) => `#${h.id} ${h.title.slice(0, 60)}`).join("; ")}. Finish one (work_report completed), release one (kanban_update lane next, assigned_to ""), or pass force: true. Parallel sessions should send actor as name:session.`);
    }
  }
  // Open cards in the same product that look like the same work.
  function findDuplicates(product, title) {
    const refs = titleRefs(title);
    return db.prepare("SELECT id, title, lane FROM kanban_items WHERE product = ? AND lane != 'done'").all(product)
      .map((row) => {
        const score = similar(title, row.title);
        const sameRef = refs.length && titleRefs(row.title).some((r) => refs.includes(r));
        return { ...row, score: sameRef ? Math.max(score, 0.9) : score, sameRef };
      })
      .filter((row) => row.score >= 0.85 || (row.sameRef && row.score >= 0.5))
      .sort((a, b) => b.score - a.score).slice(0, 3);
  }

  // The ticket link a write asks for. An explicit ticket (or tickets) wins;
  // otherwise the link is read from the card's own words. The role is "own"
  // only when the caller says so (ticket_role own) or the title is an own
  // form; a role the caller set earlier survives later edits. Everything
  // else is a follow-up. ticket_role alone re-labels the card's current link.
  function ticketLinkFor(input, title, detail, row = null) {
    const given = input.tickets !== undefined ? input.tickets : input.ticket;
    const role = ticketRoleFor(input.ticket_role);
    const kept = row && parseTicketRefs(row.ticket_refs).length && row.ticket_role_by === "caller" ? row.ticket_role : null;
    const settle = (refs, source) => {
      if (!refs.length) return { refs, role: null, by: null, source: null };
      if (role) return { refs, role, by: "caller", source };
      if (followUpTitle(title)) return { refs, role: "follow_up", by: kept ? "caller" : null, source };
      if (kept) return { refs, role: kept, by: "caller", source };
      if (ownFormFor(title, refs)) return { refs, role: "own", by: "form", source };
      return { refs, role: "follow_up", by: null, source };
    };
    if (given !== undefined) return settle(normalizeTicketInput(given), "explicit");
    if (row && row.ticket_link === "explicit") return settle(parseTicketRefs(row.ticket_refs), "explicit");
    return settle(inferTicketLink(title, detail).refs, "inferred");
  }
  function describeLink(link) {
    const names = link.refs.map((n) => `ticket ${n}`).join(", ");
    return link.role === "follow_up" ? `follow-up from ${names}` : `the ${link.refs.length > 1 ? "tickets'" : "ticket's"} own work (${names}), closes with ${link.refs.length > 1 ? "them" : "it"}`;
  }

  // The same alert again: an open card for it records the repeat; one that
  // closed within ALERT_REOPEN_HOURS is reopened into the inbox. Returns the
  // card, or null when a new card should be filed.
  function alertRepeat(alert, { title, detail, actor }) {
    const stamp = iso();
    const open = db.prepare("SELECT * FROM kanban_items WHERE alert_key = ? AND lane != 'done' ORDER BY id DESC LIMIT 1").get(alert.key);
    const first = String(detail || "").split("\n").find((l) => l.trim()) || "";
    if (open) {
      db.transaction(() => {
        db.prepare("UPDATE kanban_items SET alert_last_at = ?, alert_check = COALESCE(?, alert_check), updated_at = ? WHERE id = ?").run(stamp, alert.check, stamp, open.id);
        logEvent({ item_id: open.id, product: open.product, event_type: "alert_repeated", actor, summary: `Reported again: ${title}${first ? `. ${first}` : ""}`.slice(0, 600), created_at: stamp });
      })();
      return { ...get(open.id, { events: 5 }), alert_repeat: true, note: `Alert ${alert.key} already has open card #${open.id}; the repeat was recorded on it instead of filing a new card.` };
    }
    const since = new Date(now().getTime() - ALERT_REOPEN_HOURS * HOUR_MS).toISOString();
    const recent = db.prepare("SELECT * FROM kanban_items WHERE alert_key = ? AND lane = 'done' AND closed_at >= ? ORDER BY closed_at DESC, id DESC LIMIT 1").get(alert.key, since);
    if (!recent) return null;
    db.transaction(() => {
      db.prepare("UPDATE kanban_items SET lane = 'inbox', closed_at = NULL, assigned_to = NULL, alert_last_at = ?, alert_check = COALESCE(?, alert_check), stale_flagged_at = NULL, updated_at = ? WHERE id = ?").run(stamp, alert.check, stamp, recent.id);
      logEvent({ item_id: recent.id, product: recent.product, event_type: "source_reopened", actor,
        summary: `Alert ${alert.key} was reported again ${Math.max(1, Math.round((now().getTime() - Date.parse(recent.closed_at)) / HOUR_MS))} hours after this card closed, so the card is back in the inbox instead of a new one being filed: ${title}${first ? `. ${first}` : ""}`.slice(0, 1000), created_at: stamp });
    })();
    return { ...get(recent.id, { events: 5 }), alert_repeat: true, reopened: true, note: `Alert ${alert.key} recurred within ${ALERT_REOPEN_HOURS} hours of its card closing; card #${recent.id} was reopened.` };
  }

  // What an automatic counter call gets back instead of a card. Keir reads
  // Number(card.id) || null, so id null is a success it already handles: it
  // reports the next count as another add, which lands here again.
  function counted(result, obs) {
    const c = result.counter;
    return {
      id: null, counted: true, signature: obs.signature, added: result.added,
      note: `Recorded in the counter list as ${obs.signature} (${c.last_7_days} in the last 7 days), not as a board card. Automatic counts are statistics, not work: see mcp_capability_requests or /kanban/counters. A person or agent turns one into a card with kanban_counter_promote.`,
      counter: c,
    };
  }

  function add(input = {}, { actor = "agent", fromCounter = false } = {}) {
    const rawActor = actor;
    actor = normalizeActor(actor) || "unnamed";
    // Keir's automatic counters never become cards (exact match only; see kanban-counters.js).
    const obs = fromCounter ? null : counterFromAdd(input, rawActor);
    if (obs) return counted(counters.record(obs), obs);
    const product = resolveProduct(input.product);
    const title = clean(input.title, 300);
    if (!title) throw badInput("title is required");
    if (isDecisionTitle(title)) throw badInput("this reads as a question for the owner. Ask the owner in chat, then file the work (or record the answer on the existing card).");
    const detailText = clean(input.detail, 20000) || "";
    // An alert names a condition: the same condition reported again goes to
    // its card (reopened if it closed recently), never to a new card.
    const alert = sources.alertFromFields({ actor, title, detail: detailText, alert_key: input.alert_key, alert_check: input.alert_check });
    if (alert) {
      const repeat = alertRepeat(alert, { title, detail: detailText, actor });
      if (repeat) return repeat;
    }
    if (!input.force) {
      const dupes = findDuplicates(product, title);
      if (dupes.length) {
        const existing = get(dupes[0].id, { events: 5 });
        return { ...existing, duplicate: true, duplicate_of: dupes[0].id,
          note: `An open card already covers this: #${dupes[0].id} "${dupes[0].title}" (${dupes[0].lane}). Returned it instead of adding a copy. Report on it with work_report, or pass force: true to add anyway.` };
      }
    }
    let lane = input.lane || "backlog";
    if (!OPEN_LANES.includes(lane)) throw badInput(`lane must be one of ${OPEN_LANES.join(", ")}`);
    const impact = input.impact || "medium";
    if (!IMPACTS.includes(impact)) throw badInput(`impact must be one of ${IMPACTS.join(", ")}`);
    const github = input.github ? parseGithubRef(input.github) : null;
    if (github) {
      const existing = db.prepare("SELECT id FROM kanban_items WHERE github_repo = ? AND github_number = ?").get(github.repo, github.number);
      if (existing) throw badInput(`${github.repo}#${github.number} is already item ${existing.id}; update that item instead`);
    }
    const start = input.start === true;
    const named = normalizeActor(clean(input.assigned_to, 120)) || clean(input.assigned_to, 120);
    const assigned = named || (start ? actor : null);
    // Now means someone is working it this moment. Without a name the card
    // is still filed (existing callers keep working) but held by "unnamed",
    // which nobody can follow up; the reply says so.
    const startWarning = start && !named && actor === "unnamed"
      ? "start:true without actor or assigned_to: the card is in Now held by \"unnamed\", so nobody can tell who is working it, and it goes back to Next after a day without progress. Send actor (your name, e.g. claude:7f3a) next time."
      : null;
    if (start) { lane = "now"; checkWip(actor, { force: input.force }); }
    const stamp = iso();
    const link = ticketLinkFor(input, title, detailText);
    const prs = sources.normalizePullRequests(input.pull_request);
    const owed = clean(input.still_owed, 200);
    let laneNote = "";
    // Next means committed: someone owns it. Unowned filings wait in the inbox.
    if (lane === "next" && !assigned) { lane = "inbox"; laneNote = " (Next needs an owner, so this waits in the inbox)"; }
    const id = db.transaction(() => {
      const parent = input.parent_id ? resolveId(input.parent_id) : null;
      const info = db.prepare(`INSERT INTO kanban_items (product, title, detail, lane, impact, kind, needs_owner, assigned_to, evidence_url,
          github_repo, github_number, github_url, github_state, created_at, updated_at, area, class, parent_id, ticket_refs, ticket_role, ticket_link, last_progress_at,
          pr_refs, pr_link, owed_after_merge, alert_key, alert_check, alert_link, alert_last_at, ticket_role_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(product, title, detailText, lane, impact, normalizeKind(input.kind), input.needs_owner ? 1 : 0,
          assigned, checkUrl(input.evidence_url, "evidence_url"), github?.repo || null, github?.number || null, github?.url || null,
          github ? "open" : null, stamp, stamp, areaFor(product, input.area), classFor(input.class), parent,
          JSON.stringify(link.refs), link.role, link.source, start ? stamp : null,
          JSON.stringify(prs), prs.length ? "explicit" : null, owed, alert ? alert.key : null, alert ? alert.check : null, alert ? alert.link : null, alert ? stamp : null, link.by);
      const newId = Number(info.lastInsertRowid);
      const sourceNote = [link.refs.length ? describeLink(link) : "", prs.length ? `work of ${prLabel(prs)}` : "", alert ? `raised by alert ${alert.key}` : ""].filter(Boolean).join("; ");
      logEvent({ item_id: newId, product, event_type: "created", actor, summary: `Added to ${lane}${laneNote}${sourceNote ? `; ${sourceNote}` : ""}`, created_at: stamp });
      if (start) logEvent({ item_id: newId, product, event_type: "started", actor, summary: clean(input.summary, 4000) || "Started", created_at: stamp });
      return newId;
    })();
    return startWarning ? { warning: startWarning, ...get(id, { events: 5 }) } : get(id, { events: 5 });
  }

  const UPDATABLE = ["title", "detail", "lane", "impact", "kind", "needs_owner", "assigned_to", "evidence_url", "github", "product", "progress_summary", "stale", "force", "area", "class", "parent_id", "ticket", "tickets", "ticket_role", "pull_request", "still_owed", "alert_key", "alert_check"];

  function update(id, patch = {}, { actor = "agent" } = {}) {
    actor = normalizeActor(actor) || "unnamed";
    const realId = resolveId(id);
    const row = rowById(realId);
    const changes = {};
    for (const key of Object.keys(patch)) {
      if (patch[key] === undefined) continue;
      if (!UPDATABLE.includes(key)) throw badInput(`cannot update "${key}"; allowed: ${UPDATABLE.join(", ")}`);
    }
    if (patch.title !== undefined) { const t = clean(patch.title, 300); if (!t) throw badInput("title cannot be empty"); if (isDecisionTitle(t)) throw badInput("ask the owner in chat instead of putting the question in a card title"); changes.title = t; }
    if (patch.detail !== undefined) changes.detail = clean(patch.detail, 20000) || "";
    if (patch.lane !== undefined) {
      if (!LANES.includes(patch.lane)) throw badInput(`lane must be one of ${LANES.join(", ")}`);
      changes.lane = patch.lane;
      changes.closed_at = patch.lane === "done" ? (row.closed_at || iso()) : null;
    }
    if (patch.impact !== undefined) { if (!IMPACTS.includes(patch.impact)) throw badInput(`impact must be one of ${IMPACTS.join(", ")}`); changes.impact = patch.impact; }
    if (patch.kind !== undefined) changes.kind = normalizeKind(patch.kind);
    if (patch.area !== undefined) changes.area = patch.area ? areaFor(patch.product ? resolveProduct(patch.product) : row.product, patch.area) : null;
    if (patch.class !== undefined) changes.class = patch.class ? classFor(patch.class) : null;
    if (patch.parent_id !== undefined) {
      const p = patch.parent_id ? resolveId(patch.parent_id) : null;
      if (p === realId) throw badInput("a card cannot be its own parent");
      changes.parent_id = p;
    }
    if (patch.needs_owner !== undefined) changes.needs_owner = patch.needs_owner ? 1 : 0;
    if (patch.assigned_to !== undefined) changes.assigned_to = normalizeActor(clean(patch.assigned_to, 120)) || clean(patch.assigned_to, 120);
    // Moving a card into Now requires an owner: default to the acting agent so
    // cards never enter Now owned by nobody and bounce back to Next unowned.
    if (changes.lane === "now" && row.lane !== "now" && row.kind !== "monitor") {
      const effectiveOwner = changes.assigned_to !== undefined ? changes.assigned_to : row.assigned_to;
      if (!effectiveOwner) {
        if (actor && actor !== "unnamed") {
          changes.assigned_to = actor;
        } else {
          throw badInput("moving a card to now requires assigned_to or a named actor");
        }
      }
      checkWip(changes.assigned_to || row.assigned_to, { force: patch.force, exceptId: realId });
    }
    if (patch.evidence_url !== undefined) changes.evidence_url = checkUrl(patch.evidence_url, "evidence_url");
    if (patch.progress_summary !== undefined) { changes.progress_summary = clean(patch.progress_summary, 4000) || ""; changes.last_progress_at = iso(); }
    if (patch.product !== undefined) changes.product = resolveProduct(patch.product);
    // Moving a card into Now is its assignee saying they are on it.
    if (changes.lane === "now" && row.lane !== "now") changes.last_progress_at = iso();
    if (patch.ticket !== undefined || patch.tickets !== undefined || patch.ticket_role !== undefined || changes.title !== undefined || changes.detail !== undefined) {
      const link = ticketLinkFor(patch, changes.title ?? row.title, changes.detail ?? row.detail, row);
      const refs = JSON.stringify(link.refs);
      if (refs !== (row.ticket_refs || "[]") || link.role !== row.ticket_role || link.source !== row.ticket_link || (link.by || null) !== (row.ticket_role_by || null)) {
        changes.ticket_refs = refs; changes.ticket_role = link.role; changes.ticket_link = link.source; changes.ticket_role_by = link.by;
      }
    }
    if (patch.pull_request !== undefined) {
      const prs = sources.normalizePullRequests(patch.pull_request);
      changes.pr_refs = JSON.stringify(prs);
      changes.pr_link = prs.length ? "explicit" : null;
    }
    if (patch.still_owed !== undefined) changes.owed_after_merge = clean(patch.still_owed, 200);
    if (patch.alert_key !== undefined) {
      const key = sources.alertKeyFor(patch.alert_key);
      changes.alert_key = key;
      changes.alert_check = key ? sources.checkFor(patch.alert_check ?? row.alert_check) : null;
      changes.alert_link = key ? "explicit" : null;
      if (key && !row.alert_last_at) changes.alert_last_at = iso();
    } else if (patch.alert_check !== undefined) {
      if (!row.alert_key) throw badInput("alert_check needs an alert_key on the card");
      changes.alert_check = sources.checkFor(patch.alert_check);
    }
    if (patch.github !== undefined) {
      const github = patch.github ? parseGithubRef(patch.github) : null;
      if (github) {
        const other = db.prepare("SELECT id FROM kanban_items WHERE github_repo = ? AND github_number = ? AND id != ?").get(github.repo, github.number, realId);
        if (other) throw badInput(`${github.repo}#${github.number} is already item ${other.id}`);
      }
      changes.github_repo = github?.repo || null;
      changes.github_number = github?.number || null;
      changes.github_url = github?.url || null;
      changes.github_state = github ? (row.github_repo === github.repo && row.github_number === github.number ? row.github_state : "open") : null;
    }
    // Touching an item is the review the stale flag asks for; `stale: true`
    // re-flags explicitly.
    changes.stale_flagged_at = patch.stale === true ? iso() : null;
    const stamp = iso();
    changes.updated_at = stamp;
    const described = Object.keys(changes).filter((k) => !["updated_at", "closed_at", "stale_flagged_at", "last_progress_at", "github_number", "github_url", "github_state"].includes(k))
      .filter((k) => !["ticket_role", "ticket_role_by", "ticket_link", "pr_link", "alert_check", "alert_link", "alert_last_at"].includes(k))
      .map((k) => (k === "lane" ? `lane ${row.lane} -> ${changes.lane}` : k === "needs_owner" ? `needs_owner ${changes.needs_owner ? "on" : "off"}` : k === "github_repo" ? "github link"
        : k === "ticket_refs" ? (changes.ticket_refs === "[]" ? "ticket link removed" : `ticket link: ${describeLink({ refs: parseTicketRefs(changes.ticket_refs), role: changes.ticket_role })}`)
        : k === "pr_refs" ? (changes.pr_refs === "[]" ? "pull request link removed" : `work of ${prLabel(sources.parsePrRefs(changes.pr_refs))}`)
        : k === "owed_after_merge" ? (changes.owed_after_merge ? `still owed after merge: ${changes.owed_after_merge}` : "still owed cleared")
        : k === "alert_key" ? (changes.alert_key ? `raised by alert ${changes.alert_key}` : "alert link removed") : k));
    if (patch.alert_check !== undefined && patch.alert_key === undefined) described.push(`alert check: ${changes.alert_check}`);
    if (patch.stale !== undefined) described.push(patch.stale ? "flagged stale" : "stale cleared");
    db.transaction(() => {
      const keys = Object.keys(changes);
      db.prepare(`UPDATE kanban_items SET ${keys.map((k) => `${k} = @${k}`).join(", ")} WHERE id = @id`).run({ ...changes, id: realId });
      logEvent({ item_id: realId, product: changes.product || row.product, event_type: changes.lane && changes.lane !== row.lane ? "moved" : "updated", actor, summary: described.join(", ") || "touched", created_at: stamp });
    })();
    return get(realId, { events: 5 });
  }

  function report(input) {
    // Keir's repeat counts go to the counter list; the card is not touched.
    let obs = counterFromReport(input || {}, input && input.actor);
    // A spike reported on a "new" or "regressed" failure card that is still
    // on the board updates that card: it is an alert someone is meant to see.
    if (obs && obs.family === "failure_alert" && obs.card_id) {
      const row = rowById(obs.card_id);
      if (row && row.lane !== "done" && /^Keir failures? (?:new|regressed)\b/.test(row.title)) obs = null;
    }
    if (obs) {
      const result = counters.record(obs);
      return { duplicate: false, counted: true, signature: obs.signature, added: result.added,
        note: `Recorded in the counter list as ${obs.signature}; counter reports no longer update board cards.`, counter: result.counter };
    }
    return db.transaction(() => recordReport(input)).immediate();
  }

  function recordReport({ id, event, summary, evidence_url = null, actor = "agent", idempotency_key = null, no_evidence_reason = null, force = false, ticket, tickets, ticket_role, pull_request, still_owed }) {
    if (!REPORT_EVENTS.includes(event)) throw badInput(`event must be one of ${REPORT_EVENTS.join(", ")}`);
    actor = normalizeActor(actor) || "unnamed";
    let text = clean(summary, 4000);
    if (!text) throw badInput("summary is required");
    const realId = resolveId(id);
    const current = rowById(realId);
    if (event === "started" && current.assigned_to && current.assigned_to !== actor && !force) {
      const error = new Error("This task is already assigned; coordinate a handoff with its owner");
      error.status = 409;
      throw error;
    }
    // Monitors are always-on processes: a heartbeat updates the card's status
    // and leaves at most one history event an hour.
    if (current.kind === "monitor" && event === "progress") {
      const stamp = iso();
      db.prepare("UPDATE kanban_items SET progress_summary = ?, last_progress_at = ?, updated_at = ?, stale_flagged_at = NULL WHERE id = ?").run(text, stamp, stamp, realId);
      const last = db.prepare("SELECT created_at FROM kanban_events WHERE item_id = ? AND event_type = 'heartbeat' ORDER BY created_at DESC, id DESC LIMIT 1").get(realId);
      if (!last || Date.parse(stamp) - Date.parse(last.created_at) >= MONITOR_EVENT_EVERY_MS) {
        logEvent({ item_id: realId, product: current.product, event_type: "heartbeat", actor, summary: looksLikeJson(text) ? "Status updated" : text.slice(0, 400), created_at: stamp });
      }
      return { duplicate: false, monitor: true, item: get(realId, { events: 3 }) };
    }
    if (looksLikeJson(text)) throw badInput("summary is read by people: write a plain sentence about what changed, not a JSON status dump");
    if (event === "started") checkWip(actor, { force, exceptId: realId });
    if (event === "completed" && !clean(evidence_url, 2000) && !WIP_EXEMPT.test(actor)) {
      const reason = clean(no_evidence_reason, 300);
      if (!reason) throw badInput("completed needs evidence_url (PR, deploy, report) or no_evidence_reason saying why there is none");
      text = `${text} (No evidence link: ${reason})`.slice(0, 4000);
    }
    const key = clean(idempotency_key, 200);
    if (key) {
      const seen = db.prepare("SELECT item_id FROM kanban_events WHERE idempotency_key = ?").get(key);
      if (seen) return { duplicate: true, item: get(seen.item_id, { events: 5 }) };
    }
    const evidence = checkUrl(evidence_url, "evidence_url");
    const row = current;
    const stamp = iso();
    const set = { updated_at: stamp, stale_flagged_at: null, progress_summary: text, last_progress_at: stamp };
    if (evidence) set.evidence_url = evidence;
    if (event === "started") { set.lane = "now"; set.assigned_to = actor; set.closed_at = null; }
    if (event === "blocked") set.lane = "blocked";
    if (event === "decision_requested") set.needs_owner = 1;
    if (event === "completed") { set.lane = "done"; set.closed_at = stamp; set.needs_owner = 0; }
    let linkNote = "";
    if (ticket !== undefined || tickets !== undefined || ticket_role !== undefined) {
      const link = ticketLinkFor({ ticket, tickets, ticket_role }, row.title, row.detail, row);
      set.ticket_refs = JSON.stringify(link.refs); set.ticket_role = link.role; set.ticket_link = link.source; set.ticket_role_by = link.by;
      if (link.refs.length) linkNote = ` [${describeLink(link)}]`;
    }
    if (pull_request !== undefined) {
      const prs = sources.normalizePullRequests(pull_request);
      set.pr_refs = JSON.stringify(prs); set.pr_link = prs.length ? "explicit" : null;
      if (prs.length) linkNote += ` [work of ${prLabel(prs)}]`;
    }
    if (still_owed !== undefined) {
      set.owed_after_merge = clean(still_owed, 200);
      if (set.owed_after_merge) linkNote += ` [still owed after merge: ${set.owed_after_merge}]`;
    }
    db.transaction(() => {
      const keys = Object.keys(set);
      db.prepare(`UPDATE kanban_items SET ${keys.map((k) => `${k} = @${k}`).join(", ")} WHERE id = @id`).run({ ...set, id: realId });
      logEvent({ item_id: realId, product: row.product, event_type: event, actor, summary: `${text}${linkNote}`.slice(0, 4000), evidence_url: evidence, idempotency_key: key, created_at: stamp });
    })();
    return { duplicate: false, item: get(realId, { events: 5 }) };
  }

  // Restricted collaboration uses the authenticated identity, never a supplied
  // assignee. IMMEDIATE keeps the ownership check and mutation atomic across
  // the dashboard, MCP and sync processes sharing this SQLite file.
  function collaborate({ id, action, summary, evidence_url, actor }) {
    actor = normalizeActor(actor);
    if (!actor) throw badInput("A signed-in identity is required");
    if (!["claim", "release", "progress", "blocked", "resume", "completed"].includes(action))
      throw badInput("Unknown collaboration action");
    return db.transaction(() => {
      const row = rowById(resolveId(id));
      const reject = (message, status = 409) => { const error = new Error(message); error.status = status; throw error; };
      if (row.kind === "monitor" || row.lane === "done") reject("This task is not available for collaboration");
      if (action === "claim") {
        if (row.assigned_to && row.assigned_to !== actor) reject("This task is already assigned; coordinate a handoff with its owner");
        return report({ id: row.id, event: "started", summary: summary || "Claimed task", actor });
      }
      if (row.assigned_to !== actor) reject("Claim this task before updating it", 403);
      if (action === "release") {
        report({ id: row.id, event: "progress", summary, evidence_url, actor });
        return { item: update(row.id, { lane: "inbox", assigned_to: "" }, { actor }) };
      }
      return report({ id: row.id, event: action === "resume" ? "started" : action, summary, evidence_url, actor });
    }).immediate();
  }

  // What an agent (or person) needs at the start of work, short: your own
  // cards, what is ready to pick up, what is blocked, what is in progress,
  // and what shipped. Monitors are one line each.
  function brief({ product, limit = 10, actor = null } = {}) {
    const slug = product ? resolveProduct(product) : null;
    const me = normalizeActor(actor);
    const compactLimit = Math.min(limit, 5);
    const pick = (opts) => list({ ...opts, product: slug || undefined, include_monitors: false, limit }).items.map(line);
    const line = (it) => ({ id: it.id, title: it.title, product: it.product, lane: it.lane, owner: it.assigned_to, impact: it.impact,
      age_days: it.age_days, stale: it.stale, ...(it.activity ? { activity: it.stale_reason } : {}), progress: looksLikeJson(it.progress_summary) ? "" : String(it.progress_summary || "").slice(0, 160), github: it.github ? `${it.github.repo}#${it.github.number}` : null,
      ...(it.tickets.length ? { tickets: it.tickets, ticket_role: it.ticket_role, closes_with_ticket: it.closes_with_ticket, last_progress_at: it.last_progress_at } : {}) });
    const count = (where, ...params) => db.prepare(`SELECT COUNT(*) AS n FROM kanban_items WHERE ${where} AND kind != 'monitor' ${slug ? "AND product = ?" : ""}`).get(...params, ...(slug ? [slug] : [])).n;
    const since3 = new Date(now().getTime() - 3 * DAY_MS).toISOString();
    const stamp = iso();
    const scoped = slug ? "AND e.product = ?" : "";
    const sp = slug ? [slug] : [];
    const readyRows = db.prepare(`SELECT * FROM kanban_items
      WHERE lane IN ('next', 'inbox') AND kind != 'monitor' AND alert_key IS NULL AND (assigned_to IS NULL OR assigned_to = '')
      ${slug ? "AND product = ?" : ""}
      ORDER BY CASE impact WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END,
        CASE lane WHEN 'next' THEN 0 ELSE 1 END, updated_at DESC
      LIMIT ?`).all(...sp, Math.min(limit, 8));
    const ready = readyRows.map((row) => line(present(row)));
    return {
      scope: slug || "all products",
      generated_at: stamp,
      rules: `Check ready first and claim matching work instead of duplicating it. Add with start:true (plus actor) only for multi-step or queued work; skip the board for trivial fixes under 15 minutes. Link ticket (ticket_role own only if purely the ticket), pull_request (with still_owed if post-merge work remains), or alert_key so cards close automatically. Cap: ${WIP_CAP} cards in progress per actor; quiet ${ACTIVITY_HOURS}h/${RELEASE_DAYS}d cards release to Next. Ask the owner in chat, never in a card.`,
      lanes: laneHealth(slug),
      counts: {
        now: count("lane = 'now'"), next: count("lane = 'next'"), blocked: count("lane = 'blocked'"),
        inbox: count("lane = 'inbox'"), backlog: count("lane = 'backlog'"), stale: count(`lane != 'done' AND ${STALE_SQL}`, stamp, stamp),
        still_owed: count("lane != 'done' AND title LIKE 'Still owed%'"),
        shipped_3d: count("lane = 'done' AND closed_at >= ?", since3),
      },
      ...(me ? { mine: list({ assigned_to: me, product: slug || undefined, include_monitors: false, limit }).items.filter((it) => it.lane !== "done").map(line) } : {}),
      ready,
      released: db.prepare(`SELECT e.item_id AS id, i.title, e.summary, e.created_at FROM kanban_events e JOIN kanban_items i ON i.id = e.item_id
        WHERE e.event_type = 'released' AND e.created_at >= ? ${scoped} ORDER BY e.created_at DESC LIMIT ?`).all(since3, ...sp, compactLimit),
      blocked: pick({ lane: "blocked" }),
      now: pick({ lane: "now" }),
      next: pick({ lane: "next" }),
      shipped: db.prepare(`SELECT id, title, product, evidence_url, closed_at FROM kanban_items WHERE lane = 'done' AND closed_at >= ? ${slug ? "AND product = ?" : ""} ORDER BY closed_at DESC LIMIT ?`).all(since3, ...sp, compactLimit),
      monitors: db.prepare("SELECT id, title, last_progress_at FROM kanban_items WHERE kind = 'monitor' AND lane != 'done' ORDER BY title").all()
        .map((m) => ({
          id: m.id,
          title: m.title,
          last_heartbeat: m.last_progress_at,
          stale: !m.last_progress_at || (now().getTime() - Date.parse(m.last_progress_at)) > STALE_DAYS * DAY_MS,
        })),
      stale_monitors: db.prepare("SELECT id, title, assigned_to, last_progress_at, updated_at FROM kanban_items WHERE kind = 'monitor' AND lane != 'done' ORDER BY COALESCE(last_progress_at, updated_at) ASC").all()
        .filter((m) => !m.last_progress_at || (now().getTime() - Date.parse(m.last_progress_at)) > STALE_DAYS * DAY_MS)
        .map((m) => ({ id: m.id, title: m.title, owner: m.assigned_to || null, last_heartbeat: m.last_progress_at })),
      recent: db.prepare(`SELECT e.item_id, i.title, e.product, e.event_type, e.actor, e.summary, e.evidence_url, e.created_at
        FROM kanban_events e LEFT JOIN kanban_items i ON i.id = e.item_id
        WHERE e.event_type IN ('started','progress','blocked','completed','released') AND (i.kind IS NULL OR i.kind != 'monitor') ${scoped}
        ORDER BY e.created_at DESC, e.id DESC LIMIT ?`).all(...sp, compactLimit)
        .map((e) => ({ ...e, summary: looksLikeJson(e.summary) ? "" : String(e.summary || "").slice(0, 200) })),
    };
  }

  // Daily hygiene, safe to run often: release quiet Now cards, move unowned
  // Next cards to the inbox, expire stale alerts and untouched local backlog/inbox,
  // and fold kind synonyms into the fixed vocabulary.
  function maintain({ releaseDays = RELEASE_DAYS, expireDays = EXPIRE_DAYS, inboxAfterDays = INBOX_AFTER_DAYS,
    releasedInboxDays = NEXT_UNOWNED_DAYS, alertExpireDays = ALERT_EXPIRE_DAYS, inboxExpireDays = INBOX_EXPIRE_DAYS } = {}) {
    const at = now().getTime();
    const stamp = iso();
    const before = (days) => new Date(at - days * DAY_MS).toISOString();
    const out = { released: 0, inboxed: 0, expired: 0, kinds: 0, monitors: 0 };
    db.transaction(() => {
      // Do not auto-flip active high-progress work cards to kind='monitor':
      // doing so hides real projects from kanban_brief counts and disables
      // auto-release. Monitors must be created explicitly with kind='monitor'.
      for (const row of db.prepare("SELECT * FROM kanban_items WHERE lane = 'now' AND kind != 'monitor' AND updated_at < ?").all(before(releaseDays))) {
        db.prepare("UPDATE kanban_items SET lane = 'next', assigned_to = NULL, updated_at = ?, stale_flagged_at = NULL WHERE id = ?").run(stamp, row.id);
        logEvent({ item_id: row.id, product: row.product, event_type: "released", actor: "system",
          summary: `No update for ${releaseDays}+ days; released from ${row.assigned_to || "nobody"} back to Next.`, created_at: stamp });
        out.released += 1;
      }
      const touched = "SELECT 1 FROM kanban_events e WHERE e.item_id = kanban_items.id AND e.event_type IN ('started','progress','blocked','completed','released')";
      for (const row of db.prepare(`SELECT id, product FROM kanban_items WHERE lane = 'next' AND kind != 'monitor' AND (assigned_to IS NULL OR assigned_to = '') AND created_at < ? AND NOT EXISTS (${touched})`).all(before(inboxAfterDays))) {
        db.prepare("UPDATE kanban_items SET lane = 'inbox', updated_at = ? WHERE id = ?").run(stamp, row.id);
        logEvent({ item_id: row.id, product: row.product, event_type: "moved", actor: "system", summary: "lane next -> inbox (no owner, never picked up)", created_at: stamp });
        out.inboxed += 1;
      }
      for (const row of db.prepare(`SELECT id, product FROM kanban_items WHERE lane = 'next' AND kind != 'monitor' AND (assigned_to IS NULL OR assigned_to = '') AND updated_at < ? AND EXISTS (${touched})`).all(before(releasedInboxDays))) {
        db.prepare("UPDATE kanban_items SET lane = 'inbox', updated_at = ? WHERE id = ?").run(stamp, row.id);
        logEvent({ item_id: row.id, product: row.product, event_type: "moved", actor: "system", summary: `lane next -> inbox (unowned and quiet for ${releasedInboxDays}+ days)`, created_at: stamp });
        out.inboxed += 1;
      }
      for (const row of db.prepare("SELECT id, product FROM kanban_items WHERE lane IN ('inbox', 'backlog') AND kind != 'monitor' AND alert_key IS NOT NULL AND updated_at < ?").all(before(alertExpireDays))) {
        db.prepare("UPDATE kanban_items SET lane = 'done', closed_at = ?, updated_at = ? WHERE id = ?").run(stamp, stamp, row.id);
        logEvent({ item_id: row.id, product: row.product, event_type: "expired", actor: "system", summary: `Alert untouched for ${alertExpireDays}+ days; closed. Reopen by moving it to a lane.`, created_at: stamp });
        out.expired += 1;
      }
      for (const row of db.prepare("SELECT id, product FROM kanban_items WHERE lane = 'inbox' AND source = 'local' AND alert_key IS NULL AND kind != 'monitor' AND (class IS NULL OR class != 'project') AND (assigned_to IS NULL OR assigned_to = '') AND updated_at < ?").all(before(inboxExpireDays))) {
        db.prepare("UPDATE kanban_items SET lane = 'done', closed_at = ?, updated_at = ? WHERE id = ?").run(stamp, stamp, row.id);
        logEvent({ item_id: row.id, product: row.product, event_type: "expired", actor: "system", summary: `Inbox card untouched for ${inboxExpireDays}+ days; closed. Reopen by moving it to a lane.`, created_at: stamp });
        out.expired += 1;
      }
      for (const row of db.prepare("SELECT id, product FROM kanban_items WHERE lane = 'backlog' AND source = 'local' AND updated_at < ?").all(before(expireDays))) {
        db.prepare("UPDATE kanban_items SET lane = 'done', closed_at = ?, updated_at = ? WHERE id = ?").run(stamp, stamp, row.id);
        logEvent({ item_id: row.id, product: row.product, event_type: "expired", actor: "system", summary: `Untouched for ${expireDays}+ days; closed. Reopen by moving it to a lane.`, created_at: stamp });
        out.expired += 1;
      }
      for (const row of db.prepare("SELECT id, kind FROM kanban_items WHERE lane != 'done'").all()) {
        const k = normalizeKind(row.kind);
        if (k !== row.kind) { db.prepare("UPDATE kanban_items SET kind = ? WHERE id = ?").run(k, row.id); out.kinds += 1; }
      }
    })();
    return out;
  }

  // ── Cards follow their sources ───────────────────────────────────────────
  // Ticket numbers whose status the reconcile pass needs: every ticket named
  // by an open card, plus tickets whose cards this pass closed recently (to
  // notice a reopened ticket).
  function ticketNumbersToCheck({ reopenWindowDays = 30 } = {}) {
    const numbers = new Set();
    for (const row of db.prepare("SELECT ticket_refs FROM kanban_items WHERE lane != 'done' AND kind != 'monitor' AND ticket_refs IS NOT NULL AND ticket_refs != '[]'").all())
      for (const n of parseTicketRefs(row.ticket_refs)) numbers.add(n);
    const since = new Date(now().getTime() - reopenWindowDays * DAY_MS).toISOString();
    for (const row of db.prepare("SELECT i.ticket_refs FROM kanban_events e JOIN kanban_items i ON i.id = e.item_id WHERE e.event_type = 'source_closed' AND e.idempotency_key LIKE 'src:%:ticket:close:%' AND e.created_at >= ?").all(since))
      for (const n of parseTicketRefs(row.ticket_refs)) numbers.add(n);
    return [...numbers].sort((a, b) => a - b);
  }
  // Pull requests named by open cards. A card linked to a GitHub issue
  // follows that issue through the GitHub sync instead.
  function pullRequestsToCheck() {
    const seen = new Map();
    for (const row of db.prepare("SELECT pr_refs FROM kanban_items WHERE lane != 'done' AND kind != 'monitor' AND github_repo IS NULL AND pr_refs IS NOT NULL AND pr_refs != '[]'").all())
      for (const r of sources.parsePrRefs(row.pr_refs)) seen.set(sources.prKey(r), r);
    return [...seen.values()];
  }
  // Open alert cards with a check, each with the time its alert was last reported.
  function alertsToCheck() {
    return db.prepare("SELECT id, alert_key, alert_check, alert_last_at, created_at FROM kanban_items WHERE lane != 'done' AND kind != 'monitor' AND alert_key IS NOT NULL AND alert_check IS NOT NULL ORDER BY id").all()
      .map((r) => ({ id: r.id, key: r.alert_key, check: r.alert_check, since: r.alert_last_at || r.created_at }));
  }

  // One pass that makes cards agree with what they were raised from.
  //
  // statuses: Map(ticket number -> { state: open | closed | unknown, closed_at,
  //   merged_into, resolution }); ticketsReadable false skips ticket rules.
  // prStates: Map("owner/repo#N" -> { state: open | merged | closed | unknown,
  //   merged_at, closed_at, merge_commit }); prsReadable false skips them.
  // alertStates: Map(card id -> { state: clear | firing | unknown, cleared_at,
  //   how }); alertsReadable false skips them.
  // A source missing from its map, or unknown, is never acted on.
  // dryRun: report what would change, change nothing.
  // limit: at most this many cards changed per run; the rest wait.
  //
  // Rules (owner, 2026-11-21), every one logged on the card as a source_*
  // event whose summary names the source and what happened to the card:
  // - ticket: a card that is the ticket's own status or question (explicit
  //   ticket_role own, or an own form) closes when every ticket it names is
  //   closed; any other card is a follow-up: it stays open, relabelled
  //   "Follow-up from closed ticket N", and loses an assignee quiet for a
  //   day; a ticket merged into another moves the card's link to the target
  //   (never closes it); a reopened ticket reopens the most recent card this
  //   pass closed for it.
  // - pull request: merged -> the card completes only when it was filed as
  //   that one pull request's card (explicit link to exactly one) and says no
  //   work is owed after the merge (still_owed, or its title, detail or
  //   latest progress naming a release, a migration, work still open, a next
  //   phase or another pull request); otherwise it is relabelled "Still owed
  //   after PR #N merged (...)" and loses a quiet assignee; closed without merging -> back to the inbox, unassigned,
  //   since the work did not land.
  // - alert: the condition cleared -> the card completes (a card someone has
  //   reported work on since the alert keeps going, noted).
  // - a Now card whose assignee has been quiet for a day moves to Next,
  //   unassigned. This rule reads no source, so it always runs.
  // Idempotency keys tie each change to the card and the source's closure, so
  // a second run changes nothing and a person reopening a card is respected.
  function reconcile({ statuses = new Map(), ticketsReadable = true, prStates = new Map(), prsReadable = false, alertStates = new Map(), alertsReadable = false,
    dryRun = false, limit = RECONCILE_LIMIT, actor = "source-sync" } = {}) {
    const at = now().getTime();
    const stamp = iso();
    const max = Math.min(Math.max(Number(limit) || RECONCILE_LIMIT, 1), 500);
    const plans = [];
    const touched = new Set();
    let deferred = 0;
    const skippedUnknown = new Set();
    const skippedPrs = new Set();
    const skippedAlerts = new Set();
    const keyUsed = db.prepare("SELECT 1 FROM kanban_events WHERE idempotency_key = ?");
    const pick = (map, k) => (map instanceof Map ? map.get(k) : map ? map[k] : undefined);
    const statusOf = (n) => {
      const st = pick(statuses, n);
      return st && (st.state === "open" || st.state === "closed") ? st : null;
    };
    const live = (row) => { const a = activityAt(row); return a != null && at - a < ACTIVITY_HOURS * HOUR_MS; };
    const quietFor = (row) => { const a = activityAt(row); return a == null ? "a long time" : `${Math.floor((at - a) / HOUR_MS)} hours`; };
    const plan = (p) => {
      if (touched.has(p.id)) return false; // one change per card per run
      if (plans.length >= max) { deferred += 1; return false; }
      p.expect = rowById(p.id).updated_at;
      plans.push(p); touched.add(p.id); return true;
    };
    const day = (v) => shortDay(v, at);
    // Drop an assignee only once quiet past RELEASE_DAYS (never unassigns
    // overnight pauses); a Now card also moves to Next.
    const releaseQuiet = (row, set, notes) => {
      const lastAt = row.last_progress_at || row.updated_at || row.created_at;
      const idleMs = at - Date.parse(lastAt);
      if (row.assigned_to && !live(row) && idleMs >= RELEASE_DAYS * DAY_MS) {
        set.assigned_to = null;
        notes.push(`${row.assigned_to} unassigned (nothing reported for ${quietFor(row)})`);
        if (row.lane === "now") { set.lane = "next"; notes.push("moved from Now to Next"); }
      }
    };
    const done = () => ({ lane: "done", closed_at: stamp, needs_owner: 0, stale_flagged_at: null, updated_at: stamp });

    // Tickets.
    if (ticketsReadable) {
      const rows = db.prepare("SELECT * FROM kanban_items WHERE lane != 'done' AND kind != 'monitor' AND ticket_refs IS NOT NULL AND ticket_refs != '[]' ORDER BY id").all();
      for (const row of rows) {
        const refs = parseTicketRefs(row.ticket_refs);
        if (!refs.length) continue;
        const known = refs.map((n) => [n, statusOf(n)]);
        // A ticket merged into another is not finished: its work continues
        // under the target. The card's link moves there (it is never closed
        // for the merge itself) and the next pass follows the target.
        const merged = known.filter(([n, st]) => st && st.merged_into != null && Number(st.merged_into) > 0 && Number(st.merged_into) !== n);
        if (merged.length) {
          const moves = merged.map(([n, st]) => [n, Number(st.merged_into)]);
          const key = `src:${row.id}:ticket:merged:${moves.map(([n, t]) => `${n}>${t}`).join(",")}`.slice(0, 200);
          if (keyUsed.get(key)) continue;
          const next = [];
          for (const n of refs) {
            const to = (moves.find(([from]) => from === n) || [])[1] || n;
            if (!next.includes(to)) next.push(to);
          }
          plan({
            id: row.id, title: row.title, action: "moved", source: "ticket", refs: refs.map(String), tickets: next,
            reason: `${moves.map(([n, t]) => `Ticket ${n} was merged into ticket ${t}${known.find(([m]) => m === n)[1].closed_at ? ` on ${day(known.find(([m]) => m === n)[1].closed_at)}` : ""}.`).join(" ")} The work continues there, so this card now follows ticket ${[...new Set(moves.map(([, t]) => t))].join(", ")} instead of closing. Its link was ticket ${refs.join(", ")}.`,
            set: { ticket_refs: JSON.stringify(next), ticket_link: "explicit", updated_at: stamp }, event: "source_moved", key,
          });
          continue;
        }
        const unknown = known.filter(([, st]) => !st).map(([n]) => n);
        if (unknown.length) { unknown.forEach((n) => skippedUnknown.add(n)); continue; }
        const closed = known.filter(([, st]) => st.state === "closed");
        if (!closed.length) continue;
        const lastClosed = closed.map(([, st]) => Date.parse(st.closed_at) || 0).reduce((a, b) => Math.max(a, b), 0);
        const filedAfter = lastClosed > 0 && Date.parse(row.created_at) > lastClosed;
        // Work reported on the card after its ticket closed is leftover work:
        // the card is kept as a follow-up rather than closed.
        const workedAfter = lastClosed > 0 && Date.parse(row.last_progress_at || "") > lastClosed;
        // Only a card that is the ticket's own status or question (caller said
        // so, or an own form) ends with the ticket; anything else, and any card
        // worked on or filed after the close, is follow-up work.
        const role = !closesWithTicket(row) || row.github_repo || filedAfter || workedAfter || followUpTitle(row.title) ? "follow_up" : "own";
        const closedLine = closed.map(([n, st]) => ticketClosedSentence(n, st, at)).join(" ");
        if (role === "own") {
          if (closed.length !== refs.length) continue; // waits for its other tickets
          const key = `src:${row.id}:ticket:close:${refs.join(",")}:${closed.map(([, st]) => st.closed_at || "").join(",")}`.slice(0, 200);
          if (keyUsed.get(key)) continue;
          plan({
            id: row.id, title: row.title, action: "completed", source: "ticket", refs: refs.map(String), tickets: refs,
            reason: `${closedLine} This card was the ${refs.length > 1 ? "tickets'" : "ticket's"} own work, so it closes with ${refs.length > 1 ? "them" : "it"}. If work remains, reopen it as a follow-up.`,
            set: done(), event: "source_closed", key,
          });
          continue;
        }
        const key = `src:${row.id}:ticket:follow:${closed.map(([n, st]) => `${n}@${st.closed_at || ""}`).join(",")}`.slice(0, 200);
        if (keyUsed.get(key)) continue;
        const set = {};
        const notes = [];
        if (!row.github_repo && !followUpTitle(row.title)) {
          const names = closed.map(([n]) => n);
          set.title = `Follow-up from closed ticket${names.length > 1 ? "s" : ""} ${names.join(", ")}: ${row.title}`.slice(0, 300);
          notes.push("relabelled as a follow-up");
        }
        releaseQuiet(row, set, notes);
        if (!Object.keys(set).length) continue; // already labelled by hand and still live: nothing to do
        set.updated_at = stamp;
        set.stale_flagged_at = null;
        if (row.ticket_role !== "follow_up") set.ticket_role = "follow_up";
        plan({
          id: row.id, title: row.title, action: "follow_up", source: "ticket", refs: refs.map(String), tickets: refs,
          reason: `${closedLine} This card stays open as follow-up work from it, not the ticket: ${notes.join("; ")}.${row.github_repo && !set.title ? " Its GitHub issue decides when it closes." : ""}`,
          set, event: "source_follow_up", key,
        });
      }

      // Reopened tickets: cards this pass closed for a ticket that is open again.
      const reopenedTickets = new Map();
      for (const ev of db.prepare(`SELECT e.id AS event_id, e.idempotency_key, i.* FROM kanban_events e JOIN kanban_items i ON i.id = e.item_id
          WHERE e.event_type = 'source_closed' AND e.idempotency_key LIKE 'src:%:ticket:close:%' ORDER BY e.id`).all()) {
        for (const n of parseTicketRefs(ev.ticket_refs)) {
          const st = statusOf(n);
          if (!st || st.state !== "open") continue;
          const key = `src:${ev.id}:ticket:reopen:${n}:${ev.event_id}`;
          if (keyUsed.get(key)) continue;
          if (!reopenedTickets.has(n)) reopenedTickets.set(n, []);
          reopenedTickets.get(n).push({ row: ev, key });
        }
      }
      for (const [n, entries] of reopenedTickets) {
        const latest = new Map();
        for (const e of entries) latest.set(e.row.id, e); // one entry per card, its latest closure
        const cards = [...latest.values()].sort((a, b) => Date.parse(b.row.created_at) - Date.parse(a.row.created_at) || b.row.id - a.row.id);
        const humanReopened = cards.some((c) => c.row.lane !== "done");
        cards.forEach((c, index) => {
          const reopen = !humanReopened && index === 0;
          plan({
            id: c.row.id, title: c.row.title, action: reopen ? "reopened" : "noted", source: "ticket", refs: [String(n)], tickets: parseTicketRefs(c.row.ticket_refs),
            reason: reopen
              ? `Ticket ${n} was reopened. This is the most recent card closed with it, so it is back in the inbox for someone to pick up.`
              : `Ticket ${n} was reopened. This card stays closed${humanReopened ? " because another card for the ticket is already open" : `; card #${cards[0].row.id} was reopened instead`}.`,
            set: reopen ? { lane: "inbox", closed_at: null, assigned_to: null, updated_at: stamp } : null,
            event: "source_reopened", key: c.key,
          });
        });
      }
    }

    // Pull requests.
    if (prsReadable) {
      const rows = db.prepare("SELECT * FROM kanban_items WHERE lane != 'done' AND kind != 'monitor' AND github_repo IS NULL AND pr_refs IS NOT NULL AND pr_refs != '[]' ORDER BY id").all();
      for (const row of rows) {
        const refs = sources.parsePrRefs(row.pr_refs);
        if (!refs.length || touched.has(row.id)) continue;
        const st = refs.map((r) => [r, pick(prStates, sources.prKey(r))]);
        const unknown = st.filter(([, p]) => !p || !["open", "merged", "closed"].includes(p.state));
        if (unknown.length) { unknown.forEach(([r]) => skippedPrs.add(sources.prKey(r))); continue; }
        if (st.some(([, p]) => p.state === "open")) continue; // not finished yet
        const merged = st.filter(([, p]) => p.state === "merged");
        const unmerged = st.filter(([, p]) => p.state === "closed");
        const name = (r) => `PR #${r.number}`;
        const mergedLine = merged.map(([r, p]) => `Pull request ${r.repo}#${r.number} was merged${p.merged_at ? ` on ${day(p.merged_at)}` : ""}${p.merge_commit ? ` (merge ${p.merge_commit})` : ""}.`).join(" ");
        const unmergedLine = unmerged.map(([r, p]) => `Pull request ${r.repo}#${r.number} was closed without merging${p.closed_at ? ` on ${day(p.closed_at)}` : ""}.`).join(" ");
        const lastAt = st.map(([, p]) => Date.parse(p.merged_at || p.closed_at) || 0).reduce((a, b) => Math.max(a, b), 0);
        const workedAfter = lastAt > 0 && Date.parse(row.last_progress_at || "") > lastAt;
        if (!merged.length) {
          const key = `src:${row.id}:pr:unmerged:${unmerged.map(([r, p]) => `${sources.prKey(r)}@${p.closed_at || ""}`).join(",")}`.slice(0, 200);
          if (keyUsed.get(key)) continue;
          // Someone reported on the card after the close: they know; note only.
          const set = workedAfter ? null : { ...(["now", "next", "blocked"].includes(row.lane) ? { lane: "inbox" } : {}), assigned_to: null, stale_flagged_at: null, updated_at: stamp };
          plan({
            id: row.id, title: row.title, action: workedAfter ? "noted" : "returned", source: "pull_request", refs: refs.map(sources.prKey),
            reason: `${unmergedLine} The work did not land, so ${workedAfter ? "this card stays where it is: work was reported on it after the close" : `this card is back in the ${set.lane || row.lane}, unassigned${row.assigned_to ? ` (was ${row.assigned_to})` : ""}, for someone to decide what happens next`}.`,
            set, event: "source_returned", key,
          });
          continue;
        }
        // A merge completes the card only when the card was filed as that one
        // pull request's card (an explicit link to exactly one) and nothing in
        // its title, detail or latest progress says more work follows. A card
        // that merely names the pull request, names several, or names another
        // one is a bigger piece of work: relabelled with what is owed, kept.
        const explicitSingle = row.pr_link === "explicit" && refs.length === 1;
        const other = sources.otherPullRequestNamed([row.progress_summary, row.title, row.detail], refs);
        const owed = row.owed_after_merge || sources.owedAfterMerge(row.progress_summary, row.title, row.detail)
          || (other ? `PR #${other}` : null) || (explicitSingle ? null : "check what remains");
        const notOwnCard = explicitSingle ? "" : refs.length > 1
          ? " The card names several pull requests, so one merge does not finish it."
          : " The card was not filed as this pull request's card (it only names it), so the merge does not finish it.";
        const mergeKey = merged.map(([r, p]) => `${sources.prKey(r)}@${p.merged_at || ""}`).join(",");
        if (owed) {
          const key = `src:${row.id}:pr:owed:${mergeKey}`.slice(0, 200);
          if (keyUsed.get(key)) continue;
          const set = {};
          const notes = [];
          if (!sources.OWED_TITLE_RE.test(row.title)) {
            set.title = `Still owed after ${merged.map(([r]) => name(r)).join(", ")} merged (${owed}): ${row.title}`.slice(0, 300);
            notes.push("relabelled with what is still owed");
          }
          releaseQuiet(row, set, notes);
          const tail = notes.length ? notes.join("; ") : "nothing else changed";
          if (Object.keys(set).length) { set.updated_at = stamp; set.stale_flagged_at = null; }
          plan({
            id: row.id, title: row.title, action: "follow_up", source: "pull_request", refs: refs.map(sources.prKey),
            reason: `${mergedLine}${unmergedLine ? ` ${unmergedLine}` : ""}${notOwnCard}${owed === "check what remains" ? ` It stays open: ${tail}. Complete it with work_report when what remains is done.` : ` The card says work remains after the merge: ${owed}. It stays open for that work: ${tail}. Complete it with work_report when the ${owed} is done.`}`,
            set: Object.keys(set).length ? set : null, event: "source_follow_up", key,
          });
          continue;
        }
        const key = `src:${row.id}:pr:merged:${mergeKey}`.slice(0, 200);
        if (keyUsed.get(key)) continue;
        plan({
          id: row.id, title: row.title, action: "completed", source: "pull_request", refs: refs.map(sources.prKey),
          reason: `${mergedLine}${unmergedLine ? ` ${unmergedLine}` : ""} This card was its work, so it closes with it. If work remains, reopen it and set still_owed.`,
          set: done(), event: "source_closed", key,
        });
      }
    }

    // Alerts.
    if (alertsReadable) {
      const rows = db.prepare("SELECT * FROM kanban_items WHERE lane != 'done' AND kind != 'monitor' AND alert_key IS NOT NULL AND alert_check IS NOT NULL ORDER BY id").all();
      for (const row of rows) {
        if (touched.has(row.id)) continue;
        const st = pick(alertStates, row.id);
        if (!st || st.state === "unknown") { skippedAlerts.add(row.alert_key); continue; }
        if (st.state !== "clear") continue;
        const cleared = `Alert ${row.alert_key} cleared: ${st.how || "its check passed"}.`;
        // Someone reported work on the card after the alert: keep it, noted.
        const worked = Date.parse(row.last_progress_at || "") > (Date.parse(row.alert_last_at || row.created_at) || 0);
        if (worked) {
          const key = `src:${row.id}:alert:worked:${row.alert_key}@${st.cleared_at || ""}`.slice(0, 200);
          if (keyUsed.get(key)) continue;
          const set = {};
          const notes = [];
          releaseQuiet(row, set, notes);
          if (Object.keys(set).length) { set.updated_at = stamp; set.stale_flagged_at = null; }
          plan({
            id: row.id, title: row.title, action: "follow_up", source: "alert", refs: [row.alert_key],
            reason: `${cleared} Work was reported on this card after the alert, so it stays open for that work${notes.length ? `: ${notes.join("; ")}` : ""}.`,
            set: Object.keys(set).length ? set : null, event: "source_follow_up", key,
          });
          continue;
        }
        // A hold cleared by its pull request merging can still leave work: the
        // auto-promoter's "adds a data migration" hold says the migration is
        // run by hand after deploy. That card stays, relabelled, like a
        // pull request card with work still owed.
        const owed = st.merged_pr ? sources.owedAfterMerge(row.progress_summary, row.detail) : null;
        if (owed) {
          const key = `src:${row.id}:alert:owed:${row.alert_key}@${st.cleared_at || ""}`.slice(0, 200);
          if (keyUsed.get(key)) continue;
          const set = {};
          const notes = [];
          if (!sources.OWED_TITLE_RE.test(row.title)) {
            set.title = `Still owed after PR #${st.merged_pr} merged (${owed}): ${row.title}`.slice(0, 300);
            notes.push("relabelled with what is still owed");
          }
          releaseQuiet(row, set, notes);
          if (Object.keys(set).length) { set.updated_at = stamp; set.stale_flagged_at = null; }
          plan({
            id: row.id, title: row.title, action: "follow_up", source: "alert", refs: [row.alert_key],
            reason: `${cleared} The card says work follows the merge: ${owed}. It stays open for that work${notes.length ? `: ${notes.join("; ")}` : ""}. Complete it with work_report when the ${owed} is done.`,
            set: Object.keys(set).length ? set : null, event: "source_follow_up", key,
          });
          continue;
        }
        const key = `src:${row.id}:alert:clear:${row.alert_key}@${st.cleared_at || ""}`.slice(0, 200);
        if (keyUsed.get(key)) continue;
        plan({
          id: row.id, title: row.title, action: "completed", source: "alert", refs: [row.alert_key],
          reason: `${cleared} This card was raised by the alert, so it closes with it. If the monitor reports the same condition within ${ALERT_REOPEN_HOURS} hours, this card reopens instead of a new one being filed.`,
          set: done(), event: "source_closed", key,
        });
      }
    }

    // "Assigned" means a live session.
    for (const row of db.prepare(`SELECT * FROM kanban_items WHERE lane = 'now' AND kind != 'monitor' AND assigned_to IS NOT NULL AND assigned_to != '' ORDER BY id`).all()) {
      if (touched.has(row.id) || live(row)) continue;
      plan({
        id: row.id, title: row.title, action: "released", source: null, refs: [], tickets: parseTicketRefs(row.ticket_refs),
        reason: `No recent activity: ${row.assigned_to} has reported nothing for ${quietFor(row)}. Moved from Now to Next and unassigned; send work_report started to pick it up again.`,
        set: { lane: "next", assigned_to: null, stale_flagged_at: null, updated_at: stamp },
        event: "released", key: null,
      });
    }

    if (!dryRun && plans.length) {
      const apply = db.transaction(() => {
        for (const p of plans) {
          if (p.key && keyUsed.get(p.key)) continue;
          const row = rowById(p.id);
          // Changed by someone else since this pass looked: leave it for the next pass.
          if (!row || row.updated_at !== p.expect) { p.skipped = true; continue; }
          if (p.set) {
            const keys = Object.keys(p.set);
            db.prepare(`UPDATE kanban_items SET ${keys.map((k) => `${k} = @${k}`).join(", ")} WHERE id = @id`).run({ ...p.set, id: p.id });
          }
          const before = p.set && p.set.title ? ` Title was: "${row.title}".` : "";
          const was = p.set && "lane" in p.set && p.set.lane !== row.lane ? ` Lane was ${row.lane}.` : "";
          logEvent({ item_id: p.id, product: row.product, event_type: p.event, actor, summary: `${p.reason}${before}${was}`.slice(0, 4000), idempotency_key: p.key, created_at: stamp });
        }
      });
      apply.immediate();
    }
    const counts = plans.reduce((c, p) => ({ ...c, [p.action]: (c[p.action] || 0) + 1 }), {});
    const bySource = plans.reduce((c, p) => { const k = p.source || "activity"; c[k] = c[k] || {}; c[k][p.action] = (c[k][p.action] || 0) + 1; return c; }, {});
    return {
      dry_run: Boolean(dryRun), tickets_readable: Boolean(ticketsReadable), pull_requests_readable: Boolean(prsReadable), alerts_readable: Boolean(alertsReadable), generated_at: stamp,
      counts, by_source: bySource, changed: plans.filter((p) => !p.skipped).length, deferred,
      skipped_unknown_tickets: [...skippedUnknown].sort((a, b) => a - b),
      skipped_unknown_pull_requests: [...skippedPrs].sort(),
      skipped_unknown_alerts: [...skippedAlerts].sort(),
      changes: plans.map((p) => ({ id: p.id, title: p.title, action: p.action, source: p.source, refs: p.refs, ...(p.tickets ? { tickets: p.tickets } : {}), reason: p.reason,
        ...(p.set && p.set.title ? { new_title: p.set.title } : {}), ...(p.set && "lane" in p.set ? { lane: p.set.lane } : {}),
        ...(p.set && "assigned_to" in p.set ? { assigned_to: p.set.assigned_to } : {}), ...(p.skipped ? { skipped: true } : {}) })),
    };
  }
  // The first pass's name; the same single pass.
  const reconcileTickets = (opts = {}) => reconcile(opts);

  // A monitor says its condition is over: every open card for that alert
  // completes, with the same history format the reconcile pass uses.
  function clearAlert({ alert_key: alertKey, summary = "", actor = "monitor" } = {}) {
    const key = sources.alertKeyFor(alertKey);
    if (!key) throw badInput("alert_key is required");
    actor = normalizeActor(actor) || "unnamed";
    const stamp = iso();
    const rows = db.prepare("SELECT * FROM kanban_items WHERE alert_key = ? AND lane != 'done' ORDER BY id").all(key);
    const said = clean(summary, 400);
    db.transaction(() => {
      for (const row of rows) {
        db.prepare("UPDATE kanban_items SET lane = 'done', closed_at = ?, needs_owner = 0, stale_flagged_at = NULL, updated_at = ? WHERE id = ?").run(stamp, stamp, row.id);
        logEvent({ item_id: row.id, product: row.product, event_type: "source_closed", actor, idempotency_key: `src:${row.id}:alert:clear:${key}@${stamp}`.slice(0, 200),
          summary: `Alert ${key} cleared: ${said || `${actor} reported the condition is over`}. This card was raised by the alert, so it closes with it. If the monitor reports the same condition within ${ALERT_REOPEN_HOURS} hours, this card reopens. Lane was ${row.lane}.`, created_at: stamp });
      }
    })();
    return { alert_key: key, closed: rows.map((r) => ({ id: r.id, title: r.title })) };
  }

  // Lane health for brief and list: per lane, cards with no activity for
  // PARKED_DAYS and cards nobody holds.
  // Keep a record of a reconcile run (the last RUNS_KEPT are kept).
  const RUNS_KEPT = 200;
  function recordReconcileRun(result, { trigger = "timer" } = {}) {
    const { changes = [], ...summary } = result || {};
    const info = db.prepare("INSERT INTO kanban_reconcile_runs (created_at, trigger, dry_run, changed, summary, changes) VALUES (?, ?, ?, ?, ?, ?)")
      .run(iso(), String(trigger).slice(0, 40), summary.dry_run ? 1 : 0, Number(summary.changed) || 0, JSON.stringify(summary), JSON.stringify(changes.slice(0, 500)));
    db.prepare("DELETE FROM kanban_reconcile_runs WHERE id <= ?").run(Number(info.lastInsertRowid) - RUNS_KEPT);
    return Number(info.lastInsertRowid);
  }
  function reconcileRuns({ trigger = null, limit = 1, withChanges = true } = {}) {
    const rows = trigger
      ? db.prepare("SELECT * FROM kanban_reconcile_runs WHERE trigger = ? ORDER BY id DESC LIMIT ?").all(trigger, Math.min(Math.max(Number(limit) || 1, 1), 50))
      : db.prepare("SELECT * FROM kanban_reconcile_runs ORDER BY id DESC LIMIT ?").all(Math.min(Math.max(Number(limit) || 1, 1), 50));
    return rows.map((r) => ({ id: r.id, at: r.created_at, trigger: r.trigger, dry_run: Boolean(r.dry_run), changed: r.changed,
      ...JSON.parse(r.summary), ...(withChanges ? { changes: JSON.parse(r.changes) } : {}) }));
  }

  function laneHealth(slug = null) {
    const cutoff = new Date(now().getTime() - PARKED_DAYS * DAY_MS).toISOString();
    const rows = db.prepare(`SELECT lane, COUNT(*) AS cards,
        SUM(CASE WHEN MAX(updated_at, COALESCE(last_progress_at, updated_at)) < ? THEN 1 ELSE 0 END) AS parked,
        SUM(CASE WHEN assigned_to IS NULL OR assigned_to = '' THEN 1 ELSE 0 END) AS unassigned
      FROM kanban_items WHERE lane != 'done' AND kind != 'monitor' ${slug ? "AND product = ?" : ""} GROUP BY lane`).all(cutoff, ...(slug ? [slug] : []));
    const out = {};
    for (const lane of OPEN_LANES) {
      const r = rows.find((x) => x.lane === lane) || { cards: 0, parked: 0, unassigned: 0 };
      out[lane] = { cards: r.cards, [`no_activity_${PARKED_DAYS}d`]: r.parked || 0, unassigned: r.unassigned || 0 };
    }
    const unownedNext = out.next.unassigned;
    const unownedNow = out.now.unassigned;
    out.note = [
      unownedNow ? `${unownedNow} Now card${unownedNow === 1 ? " has" : "s have"} no assignee, but Now means someone is on it.` : "",
      unownedNext ? `${unownedNext} Next card${unownedNext === 1 ? " has" : "s have"} no owner, but Next means committed with an owner.` : "",
    ].filter(Boolean).join(" ") || null;
    return out;
  }

  function board() {
    const { items } = list({ limit: 1000 });
    const sources = db.prepare("SELECT repo, product, enabled, last_sync_at, last_error FROM kanban_github_sources ORDER BY repo").all();
    return { generated_at: iso(), stale_days: STALE_DAYS, products: products(), items, github_sources: sources };
  }

  // GitHub sync. Open issues in each enabled source repo are upserted (new
  // ones land in backlog, or now/blocked by label); a linked item whose issue
  // is no longer open is confirmed closed per issue before it moves to done.
  // Sync never bumps updated_at for unchanged items, so it cannot mask
  // staleness.
  async function syncGithub({ repo = null, run } = {}) {
    const sources = db.prepare("SELECT * FROM kanban_github_sources WHERE enabled = 1 AND (? IS NULL OR repo = ?) ORDER BY repo").all(repo, repo);
    const results = [];
    for (const source of sources) {
      const result = { repo: source.repo, product: source.product, ok: true, open: 0, added: 0, updated: 0, closed: 0, reopened: 0 };
      try {
        const issues = await fetchOpenIssues(source.repo, run);
        result.open = issues.length;
        const openNumbers = new Set(issues.map((issue) => issue.number));
        const stamp = iso();
        db.transaction(() => {
          for (const issue of issues) {
            const labels = (issue.labels || []).map((label) => label.name);
            const existing = db.prepare("SELECT * FROM kanban_items WHERE github_repo = ? AND github_number = ?").get(source.repo, issue.number);
            if (!existing) {
              const info = db.prepare(`INSERT INTO kanban_items (product, title, detail, lane, impact, kind, source, github_repo, github_number, github_url, github_state, github_labels, github_synced_at, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, 'github', ?, ?, ?, 'open', ?, ?, ?, ?)`)
                .run(source.product, issue.title, issueExcerpt(issue.body), laneForLabels(labels), impactForLabels(labels), kindForLabels(labels), source.repo, issue.number, issue.url, JSON.stringify(labels), stamp, stamp, stamp);
              logEvent({ item_id: Number(info.lastInsertRowid), product: source.product, event_type: "created", actor: "github-sync", summary: `Imported open issue ${source.repo}#${issue.number}`, created_at: stamp });
              result.added += 1;
              continue;
            }
            const reopened = existing.github_state !== "open" || existing.lane === "done";
            const titleChanged = existing.source === "github" && existing.title !== issue.title;
            const set = { github_state: "open", github_labels: JSON.stringify(labels), github_synced_at: stamp, github_url: issue.url };
            if (titleChanged) set.title = issue.title;
            if (!existing.detail && issue.body) set.detail = issueExcerpt(issue.body);
            if (reopened) { set.lane = existing.lane === "done" ? "backlog" : existing.lane; set.closed_at = null; }
            if (titleChanged || reopened) set.updated_at = stamp;
            const keys = Object.keys(set);
            db.prepare(`UPDATE kanban_items SET ${keys.map((k) => `${k} = @${k}`).join(", ")} WHERE id = @id`).run({ ...set, id: existing.id });
            if (reopened) { logEvent({ item_id: existing.id, product: existing.product, event_type: "reopened", actor: "github-sync", summary: `${source.repo}#${issue.number} is open again`, created_at: stamp }); result.reopened += 1; }
            else if (titleChanged) result.updated += 1;
          }
        })();
        const missing = db.prepare("SELECT * FROM kanban_items WHERE github_repo = ? AND lane != 'done' AND github_state = 'open'").all(source.repo)
          .filter((item) => !openNumbers.has(item.github_number));
        for (const item of missing) {
          const state = await fetchIssueState(item.github_repo, item.github_number, run);
          if (state.state === "open") continue;
          closeLinked(item, state.state);
          result.closed += 1;
        }
        db.prepare("UPDATE kanban_github_sources SET last_sync_at = ?, last_error = NULL WHERE repo = ?").run(iso(), source.repo);
      } catch (error) {
        result.ok = false;
        result.error = String(error.message || error).slice(0, 500);
        db.prepare("UPDATE kanban_github_sources SET last_error = ? WHERE repo = ?").run(result.error, source.repo);
      }
      results.push(result);
    }
    // Linked items in repos that are not sync sources (a link added by hand).
    if (!repo) {
      const sourceRepos = new Set(db.prepare("SELECT repo FROM kanban_github_sources").all().map((s) => s.repo));
      const orphans = db.prepare("SELECT * FROM kanban_items WHERE github_repo IS NOT NULL AND lane != 'done' AND github_state = 'open'").all()
        .filter((item) => !sourceRepos.has(item.github_repo));
      for (const item of orphans) {
        try {
          const state = await fetchIssueState(item.github_repo, item.github_number, run);
          if (state.state !== "open") { closeLinked(item, state.state); results.push({ repo: item.github_repo, ok: true, closed: 1, item: item.id }); }
        } catch (error) {
          results.push({ repo: item.github_repo, ok: false, item: item.id, error: String(error.message || error).slice(0, 300) });
        }
      }
    }
    return results;
  }

  function closeLinked(item, state) {
    const stamp = iso();
    db.transaction(() => {
      db.prepare("UPDATE kanban_items SET github_state = ?, lane = 'done', closed_at = ?, needs_owner = 0, updated_at = ?, github_synced_at = ? WHERE id = ?")
        .run(state || "closed", stamp, stamp, stamp, item.id);
      logEvent({ item_id: item.id, product: item.product, event_type: "github_closed", actor: "github-sync", summary: `${item.github_repo}#${item.github_number} is ${state || "closed"} on GitHub`, created_at: stamp });
    })();
  }

  const counters = createCounters(db, { now, store: { rowById, get, add, logEvent } });

  return {
    db,
    path: dbPath,
    close: () => db.close(),
    counters,
    rowById,
    laneHealth,
    pullRequestsToCheck,
    alertsToCheck,
    reconcile,
    clearAlert,
    products,
    upsertProduct,
    resolveProduct,
    resolveId,
    list,
    get,
    add,
    update,
    report,
    collaborate,
    brief,
    maintain,
    board,
    syncGithub,
    logEvent,
    ticketNumbersToCheck,
    reconcileTickets,
    recordReconcileRun,
    reconcileRuns,
  };
}

let shared = null;
// One handle per process, opened lazily so a missing better-sqlite3 build or
// an unwritable path fails the kanban routes, not the whole process.
function sharedKanban() {
  if (!shared) shared = openKanban();
  return shared;
}

module.exports = {
  openKanban,
  ticketClosedSentence,
  shortDay,
  inferTicketLink,
  closesWithTicket,
  TICKET_ROLES,
  ACTIVITY_HOURS,
  sharedKanban,
  defaultDbPath,
  parseGithubRef,
  laneForLabels,
  impactForLabels,
  fetchIssueState,
  ALERT_REOPEN_HOURS,
  PARKED_DAYS,
  OPEN_LANES,
  LANES,
  IMPACTS,
  REPORT_EVENTS,
  KINDS,
  CLASSES,
  AREAS,
  WIP_CAP,
  RELEASE_DAYS,
  normalizeActor,
  normalizeKind,
  isDecisionTitle,
  STALE_DAYS,
};
