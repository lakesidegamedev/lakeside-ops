// The left column: search, a new conversation, and every conversation, with
// the ones Andy is working in on top.
import { arrange, h, say } from "./dom.js";
import { icon } from "./icons.js";
import { fadeIn, swap } from "./motion.js";
import { elapsed, menu, stateRing, ticker } from "./parts.js";
import { activitySheet, settingsSheet } from "./sheets.js";
import { renameSheet } from "./rename.js";
import { linkedSheet } from "./chat.js";
import { archive, fork, goHome, goTo, isActive, on, openThread, pendingApprovals, runOf, store, thread } from "./store.js";
import { ago, doing } from "./text.js";
import { modelMark } from "./parts.js";

export function threadMenu(id) {
  const item = thread(id);
  if (!item) return;
  menu([
    ["Open", () => openThread(id)], ["Rename", () => renameSheet(id)], !item.local && null,
    !item.local && ["New linked thread", () => linkedSheet(id)], !item.local && ["Branch with history", () => fork(id, item.title + " branch")], null,
    ["Archive", () => archive(id), { off: Boolean(runOf(id)) }]
  ]);
}

export function sidebar(openPalette) {
  const list = h("nav.threads", { "aria-label": "Conversations" }), rows = new Map(), heads = new Map();
  const count = h("span.count.number");
  const jump = (name, title, act, extra) => h("button.side-row", { onclick: act, "data-go": title }, icon(name, 17), h("span.grow", null, title), extra);
  const node = h("aside.side", null,
    h("div.side-top", { "data-tauri-drag-region": true }),
    h("button.search.side-search", { onclick: openPalette }, icon("search", 15), h("span.grow", null, "Search or go to"), h("kbd", null, store.boot.platform === "macos" ? "Cmd K" : "Ctrl K")),
    h("div.side-links", null, jump("compose", "New", () => goHome(true)), jump("dashboard", "Dashboard", () => goTo("dashboard"))),
    list,
    h("div.side-foot", null, jump("activity", "All work", activitySheet, count), jump("settings", "Settings", () => settingsSheet())));

  const head = (title) => { if (!heads.has(title)) heads.set(title, h("h4.side-head", null, title)); return heads.get(title); };
  function row(item) {
    let known = rows.get(item.id);
    const run = runOf(item.id), waiting = run?.status === "waiting", is = `${run?.status}|${run?.id}|${Boolean(item.local)}`;
    if (!known) {
      const title = h("b.clip"), under = h("small.clip.muted"), sign = h("span.side-sign"), when = h("span.tiny.muted");
      const button = h("button.thread", { "data-id": item.id, onclick: () => openThread(known.id), oncontextmenu: (event) => { event.preventDefault(); threadMenu(known.id); } }, sign, h("span.grow", null, title, under), when);
      known = { id: item.id, node: button, title, under, sign, when };
      rows.set(item.id, known);
      if (drawn) fadeIn(button, -8);
    }
    if (known.is !== is) {
      known.is = is;
      known.sign.replaceChildren(run ? stateRing(run.status, 14) : item.local ? modelMark(item.local.model, 14) : "");
      known.sign.hidden = !run && !item.local;
      known.when.replaceChildren(run ? elapsed(run.startedAt) : ticker(() => ago(known.at)));
      known.node.classList.toggle("live", Boolean(run));
      known.node.classList.toggle("needs", waiting);
    }
    known.at = item.updatedAt;
    say(known.title, item.title || "New conversation");
    if (run) swap(known.under, waiting ? "Needs your answer" : doing(run)); else say(known.under, item.preview || "");
    known.under.hidden = !run && !item.preview;
    known.node.setAttribute("aria-current", String(store.selected === item.id));
    return known.node;
  }
  let drawn = false;
  function draw() {
    const all = store.threads.filter((t) => !t.archived), live = all.filter((t) => runOf(t.id)), rest = all.filter((t) => !runOf(t.id));
    const day = new Date().setHours(0, 0, 0, 0), today = rest.filter((t) => new Date(t.updatedAt) >= day), older = rest.filter((t) => new Date(t.updatedAt) < day);
    const wanted = [];
    for (const [title, items] of [["Now", live], ["Today", today], ["Earlier", older]]) if (items.length) wanted.push(head(title), ...items.map(row));
    arrange(list, wanted);
    for (const id of rows.keys()) if (!all.some((t) => t.id === id)) rows.delete(id);
    const busy = store.runs.filter(isActive).length, needs = pendingApprovals().length;
    say(count, needs ? String(needs) : busy ? String(busy) : "");
    count.classList.toggle("needs", needs > 0);
    for (const link of node.querySelectorAll(".side-links .side-row")) link.setAttribute("aria-current", String(link.dataset.go === "Dashboard" ? store.page === "dashboard" : store.page === "home"));
    drawn = true;
  }
  for (const topic of ["threads", "runs", "page"]) on(topic, draw);
  // The same row keeps its place when the server gives the conversation its name.
  on("renamed", ({ from, to }) => { const known = rows.get(from); if (known) { rows.delete(from); known.id = to; known.node.dataset.id = to; rows.set(to, known); } });
  draw();
  return node;
}
