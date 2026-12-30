// On a wide screen the Workboard and the dashboard stay open beside the
// conversation. The one that is already the page in the middle steps aside.
import { h } from "./dom.js";
import { board } from "./board.js";
import { guest, on, store } from "./store.js";
import { dashboard } from "./widgets.js";

const PARTS = [["board", "Workboard", board, 118], ["dashboard", "Dashboard", dashboard, 156]];

export function rail() {
  const node = h("aside.rail", { "aria-label": "Beside the conversation", hidden: true }), open = new Map(), root = document.documentElement;
  function draw() {
    // Counted in letters, so larger text needs a larger screen. The workspace takes the room while it is open.
    const room = innerWidth / parseFloat(getComputedStyle(root).fontSize), busy = root.classList.contains("with-pane");
    const wanted = busy || !store.me || guest() ? [] : PARTS.filter(([id, , , least]) => room >= least && store.page !== id && (id !== "board" || store.can.board) && (id !== "dashboard" || store.can.dashboard));
    const is = wanted.map(([id]) => id).join();
    if (is === node.dataset.is) return;
    node.dataset.is = is;
    for (const [id, part] of open) if (!wanted.some(([name]) => name === id)) { part.end(); part.node.remove(); open.delete(id); }
    for (const [id, title, make] of wanted) if (!open.has(id)) {
      const made = make(), body = id === "dashboard" ? h("div.dashboard", null, made.node) : made.node;
      open.set(id, { node: h("section.rail-part", { "data-part": id }, h("header", null, title), h("div.rail-body", null, body)), end: made.end });
    }
    node.replaceChildren(...wanted.map(([id]) => open.get(id).node));
    node.hidden = !wanted.length;
    root.classList.toggle("with-rail", wanted.length > 0);
  }
  for (const topic of ["me", "page"]) on(topic, draw);
  addEventListener("resize", draw);
  new MutationObserver(draw).observe(root, { attributes: true, attributeFilter: ["class", "style"] });
  draw();
  return node;
}
