// The window: sidebar, the page in the middle, and the pane beside it.
import { call } from "#native";
import { h, say } from "./dom.js";
import { icon } from "./icons.js";
import { board } from "./board.js";
import { Chat, linkedSheet } from "./chat.js";
import { chime } from "./chimes.js";
import { home } from "./home.js";
import { Light } from "./light.js";
import { fadeIn, leave, swap } from "./motion.js";
import { closeSheets, menu, onSheets, picked, round, shimmer, showToast, topSheet } from "./parts.js";
import { localName, modelName } from "./models.js";
import { modelSheet } from "./picker.js";
import { palette } from "./palette.js";
import { canShare, faces, peopleSheet, roleName } from "./people.js";
import { renameSheet } from "./rename.js";
import { applyGlow, applyLook, applyZoom, connectScreen, localToolsSheet, settingsSheet, usageSheet } from "./sheets.js";
import { rail } from "./rail.js";
import { sidebar } from "./side.js";
import { talk } from "./talk.js";
import { startReading } from "./voice.js";
import { archive, begin, canNudge, command, fork, goHome, goTo, guestIn, load, moving, on, openThread, onPlan, quiet, refresh, runOf, setLocal, shout, startChat, stop, store, tell, thread, toast, waitingCount, waitingWords, watchShared } from "./store.js";
import { doing, storm } from "./text.js";
import { dashboard } from "./widgets.js";
import { workPane } from "./work.js";

const root = document.documentElement;
const boot = await begin();
root.dataset.platform = boot.platform;
root.classList.toggle("on-glass", Boolean(boot.glass));
applyLook();
applyZoom();

const veil = new Light("veil", { scale: 0.34, fps: 20, className: "veil" });
const page = h("div.page"), stage = h("main.stage", null, page), pane = workPane();
const mac = boot.platform === "macos";
const controls = !mac && h("div.window-controls", null, [["minimize", "minus", "Minimize"], ["maximize", "stop", "Maximize"], ["close", "x", "Close"]].map(([what, sign, label]) => h("button", { "data-what": what, "aria-label": label, title: label, onclick: () => call("window_do", { what }) }, icon(sign, what === "maximize" ? 11 : 15, what === "maximize" ? 2 : 1.6))));
const frame = h("div.frame");
document.body.append(veil.canvas, frame, ...(controls ? [controls] : []));
// The light sits behind the conversation, wherever the panes leave it.
new ResizeObserver(() => { const box = stage.getBoundingClientRect(), whole = innerWidth || 1; veil.aim = [(box.left + box.width / 2) / whole, box.width / 2 / whole]; veil.wake(); }).observe(stage);
const breathe = () => { const going = store.boot.paired && moving().length > 0; veil.set({ energy: going ? 0.25 : 0, warm: waitingCount() ? 0.12 : 0, alive: true, working: false }); };

// The strip along the top -----------------------------------------------------------------------

const orb = new Light("orb", { className: "small-orb" }), title = h("b.clip"), status = shimmer("", false);
const nameplate = h("button.nameplate.glass", { onclick: threadActions, "aria-label": "Conversation options" }, h("span.plate-orb", null, orb.canvas), h("span.plate-words", null, title, status), icon("chevron-down", 13, 2.2));
const heading = h("h1.page-title", { "data-tauri-drag-region": true });
const paneButton = round("pane", "Workspace", () => pane.toggle(), { size: 17 }), sideButton = round("sidebar", "Sidebar", () => flipSide(), { size: 17 });
const shareButton = h("button.share.glass", { "aria-label": "People in this chat", title: "People in this chat", hidden: true, onclick: () => peopleSheet(store.selected) });
const strip = h("header.strip", { "data-tauri-drag-region": true }, sideButton, nameplate, heading, h("span.grow", { "data-tauri-drag-region": true }), shareButton, paneButton);

function threadActions() {
  const item = thread(store.selected);
  if (!item) return;
  const local = item.local;
  if (guestIn(item)) return peopleSheet(item.id);
  menu([(local || store.can.models) && ["Model", modelSheet], ["Rename", () => renameSheet(item.id)], canNudge(item) && ["Get this moving", () => command("/nudge", item.id)], store.can.people && canShare(item) && ["People", () => peopleSheet(item.id)], null,
    !local && store.can.fork && ["New linked thread", () => linkedSheet(item.id)], !local && store.can.fork && ["Branch with history", () => fork(item.id, item.title + " branch")], local && ["Studio tools", () => localToolsSheet(item.id, setLocal)],
    !local && store.can.desktop && ["Show his screen", () => pane.show("screen")], (local || store.can.fork || store.can.desktop) && null, ["Archive", () => archive(item.id), { off: Boolean(runOf(item.id)) }]]);
}
function plate() {
  const item = thread(store.selected), run = item && runOf(item.id);
  nameplate.hidden = !item;
  heading.hidden = Boolean(item) || store.page === "home";
  say(heading, store.page === "dashboard" ? "Dashboard" : store.page === "board" ? "Workboard" : "");
  const share = item && store.can.people && canShare(item), who = share ? (item.people ?? []).map((p) => p.id + p.name).join() : null;
  shareButton.hidden = !share;
  if (share && shareButton.dataset.who !== who) { shareButton.dataset.who = who; shareButton.replaceChildren(...[faces(item.id), icon("user-plus", 16), !who && "Share"].filter(Boolean)); }
  if (!item) { orb.set({ alive: false, working: false }); return; }
  say(title, item.title || "New conversation");
  swap(status, run ? (run.status === "waiting" ? waitingWords() : doing(run)) : item.local ? `${localName(item.local)}, ${onPlan(item.local) ? "on your own plan" : "on this computer"}` : guestIn(item) ? `${item.from ? `Shared by ${item.from}, ` : ""}${roleName(item.yourRole).toLowerCase()}` : item.main && store.desk.working.some((w) => w.state !== "resting") ? `${store.desk.working.filter((w) => w.state !== "resting").length} working` : item.model ? modelName(item.model) : "Ready");
  status.classList.toggle("on", Boolean(run) && run.status !== "waiting");
  orb.set({ storm: storm(run), energy: run ? (run.status === "waiting" ? 0.35 : 0.85) : 0.05, warm: run?.status === "waiting" ? 1 : 0, alive: true, working: Boolean(run) && run.status !== "waiting" });
}
function flipSide(open = !root.classList.contains("no-side") ? false : true) { root.classList.toggle("no-side", !open); store.kept.sidebar = open; call("keep", { name: "sidebar", value: open }).catch(() => {}); }

// Pages --------------------------------------------------------------------------------------------

let shown = null, key = "";
function show() {
  const next = store.page === "chat" ? "chat:" + store.selected : store.page;
  plate();
  if (next === key) return;
  key = next;
  const old = shown;
  requestAnimationFrame(seat);
  if (store.page === "chat" && thread(store.selected)) shown = new Chat(store.selected);
  else if (store.page === "dashboard") { const grid = dashboard(); shown = { node: h("div.dashboard", null, grid.node), end: grid.end }; }
  else if (store.page === "board") shown = board();
  else shown = home();
  page.append(shown.node);
  if (old) {
    old.node.classList.add("going");
    leave(old.node, [{ opacity: 1 }, { opacity: 0 }]).then(() => old.end());
    fadeIn(shown.node, 10, { duration: 240, easing: "cubic-bezier(.2,.8,.2,1)" });
  }
}
on("renamed", ({ from, to }) => { if (key === "chat:" + from) { key = "chat:" + to; shown.rename(to); } });

// News that reaches past the page --------------------------------------------------------------------

let counted = -1;
function attention() {
  breathe();
  plate();
  const count = waitingCount();
  if (count !== counted) call("attention", { count: (counted = count) }).catch(() => {});
}
on("runs", attention);
on("board", attention);
on("threads", plate);
on("desk", plate);
on("desk", applyGlow);
on("page", show);
on("toast", (detail) => (detail && typeof detail === "object" && "words" in detail ? showToast(detail.words, detail.action) : showToast(detail)));
const inView = (id) => document.hasFocus() && store.page === "chat" && store.selected === id;
on("needs-you", ({ title, body }) => { if (quiet()) return; chime("needs"); call("notify", { title, body }).catch(() => {}); });
on("finished", ({ title, body, threadId, outcome }) => {
  if (outcome === "needs" && quiet()) return;
  // An answer or a question arriving right in front of you needs no bell. Trouble does.
  if (outcome === "failed" || !inView(threadId)) chime(outcome);
  call("notify", { title: outcome === "needs" ? `${title} needs you` : title, body }).catch(() => {});
});
// The bar of a spoken conversation stays in reach where there is no box to type in.
const seat = () => { if (talk.on && !["chat", "home"].includes(store.page)) stage.append(talk.bar()); };
on("talk", seat);
on("open-pane", (tab) => pane.show(tab));
on("local-setup", () => settingsSheet("local"));
on("local-tools", (id) => localToolsSheet(id, setLocal));
on("signed-out", () => location.reload());
// Windows takes the glass away from a window that fills the screen, which would leave a hole where the background was.
on("window", ({ full, max }) => { root.classList.toggle("on-glass", Boolean(store.boot.glass) && !full && !max); root.classList.toggle("full", Boolean(full)); });
on("quick", ({ text }) => { goHome(); import("./store.js").then(({ send }) => send(text, { to: null })); });
onSheets(() => requestAnimationFrame(() => pane.place()));

const ACTS = {
  new: () => goHome(true), palette, talk: () => { if (!talk.on && !["chat", "home"].includes(store.page)) goHome(); talk.toggle(); }, dashboard: () => goTo("dashboard"), settings: () => settingsSheet(), code: () => pane.toggle("code"), preview: () => pane.toggle("preview"),
  folder: () => { pane.show("code"); shout("open-folder"); }, sidebar: () => flipSide(), stop: () => { const run = runOf(store.selected); if (run) stop(run.id); }
};
on("menu", ({ id }) => { if (!picked(id) && ACTS[id] && store.boot.paired) { if (topSheet() && id !== "palette") closeSheets(); ACTS[id](); } });

// The menu bar on a Mac already owns most of these keys.
const KEYS = mac ? { b: "sidebar", ".": "stop", j: "talk" } : { j: "talk", n: "new", k: "palette", d: "dashboard", e: "code", l: "preview", o: "folder", ",": "settings", b: "sidebar", ".": "stop" };
addEventListener("keydown", (event) => {
  // The web view has a fullscreen of its own that leaves the window behind.
  if (event.key === "F11") { event.preventDefault(); if (!event.repeat) call("window_do", { what: "fullscreen" }).catch(() => {}); return; }
  const held = mac ? event.metaKey : event.ctrlKey;
  if (!held || event.altKey || !store.boot.paired || event.defaultPrevented) return;
  const key = event.key.toLowerCase();
  if (event.shiftKey) {
    if (key === "m") { event.preventDefault(); modelSheet(); return; }
    if (key === "b") { event.preventDefault(); goTo("board"); return; }
    if (key === "u") { event.preventDefault(); usageSheet(); return; }
    return;
  }
  if (key === "f" && store.page === "chat" && store.selected) { event.preventDefault(); shout("find-in-chat"); return; }
  if (event.key === "[" || event.key === "]") {
    const visible = [...document.querySelectorAll(".side .main-tile[data-id], .side .thread[data-id]")].map((n) => n.dataset.id).filter(Boolean);
    if (visible.length) {
      const idx = visible.indexOf(store.selected), step = event.key === "]" ? 1 : -1;
      const next = visible[(idx < 0 ? 0 : idx + step + visible.length) % visible.length];
      if (next) { event.preventDefault(); openThread(next); return; }
    }
  }
  const act = KEYS[key];
  if (act) { event.preventDefault(); shout("menu", { id: act }); return; }
  const place = "123456789".indexOf(event.key);
  if (place >= 0) {
    const visible = [...document.querySelectorAll(".side .main-tile[data-id], .side .thread[data-id]")].map((n) => n.dataset.id).filter(Boolean);
    const id = visible[place] ?? store.threads.filter((t) => !t.archived)[place]?.id;
    if (id) { event.preventDefault(); openThread(id); }
  }
});
// A page has a right click menu of its own; a program does not, except where words can be edited or copied.
addEventListener("contextmenu", (event) => { if (!event.target.closest("textarea,input,.words,.bubble,.editor-holder") && !event.defaultPrevented) event.preventDefault(); });
addEventListener("dragover", (event) => event.preventDefault());
addEventListener("drop", (event) => event.preventDefault());

setInterval(() => { if (!document.hidden) watchShared(); }, 4000);
let looked = Date.now();
setInterval(() => { if (Date.now() - looked >= (document.hidden ? 60_000 : 20_000)) { looked = Date.now(); refresh(); } }, 5000);
addEventListener("focus", () => { if (Date.now() - looked > 4000) { looked = Date.now(); refresh(); } });

function open() {
  frame.replaceChildren(sidebar(palette), stage, rail(), pane.node);
  stage.replaceChildren(page, strip);
  if (store.kept.sidebar === false) root.classList.add("no-side");
  show();
  startReading();
  breathe();
  tell("notice");
  load();
  if (store.kept.pane?.open) pane.show(store.kept.pane.tab ?? "code");
}
if (boot.paired) open();
else { frame.replaceChildren(stage); connectScreen(open); }
breathe();
if (store.error) toast(store.error);
// The window stays hidden until there is something in it.
setTimeout(() => { call("ready").catch(() => {}); if (HARNESS) window.andy = { store, pane, goTo, openThread, tell }; }, 0);
