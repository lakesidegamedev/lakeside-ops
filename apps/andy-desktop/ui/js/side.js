// The left column: search, a new conversation, and every conversation, with
// the ones Andy is working in on top.
import { arrange, h, say } from "./dom.js";
import { icon } from "./icons.js";
import { fadeIn, swap } from "./motion.js";
import { Light } from "./light.js";
import { elapsed, menu, plainIcon, stateRing, ticker } from "./parts.js";
import { activitySheet, settingsSheet } from "./sheets.js";
import { renameSheet } from "./rename.js";
import { linkedSheet } from "./chat.js";
import { canShare, peopleSheet } from "./people.js";
import { archive, canNudge, children, command, draft, fork, goHome, goTo, guest, guestIn, isActive, on, openThread, pin, pins, archiveJobs, runOf, store, thread, unfinished, waitingCount, waitingWords } from "./store.js";
import { stamp, doing, storm } from "./text.js";
import { modelMark } from "./parts.js";

function pinChoices(item) {
  if (!store.can.threadOrder || item.main || item.local || guestIn(item)) return [];
  const ids = pins().map((t) => t.id), at = ids.indexOf(item.id);
  if (at < 0) return [["Pin to top", () => pin([item.id, ...ids])]];
  const move = (by) => () => { const next = ids.filter((id) => id !== item.id); next.splice(at + by, 0, item.id); pin(next); };
  return [at > 0 && ["Move up", move(-1)], at < ids.length - 1 && ["Move down", move(1)], ["Unpin", () => pin(ids.filter((id) => id !== item.id))]];
}

export function threadMenu(id) {
  const item = thread(id);
  if (!item) return;
  menu([
    ["Open", () => openThread(id)], !guestIn(item) && ["Rename", () => renameSheet(id)], ...pinChoices(item), canNudge(item) && ["Get this moving", () => command("/nudge", id)], store.can.people && canShare(item) && ["People", () => peopleSheet(id)],
    ...(!item.local && store.can.fork && !guestIn(item) ? [null, ["New linked thread", () => linkedSheet(id)], ["Branch with history", () => fork(id, item.title + " branch")]] : []),
    ...(guestIn(item) ? [] : [null, ["Archive", () => archive(id), { off: Boolean(runOf(id)) }]])
  ]);
}

/** How many of his threads show before the rest fold away. */
const FEW = 5;
const MARKS = { done: () => icon("check", 13, 2.4), failed: () => icon("warning", 13, 2), waiting: () => stateRing("waiting", 14), working: () => stateRing("queued", 14) };

export function sidebar(openPalette) {
  const list = h("nav.threads", { "aria-label": "Conversations" }), rows = new Map(), heads = new Map();
  const count = h("span.count.number"), needed = h("span.count.number.needs");
  // Andy himself comes first, with the threads that belong to him under his name.
  const orb = new Light("orb", { className: "small-orb" }), loud = h("em"), calm = h("span"), under = h("small.clip.muted", null, loud, calm);
  const tile = h("button.main-tile", { onclick: () => openThread(tile.dataset.id), oncontextmenu: (event) => { event.preventDefault(); threadMenu(tile.dataset.id); } }, h("span.tile-orb", null, orb.canvas), h("span.grow", null, h("b.clip", null, "Main"), under));
  const top = h("div.main-top", null, tile);
  const mine = h("div.side-mine", { hidden: true });
  let every = false, folded = localStorage.getItem("andy-jobs-folded") === "1", past = false;
  const more = h("button.link.foot.muted.side-more", { onclick: () => { every = !every; draw(); } });
  // Finished jobs are one line until it is opened. They put themselves away later.
  const ended = h("button.link.foot.muted.side-more", { "data-go": "Finished", onclick: () => { past = !past; draw(); } });
  // Nobody has to open them to be rid of them.
  const away = h("button.link.foot.side-away", { onclick: () => archiveJobs((store.desk.over ?? []).map((job) => job.threadId)) }, "Archive all"), pastLine = h("div.side-past", null, ended, away);
  const fold = h("button.bare.side-fold", { onclick: (event) => { event.stopPropagation(); folded = !folded; localStorage.setItem("andy-jobs-folded", folded ? "1" : "0"); draw(); } }, icon("chevron-down", 14, 2.2));
  const jump = (name, title, act, extra) => h("button.side-row", { onclick: act, "data-go": title }, icon(name, 17), h("span.grow", null, title), extra);
  const node = h("aside.side", null,
    h("div.side-top", { "data-tauri-drag-region": true }),
    h("button.search.side-search", { onclick: openPalette }, icon("search", 15), h("span.grow", null, "Search or go to"), h("kbd", null, store.boot.platform === "macos" ? "Cmd K" : "Ctrl K")),
    mine,
    h("div.side-links", null, jump("compose", "New", () => goHome(true)), jump("board", "Workboard", () => goTo("board"), needed), jump("dashboard", "Dashboard", () => goTo("dashboard"))),
    list,
    h("div.side-foot", null, jump("activity", "All work", activitySheet, count), jump("settings", "Settings", () => settingsSheet())));

  const head = (title) => { if (!heads.has(title)) heads.set(title, h("h4.side-head", null, title)); return heads.get(title); };
  function row(item) {
    let known = rows.get(item.id);
    const run = runOf(item.id), waiting = run?.status === "waiting", is = `${run?.status}|${run?.id}|${Boolean(item.local)}|${item.shared}|${item.job}`;
    if (!known) {
      const title = h("b.clip"), under = h("small.clip.muted"), sign = h("span.side-sign"), when = h("span.tiny.muted");
      const button = h("button.thread", { "data-id": item.id, onclick: () => openThread(known.id), oncontextmenu: (event) => { event.preventDefault(); threadMenu(known.id); } }, sign, h("span.grow", null, title, under), when);
      known = { id: item.id, node: button, title, under, sign, when };
      rows.set(item.id, known);
      draggable(button, known);
      if (drawn) fadeIn(button, -8);
    }
    known.at = item.updatedAt;
    if (known.is !== is) {
      known.is = is;
      known.sign.replaceChildren(run ? stateRing(run.status, 14) : MARKS[item.job] ? MARKS[item.job]() : item.local ? modelMark(item.local.model, 14) : item.shared ? icon("users", 14) : "");
      known.sign.title = item.from ? `Shared by ${item.from}` : item.shared ? "Shared" : "";
      known.sign.hidden = !run && !item.local && !item.shared && !MARKS[item.job];
      known.sign.dataset.job = item.job ?? "";
      known.when.replaceChildren(run ? elapsed(run.startedAt) : ticker(() => stamp(known.at)));
      known.node.classList.toggle("live", Boolean(run));
      known.node.classList.toggle("needs", waiting);
    }
    if (!run) say(known.when.firstChild, stamp(known.at));
    say(known.title, item.title || "New conversation");
    const rests = !run && store.desk.working.find((w) => w.threadId === item.id && w.state === "resting");
    const savedDraft = !run ? draft(item.id).trim() : "";
    if (run) swap(known.under, waiting ? waitingWords() : doing(run));
    else if (savedDraft) say(known.under, `Draft: ${savedDraft.slice(0, 80)}`);
    else say(known.under, (rests && (rests.nextAt ? `${rests.waits || "Nothing for you to do"}, next look ${stamp(rests.nextAt)}` : rests.line)) || item.preview || "");
    known.under.classList.toggle("draft-tag", Boolean(savedDraft));
    known.under.hidden = !run && !savedDraft && !item.preview;
    known.node.setAttribute("aria-current", String(store.selected === item.id));
    return known.node;
  }
  /** A thread that belongs to the main chat sits under it until it is closed. */
  function linked(item) {
    const node = row(item), known = rows.get(item.id);
    if (!known.shell) known.shell = h("div.linked", null, (known.close = plainIcon("x", "Close this thread", () => archive(known.id), 13)));
    if (node.parentNode !== known.shell) known.shell.prepend(node);
    // Work that is still going is not closed by a slip of the mouse.
    known.close.hidden = Boolean(runOf(item.id) || unfinished(item.id) || store.desk.working.some((w) => w.threadId === item.id));
    return known.shell;
  }
  /** His tile says what needs you and how much is going on, or else what he is doing right now. */
  function drawMain(main, kids) {
    mine.hidden = !main;
    if (!main) return arrange(mine, []);
    const run = runOf(main.id), { needs, working } = store.desk, waiting = needs.length || (run?.status === "waiting" ? 1 : 0), going = working.filter((w) => w.state !== "resting").length, parts = [[going && `${going} working`, working.length > going && `${working.length - going} waiting on results`].filter(Boolean).join(", ")].filter(Boolean);
    tile.dataset.id = main.id;
    tile.setAttribute("aria-current", String(store.selected === main.id));
    say(loud, waiting ? `${waiting} ${waiting === 1 ? "needs" : "need"} you` : "");
    say(calm, parts.length ? (waiting ? ", " : "") + parts[0] : waiting ? "" : run ? doing(run) : main.preview || "Ready");
    const busy = Boolean(run) && run.status !== "waiting";
    orb.set({ storm: busy ? storm(run) : 0, energy: busy ? 0.85 : going ? 0.35 : 0.05, warm: waiting ? 0.5 : 0, alive: true, working: busy });
    // A problem, a question or something still to land is not finished.
    const over = kids.filter((t) => !runOf(t.id) && !unfinished(t.id) && !working.some((w) => w.threadId === t.id) && !["failed", "waiting", "working"].includes(t.job)), open = kids.filter((t) => !over.includes(t));
    const some = every || open.length <= FEW + 1 ? open : open.slice(0, FEW);
    say(more, every ? "Show fewer" : `${open.length - FEW} more`);
    say(ended, past ? "Hide finished" : `${over.length} finished`);
    away.hidden = !(store.desk.over ?? []).length;
    fold.hidden = !kids.length;
    fold.setAttribute("aria-label", folded ? "Show the jobs" : "Hide the jobs");
    fold.setAttribute("aria-expanded", String(!folded));
    if (fold.parentNode !== top) top.append(fold);
    arrange(mine, [top, ...(folded ? [] : [...some.map(linked), open.length > FEW + 1 && more, over.length && pastLine, ...(past ? over.map(linked) : [])])].filter(Boolean));
  }
  let drawn = false, held = null;
  // A pinned row can be dragged to another place among the pinned ones.
  function draggable(button, known) {
    const clear = () => { for (const one of list.querySelectorAll(".drop-over, .drop-under")) one.classList.remove("drop-over", "drop-under"); };
    const under = (event) => { const box = button.getBoundingClientRect(); return event.clientY > box.top + box.height / 2; };
    button.addEventListener("dragstart", (event) => { held = known.id; event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", known.title.textContent); });
    button.addEventListener("dragend", () => { held = null; clear(); });
    button.addEventListener("dragover", (event) => {
      if (!held || held === known.id || !button.draggable) return;
      event.preventDefault();
      clear();
      button.classList.add(under(event) ? "drop-under" : "drop-over");
    });
    button.addEventListener("drop", (event) => {
      if (!held || held === known.id || !button.draggable) return;
      event.preventDefault();
      const ids = pins().map((t) => t.id).filter((id) => id !== held);
      ids.splice(ids.indexOf(known.id) + (under(event) ? 1 : 0), 0, held);
      clear();
      pin(ids);
    });
  }
  function draw() {
    const open = store.threads.filter((t) => !t.archived), main = open.find((t) => t.main), pinned = store.can.threadOrder ? pins().map((t) => t.id) : [];
    const under = main ? children(main.id).filter((t) => !pinned.includes(t.id)).sort((a, b) => Boolean(runOf(b.id)) - Boolean(runOf(a.id))) : [], all = open.filter((t) => t !== main && !under.includes(t)), live = all.filter((t) => runOf(t.id)), kept = store.can.threadOrder ? pins().filter((t) => !runOf(t.id)) : [], rest = all.filter((t) => !runOf(t.id) && !kept.includes(t));
    const day = new Date().setHours(0, 0, 0, 0), today = rest.filter((t) => new Date(t.updatedAt) >= day), older = rest.filter((t) => new Date(t.updatedAt) < day);
    const wanted = [];
    drawMain(main, under);
    for (const [title, items] of [["Now", live], ["Pinned", kept], ["Today", today], ["Earlier", older]]) if (items.length) wanted.push(head(title), ...items.map(row));
    arrange(list, wanted);
    for (const [id, known] of rows) known.node.draggable = kept.some((t) => t.id === id);
    for (const id of rows.keys()) if (!open.some((t) => t.id === id)) rows.delete(id);
    const busy = store.runs.filter(isActive).length, needs = waitingCount() || (store.board?.threads ?? []).filter((t) => t.unread).length;
    say(count, busy ? String(busy) : "");
    say(needed, needs ? String(needs) : "");
    node.classList.toggle("guest", guest());
    node.querySelector('[data-go="Dashboard"]').hidden = Boolean(store.me) && !store.can.dashboard;
    for (const link of node.querySelectorAll(".side-links .side-row")) link.setAttribute("aria-current", String(store.page === ({ Dashboard: "dashboard", Workboard: "board" }[link.dataset.go] ?? "home")));
    drawn = true;
  }
  for (const topic of ["threads", "runs", "page", "board", "me", "watches", "desk", "draft"]) on(topic, draw);
  // The same row keeps its place when the server gives the conversation its name.
  on("renamed", ({ from, to }) => { const known = rows.get(from); if (known) { rows.delete(from); known.id = to; known.node.dataset.id = to; rows.set(to, known); } });
  draw();
  return node;
}
