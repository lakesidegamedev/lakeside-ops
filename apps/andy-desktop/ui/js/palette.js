// Go to anything: conversations, screens, commands and files, from the keyboard.
import { call } from "#native";
import { h } from "./dom.js";
import { appleIcon, icon } from "./icons.js";
import { effortSheet } from "./effort.js";
import { modelSheet } from "./picker.js";
import { sheet, topSheet } from "./parts.js";
import { activitySheet, alertsSheet, settingsSheet, usageSheet } from "./sheets.js";
import { askAndy, command, goHome, goTo, openThread, runOf, setDraft, setNight, setUltra, shout, startChat, store } from "./store.js";
import { openFile } from "./work.js";

/** Every letter in order scores, whole starts score best. */
function score(needle, text) {
  const low = text.toLowerCase(), at = low.indexOf(needle);
  if (at === 0) return 100;
  if (at > 0) return low[at - 1] === " " || low[at - 1] === "/" ? 80 : 60;
  let from = 0;
  for (const c of needle) { from = low.indexOf(c, from) + 1; if (!from) return 0; }
  return 20;
}

let card = null;
export function palette() {
  if (card) return card.close();
  if (topSheet()) return;
  card = sheet("", (body, close, node) => {
    const box = h("input", { placeholder: "Go to a conversation, file or command", spellcheck: "false", autofocus: true, "aria-label": "Search" }), list = h("div.found", { role: "listbox" });
    let items = [], at = 0, files = [], round = 0, findTimer = 0;
    const go = (title, sign, act, note, group = "Go to") => ({ title, sign, act, note, group });
    const places = [
      go("New conversation", "compose", () => goHome(true)), go("Workboard", "board", () => goTo("board")), store.can.dashboard && go("Dashboard", "dashboard", () => goTo("dashboard")), go("Usage", "chart", usageSheet), go("All work", "activity", activitySheet), store.can.alerts && go("Alerts", "bell", alertsSheet),
      store.selected && go("Find in conversation", "search", () => shout("find-in-chat")),
      store.can.desk && store.desk?.ultra && go(store.desk.ultra.on ? "Turn Ultra off" : "Turn Ultra on", "bolt", () => setUltra(!store.desk.ultra.on)),
      store.can.desk && store.desk?.night && go(store.desk.night.on ? "Turn Night shift off" : "Turn Night shift on", "moon", () => setNight(!store.desk.night.on)),
      store.can.listen && go("Talk to Andy", "mic", () => shout("menu", { id: "talk" })), go("Code", "code", () => shout("open-pane", "code")), go("Localhost", "globe", () => shout("open-pane", "preview")), store.can.desktop && go("His screen", "monitor", () => shout("open-pane", "screen")),
      go("Model", "cpu", modelSheet), go("Effort", "gauge", effortSheet), go("Open a folder", "folder", () => shout("menu", { id: "folder" })), go("Settings", "settings", () => settingsSheet()), go("Studio tools", "plug", () => settingsSheet("tools")),
      go("Quit Andy", "x", () => call("window_do", { what: "quit" }), "Closing the window keeps him by the clock")
    ].filter(Boolean);
    const pick = (item) => { close(); setTimeout(item.act, 0); };
    function draw() {
      const needle = box.value.trim().toLowerCase();
      const threads = store.threads.filter((t) => !t.archived).map((t) => ({ ...go(t.title || "New conversation", "chat", () => openThread(t.id), runOf(t.id) ? "Working" : null, "Conversations"), more: t.preview }));
      const commands = store.commands.map((c) => ({ ...go("/" + c.name, null, () => { if (c.argHint && !c.argHint.includes("optional")) { setDraft(store.selected, `/${c.name} `); shout("compose"); } else command("/" + c.name); }, c.description, "Commands"), apple: c.icon }));
      const pool = needle ? [...threads, ...places, ...commands] : [...threads.slice(0, 6), ...places];
      items = needle ? pool.map((item) => ({ item, points: Math.max(score(needle, item.title), item.more?.toLowerCase().includes(needle) ? 30 : 0) })).filter((x) => x.points).sort((a, b) => b.points - a.points).slice(0, 14).map((x) => x.item) : pool;
      items = [...items, ...files.map((f) => go(f.path.split("/").at(-1), "file", () => openFile(f.folder, f.path), f.path, "Files"))];
      if (needle) items.push(go(`Ask Andy: ${box.value.trim()}`, "sparkle", () => (store.selected ? askAndy(box.value.trim()) : startChat(box.value.trim())), null, "Ask"));
      const order = [...new Set(items.map((i) => i.group))];
      items = order.flatMap((group) => items.filter((i) => i.group === group));
      at = Math.min(at, Math.max(0, items.length - 1));
      const parts = [];
      items.forEach((item, i) => {
        if (items[i - 1]?.group !== item.group) parts.push(h("h4.group", null, item.group));
        parts.push(h("button.found-row", { role: "option", tabindex: "-1", "aria-selected": String(i === at), onpointermove: () => { if (at !== i) { at = i; mark(); } }, onclick: () => pick(item) }, h("span.lead.muted", null, item.sign ? icon(item.sign, 16) : appleIcon(item.apple, 16)), h("span.clip.found-title", null, item.title), item.note && h("small.muted.clip.grow", null, item.note)));
      });
      list.replaceChildren(...parts);
    }
    function mark(scroll) { [...list.querySelectorAll(".found-row")].forEach((n, i) => { n.setAttribute("aria-selected", String(i === at)); if (scroll && i === at) n.scrollIntoView({ block: "nearest" }); }); }
    box.oninput = () => {
      at = 0;
      const mine = ++round, needle = box.value.trim();
      clearTimeout(findTimer);
      files = [];
      draw();
      if (needle.length < 2) return;
      findTimer = setTimeout(async () => {
        const folders = await call("folders").catch(() => []);
        const all = await Promise.all(folders.map((f) => call("find_files", { folder: f.id, query: needle }).then((found) => found.map((path) => ({ folder: f.id, path })), () => [])));
        if (mine !== round) return;
        files = all.flat().slice(0, 8);
        if (files.length) draw();
      }, 140);
    };
    box.onkeydown = (event) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); at = (at + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length; mark(true); }
      else if (event.key === "Enter" && items[at]) { event.preventDefault(); pick(items[at]); }
    };
    node.classList.add("finder");
    body.append(h("label.search", null, icon("search", 17), box), list);
    draw();
    return () => { clearTimeout(findTimer); card = null; };
  }, { className: "finder" });
}
