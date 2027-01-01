// What is on Andy's desk, folded into one line on top of the main chat: what
// needs an answer, what he is working on and what finished since the last look.
import { h } from "./dom.js";
import { icon } from "./icons.js";
import { animate, spring } from "./motion.js";
import { elapsed, pill, stateRing } from "./parts.js";
import { answerThere, api, loadDesk, on, openThread, runOf, store, STUDIO, thread } from "./store.js";
import { reviewSheet } from "./sheets.js";
import { deskWords, doing } from "./text.js";

/** One small bar for each step of his plan. A long plan is drawn as ten. */
export function pips(done, total) {
  if (!total) return null;
  const shown = Math.min(10, total), full = Math.floor((done / total) * shown);
  return h("span.pips", { role: "img", "aria-label": `${done} of ${total} steps done` }, Array.from({ length: shown }, (_, i) => h("i", { "data-is": i < full ? "done" : i === full ? "now" : null })));
}

function review(need) {
  const run = store.runs.find((r) => r.approval?.id === need.id);
  if (run && (need.threadId === STUDIO || !thread(need.threadId))) reviewSheet(run.id); else openThread(need.threadId);
}

function needRow(need) {
  const answers = need.kind === "approval" ? [pill("Review", () => review(need))]
    : need.options.length ? need.options.map((option, i) => pill(option, () => answerThere(need, option), { quiet: i > 0 }))
      : [pill("Answer", () => openThread(need.threadId))];
  return h("div.desk-need", { "data-id": need.id }, h("span.side-mark", null, stateRing("waiting", 15)), h("div.grow", null, h("button.desk-name", { onclick: () => review(need) }, need.title), h("p", null, need.text), h("div.row", null, answers)));
}

function jobRow(job, mark, trail) {
  const run = runOf(job.threadId);
  return h("button.desk-job", { "data-id": job.threadId, onclick: () => openThread(job.threadId) }, h("span.side-mark", { "data-tone": mark.tone }, mark.node), h("span.grow", null, h("b.clip", null, job.title), h("small.clip.muted", null, run && run.status !== "waiting" ? doing(run) : job.line)), trail);
}

export class Desk {
  constructor() {
    this.open = false;
    this.line = h("button.desk-line", { "aria-expanded": "false", onclick: () => this.flip() });
    this.body = h("div.desk-body", { hidden: true });
    this.node = h("section.desk.glass", { "aria-label": "What Andy is working on" }, this.line, this.body);
    this.outside = (event) => { if (!this.node.contains(event.target)) this.flip(false); };
    this.escape = (event) => { if (event.key === "Escape") { event.stopPropagation(); this.flip(false); } };
    this.offs = [on("desk", () => this.draw()), on("runs", () => this.draw())];
    this.draw();
  }
  get shown() { const { needs, working, finished } = store.desk; return needs.length + working.length + finished.length > 0; }
  flip(open = !this.open) {
    if (open === this.open) return;
    this.open = open;
    this.is = null;
    this.draw();
    for (const [name, act] of [["pointerdown", this.outside], ["keydown", this.escape]]) (open ? addEventListener : removeEventListener)(name, act, true);
    if (open) animate(this.body, [{ opacity: 0, transform: "translateY(-10px)" }, { opacity: 1, transform: "none" }], spring(0.4, 0.15));
    // Finished work was read once the list has been open.
    else if (store.desk.finished.length) api("POST", "/desk", { body: { seen: true } }).then(loadDesk, () => {});
  }
  draw() {
    const { needs, working, finished, since } = store.desk;
    const is = JSON.stringify([needs, working, finished, this.open, this.open && working.map((w) => { const run = runOf(w.threadId); return run && [run.status, doing(run)]; })]);
    if (is === this.is) return;
    this.is = is;
    this.node.hidden = !this.shown;
    this.node.parentElement?.classList.toggle("has-desk", this.shown);
    const [loud, quiet] = deskWords({ needs: needs.length, working: working.length, finished: finished.length, since });
    this.line.replaceChildren(h("span.grow.clip", null, h("b", null, loud), quiet && h("span.muted", null, quiet)), icon(this.open ? "chevron-up" : "chevron-down", 14, 2.2));
    this.line.setAttribute("aria-expanded", String(this.open));
    this.body.hidden = !this.open;
    if (!this.open) return void this.body.replaceChildren();
    this.body.replaceChildren(...needs.map(needRow),
      ...working.map((job) => jobRow(job, { node: job.state === "working" ? stateRing("running", 15) : icon("clock", 15), tone: null }, h("span.desk-trail", null, pips(job.done, job.total), job.startedAt && elapsed(job.startedAt)))),
      ...finished.map((job) => jobRow(job, { node: icon(job.state === "failed" ? "warning" : "check", 14, 2.4), tone: job.state === "failed" ? "warn" : "good" }, null)));
  }
  end() { this.flip(false); this.offs.forEach((off) => off()); }
}
