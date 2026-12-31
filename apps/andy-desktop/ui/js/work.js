// The pane beside the chat: files to edit, a site running on this computer,
// and Andy's own screen.
import { call } from "#native";
import { clamp, h } from "./dom.js";
import { icon } from "./icons.js";
import { animate, fadeIn, snappy } from "./motion.js";
import { ask, menu, pill, plainIcon, segments, spinner, topSheet } from "./parts.js";
import { askAndy, draft, fail, keep, on, setDraft, shout, store } from "./store.js";

const TABS = [["code", "Code"], ["preview", "Localhost"], ["screen", "His screen"]];
// Room for the tabs next to the window's own buttons.
const LEAST = 450;
let pane = null;

/** Keeps a native web view exactly over its place in the page, and out of the way of everything else. */
class Window {
  constructor(name) {
    this.name = name;
    this.node = h("div.view-place");
    this.open = false;
    this.is = "";
    this.sizes = new ResizeObserver(() => this.place());
    this.sizes.observe(this.node);
  }
  place() {
    const box = this.node.getBoundingClientRect(), hidden = !this.open || !this.node.isConnected || box.width < 2 || Boolean(topSheet()) || pane?.moving;
    const at = hidden ? null : [box.left, box.top, box.width, box.height].map(Math.round), is = String(at);
    if (is === this.is) return;
    this.is = is;
    call("view_place", { view: this.name, at }).catch(() => {});
  }
  async go(url) { this.open = true; this.is = ""; this.place(); return call("view_open", { view: this.name, url }); }
}

export function workPane() {
  const kept = store.kept.pane ?? {}, body = h("div.work-body"), handle = h("div.work-handle", { "aria-hidden": "true" });
  // Andy's own screen is his owner's to watch.
  const tabs = segments(TABS.filter(([id]) => id !== "screen" || !store.me || store.can.desktop), kept.tab ?? "code", (tab) => pane.show(tab));
  const node = h("section.work", { "aria-label": "Workspace", hidden: true }, handle, h("header.work-head", { "data-tauri-drag-region": true }, tabs, h("span.grow", { "data-tauri-drag-region": true }), plainIcon("x", "Close", () => pane.close(), 16)), body);
  const screens = {};
  const views = { preview: new Window("preview"), screen: new Window("screen") };
  let width = clamp(kept.width ?? Math.round(innerWidth * 0.42), LEAST, 1400);
  const fit = () => { const side = document.querySelector(".side")?.offsetWidth ?? 0; node.style.width = Math.max(LEAST, Math.min(width, innerWidth - side - 380)) + "px"; };
  fit();
  addEventListener("resize", fit);
  handle.onpointerdown = (event) => {
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    const from = event.clientX, was = node.offsetWidth;
    node.classList.add("sizing");
    handle.onpointermove = (move) => { width = clamp(was + from - move.clientX, LEAST, innerWidth - 380); fit(); };
    handle.onpointerup = () => { handle.onpointermove = handle.onpointerup = null; node.classList.remove("sizing"); keep("pane", { ...store.kept.pane, width }); };
  };
  pane = {
    node, tab: null, moving: false,
    get open() { return !node.hidden; },
    async show(tab) {
      const was = node.hidden;
      if (!was && this.tab === tab) return;
      this.tab = tab;
      tabs.place(tab);
      keep("pane", { ...store.kept.pane, tab, open: true });
      const screen = (screens[tab] ??= tab === "code" ? codeScreen() : tab === "preview" ? previewScreen(views.preview) : watchScreen(views.screen));
      body.replaceChildren(screen.node);
      if (was) {
        node.hidden = false;
        fit();
        this.moving = true;
        document.documentElement.classList.add("with-pane");
        await animate(node, [{ transform: "translateX(48px)", opacity: 0 }, { transform: "none", opacity: 1 }], snappy(0.34)).finished.catch(() => {});
        this.moving = false;
      } else fadeIn(screen.node, 6, { duration: 160, easing: "ease-out" });
      screen.seen?.();
      this.place();
    },
    async close() {
      if (node.hidden) return;
      this.moving = true;
      this.place();
      keep("pane", { ...store.kept.pane, open: false });
      await animate(node, [{ transform: "none", opacity: 1 }, { transform: "translateX(48px)", opacity: 0 }], { duration: 150, easing: "ease-in" }).finished.catch(() => {});
      node.hidden = true;
      this.moving = false;
      document.documentElement.classList.remove("with-pane");
    },
    toggle(tab = this.tab ?? kept.tab ?? "code") { return this.open && this.tab === tab ? this.close() : this.show(tab); },
    place() { for (const view of Object.values(views)) view.place(); },
    code: () => (screens.code ??= codeScreen())
  };
  return pane;
}

export async function openFile(folder, path) { await pane.show("code"); pane.code().open(folder, path); }

// Code ----------------------------------------------------------------------------------------

function codeScreen() {
  const tree = h("div.tree", { role: "tree" }), strip = h("div.file-tabs"), holder = h("div.editor"), foot = h("div.file-foot.tiny.muted");
  const node = h("div.code-screen", null, tree, h("div.file-area", null, strip, holder, foot));
  const files = new Map();
  let folders = [], open = null, editor = null;
  const welcome = () => h("div.empty.quiet-empty", null, icon("folder-open", 30, 1.3), h("p.sub.muted", null, folders.length ? "Pick a file, or press " + (store.boot.platform === "macos" ? "Cmd" : "Ctrl") + " K to find one." : "Open a folder to read and edit it beside the chat. Andy's app can only reach folders you open here."), !folders.length && pill("Open a folder", add));

  async function add() { try { const folder = await call("folder_open"); if (folder) { if (!folders.some((f) => f.id === folder.id)) folders.push(folder); draw(); } } catch (error) { fail(error); } }
  async function branch(folder, path, into, depth) {
    try {
      const items = await call("entries", { folder, path });
      into.replaceChildren(...items.map((item) => {
        const full = path ? `${path}/${item.name}` : item.name;
        if (!item.folder) return h("button.leaf", { "data-file": folder + ":" + full, style: { "--depth": depth }, onclick: () => show(folder, full) }, icon("file", 13), h("span.clip", null, item.name));
        const inside = h("div.twigs", { hidden: true }), row = h("button.leaf.dir", { "aria-expanded": "false", style: { "--depth": depth }, onclick: () => { const now = inside.hidden; inside.hidden = !now; row.setAttribute("aria-expanded", String(now)); if (now && !inside.childElementCount) branch(folder, full, inside, depth + 1); } }, icon("chevron-right", 12, 2.2), h("span.clip", null, item.name));
        return h("div", null, row, inside);
      }));
      mark();
    } catch (error) { into.replaceChildren(h("p.tiny.muted", null, error?.message ?? "This folder did not open.")); }
  }
  function draw() {
    node.classList.toggle("no-folder", !folders.length);
    tree.replaceChildren(...folders.map((folder) => {
      const inside = h("div.twigs");
      branch(folder.id, "", inside, 0);
      return h("div.root", null, h("div.root-head", null, h("b.clip.grow", { title: folder.path }, folder.name), plainIcon("x", "Close folder", async () => { await call("folder_close", { folder: folder.id }); folders = folders.filter((f) => f !== folder); for (const [id, file] of files) if (file.folder === folder.id) files.delete(id); if (open && !files.has(open)) { open = null; } draw(); tabs(); body(); }, 12)), inside);
    }), folders.length ? h("button.leaf.muted.add-folder", { onclick: add }, icon("plus", 13), "Open a folder") : "");
    body();
  }
  function mark() { for (const leaf of tree.querySelectorAll("[data-file]")) leaf.setAttribute("aria-current", String(leaf.dataset.file === open)); }
  function tabs() {
    strip.hidden = !files.size;
    strip.replaceChildren(...[...files].map(([id, file]) => h("div.file-tab", { "aria-current": String(id === open), title: file.path }, h("button.clip", { onclick: () => show(file.folder, file.path), onauxclick: (event) => { if (event.button === 1) shut(id); } }, file.path.split("/").at(-1)), file.dirty ? h("i.unsaved", { title: "Not saved" }) : null, plainIcon("x", "Close file", () => shut(id), 11))));
    mark();
  }
  async function shut(id) {
    const file = files.get(id);
    if (file?.dirty && !(await ask("Close without saving?", `Your changes to ${file.path.split("/").at(-1)} will be lost.`, "Close", { danger: true }))) return;
    files.delete(id);
    if (open === id) { open = [...files.keys()].at(-1) ?? null; body(); }
    tabs();
  }
  function status() {
    const file = files.get(open);
    foot.hidden = !file;
    if (file) foot.replaceChildren(h("span.clip.grow", null, file.path), h("span.number", null, editor?.where() ?? ""), h("button.link.tiny", { onclick: share }, "Ask Andy"), file.dirty ? h("button.link.tiny.strong", { onclick: () => save() }, "Save") : h("span", null, "Saved"));
  }
  async function body() {
    const file = files.get(open);
    status();
    if (!file) { holder.replaceChildren(welcome()); return; }
    if (!editor) {
      holder.replaceChildren(h("div.loading", null, spinner(18)));
      const { Editor } = await import("./editor.js");
      editor ??= new Editor({ changed: () => { const now = files.get(open); if (now && !now.dirty) { now.dirty = true; tabs(); } status(); }, moved: status, save: () => save(), ask: share });
    }
    if (files.get(open) !== file) return;
    if (editor.node.parentNode !== holder) holder.replaceChildren(editor.node);
    editor.show(file);
    status();
  }
  async function show(folder, path) {
    const id = folder + ":" + path;
    if (!files.has(id)) {
      try { const { text, stamp } = await call("read_file", { folder, path }); files.set(id, { folder, path, text, stamp, dirty: false }); }
      catch (error) { return fail(error); }
    }
    open = id;
    tabs();
    body();
  }
  async function save(force = false) {
    const file = files.get(open);
    if (!file || !editor) return;
    const text = editor.text();
    try {
      file.stamp = await call("write_file", { folder: file.folder, path: file.path, text, stamp: force ? null : file.stamp });
      file.dirty = editor.text() !== text;
      tabs();
      status();
    } catch (error) {
      if (error?.code !== "changed") return fail(error);
      if (await ask("This file changed on disk", "Something else saved it after you opened it. Saving now replaces that version with yours.", "Save mine", { danger: true })) save(true);
    }
  }
  /** Puts the chosen lines, or the whole file when it is short, in front of Andy. */
  function share() {
    const file = files.get(open);
    if (!file) return;
    const { text, from, to } = editor.chosen();
    const words = `In ${file.path}, lines ${from} to ${to}:\n\`\`\`\n${text.slice(0, 12_000)}\n\`\`\`\n`;
    if (store.selected || store.page === "home") { setDraft(store.selected, [draft(store.selected), words].filter(Boolean).join("\n")); shout("compose"); } else askAndy(words);
  }
  strip.hidden = true;
  call("folders").then((found) => { folders = found; draw(); }, () => draw());
  on("open-folder", async () => { await pane.show("code"); add(); });
  return { node, open: show };
}

// A site running on this computer ----------------------------------------------------------------

function previewScreen(view) {
  const address = h("input", { placeholder: "localhost:3000", spellcheck: "false", "aria-label": "Address", value: store.kept.previewUrl ?? "" }), wrong = h("p.foot.warn"), found = h("div.chips"), light = h("i.load-line");
  const start = h("div.empty.quiet-empty", null, icon("globe", 30, 1.3), h("p.sub.muted", null, "See a site that runs on this computer. Nothing outside this computer opens here."), found, wrong);
  const act = (what) => () => call("view_do", { view: "preview", what }).catch(() => {});
  const bar = h("form.address", { onsubmit: (event) => { event.preventDefault(); go(address.value); } }, plainIcon("left", "Back", act("back"), 16), plainIcon("right", "Forward", act("forward"), 16), plainIcon("refresh", "Reload", act("reload"), 15), address, plainIcon("more", "More", () => menu([["Open in browser", () => call("open_link", { url: address.value }).catch(() => fail({ message: "Only secure addresses open in the browser." }))], ["Look for sites again", look], ["Close this site", shut]]), 16));
  const node = h("div.view-screen", null, bar, light, h("div.view-area", null, start, view.node));
  async function go(url) {
    if (!url.trim()) return;
    wrong.textContent = "";
    view.node.classList.add("on");
    try { address.value = await view.go(url.trim()); keep("previewUrl", address.value); }
    catch (error) { shut(); wrong.textContent = error?.message ?? "That did not open."; }
  }
  function shut() { view.open = false; view.place(); view.node.classList.remove("on"); call("view_do", { view: "preview", what: "close" }).catch(() => {}); }
  async function look() {
    const ports = await call("ports").catch(() => []);
    found.replaceChildren(...ports.map((port) => h("button.chip.number", { onclick: () => go("http://localhost:" + port) }, h("i.dot", { "data-severity": "good" }), "localhost:" + port)));
    if (!ports.length) found.replaceChildren(h("span.foot.muted", null, "No sites are running right now."));
  }
  on("view", (news) => { if (news.view !== "preview") return; light.classList.toggle("on", Boolean(news.loading)); if (news.url && document.activeElement !== address) address.value = news.url; });
  look();
  return { node, seen: () => { if (!view.open) look(); } };
}

// Andy's screen ---------------------------------------------------------------------------------------

function watchScreen(view) {
  const words = h("p.sub.muted", null, "Watch what Andy is doing on his own computer, and take over if you need to."), button = pill("Show his screen", go);
  const node = h("div.view-screen", null, h("div.view-area", null, h("div.empty.quiet-empty", null, icon("monitor", 30, 1.3), words, button), view.node));
  async function go() {
    button.disabled = true;
    button.replaceChildren(spinner(15));
    try { view.node.classList.add("on"); await view.go(""); } catch (error) { view.open = false; view.place(); view.node.classList.remove("on"); words.textContent = error?.message ?? "His screen is not on right now."; }
    button.disabled = false;
    button.replaceChildren("Show his screen");
  }
  return { node };
}
