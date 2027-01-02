// The dashboard: small live cards Andy lays out and this window draws.
import { h, svg } from "./dom.js";
import { appleIcon, icon } from "./icons.js";
import { animate, arrive, calm, glide } from "./motion.js";
import { embedded } from "./charts.js";
import { rich } from "./names.js";
import { menu, openLink, spinner, ticker } from "./parts.js";
import { goTo, loadWidgets, moveWidget, on, refreshWidget, removeWidget, resizeWidget, startChat, store } from "./store.js";
import { stamp, chart as readChart, isDigit, webLink } from "./text.js";

const ACCENTS = new Set(["mint", "amber", "coral", "violet", "blue"]);
const SIZES = [["small", "Small"], ["medium", "Wide"], ["large", "Large"]];
const list = (value) => (Array.isArray(value) ? value : []);
const text = (value) => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");
const tone = (value) => (["good", "warn", "bad", "calm"].includes(value) ? value : null);
const toneMark = (value, size = 13) => h("span.tone", { "data-tone": value }, value === "calm" || !value ? h("i.dot") : icon(value === "good" ? "circle-check" : value === "warn" ? "warning" : "octagon", size, 2));

/** Digits roll up from zero the first time a card is seen. */
function rolling(value) {
  const node = h("span.roll", { "aria-label": value });
  let index = 0;
  for (const c of value) {
    if (!isDigit(c) || calm()) { node.append(h("span", { "aria-hidden": "true" }, c)); continue; }
    const drum = h("span.drum", { "aria-hidden": "true" }, h("span.wheel", { style: { "--to": Number(c), transitionDelay: 90 + index++ * 35 + "ms" } }, "0123456789".split("").map((d) => h("span", null, d))));
    node.append(drum);
  }
  return node;
}

function number(item, size) {
  return h("div.figure", null,
    h("div.figure-line", null, h("strong", { style: { fontSize: size / 16 + "rem" }, "data-tone": tone(item?.tone) }, rolling(text(item?.value))), text(item?.change) && h("span.foot.number", { "data-good": typeof item.good === "boolean" ? String(item.good) : null }, text(item.change))),
    text(item?.label) && h("div.foot.muted", null, text(item.label)));
}

function block(item, { small, tall, shared = false }) {
  const color = "var(--accent-now)";
  switch (item?.type) {
    case "figure": return number(item, small ? 30 : 36);
    case "figures": { const items = list(item.items); return h("div.figures", { style: { "--columns": small ? 1 : items.length === 4 ? 2 : Math.min(3, items.length) } }, items.map((i) => number(i, small ? 20 : 24))); }
    case "chart": { const made = readChart(item, item.style); return made && embedded(made, color, small ? 62 : tall ? 176 : shared ? 74 : 116, !small); }
    case "list": {
      const items = list(item.items).slice(0, small ? 3 : tall ? 8 : 5);
      if (!items.length) return h("div.sub.muted", null, text(item.empty));
      return h("div.rows", null, items.map((row) => {
        const url = webLink(row.url);
        return h(url ? "button.row-line" : "div.row-line", url ? { onclick: (event) => { event.stopPropagation(); openLink(url); } } : null,
          h("span.grow", null, h("span.clip", null, text(row.title)), !small && text(row.detail) && h("small.clip.muted", null, text(row.detail))),
          text(row.value) ? h("b.number", { "data-tone": tone(row.tone) }, text(row.value)) : tone(row.tone) && row.tone !== "calm" && toneMark(row.tone));
      }));
    }
    case "status": return h("div.statuses", null, list(item.items).map((row) => h("div.status", null, toneMark(tone(row.tone) ?? "calm"), h("span.grow.clip", null, text(row.label)), !small && text(row.detail) && h("small.muted", null, text(row.detail)))));
    case "progress": {
      const value = Math.min(1, Math.max(0, Number(item.value) || 0)), label = text(item.label), detail = text(item.detail), percent = Math.round(value * 100) + "%";
      if (item.style !== "ring") return h("div.meter", null, h("div.bar-name", null, h("span", null, label), h("b.number", null, percent)), h("span.track", null, h("i", { style: { "--to": Math.max(0.02, value) } })), detail && h("small.muted", null, detail));
      const side = small ? 76 : 88;
      const ring = h("div.dial", { style: { width: (side + 8) / 16 + "rem", height: (side + 8) / 16 + "rem" } }, svg("svg", { viewBox: "0 0 96 96", "aria-hidden": "true" }, svg("circle", { cx: 48, cy: 48, r: 40, class: "dial-back" }), svg("circle", { cx: 48, cy: 48, r: 40, class: "dial-front", pathLength: 100, transform: "rotate(-90 48 48)" })), h("b.number", null, percent));
      ring.style.setProperty("--to", value * 100);
      return h(`div.dial-line${small ? ".small" : ""}`, null, ring, (label || detail) && h("div", null, label && h("div.sub", null, label), detail && h("small.muted", null, detail)));
    }
    case "text": return h(`p.${item.quiet ? "foot.muted" : "sub"}`, null, rich(text(item.text)));
    case "columns": return h("div.columns", null, list(item.blocks).map((part) => h("div", null, block(part, { small: true, tall: false }))));
    default: return null;
  }
}

export function widgetCard(widget, refreshing = false) {
  const small = widget.size === "small", tall = widget.size === "large";
  const card = h("article.card.widget", { "data-id": widget.id, "data-size": widget.size, "data-tall": tall && list(widget.blocks).some((b) => b?.type === "chart" || list(b?.items).length > 4) ? "yes" : null, "data-accent": ACCENTS.has(widget.accent) ? widget.accent : "plain" },
    h("div.widget-head", null, h("span.widget-icon", null, appleIcon(widget.symbol, 14, 2)), h("span.clip.grow", null, widget.title), refreshing ? spinner(12) : !small && widget.updatedAt && ticker(() => stamp(widget.updatedAt), "tiny")),
    h("div.widget-body", null, list(widget.blocks).map((item) => block(item, { small, tall, shared: widget.blocks.length > 1 }))),
    widget.error && h("div.foot.warn", null, icon("warning", 13), small ? "Not updating" : widget.error), h("i.sheen", { "aria-hidden": "true" }));
  return card;
}

const signature = (widget) => JSON.stringify([widget, store.refreshing.has(widget.id)]);
const IDEAS = ["Make me a widget with turn times over the last day.", "Make me a widget with open support tickets, oldest first.", "Make me a small widget with players online today."];

export function dashboard() {
  const grid = h("div.widget-grid"), cards = new Map();
  let first = true, dragged = null;

  function actions(widget) {
    const at = store.widgets.findIndex((w) => w.id === widget.id);
    const about = () => startChat(widget.ask || `Tell me more about ${widget.title}.`);
    menu([["Ask about this", about], ["Change it", () => startChat(`Change the "${widget.title}" widget: `)], ["Update now", () => refreshWidget(widget.id)], null,
      ...SIZES.map(([id, name]) => [name, () => resizeWidget(widget.id, id), { on: widget.size === id }]), null,
      at > 0 && ["Move earlier", () => moveWidget(widget.id, store.widgets[at - 1].id)], at < store.widgets.length - 1 && ["Move later", () => moveWidget(widget.id, store.widgets[at + 1].id)],
      ["Remove", () => removeWidget(widget.id)]]);
  }

  // Picked up with the pointer and carried, so it feels the same everywhere.
  function carry(event, id) {
    if (event.button !== 0 || event.target.closest("button")) return;
    const card = cards.get(id).node, start = [event.clientX, event.clientY], box = card.getBoundingClientRect();
    let ghost = null, moved = null;
    const drag = (move) => {
      const [dx, dy] = [move.clientX - start[0], move.clientY - start[1]];
      if (!ghost) {
        if (Math.hypot(dx, dy) < 6) return;
        dragged = id;
        ghost = card.cloneNode(true);
        ghost.classList.add("ghost", "drawn");
        Object.assign(ghost.style, { left: box.left + "px", top: box.top + "px", width: box.width + "px", height: box.height + "px" });
        document.body.append(ghost);
        card.classList.add("lifted");
        card.setPointerCapture?.(event.pointerId);
      }
      ghost.style.transform = `translate(${dx}px,${dy}px) scale(1.03)`;
      const over = document.elementsFromPoint(move.clientX, move.clientY).map((n) => n.closest?.(".widget:not(.ghost)")).find((n) => n && n.parentNode === grid)?.dataset.id;
      if (over && over !== id && over !== moved) { moved = over; moveWidget(id, over); setTimeout(() => (moved = null), 320); }
    };
    const drop = () => {
      removeEventListener("pointermove", drag);
      removeEventListener("pointerup", drop);
      removeEventListener("pointercancel", drop);
      dragged = null;
      if (!ghost) return;
      const to = card.getBoundingClientRect(), from = ghost.getBoundingClientRect();
      card.classList.remove("lifted");
      ghost.remove();
      animate(card, [{ transform: `translate(${from.left - to.left}px,${from.top - to.top}px) scale(1.03)` }, { transform: "none" }], { duration: 320, easing: "cubic-bezier(.22,1,.36,1)" });
      // A carried card is not a pressed one.
      card.addEventListener("click", (e) => e.stopImmediatePropagation(), { once: true, capture: true });
      setTimeout(() => card.dispatchEvent(new Event("settled")), 0);
    };
    addEventListener("pointermove", drag);
    addEventListener("pointerup", drop);
    addEventListener("pointercancel", drop);
  }

  function draw() {
    if (!store.widgets.length) {
      cards.clear();
      grid.classList.add("bare-grid");
      grid.replaceChildren(!store.widgetsLoaded && store.can.dashboard !== false ? h("div.loading", null, spinner(22)) : h("div.empty", null, h("p.muted", null, "Ask Andy to keep an eye on something. He draws it here and it stays up to date by itself."),
        IDEAS.map((idea, i) => { const row = h("button.card.idea", { onclick: () => startChat(idea) }, h("span.grow", null, idea), icon("out", 15)); requestAnimationFrame(() => arrive(row, i)); return row; })));
      return;
    }
    if (grid.classList.contains("bare-grid")) { grid.classList.remove("bare-grid"); grid.replaceChildren(); }
    const change = () => {
      store.widgets.forEach((widget, index) => {
        const known = cards.get(widget.id), now = signature(widget);
        if (known?.is === now) return void grid.append(known.node);
        const node = widgetCard(widget, store.refreshing.has(widget.id));
        node.tabIndex = 0;
        node.onclick = () => startChat(widget.ask || `Tell me more about ${widget.title}.`);
        node.onkeydown = (event) => { if (event.key === "Enter" && event.target === node) node.click(); };
        node.oncontextmenu = (event) => { event.preventDefault(); actions(widget); };
        node.onpointerdown = (event) => carry(event, widget.id);
        if (dragged === widget.id) node.classList.add("lifted");
        if (known) { known.node.replaceWith(node); node.classList.add("drawn"); if (known.at !== widget.updatedAt) node.classList.add("fresh"); }
        cards.set(widget.id, { node, is: now, at: widget.updatedAt });
        grid.append(node);
        if (first) arrive(node, index);
        else if (!known) node.classList.add("drawn");
      });
      for (const [id, card] of cards) if (!store.widgets.some((w) => w.id === id)) { card.node.remove(); cards.delete(id); }
    };
    if (first) change(); else glide(() => [...grid.children], change);
    first = false;
  }

  const off = on("widgets", draw);
  const timer = setInterval(() => { if (!document.hidden && !dragged) loadWidgets(); }, 15_000);
  draw();
  return { node: grid, end() { off(); clearInterval(timer); } };
}

/** A widget inside a reply. It is the same one the dashboard keeps. */
export function inlineWidget(id) {
  const holder = h("div.inline-widget");
  let is = "";
  const draw = () => {
    const widget = store.widgets.find((w) => w.id === id), now = widget ? signature(widget) : String(store.widgetsLoaded);
    if (now === is) return;
    is = now;
    if (!widget) return void holder.replaceChildren(store.widgetsLoaded ? h("p.foot.muted", null, "This widget is no longer on the dashboard.") : h("p.foot.muted.waiting", null, spinner(13), "Loading the widget"));
    const card = widgetCard({ ...widget, size: widget.size === "small" ? "medium" : widget.size });
    card.tabIndex = 0;
    card.title = "Open the dashboard";
    card.onclick = () => goTo("dashboard");
    holder.replaceChildren(card);
    requestAnimationFrame(() => card.classList.add("drawn"));
  };
  const off = on("widgets", () => { if (holder.isConnected || !is) draw(); else if (is) off(); });
  draw();
  loadWidgets();
  return holder;
}
