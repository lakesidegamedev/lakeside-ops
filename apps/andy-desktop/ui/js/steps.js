// What Andy did, in order: something he said, then the steps he took after it.
// Rows are kept and added to, never rebuilt, so nothing blinks while he works.
import { arrange, h, say } from "./dom.js";
import { icon } from "./icons.js";
import { ModelNow } from "./effort.js";
import { animate, calm, fadeIn, spring, swap } from "./motion.js";
import { elapsed, shimmer, spinner } from "./parts.js";
import { Words } from "./reply.js";
import { doing, stepParts, stepRows } from "./text.js";
import { deciding, modelOf } from "./store.js";

export class StepList {
  constructor({ live = false, shown = 3 } = {}) {
    this.node = h("div.steps");
    this.live = live;
    this.shown = shown;
    this.parts = new Map();
    this.first = true;
  }
  update(steps) {
    const parts = stepParts(stepRows(steps));
    const wanted = parts.map((part) => {
      let known = this.parts.get(part.id);
      if (!known) {
        known = { node: h("div.step-part"), rows: new Map(), list: h("div.step-rows") };
        if (part.words) { known.words = new Words(); known.words.node.classList.add("said"); known.words.show(part.words.text, { names: part.words.said }); known.node.append(known.words.node); }
        known.node.append(known.list);
        this.parts.set(part.id, known);
      }
      const hidden = known.open ? 0 : Math.max(0, part.steps.length - this.shown);
      const rows = part.steps.slice(hidden).map((row) => this.row(known, row));
      if (hidden) {
        known.more ??= h("button.earlier.foot.muted", { onclick: () => { known.open = true; this.update(this.steps); } });
        say(known.more, `${hidden} earlier ${hidden === 1 ? "step" : "steps"}`);
        rows.unshift(known.more);
      }
      known.list.hidden = !rows.length;
      arrange(known.list, rows);
      return known.node;
    });
    this.steps = steps;
    this.count = parts.reduce((sum, p) => sum + p.steps.length + (p.words ? 1 : 0), 0);
    arrange(this.node, wanted);
    this.first = false;
  }
  row(part, row) {
    let known = part.rows.get(row.id);
    if (!known) {
      const tick = h("span.tick-mark" + (row.state === "failed" ? ".bad" : ""), null, icon(row.state === "failed" ? "redo" : row.state === "stopped" ? "minus" : "check", 13, 2.8));
      known = { node: h("div.step", null, tick, h("span.foot.muted", null, row.text), h("span.times.tiny.muted.number")) };
      part.rows.set(row.id, known);
      if (this.live && !this.first && !calm()) {
        const ring = h("i.pop-ring");
        tick.append(ring);
        fadeIn(known.node, 0, { duration: 250, easing: "ease-out" });
        animate(tick.firstChild, [{ transform: "scale(.1)" }, { transform: "none" }], spring(0.5, 0.5));
        animate(ring, [{ transform: "scale(.4)", opacity: 0.8 }, { transform: "scale(1.7)", opacity: 0 }], spring(0.5, 0)).finished.then(() => ring.remove(), () => {});
      }
    }
    if (known.count !== row.count) { known.count = row.count; known.node.lastChild.textContent = row.count > 1 ? `${row.count} times` : ""; }
    return known.node;
  }
}

/** The one working line, always last: what he is doing, for how long, and with which model. */
export class Working {
  constructor(run) {
    this.text = shimmer("");
    this.maker = new ModelNow();
    this.node = h("div.working", { role: "status" }, h("div.working-line", null, spinner(17), this.text, elapsed(run.startedAt)), this.maker.node);
  }
  update(run, writing) {
    swap(this.text, doing(run, writing));
    this.maker.update(modelOf(run), deciding(run));
  }
}
