"use strict";

// hub/board.js: the Work board. Same data and edit API as before
// (kanban-store.js, /api/kanban), laid out around what people need to see:
//   a monitor line for always-on agent cards (heartbeats, not work),
//   what shipped this week, what is stuck, what is in progress,
//   in-progress work grouped by who holds it, then Next, Blocked and Done,
//   with automatic intake and the backlog collapsed underneath.
// Raw JSON status text never reaches a card face. Lane moves live in the card
// dialog, not on every card.

const { icon } = require("../ui-kit");
const { AREAS } = require("../kanban-store");

const DAY = 864e5;

// One icon and one color per area and per class, so a card's kind reads at a
// glance before its title does.
const AREA_STYLE = {
  economy: ["coins", "#3fb950"], politics: ["vote", "#f472b6"], turns: ["cpu", "#4cc2d4"], apps: ["package", "#a371f7"],
  web: ["globe", "#58a6ff"], support: ["life-buoy", "#db8a3a"], releases: ["git-branch", "#8b949e"], keir: ["bot", "#7dd3e0"],
  infra: ["database", "#8b949e"], world: ["map", "#d29922"], capabilities: ["zap", "#d29922"], ops: ["settings", "#8b949e"],
  ask: ["message-circle", "#58a6ff"], game: ["compass", "#3fb950"], platforms: ["package", "#a371f7"],
};
const CLASS_STYLE = { project: ["layers", "#a371f7", "Project"], issue: ["alert-circle", "#f85149", "Issue"], idea: ["lightbulb", "#d29922", "Idea"] };
function visuals() {
  const svg = (name, size = 12) => icon(name, { size, stroke: 2.2 });
  return {
    area: Object.fromEntries(Object.entries(AREA_STYLE).map(([k, [i, c]]) => [k, { svg: svg(i), color: c }])),
    cls: Object.fromEntries(Object.entries(CLASS_STYLE).map(([k, [i, c, l]]) => [k, { svg: svg(i), color: c, label: l }])),
  };
}
const QUIET_DAYS = 5;

// Actor strings drift (token names, model suffixes, casing). Show people a name.
function ownerName(s) {
  const v = String(s || "").trim();
  if (!v) return "";
  if (/^platform-agents-write/i.test(v)) return "Agent (unnamed)";
  if (/@/.test(v)) return v.replace(/@.*/, "").replace(/^discord_\d+$/, "Owner");
  if (/^claude|^(opus|sonnet|haiku|fable)/i.test(v)) return "Claude";
  if (/^codex/i.test(v)) return "Codex";
  if (/^keir/i.test(v)) return "Keir";
  if (/^muse/i.test(v)) return "Muse";
  if (/^(deepseek|opencode)/i.test(v)) return "DeepSeek";
  return v.length > 24 ? v.slice(0, 24) : v;
}
function cleanProgress(s) {
  const t = String(s || "").trim();
  if (!t) return "";
  if (/^[{[]/.test(t) || /^\w[\w ]{0,30}:\s*\{/.test(t) || /"\w+":/.test(t.slice(0, 80))) return "";
  return t.replace(/\s+/g, " ").slice(0, 240);
}
const ms = (s) => (s ? Date.parse(s) : 0);

function buildBoard(store) {
  const { items } = store.list({ limit: 1000 });
  const now = Date.now();
  const since7 = new Date(now - 7 * DAY).toISOString();
  const db = store.db;
  // Shipped means finished work: housekeeping closes (expired, decluttered) do not count.
  const done = db.prepare(`SELECT id FROM kanban_items i WHERE lane = 'done' AND closed_at >= ? AND NOT EXISTS (SELECT 1 FROM kanban_events e WHERE e.item_id = i.id AND e.event_type IN ('closed', 'expired') AND e.created_at >= i.closed_at) ORDER BY closed_at DESC LIMIT 200`).all(since7)
    .map((r) => store.get(r.id, { events: 0 })).filter(Boolean);
  const created = new Map(db.prepare(`SELECT item_id, actor FROM kanban_events WHERE event_type = 'created'`).all().map((r) => [r.item_id, r.actor]));
  const touched = new Set(db.prepare(`SELECT DISTINCT item_id FROM kanban_events WHERE event_type IN ('started','progress','blocked','completed')`).all().map((r) => r.item_id));
  const beats = new Map(db.prepare(`SELECT item_id, COUNT(*) AS n, MAX(created_at) AS last FROM kanban_events WHERE event_type = 'progress' AND created_at >= ? GROUP BY item_id`)
    .all(new Date(now - 3 * DAY).toISOString()).map((r) => [r.item_id, r]));
  // Child cards fold into their open project; the project shows the count.
  const kids = new Map(db.prepare("SELECT parent_id, SUM(CASE WHEN lane = 'done' THEN 1 ELSE 0 END) AS done, SUM(CASE WHEN lane != 'done' THEN 1 ELSE 0 END) AS open FROM kanban_items WHERE parent_id IS NOT NULL GROUP BY parent_id").all().map((r) => [r.parent_id, r]));
  const openIds = new Set(items.map((it) => it.id));
  const shippedByDay = Array.from({ length: 7 }, (_, i) => ({ day: new Date(now - (6 - i) * DAY).toISOString().slice(0, 10), n: 0 }));
  for (const d of done) { const k = String(d.closed_at || "").slice(0, 10); const b = shippedByDay.find((x) => x.day === k); if (b) b.n++; }

  const card = (it) => {
    const lastAt = Math.max(ms(it.last_progress_at), ms(it.updated_at));
    return {
      id: it.id, title: it.title, product: it.product, lane: it.lane, impact: it.impact, kind: it.kind,
      owner: ownerName(it.assigned_to), rawOwner: it.assigned_to || "", progress: cleanProgress(it.progress_summary),
      quietDays: lastAt ? Math.floor((now - lastAt) / DAY) : null, lastAt, closedAt: ms(it.closed_at),
      github: it.github ? { n: it.github.number, url: it.github.url, repo: it.github.repo } : null,
      evidence: it.evidence_url || null, by: ownerName(created.get(it.id)), source: it.source,
      area: it.area || "", cls: it.class || "", parent: it.parent_id || null,
      alert: it.alert ? it.alert.key : null,
      kids: kids.has(it.id) ? { open: kids.get(it.id).open, done: kids.get(it.id).done } : null,
      tickets: it.tickets || [], ticketRole: it.ticket_role || null, closesWithTicket: Boolean(it.closes_with_ticket),
      // The assignee of a Now card has reported nothing for a day.
      noActivity: it.activity === "no recent activity", activityNote: it.activity ? it.stale_reason : null,
      lastProgressAt: ms(it.last_activity_at) || null, lastProgressRaw: it.last_progress_at || null,
    };
  };
  const monitors = [], progress = [], next = [], inbox = [], blocked = [], backlog = [];
  for (const it of items) {
    if (it.parent_id && openIds.has(it.parent_id)) continue; // shown inside its project
    const b = beats.get(it.id);
    const c = card(it);
    if (it.kind === "monitor" || (it.lane === "now" && b && b.n >= 30)) { monitors.push({ ...c, beats: b ? b.n : 0, lastBeat: Math.max(ms(it.last_progress_at), b ? ms(b.last) : 0) || c.lastAt }); continue; }
    if (it.lane === "now") progress.push(c);
    else if (it.lane === "blocked") blocked.push(c);
    else if (it.lane === "backlog") backlog.push(c);
    else if (it.lane === "inbox") inbox.push(c);
    else if (it.lane === "next") next.push(c);
  }
  const byQuiet = (a, b) => (a.quietDays ?? 0) - (b.quietDays ?? 0);
  const impactRank = (c) => (c.impact === "high" ? 0 : c.impact === "medium" ? 1 : 2);
  progress.sort(byQuiet);
  blocked.sort((a, b) => (b.quietDays ?? 0) - (a.quietDays ?? 0));
  next.sort((a, b) => (Boolean(b.owner) - Boolean(a.owner)) || (impactRank(a) - impactRank(b)) || (b.lastAt - a.lastAt));
  inbox.sort((a, b) => (Boolean(a.alert) - Boolean(b.alert)) || (impactRank(a) - impactRank(b)) || (b.lastAt - a.lastAt));
  backlog.sort((a, b) => (impactRank(a) - impactRank(b)) || (b.lastAt - a.lastAt));
  const stuck = progress.filter((c) => (c.quietDays ?? 0) >= QUIET_DAYS);
  return {
    at: now, quietDays: QUIET_DAYS,
    products: store.products().filter((p) => !p.archived).map((p) => ({ slug: p.slug, name: p.name })),
    areas: AREAS,
    ui: visuals(),
    monitors, progress, next, inbox, blocked, backlog,
    done: done.map(card).sort((a, b) => b.closedAt - a.closedAt),
    shippedByDay, counts: { shipped: done.length, progress: progress.length, stuck: stuck.length + blocked.length, next: next.length, inbox: inbox.length, backlog: backlog.length },
    sync: (db.prepare("SELECT MAX(last_sync_at) AS at FROM kanban_github_sources WHERE enabled = 1").get() || {}).at || null,
  };
}

const BOARD_CSS = `
.wb{max-width:1640px;margin:0 auto;padding:20px 24px 64px}
.wb-tools{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.wb-tools select,.wb-tools input{height:28px;padding:0 9px;border:1px solid var(--border);border-radius:var(--r-sm);background:var(--surface);color:var(--text);font-size:12px}
.wb-tools input{width:200px}
.wb-cls{display:flex;padding:2px;border:1px solid var(--border);border-radius:var(--r-sm);background:var(--surface)}
.wb-cls button{height:24px;padding:0 9px;border:0;border-radius:5px;background:none;color:var(--text-2);font-size:12px;cursor:pointer}
.wb-cls button.on{background:var(--surface-3);color:var(--text)}
.area-h{font-size:10.5px;font-weight:560;letter-spacing:.06em;text-transform:uppercase;color:var(--text-3);padding:8px 4px 2px}
.kc .cls{font-size:10px;font-weight:600;letter-spacing:.04em;text-transform:uppercase}
.kc .kids{display:flex;align-items:center;gap:6px;font-size:11px;color:var(--text-2)}
.kc .kids .kb{flex:1;height:4px;border-radius:999px;background:rgb(var(--ink)/.06);overflow:hidden}
.kc .kids .kb i{display:block;height:100%;background:var(--accent)}
.wb-mon{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:0 0 12px;font-size:11.5px;color:var(--text-3)}
.wb-mon .m{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 9px;border:1px solid var(--border);border-radius:var(--r-sm);background:var(--surface);color:var(--text-2);cursor:pointer}
.wb-mon .m:hover{border-color:var(--border-2);color:var(--text)}
.wb-spark{display:flex;align-items:flex-end;gap:3px;height:20px;margin-top:4px}
.wb-spark i{flex:1;border-radius:2px 2px 0 0;background:color-mix(in srgb,var(--green) 60%,transparent);min-height:2px}
.wb .statbar{margin-bottom:16px}
.wb-attn{display:flex;gap:8px;overflow-x:auto;padding-bottom:6px;margin-bottom:14px}
.wb-cols{display:grid;grid-template-columns:minmax(0,1.35fr) repeat(3,minmax(0,1fr));gap:12px;align-items:start}
.col{background:var(--bg-1);border:1px solid var(--border);border-radius:var(--r-lg);display:flex;flex-direction:column;max-height:calc(100vh - 250px);min-height:200px}
.col-h{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--border)}
.col-h h2{margin:0;font-size:12px;font-weight:560;letter-spacing:.06em;text-transform:uppercase;color:var(--text-2);display:flex;align-items:center;gap:7px}
.col-h .count{font-size:11.5px;color:var(--text-3);font-variant-numeric:tabular-nums}
.col-h .hint{margin-left:auto;font-size:11px;color:var(--text-3)}
.col-b{overflow:auto;padding:8px;display:flex;flex-direction:column;gap:6px}
.grp{font-size:10.5px;font-weight:560;letter-spacing:.06em;text-transform:uppercase;color:var(--text-3);padding:8px 4px 2px;display:flex;align-items:center;gap:7px}
.grp .av{width:18px;height:18px;border-radius:50%;display:grid;place-items:center;font-size:8.5px;font-weight:650;background:var(--surface-3);color:var(--text-2);border:1px solid var(--border-2);text-transform:none;letter-spacing:0}
.kc{position:relative;display:flex;flex-direction:column;gap:5px;padding:9px 10px 8px 12px;background:var(--surface);border:1px solid var(--border);border-radius:var(--r-md);cursor:pointer;text-align:left;width:100%;transition:border-color var(--t),background var(--t)}
.kc::before{content:"";position:absolute;left:0;top:9px;bottom:9px;width:2px;border-radius:0 2px 2px 0;background:var(--pc)}
.kc:hover{border-color:var(--border-2);background:var(--surface-2)}
.kc b{font-size:12.5px;font-weight:540;line-height:1.35;color:var(--text)}
.kc p{margin:0;font-size:11.5px;color:var(--text-2);line-height:1.45;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.kc .meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:11px;color:var(--text-3)}
.kc .meta .pn{color:var(--pc)}
.kc .meta .sp{flex:1}
.kc .quiet{color:var(--amber)}
.kc.attn{min-width:280px;max-width:320px}
.wb-more{margin-top:16px}
.wb-more details{background:var(--surface);border:1px solid var(--border);border-radius:var(--r-lg);margin-bottom:10px}
.wb-more summary{display:flex;align-items:center;gap:8px;padding:10px 14px;cursor:pointer;list-style:none;font-size:12px;font-weight:560;color:var(--text-2);text-transform:uppercase;letter-spacing:.06em}
.wb-more summary::-webkit-details-marker{display:none}
.wb-more summary .count{font-weight:400;color:var(--text-3);letter-spacing:0}
.wb-more summary .hint{margin-left:auto;font-weight:400;text-transform:none;letter-spacing:0;color:var(--text-3)}
.wb-list .r{display:grid;grid-template-columns:3px minmax(0,1fr) 140px 120px 80px;gap:12px;align-items:center;padding:7px 14px 7px 0;border-top:1px solid var(--border);font-size:12.5px;cursor:pointer}
.wb-list .r:hover{background:rgb(var(--ink)/.022)}
.wb-list .r i{height:18px;background:var(--pc);border-radius:0 2px 2px 0}
.wb-list .r span{color:var(--text-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wb-list .r b{font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wb-empty{padding:18px 8px;text-align:center;color:var(--text-3);font-size:12px}
/* card v2 */
.col-h h2 .icon{color:var(--text-3)}
.col-h[data-lane=now] h2 .icon{color:var(--accent)}
.col-h[data-lane=blocked] h2 .icon{color:var(--red)}
.col-h[data-lane=done] h2 .icon{color:var(--green)}
.col-b{gap:8px;padding:10px}
.ah{display:flex;align-items:center;gap:7px;padding:6px 2px 0;font-size:11.5px;font-weight:550;color:var(--text-2)}
.ah .ai{width:20px;height:20px;border-radius:6px;display:grid;place-items:center;color:var(--ac);background:color-mix(in srgb,var(--ac) 15%,transparent)}
.ah .n{margin-left:auto;font-size:11px;color:var(--text-3);font-variant-numeric:tabular-nums}
.kc2{display:flex;flex-direction:column;gap:9px;width:100%;padding:11px 12px 10px;border:1px solid var(--border);border-radius:10px;background:var(--surface);cursor:pointer;text-align:left;font:inherit;color:inherit;transition:border-color var(--t),background var(--t)}
.kc2:hover{border-color:var(--border-3);background:var(--surface-2)}
.kc2.hot{box-shadow:inset 3px 0 0 var(--red)}
.kc2.quiet{box-shadow:inset 3px 0 0 var(--amber)}
.tix{font-size:11px;line-height:1.35;color:var(--text-2)}
.tix.warn{color:var(--red);padding:6px 8px;border-radius:7px;background:color-mix(in srgb,var(--red) 10%,transparent)}
.kc2 .top{display:flex;align-items:center;gap:6px;min-width:0}
.bdg{display:inline-flex;align-items:center;gap:5px;height:20px;padding:0 7px 0 5px;border-radius:6px;font-size:11px;font-weight:550;color:color-mix(in srgb,var(--bc) 82%,var(--pill-mix));background:color-mix(in srgb,var(--bc) 13%,transparent);border:1px solid color-mix(in srgb,var(--bc) 24%,transparent);white-space:nowrap}
.bdg .icon{color:var(--bc)}
.bdg.ic{width:20px;padding:0;justify-content:center}
.kc2 .pd{width:7px;height:7px;border-radius:50%;background:var(--pc);flex:none}
.kc2 .tt{font-size:13.5px;font-weight:580;line-height:1.35;letter-spacing:-.01em;color:var(--text);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.trk{display:grid;grid-template-columns:repeat(4,1fr);gap:3px}
.trk i{height:4px;border-radius:2px;background:rgb(var(--ink)/.08)}
.trk i.on{background:var(--tc)}
.stp{display:flex;align-items:center;gap:8px;font-size:11px;color:var(--text-2);font-variant-numeric:tabular-nums}
.stp .sb{flex:1;height:6px;border-radius:999px;background:rgb(var(--ink)/.08);overflow:hidden}
.stp .sb i{display:block;height:100%;border-radius:inherit;background:linear-gradient(90deg,var(--accent),var(--accent-2))}
.kc2 .ft{display:flex;align-items:center;gap:7px;font-size:11px;color:var(--text-3)}
.kc2 .ft .who{display:inline-flex;align-items:center;gap:5px;color:var(--text-2)}
.kc2 .ft .av{width:18px;height:18px;border-radius:50%;display:grid;place-items:center;font-size:8.5px;font-weight:650;background:var(--surface-3);color:var(--text-2);border:1px solid var(--border-2)}
.kc2 .ft .sp{flex:1}
.kc2 .ft .gh{font-family:var(--mono);font-size:10.5px}
.kc2.attn{min-width:270px;max-width:300px}
.grp2{display:flex;align-items:center;gap:7px;padding:6px 2px 0;font-size:11.5px;font-weight:550;color:var(--text-2)}
.grp2 .av{width:20px;height:20px;border-radius:50%;display:grid;place-items:center;font-size:9px;font-weight:650;background:var(--surface-3);border:1px solid var(--border-2)}
.grp2 .n{margin-left:auto;font-size:11px;color:var(--text-3)}
.wb-list .r2{display:grid;grid-template-columns:auto minmax(0,1fr) auto auto 70px;gap:10px;align-items:center;padding:8px 14px;border-top:1px solid var(--border);font-size:12.5px;cursor:pointer}
.wb-list .r2:hover{background:rgb(var(--ink)/.022)}
.wb-list .r2 b{font-weight:520;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wb-list .r2 span.d{color:var(--text-3);font-size:11px;text-align:right}
.wb-list .r2 .r-act{display:inline-flex;gap:4px}
.wb-list .r2 .r-btn{height:22px;padding:0 8px;border:1px solid var(--border);border-radius:5px;background:var(--surface);color:var(--text-2);font-size:11px;cursor:pointer}
.wb-list .r2 .r-btn:hover{border-color:var(--border-2);color:var(--text);background:var(--surface-2)}
.wb-sum{display:flex;flex-wrap:wrap;align-items:center;gap:5px;padding:0 14px 10px}
.wb-tabs{display:inline-flex;gap:4px;margin-right:8px}
.wb-tabs button{height:22px;padding:0 9px;border:1px solid var(--border);border-radius:6px;background:var(--bg-1);color:var(--text-2);font-size:11px;cursor:pointer}
.wb-tabs button.on{background:var(--surface-3);color:var(--text);border-color:var(--border-2)}
dialog.wb-dlg{width:min(720px,94vw);max-height:86vh;border:1px solid var(--border-2);border-radius:var(--r-lg);background:var(--surface);color:var(--text);padding:0;box-shadow:var(--e3)}
dialog.wb-dlg::backdrop{background:rgba(0,0,0,.55)}
.dlg-h{display:flex;gap:10px;align-items:flex-start;padding:14px 16px;border-bottom:1px solid var(--border)}
.dlg-h h3{margin:0;font-size:15px;font-weight:600;letter-spacing:-.015em;line-height:1.35}
.dlg-b{padding:14px 16px;overflow:auto;max-height:calc(86vh - 140px);display:flex;flex-direction:column;gap:12px}
.dlg-b .detail{white-space:pre-wrap;font-size:12.5px;color:var(--text-2);line-height:1.55;max-height:200px;overflow:auto;padding:10px;border:1px solid var(--border);border-radius:var(--r-md);background:var(--bg-1)}
.dlg-f{display:flex;gap:6px;flex-wrap:wrap;padding:12px 16px;border-top:1px solid var(--border);align-items:center}
.dlg-f .sp{flex:1}
.dlg-row{display:grid;grid-template-columns:120px minmax(0,1fr);gap:8px;font-size:12.5px}
.dlg-row span{color:var(--text-3)}
.ev{display:grid;grid-template-columns:94px minmax(0,1fr);gap:10px;padding:6px 0;border-top:1px solid var(--border);font-size:12px}
.ev time{color:var(--text-3);font:11px var(--mono)}
.ev b{font-weight:520}
.ev p{margin:2px 0 0;color:var(--text-2);white-space:pre-wrap;word-break:break-word}
.form{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.form label{display:flex;flex-direction:column;gap:4px;font-size:10.5px;font-weight:560;color:var(--text-3);text-transform:uppercase;letter-spacing:.05em}
.form label.wide{grid-column:1/-1}
.form input,.form select,.form textarea{height:30px;padding:0 9px;border:1px solid var(--border);border-radius:var(--r-sm);background:var(--bg-1);color:var(--text);font-size:12.5px;text-transform:none;letter-spacing:0}
.form textarea{height:90px;padding:8px 9px;resize:vertical}
.wb-err{color:var(--red);font-size:12px}
@media(max-width:1200px){.wb-cols{grid-template-columns:1fr 1fr}.col{max-height:none}}
@media(max-width:700px){.wb{padding:14px 12px 40px}.wb-cols{grid-template-columns:1fr}.wb-list .r{grid-template-columns:3px minmax(0,1fr) 80px}.wb-list .r .h{display:none}}
`;

function makeBoardBody(board) {
  const body = `<div class="wb">
<div class="page-h"><div><h1>Work board</h1><div class="sub" id="wbSub"></div></div>
<div class="actions wb-tools"><div class="wb-cls" id="wbCls"><button class="on" data-c="">All</button><button data-c="project">Projects</button><button data-c="issue">Issues</button><button data-c="idea">Ideas</button></div><select id="wbProduct" aria-label="Product"><option value="">All products</option></select><select id="wbArea" aria-label="Area"><option value="">All areas</option></select><input id="wbQ" type="search" placeholder="Filter cards" autocomplete="off"><a class="hub-btn" href="/kanban/counters" title="Keir's automatic tool-gap and failure counts, kept off the board">Automatic counts</a><button class="hub-btn" type="button" id="wbAdd">${icon("plus", { size: 13 })}Add card</button></div></div>
<div class="wb-mon" id="wbMon"></div>
<div class="statbar" id="wbStats"></div>
<div id="wbAttnWrap"></div>
<div class="wb-cols">
<section class="col"><div class="col-h" data-lane="now"><h2>${icon("activity", { size: 14 })}In progress</h2><span class="count" id="cProgress"></span><span class="hint">grouped by who holds it</span></div><div class="col-b" id="lProgress"></div></section>
<section class="col"><div class="col-h" data-lane="next"><h2>${icon("arrow-right", { size: 14 })}Next</h2><span class="count" id="cNext"></span><span class="hint">owned first, then ready</span></div><div class="col-b" id="lNext"></div></section>
<section class="col"><div class="col-h" data-lane="blocked"><h2>${icon("alert-triangle", { size: 14 })}Blocked</h2><span class="count" id="cBlocked"></span><span class="hint">oldest first</span></div><div class="col-b" id="lBlocked"></div></section>
<section class="col"><div class="col-h" data-lane="done"><h2>${icon("check-circle", { size: 14 })}Done</h2><span class="count" id="cDone"></span><span class="hint">last 7 days</span></div><div class="col-b" id="lDone"></div></section>
</div>
<div class="wb-more">
<details id="dInbox"><summary>Inbox<span class="count" id="cInbox"></span><span class="hint">filed but not picked up. Open one to move it to Next (give it an owner) or close it.</span></summary><div class="wb-list" id="lInbox"></div></details>
<details id="dBacklog"><summary>Backlog<span class="count" id="cBacklog"></span><span class="hint">most recently touched first</span></summary><div class="wb-list" id="lBacklog"></div></details>
</div>
</div>
<dialog class="wb-dlg" id="wbDlg"></dialog>
<script type="application/json" id="wbData">${JSON.stringify(board).replace(/</g, "\\u003c")}</script>
<script>${BOARD_JS}</script>`;
  return { extraCss: BOARD_CSS, body };
}

const BOARD_JS = `(function(){
function setHtml(el,h){el.innerHTML=h}
var B=JSON.parse(document.getElementById('wbData').textContent);var $=function(id){return document.getElementById(id)};
var PC={'a-house-divided':'#f85149','corporate-warfare':'#d29922','margin-of-victory':'#58a6ff','metroforge':'#3fb950','grand-century':'#a371f7','verdigris':'#2dd4bf','foreshore':'#f472b6','lakeside-mcp':'#4cc2d4'};
var PN={};B.products.forEach(function(p){PN[p.slug]=p.name});
var st={product:'',q:'',cls:'',area:'',inboxTab:'work'};var CC={project:'#a371f7',issue:'#f85149',idea:'#d29922'};
function areaName(c){var t=B.areas[c.product]||{};return t[c.area]||''}try{st.product=localStorage.getItem('wb-product')||''}catch(e){}
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
function rel(t){if(!t)return'';var s=Math.round((Date.now()-t)/1000);if(s<60)return'just now';if(s<3600)return Math.round(s/60)+'m ago';if(s<86400)return Math.round(s/3600)+'h ago';return Math.round(s/86400)+'d ago'}
function ini(n){var p=String(n||'?').split(/[\\s._-]+/).filter(Boolean);return((p[0]||'?')[0]+(p[1]?p[1][0]:'')).toUpperCase()}
function ok(c){if(st.product&&c.product!==st.product)return false;if(st.cls&&c.cls!==st.cls)return false;if(st.area&&c.area!==st.area)return false;if(st.q){var h=(c.title+' '+c.progress+' '+c.owner+' '+(PN[c.product]||'')).toLowerCase();var w=st.q.toLowerCase().split(/\\s+/);for(var i=0;i<w.length;i++)if(h.indexOf(w[i])<0)return false}return true}
var UI=B.ui;
function badgeArea(c,iconOnly){var a=UI.area[c.area],n=areaName(c);if(!a||!n)return'';return'<span class="bdg'+(iconOnly?' ic':'')+'" style="--bc:'+a.color+'" title="'+esc(n)+'">'+a.svg+(iconOnly?'':esc(n))+'</span>'}
function badgeCls(c){var k=UI.cls[c.cls];if(!k)return'';return'<span class="bdg" style="--bc:'+k.color+'">'+k.svg+esc(k.label)+'</span>'}
var STAGE={backlog:0,inbox:1,next:2,blocked:3,now:3,done:4},TC={blocked:'var(--red)',done:'var(--green)'};
var SN={backlog:'Backlog',inbox:'Filed',next:'Next',now:'In progress',blocked:'Blocked',done:'Done'};
function track(c){var n=STAGE[c.lane]||0,col=TC[c.lane]||'var(--accent)',h='';for(var i=1;i<=4;i++)h+='<i class="'+(i<=n?'on':'')+'"></i>';return'<div class="trk" style="--tc:'+col+'" title="'+esc(SN[c.lane]||'')+'">'+h+'</div>'}
function steps(c){var t=c.kids.done+c.kids.open;return'<div class="stp"><span>'+esc(c.kids.done)+' of '+esc(t)+' steps</span><span class="sb"><i style="width:'+esc(Math.round(100*c.kids.done/Math.max(1,t)))+'%"></i></span></div>'}
function tix(c){if(!c.ticketStatus||!c.ticketStatus.length)return'';return'<div class="tix'+(c.ticketWarning?' warn':'')+'"'+(c.ticketWarning?' title="'+esc(c.ticketWarning)+'"':'')+'>'+(c.ticketLabel?'<b>'+esc(c.ticketLabel)+'</b> · ':'')+c.ticketStatus.map(function(t){return'Ticket '+esc(t.n)+': '+esc(t.status==='unknown'?'ticket status unknown':t.status)}).join(' · ')+'</div>'}
function card(c,extra){var q=c.lane==='now'&&(c.quietDays>=B.quietDays||c.noActivity);var cls='kc2'+(extra?' '+extra:'')+(q?' quiet':'')+(c.ticketWarning?' hot':'');
var when=c.lane==='now'&&c.noActivity?'<span style="color:var(--amber)" title="'+esc(c.activityNote||'')+'">no recent activity</span>':q?'<span style="color:var(--amber)">quiet '+esc(c.quietDays)+'d</span>':'<span>'+rel(c.lane==='done'?c.closedAt:c.lastAt)+'</span>';
return'<button class="'+cls+'" type="button" data-id="'+esc(c.id)+'" style="--pc:'+(PC[c.product]||'#8b949e')+'" title="'+esc(c.progress||c.title)+'"><div class="top">'+(st.product?'':'<span class="pd" title="'+esc(PN[c.product]||'')+'"></span>')+badgeArea(c)+'<span style="flex:1"></span>'+badgeCls(c)+'</div><div class="tt">'+esc(c.title)+'</div>'+tix(c)+(c.kids?steps(c):track(c))+'<div class="ft">'+(c.owner?'<span class="who"><span class="av">'+esc(ini(c.owner))+'</span>'+esc(c.owner)+'</span>':'<span>Unassigned</span>')+'<span class="sp"></span>'+(c.github?'<span class="gh">#'+esc(c.github.n)+'</span>':'')+when+'</div></button>'}
function row(c){return'<div class="r2" data-id="'+esc(c.id)+'">'+badgeArea(c,true)+'<b>'+esc(c.title)+'</b>'+(c.alert?'<span class="bdg" style="--bc:#d29922">Alert</span>':badgeCls(c))+'<span class="r-act"><button class="r-btn" type="button" data-qmove="'+esc(c.id)+'" data-qlane="next" title="Move to Next">Next</button><button class="r-btn" type="button" data-qmove="'+esc(c.id)+'" data-qlane="done" title="Mark done">Done</button></span><span class="d">'+rel(c.lastAt)+'</span></div>'}
function byArea(a){var g={},order=[];a.forEach(function(c){var k=c.area&&UI.area[c.area]?c.product+':'+c.area:'_'+c.product;if(!g[k]){g[k]=[];order.push(k)}g[k].push(c)});order.sort(function(x,y){return g[y].length-g[x].length});
return order.map(function(k){var c0=g[k][0],a=UI.area[c0.area],n=areaName(c0)||PN[c0.product]||'Other';return'<div class="ah" style="--ac:'+(a?a.color:'#8b949e')+'"><span class="ai">'+(a?a.svg:'')+'</span>'+esc(n)+'<span class="n">'+esc(g[k].length)+'</span></div>'+g[k].map(function(c){return card(c)}).join('')}).join('')}
function summary(a,tabs){var g={};a.forEach(function(c){var n=areaName(c)||'Other';g[n]=g[n]||{n:0,c:c};g[n].n++});return'<div class="wb-sum">'+(tabs||'')+Object.keys(g).sort(function(x,y){return g[y].n-g[x].n}).map(function(n){var a=UI.area[g[n].c.area];return'<span class="bdg" style="--bc:'+(a?a.color:'#8b949e')+'">'+(a?a.svg:'')+esc(n)+' '+esc(g[n].n)+'</span>'}).join('')+'</div>'}
function list(arr,id,empty){var a=arr.filter(ok);setHtml($(id),a.length?byArea(a):'<div class="wb-empty">'+empty+'</div>');return a.length}
function renderNext(arr){var a=arr.filter(ok),owned=a.filter(function(c){return c.owner}),open=a.filter(function(c){return !c.owner});
var h='';if(owned.length)h+='<div class="grp2">Committed<span class="n">'+esc(owned.length)+'</span></div>'+byArea(owned);
if(open.length)h+='<div class="grp2">Ready to pick up<span class="n">'+esc(open.length)+'</span></div>'+byArea(open);
setHtml($('lNext'),h||'<div class="wb-empty">Nothing queued.</div>');return a.length}
function render(){
var as=$('wbArea'),seen={},opts='<option value="">All areas</option>';Object.keys(B.areas).forEach(function(p){if(st.product&&p!==st.product)return;var t=B.areas[p];Object.keys(t).forEach(function(k){if(seen[k])return;seen[k]=1;opts+='<option value="'+esc(k)+'">'+esc(t[k])+'</option>'})});setHtml(as,opts);as.value=st.area;
document.querySelectorAll('#wbCls button').forEach(function(b){b.classList.toggle('on',(b.getAttribute('data-c')||'')===st.cls)});
var sel=$('wbProduct');if(sel.options.length<2)sel.innerHTML+=B.products.map(function(p){return'<option value="'+esc(p.slug)+'">'+esc(p.name)+'</option>'}).join('');sel.value=st.product;
$('wbSub').textContent='What shipped, what is stuck and who is on what.'+(B.sync?' GitHub synced '+rel(Date.parse(B.sync))+'.':'');
setHtml($('wbMon'),B.monitors.length?'<span>Always-on agents</span>'+B.monitors.map(function(m){var fresh=Date.now()-m.lastBeat<3*3600e3;return'<span class="m" data-id="'+m.id+'"><span class="dot" style="--c:'+(fresh?'#3fb950':'#d29922')+'"></span>'+esc(m.title.replace(/:.*$/,''))+' · '+rel(m.lastBeat)+'</span>'}).join(''):'');
var k=B.counts,mx=Math.max.apply(null,B.shippedByDay.map(function(d){return d.n}).concat([1]));
setHtml($('wbStats'),'<div class="stat"><div class="k">Shipped this week</div><div class="v">'+k.shipped+'</div><div class="wb-spark">'+B.shippedByDay.map(function(d){return'<i style="height:'+Math.max(8,d.n/mx*100)+'%" title="'+d.day+': '+d.n+'"></i>'}).join('')+'</div></div>'+
'<div class="stat"><div class="k">In progress</div><div class="v">'+k.progress+'</div><div class="s">across '+Object.keys(B.progress.reduce(function(o,c){o[c.owner||'?']=1;return o},{})).length+' owners</div></div>'+
'<div class="stat"><div class="k">Stuck</div><div class="v">'+k.stuck+'</div><div class="s">'+(k.stuck?'<span class="warn">blocked or quiet '+B.quietDays+'+ days</span>':'nothing stuck')+'</div></div>'+
'<div class="stat"><div class="k">Next</div><div class="v">'+k.next+'</div><div class="s">picked, not started</div></div>'+
'<div class="stat"><div class="k">Inbox</div><div class="v">'+k.inbox+'</div><div class="s">filed, not picked up</div></div>');
var quiet=B.progress.filter(function(c){return (c.quietDays>=B.quietDays||c.noActivity)&&ok(c)});
setHtml($('wbAttnWrap'),quiet.length?'<div class="sec-h" style="margin-top:0"><h2>Gone quiet</h2><span class="count">'+quiet.length+'</span><span style="font-size:11.5px;color:var(--text-3)">in progress but no progress from the assignee for a day or more. Open one to move it back to Next.</span></div><div class="wb-attn">'+quiet.map(function(c){return card(c,'attn')}).join('')+'</div>':'');
var prog=B.progress.filter(function(c){return ok(c)&&!(c.quietDays>=B.quietDays||c.noActivity)});var groups={};prog.forEach(function(c){var o=c.owner||'Unassigned';(groups[o]=groups[o]||[]).push(c)});
var names=Object.keys(groups).sort(function(a,b){return groups[b].length-groups[a].length});
setHtml($('lProgress'),names.length?names.map(function(n){return'<div class="grp2"><span class="av">'+esc(ini(n))+'</span>'+esc(n)+'<span class="n">'+esc(groups[n].length)+'</span></div>'+groups[n].map(function(c){return card(c)}).join('')}).join(''):'<div class="wb-empty">Nothing in progress.</div>');
$('cProgress').textContent=prog.length;
$('cNext').textContent=renderNext(B.next);$('cBlocked').textContent=list(B.blocked,'lBlocked','Nothing blocked.');$('cDone').textContent=list(B.done,'lDone','Nothing shipped this week yet.');
var ib=B.inbox.filter(ok),bl=B.backlog.filter(ok);$('cInbox').textContent=ib.length;$('cBacklog').textContent=bl.length;
var ibWork=ib.filter(function(c){return !c.alert}),ibAlerts=ib.filter(function(c){return c.alert});
var ibShown=st.inboxTab==='alerts'?ibAlerts:st.inboxTab==='work'?ibWork:ib;
var ibTabs='<span class="wb-tabs"><button type="button" class="'+(st.inboxTab==='work'?'on':'')+'" data-ibtab="work">Work ('+esc(ibWork.length)+')</button><button type="button" class="'+(st.inboxTab==='alerts'?'on':'')+'" data-ibtab="alerts">Alerts ('+esc(ibAlerts.length)+')</button><button type="button" class="'+(st.inboxTab==='all'?'on':'')+'" data-ibtab="all">All ('+esc(ib.length)+')</button></span>';
setHtml($('lInbox'),ib.length?summary(ibShown,ibTabs)+(ibShown.length?ibShown.slice(0,300).map(row).join(''):'<div class="wb-empty">Nothing in this tab.</div>'):'<div class="wb-empty">Inbox is empty.</div>');setHtml($('lBacklog'),bl.length?summary(bl)+bl.slice(0,300).map(row).join(''):'<div class="wb-empty">Backlog is empty.</div>')}
render();
$('wbCls').addEventListener('click',function(e){var b=e.target.closest('button');if(b){st.cls=b.getAttribute('data-c')||'';render()}});
$('wbArea').addEventListener('change',function(){st.area=this.value;render()});
$('wbProduct').addEventListener('change',function(){st.product=this.value;st.area='';try{localStorage.setItem('wb-product',st.product)}catch(e){}render()});
var t;$('wbQ').addEventListener('input',function(){var v=this.value;clearTimeout(t);t=setTimeout(function(){st.q=v.trim();render()},90)});
function api(method,url,body){return fetch(url,{method:method,credentials:'same-origin',headers:{'Content-Type':'application/json','X-Requested-With':'ops-dashboard'},body:body?JSON.stringify(body):undefined}).then(function(r){return r.json().then(function(d){if(!r.ok)throw new Error(d.error||('HTTP '+r.status));return d})})}
function reload(){fetch('/api/hub/board',{credentials:'same-origin'}).then(function(r){return r.json()}).then(function(d){B=d;render()})}
var dlg=$('wbDlg');
function openCard(id){setHtml(dlg,'<div class="dlg-b"><div class="wb-empty">Loading…</div></div>');dlg.showModal();api('GET','/api/kanban/items/'+id).then(function(it){
var lanes=['now','next','blocked','inbox','backlog','done'],LN={now:'In progress',next:'Next',blocked:'Blocked',inbox:'Inbox',backlog:'Backlog',done:'Done'};
var ev=(it.events||[]).filter(function(e){return !(e.event_type==='progress'&&/^[{[]|"\\w+":/.test(String(e.summary||'').slice(0,80)))}).slice(0,25).map(function(e){return'<div class="ev"><time>'+esc(String(e.created_at||'').slice(5,16).replace('T',' '))+'</time><div><b>'+esc(e.event_type)+'</b> <span style="color:var(--text-3)">'+esc(e.actor||'')+'</span>'+(e.summary?'<p>'+esc(String(e.summary).slice(0,600))+'</p>':'')+(e.evidence_url?'<p><a class="link" style="color:var(--accent)" href="'+esc(e.evidence_url)+'" target="_blank" rel="noopener">evidence</a></p>':'')+'</div></div>'}).join('');
setHtml(dlg,'<div class="dlg-h"><div style="flex:1;min-width:0"><div style="font-size:11px;color:var(--text-3);margin-bottom:4px">'+esc(PN[it.product]||it.product)+' · #'+it.id+' · '+esc(LN[it.lane]||it.lane)+'</div><h3>'+esc(it.title)+'</h3></div><button class="hub-icon-btn" type="button" data-close aria-label="Close">'+'✕'+'</button></div>'+
'<div class="dlg-b">'+(it.ticket_warning?'<div class="tix warn" style="font-size:12.5px">'+esc(it.ticket_warning)+'</div>':'')+(it.ticket_status&&it.ticket_status.length?'<div class="dlg-row"><span>'+(it.ticket_label?esc(it.ticket_label):'Ticket')+'</span><div>'+it.ticket_status.map(function(t){return esc(t.summary)+(t.resolution?' <span style="color:var(--text-3)">('+esc(t.resolution)+')</span>':'')}).join('<br>')+'</div></div>':'')+'<div class="dlg-row"><span>Held by</span><div>'+esc(it.assigned_to||'Nobody')+(it.activity_warning?' <span style="color:var(--amber)">'+esc(it.activity_warning)+'</span>':'')+'</div></div><div class="dlg-row"><span>Last progress</span><div>'+esc(it.last_activity_at?String(it.last_activity_at).slice(0,16).replace('T',' ')+' UTC':'never')+'</div></div><div class="dlg-row"><span>Impact</span><div>'+esc(it.impact)+' · '+esc(it.kind||'')+'</div></div>'+(it.github?'<div class="dlg-row"><span>GitHub</span><div><a style="color:var(--accent)" href="'+esc(it.github.url)+'" target="_blank" rel="noopener">'+esc(it.github.repo)+'#'+it.github.number+'</a></div></div>':'')+(it.evidence_url?'<div class="dlg-row"><span>Evidence</span><div><a style="color:var(--accent)" href="'+esc(it.evidence_url)+'" target="_blank" rel="noopener">link</a></div></div>':'')+
(it.children&&it.children.length?'<div><div class="area-h" style="padding-left:0">Steps in this project</div>'+it.children.map(function(k){return'<div class="ev" style="grid-template-columns:80px minmax(0,1fr)"><time>'+esc(k.lane)+'</time><div><a href="#" data-open="'+esc(k.id)+'" style="color:var(--text)">#'+esc(k.id)+' '+esc(k.title)+'</a></div></div>'}).join('')+'</div>':'')+(it.detail?'<div class="detail">'+esc(it.detail)+'</div>':'')+'<div class="form"><label class="wide">Add a note<textarea id="dNote" placeholder="What changed? Visible to agents and people."></textarea></label></div><div>'+(ev||'<div class="wb-empty">No history.</div>')+'</div><div class="wb-err" id="dErr"></div></div>'+
'<div class="dlg-f"><span style="font-size:11px;color:var(--text-3)">Move to</span>'+lanes.filter(function(l){return l!==it.lane}).map(function(l){return'<button class="hub-btn ghost" type="button" data-lane="'+l+'">'+LN[l]+'</button>'}).join('')+'<span class="sp"></span><button class="hub-btn ghost" type="button" data-release>Release</button><button class="hub-btn" type="button" data-note>Save note</button></div>');
dlg.querySelector('[data-close]').onclick=function(){dlg.close()};
function err(e){$('dErr').textContent=e.message}
dlg.querySelectorAll('[data-lane]').forEach(function(b){b.onclick=function(){api('POST','/api/kanban/items/'+it.id,{lane:b.getAttribute('data-lane')}).then(function(){dlg.close();reload()}).catch(err)}});
dlg.querySelector('[data-release]').onclick=function(){api('POST','/api/kanban/items/'+it.id,{lane:'next',assigned_to:''}).then(function(){dlg.close();reload()}).catch(err)};
dlg.querySelector('[data-note]').onclick=function(){var v=$('dNote').value.trim();if(!v)return;api('POST','/api/kanban/items/'+it.id+'/report',{event:'progress',summary:v}).then(function(){dlg.close();reload()}).catch(err)}}).catch(function(e){dlg.innerHTML='<div class="dlg-b"><div class="wb-err">'+esc(e.message)+'</div></div>'})}
document.addEventListener('click',function(e){var ibt=e.target.closest('[data-ibtab]');if(ibt){e.stopPropagation();st.inboxTab=ibt.getAttribute('data-ibtab');render();return}var qm=e.target.closest('[data-qmove]');if(qm){e.stopPropagation();qm.disabled=true;api('POST','/api/kanban/items/'+qm.getAttribute('data-qmove'),{lane:qm.getAttribute('data-qlane')}).then(function(){reload()}).catch(function(){qm.disabled=false});return}var o=e.target.closest('[data-open]');if(o){e.preventDefault();openCard(o.getAttribute('data-open'));return}var c=e.target.closest('[data-id]');if(c&&!dlg.contains(c))openCard(c.getAttribute('data-id'))});
dlg.addEventListener('click',function(e){if(e.target===dlg)dlg.close()});
$('wbAdd').addEventListener('click',function(){setHtml(dlg,'<div class="dlg-h"><h3 style="flex:1">Add a card</h3><button class="hub-icon-btn" type="button" data-close>✕</button></div><div class="dlg-b"><div class="form"><label class="wide">Title<input id="aT" maxlength="300"></label><label>Product<select id="aP">'+B.products.map(function(p){return'<option value="'+esc(p.slug)+'"'+(p.slug===st.product?' selected':'')+'>'+esc(p.name)+'</option>'}).join('')+'</select></label><label>Lane<select id="aL"><option value="inbox">Inbox</option><option value="next">Next</option><option value="now">In progress</option><option value="backlog">Backlog</option><option value="blocked">Blocked</option></select></label><label>Impact<select id="aI"><option>medium</option><option>high</option><option>low</option></select></label><label class="wide">Detail<textarea id="aD"></textarea></label></div><div class="wb-err" id="aE"></div></div><div class="dlg-f"><span class="sp"></span><button class="hub-btn" type="button" id="aGo">Add</button></div>');dlg.showModal();
dlg.querySelector('[data-close]').onclick=function(){dlg.close()};
$('aGo').onclick=function(){var t=$('aT').value.trim();if(!t){$('aE').textContent='Give it a title.';return}api('POST','/api/kanban/items',{title:t,product:$('aP').value,lane:$('aL').value,impact:$('aI').value,detail:$('aD').value}).then(function(){dlg.close();reload()}).catch(function(e){$('aE').textContent=e.message})}});
setInterval(function(){if(!document.hidden&&!dlg.open)reload()},60000);
})();`;

// Put each linked ticket's live status (Open or Closed) on the board's cards,
// and the warning when a card is still open although its ticket closed. Never
// throws: unreadable tickets show "ticket status unknown".
async function addTicketStatus(board, reader) {
  const { decorateItems } = require("../kanban-tickets");
  const groups = ["monitors", "progress", "next", "inbox", "blocked", "backlog", "done"];
  const cards = groups.flatMap((g) => board[g] || []).filter((c) => c.tickets && c.tickets.length);
  if (!cards.length) return board;
  const decorated = await decorateItems(cards.map((c) => ({ id: c.id, lane: c.lane, tickets: c.tickets, ticket_role: c.ticketRole, closes_with_ticket: c.closesWithTicket,
    github: c.github ? { repo: c.github.repo } : null, assigned_to: c.rawOwner, last_progress_at: c.lastProgressRaw, activity: c.noActivity ? "no recent activity" : null, stale_reason: c.activityNote })), reader);
  const byId = new Map(decorated.map((d) => [d.id, d]));
  for (const c of cards) {
    const d = byId.get(c.id);
    if (!d) continue;
    c.ticketStatus = (d.ticket_status || []).map((s) => ({ n: s.number, status: s.status, summary: s.summary }));
    c.ticketWarning = d.ticket_warning || null;
    c.ticketLabel = d.ticket_label || null;
  }
  return board;
}

module.exports = { buildBoard, makeBoardBody, addTicketStatus, ownerName, cleanProgress };
