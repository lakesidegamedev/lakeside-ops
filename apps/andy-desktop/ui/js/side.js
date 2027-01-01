// The left column: search, a new conversation, and every conversation, with
// the ones Andy is working in on top.
import { arrange, h, say } from "./dom.js";
import { icon } from "./icons.js";
import { fadeIn, swap } from "./motion.js";
import { elapsed, menu, plainIcon, stateRing, ticker } from "./parts.js";
import { activitySheet, settingsSheet } from "./sheets.js";
import { renameSheet } from "./rename.js";
import { linkedSheet } from "./chat.js";
import { canShare, peopleSheet } from "./people.js";
import { archive, canNudge, children, command, fork, goHome, goTo, guest, guestIn, isActive, on, openThread, pin, pins, runOf, store, thread, unfinished, waitingCount, waitingWords } from "./store.js";
import { ago, doing } from "./text.js";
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

const MARKS = { done: () => icon("check", 13, 2.4), failed: () => icon("warning", 13, 2), waiting: () => stateRing("waiting", 14), working: () => stateRing("queued", 14) };

export function sidebar(openPalette) {
  const list = h("nav.threads", { "aria-label": "Conversations" }), rows = new Map(), heads = new Map();
  const count = h("span.count.number"), needed = h("span.count.number.needs");
  const jump = (name, title, act, extra) => h("button.side-row", { onclick: act, "data-go": title }, icon(name, 17), h("span.grow", null, title), extra);
  const node = h("aside.side", null,
    h("div.side-top", { "data-tauri-drag-region": true }),
    h("button.search.side-search", { onclick: openPalette }, icon("search", 15), h("span.grow", null, "Search or go to"), h("kbd", null, store.boot.platform === "macos" ? "Cmd K" : "Ctrl K")),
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
      known.when.replaceChildren(run ? elapsed(run.startedAt) : ticker(() => ago(known.at)));
      known.node.classList.toggle("live", Boolean(run));
      known.node.classList.toggle("needs", waiting);
    }
    if (!run) say(known.when.firstChild, ago(known.at));
    say(known.title, item.title || "New conversation");
    if (run) swap(known.under, waiting ? waitingWords() : doing(run)); else say(known.under, item.preview || "");
    known.under.hidden = !run && !item.preview;
    known.node.setAttribute("aria-current", String(store.selected === item.id));
    return known.node;
  }
  /** A thread that belongs to the main chat sits under it until it is closed. */
  function linked(item) {
    const node = row(item), known = rows.get(item.id);
    if (!known.shell) known.shell = h("div.linked", null, (known.close = plainIcon("x", "Close this thread", () => archive(known.id), 13)));
    if (node.parentNode !== known.shell) known.shell.prepend(node);
    // Work that is still going is not closed by a slip of the mouse.
    known.close.hidden = Boolean(runOf(item.id) || unfinished(item.id));
    return known.shell;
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
    const every = store.threads.filter((t) => !t.archived), main = every.find((t) => t.main), pinned = store.can.threadOrder ? pins().map((t) => t.id) : [];
    const under = main ? children(main.id).filter((t) => !pinned.includes(t.id)).sort((a, b) => Boolean(runOf(b.id)) - Boolean(runOf(a.id))) : [], all = every.filter((t) => t !== main && !under.includes(t)), live = all.filter((t) => runOf(t.id)), kept = store.can.threadOrder ? pins().filter((t) => !runOf(t.id)) : [], rest = all.filter((t) => !runOf(t.id) && !kept.includes(t));
    const day = new Date().setHours(0, 0, 0, 0), today = rest.filter((t) => new Date(t.updatedAt) >= day), older = rest.filter((t) => new Date(t.updatedAt) < day);
    const wanted = main ? [row(main), ...under.map(linked)] : [];
    for (const [title, items] of [["Now", live], ["Pinned", kept], ["Today", today], ["Earlier", older]]) if (items.length) wanted.push(head(title), ...items.map(row));
    arrange(list, wanted);
    for (const [id, known] of rows) known.node.draggable = kept.some((t) => t.id === id);
    for (const id of rows.keys()) if (!every.some((t) => t.id === id)) rows.delete(id);
    const busy = store.runs.filter(isActive).length, needs = waitingCount() || (store.board?.threads ?? []).filter((t) => t.unread).length;
    say(count, busy ? String(busy) : "");
    say(needed, needs ? String(needs) : "");
    node.classList.toggle("guest", guest());
    node.querySelector('[data-go="Dashboard"]').hidden = Boolean(store.me) && !store.can.dashboard;
    for (const link of node.querySelectorAll(".side-links .side-row")) link.setAttribute("aria-current", String(store.page === ({ Dashboard: "dashboard", Workboard: "board" }[link.dataset.go] ?? "home")));
    drawn = true;
  }
  for (const topic of ["threads", "runs", "page", "board", "me", "watches"]) on(topic, draw);
  // The same row keeps its place when the server gives the conversation its name.
  on("renamed", ({ from, to }) => { const known = rows.get(from); if (known) { rows.delete(from); known.id = to; known.node.dataset.id = to; rows.set(to, known); } });
  draw();
  return node;
}
