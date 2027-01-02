// The pieces every screen is made of.
import { call } from "#native";
import { h, say, style, wait } from "./dom.js";
import { icon } from "./icons.js";
import { animate, calm, fadeIn, leave, spring } from "./motion.js";
import { brand } from "./models.js";
import { minutes, webLink } from "./text.js";

export const spinner = (size = 16, tint) => h("span.spinner", { style: { width: size + "px", height: size + "px", ...(tint ? { color: tint } : {}) }, "aria-hidden": "true" });

export function pill(label, act, { quiet = false, wide = false, danger = false, disabled = false, id } = {}) {
  return h(`button.pill${quiet ? ".quiet" : ""}${wide ? ".wide" : ""}${danger ? ".danger" : ""}`, { onclick: act, disabled, "data-id": id }, label);
}

export function round(name, label, act, { bright = false, size = 18, id } = {}) {
  return h(`button.round${bright ? ".bright" : ".glass"}`, { onclick: act, "aria-label": label, title: label, "data-id": id }, icon(name, size));
}
export const plainIcon = (name, label, act, size = 15) => h("button.bare", { onclick: act, "aria-label": label, title: label }, icon(name, size));

/** The ring beside a row: turning while Andy works, still amber when he waits. */
export function stateRing(status, size = 17) {
  if (["queued", "running", "stopping"].includes(status)) return spinner(size);
  if (status === "waiting") return h("span.ring", { style: { width: size + "px", height: size + "px" } });
  const failed = status === "failed";
  return h(`span.state${failed ? ".bad" : ""}`, { style: { width: size + "px", height: size + "px" } }, icon(failed ? "warning" : status === "cancelled" ? "minus" : "check", size * 0.82, 2.2));
}

/** Words with a slow band of light passing through while Andy works. */
export function shimmer(text, active = true) {
  const node = h("span.shimmer", null, text);
  node.classList.toggle("on", active);
  return node;
}

// One timer moves every running clock, and only while one is on screen.
const clocks = new Set();
let ticking = 0, beats = 0;
function beat() {
  beats++;
  for (const clock of clocks) {
    // A new one may not be on the page yet. One that stays away is gone.
    if (!clock.node.isConnected) { if (++clock.missed > 3) clocks.delete(clock); continue; }
    clock.missed = 0;
    if (beats % clock.every) continue;
    say(clock.node, clock.read());
  }
  if (!clocks.size) { clearInterval(ticking); ticking = 0; }
}
/** `every` is how many seconds between looks. "5m ago" needs few. */
export function ticker(read, className = "", every = 15) {
  const node = h("span.number" + (className ? "." + className : ""), null, read());
  clocks.add({ node, read, every, missed: 0 });
  if (!ticking) ticking = setInterval(() => { if (!document.hidden) beat(); }, 1000);
  return node;
}
export const elapsed = (since) => ticker(() => minutes((Date.now() - new Date(since)) / 1000), "elapsed", 1);

const DRAWN = new Set(["deepseek", "gemini", "claude", "openai", "qwen", "zhipu", "moonshot", "minimax", "mistral", "grok", "meta", "nvidia", "ollama"]);
/** The maker's own mark in its own colours. */
export function mark(maker, size = 16, glow = 0) {
  if (!DRAWN.has(maker)) { const plain = icon("sparkle", size); plain.classList.add("muted"); return plain; }
  return h("span.mark", { "data-brand": maker, style: { width: size + "px", height: size + "px", "--glow": glow, "--size": size + "px" }, "aria-hidden": "true" }, h("i"));
}
export const modelMark = (model, size, glow) => mark(brand(model), size, glow);

// Sheets ------------------------------------------------------------------------------------

const sheets = [];
/** A glass card over the window. `build` fills it and may return a function to run as it closes. */
export function sheet(title, build, { wide = false, className = "" } = {}) {
  const before = document.activeElement;
  const body = h("div.sheet-body"), add = body.append.bind(body);
  body.append = (...parts) => add(...parts.filter((part) => part != null && part !== false));
  const card = h(`section.sheet${wide ? ".wide" : ""}${className ? "." + className : ""}`, { role: "dialog", "aria-modal": "true", "aria-label": title },
    title && h("header.sheet-head", null, h("h2", null, title), pill("Done", () => close(), { quiet: true })), body);
  const back = h("div.backdrop", { onpointerdown: (event) => { if (event.target === back) close(); } }, card);
  let closed = false, end = null;
  function close() {
    if (closed) return;
    closed = true;
    sheets.splice(sheets.indexOf(entry), 1);
    if (typeof end === "function") end();
    leave(back, [{ opacity: 1 }, { opacity: 0 }]);
    animate(card, [{ transform: "none" }, { transform: "translateY(18px) scale(.97)" }], { duration: 170, easing: "ease-in", fill: "forwards" });
    shown();
    before?.isConnected && before.focus?.();
  }
  const entry = { close, card };
  sheets.push(entry);
  end = build(body, close, card);
  document.body.append(back);
  animate(back, [{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: "ease-out" });
  animate(card, [{ opacity: 0, transform: "translateY(30px) scale(.95)" }, { opacity: 1, transform: "none" }], spring(0.45, 0.18));
  (card.querySelector("[autofocus]") ?? card.querySelector("input,textarea") ?? card.querySelector("button"))?.focus({ preventScroll: true });
  shown();
  return entry;
}
export const topSheet = () => sheets.at(-1) ?? null;
export const closeSheets = () => { for (const entry of [...sheets].reverse()) entry.close(); };
// A native view sits above the page, so it steps aside while a card is open.
let watcher = null;
export const onSheets = (heard) => { watcher = heard; };
function shown() { document.documentElement.classList.toggle("covered", sheets.length > 0); watcher?.(sheets.length > 0); }

addEventListener("keydown", (event) => {
  const entry = sheets.at(-1);
  if (!entry) return;
  if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); entry.close(); return; }
  if (event.key !== "Tab") return;
  const stops = [...entry.card.querySelectorAll("button,input,textarea,select,[tabindex='0']")].filter((n) => !n.disabled && n.offsetParent);
  if (!stops.length) return;
  const edge = event.shiftKey ? stops[0] : stops.at(-1);
  if (document.activeElement === edge || !entry.card.contains(document.activeElement)) { event.preventDefault(); (event.shiftKey ? stops.at(-1) : stops[0]).focus(); }
}, true);

/** A yes or no that cannot be missed. */
export function ask(title, detail, yes, { danger = false } = {}) {
  return new Promise((answer) => {
    let said = false;
    sheet("", (body, close) => {
      body.append(h("h3", null, title), h("p.muted", null, detail), h("div.row.end", null, pill("Cancel", () => close(), { quiet: true }), pill(yes, () => { said = true; close(); }, { danger })));
      return () => answer(said);
    }, { className: "small" });
  });
}

export function openLink(url) { if (webLink(url)) call("open_link", { url }).catch(() => {}); }

/** The system's own menu. Items are [title, act, { on, off }] or null for a line. */
let picks = new Map();
export function menu(items) {
  picks = new Map();
  const shaped = items.filter((item) => item !== false).map((item, index) => {
    if (!item) return {};
    const [title, act, more = {}] = item;
    picks.set(`m${index}`, act);
    return { id: `m${index}`, title, ...more };
  });
  call("context_menu", { items: shaped }).catch(() => {});
}
export const picked = (id) => { const act = picks.get(id); if (act) act(); return Boolean(act); };

export async function copy(text, button) {
  try { await navigator.clipboard.writeText(text); } catch { return; }
  if (!button) return;
  const before = [...button.childNodes];
  button.replaceChildren(icon("check", 15, 2.2), ...(button.classList.contains("bare") ? [] : ["Copied"]));
  await wait(1400);
  button.replaceChildren(...before);
}

let toasting = null, toastTimer = 0;
export function showToast(words, action = null) {
  clearTimeout(toastTimer);
  toasting?.remove();
  const act = Array.isArray(action) ? h("button.toast-act", { onclick: () => { clearTimeout(toastTimer); leave(node); action[1](); } }, action[0]) : null;
  const node = (toasting = h("div.toast.glass", { role: "status" }, words, act));
  document.body.append(node);
  fadeIn(node, -12, spring(0.4, 0.25));
  toastTimer = setTimeout(() => leave(node), act ? 4500 : 2400);
}

export const line = (label, value) => h("div.fact", null, h("span.muted", null, label), h("span", null, value));
export function toggle(on, act, label) {
  const node = h("button.toggle", { role: "switch", "aria-checked": String(on), "aria-label": label, onclick: () => { const next = node.getAttribute("aria-checked") !== "true"; node.setAttribute("aria-checked", String(next)); act(next); } }, h("i"));
  return node;
}
/** One of a few choices, with a marker that slides between them. */
export function segments(options, chosen, act) {
  const marker = h("i.marker");
  const node = h("div.segments", { role: "radiogroup", style: { "--count": options.length } }, marker);
  const place = (id) => { style(marker, { transform: `translateX(${options.findIndex(([o]) => o === id) * 100}%)` }); for (const b of node.querySelectorAll("button")) b.setAttribute("aria-checked", String(b.dataset.id === id)); };
  for (const [id, name] of options) node.append(h("button", { role: "radio", "data-id": id, onclick: () => { place(id); act(id); } }, name));
  place(chosen);
  if (!calm()) requestAnimationFrame(() => marker.classList.add("moves"));
  node.place = place;
  return node;
}
