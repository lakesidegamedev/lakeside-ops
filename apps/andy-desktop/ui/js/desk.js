// What is on Andy's desk, folded into one line on top of the main chat: what
// needs an answer, what he is working on and what finished since the last look.
import { h } from "./dom.js";
import { icon } from "./icons.js";
import { animate, spring } from "./motion.js";
import { elapsed, pill, plainIcon, stateRing, toggle } from "./parts.js";
import { answerThere, api, askAbout, closeNeed, decide, loadDesk, on, openThread, runOf, setNight, store, STUDIO, thread } from "./store.js";
import { isQuestion } from "./approval.js";
import { reviewSheet } from "./sheets.js";
import { deskWords, doing, yesNo } from "./text.js";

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

/** Every question has the same shape: yes, no or a question back, or a few choices and words of your own. */
function needRow(need, leave) {
  const approval = need.kind === "approval" && store.runs.find((r) => r.approval?.id === need.id)?.approval, wrong = h("p.foot.danger", { hidden: true });
  const ask = (words) => pill(words, () => { leave(); askAbout(need); }, { quiet: true });
  let busy = false;
  const settle = async (choice) => {
    if (busy) return;
    busy = true;
    wrong.hidden = true;
    try { await decide(approval, choice.id); loadDesk(); } catch (error) { if (error?.code !== "cancelled") { wrong.textContent = error?.message || "That did not reach Andy. Try again."; wrong.hidden = false; } }
    busy = false;
  };
  const yes = approval?.choices?.find((c) => c.style === "primary"), no = approval?.choices?.find((c) => c.style === "destructive");
  const answers = approval && isQuestion(approval) ? [...approval.choices.map((c, i) => pill(c.label, () => settle(c), { quiet: i > 0 })), ask("Ask a question")]
    : need.kind === "approval" ? (yes && no ? [pill("Yes", () => settle(yes)), pill("No", () => settle(no), { quiet: true }), ask("Ask a question")] : [pill("Review", () => review(need))])
    : need.options.length ? [...need.options.map((option, i) => pill(option, () => answerThere(need, option), { quiet: i > 0 })), ask(yesNo(need.options) ? "Ask a question" : "Something else")]
      : [pill("Answer", () => openThread(need.threadId))];
  const means = (need.choices ?? []).filter((c) => c.detail).map((c) => h("p.foot.muted", null, h("b", null, c.label + ": "), c.detail));
  return h("div.desk-need", { "data-id": need.id }, h("span.side-mark", null, stateRing("waiting", 15)),
    h("div.grow", null, h("button.desk-name", { onclick: () => review(need) }, need.title), h("p", null, need.text), need.about && h("p.foot.muted", null, need.about), approval?.summary && h("p.foot.muted", null, approval.summary), means, h("div.row", null, answers), wrong),
    need.asked && plainIcon("x", "Take this off the list", () => closeNeed(need), 14));
}

function nightRow(night) {
  return h("div.desk-night", null, h("span.side-mark", null, icon("moon", 15)), h("span.grow", null, h("b", null, "Night shift"),
    h("small.muted", null, night.on ? "While you are away he works through the board and brings things to one yes. If live turns keep failing, he may release a tested fix himself." : "Let him work through the board while you are away.")), toggle(night.on, setNight, "Night shift"));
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
    this.foot = h("div.desk-foot", { hidden: true });
    this.node = h("section.desk.glass", { "aria-label": "What Andy is working on" }, this.line, this.body, this.foot);
    this.outside = (event) => { if (!this.node.contains(event.target)) this.flip(false); };
    this.escape = (event) => { if (event.key === "Escape") { event.stopPropagation(); this.flip(false); } };
    this.offs = [on("desk", () => this.draw()), on("runs", () => this.draw())];
    this.draw();
  }
  get shown() { const { needs, working, finished } = store.desk; return Boolean(store.desk.night) || needs.length + working.length + finished.length > 0; }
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
    const { needs, working, finished, since, night } = store.desk;
    const is = JSON.stringify([needs, working, finished, night?.on, this.open, this.open && needs.map((n) => store.runs.find((r) => r.approval?.id === n.id)?.approval?.status), this.open && working.map((w) => { const run = runOf(w.threadId); return run && [run.status, doing(run)]; })]);
    if (is === this.is) return;
    this.is = is;
    this.node.hidden = !this.shown;
    this.node.parentElement?.classList.toggle("has-desk", this.shown);
    const [loud, quiet] = deskWords({ needs: needs.length, working: working.filter((w) => w.state !== "resting").length, resting: working.filter((w) => w.state === "resting").length, finished: finished.length, since, night: night?.on });
    this.line.replaceChildren(h("span.grow.clip", null, h("b", null, loud), quiet && h("span.muted", null, quiet)), icon(this.open ? "chevron-up" : "chevron-down", 14, 2.2));
    this.line.setAttribute("aria-expanded", String(this.open));
    this.body.hidden = !this.open;
    this.foot.hidden = !this.open || !night;
    this.foot.replaceChildren(...(night ? [nightRow(night)] : []));
    if (!this.open) return void this.body.replaceChildren();
    this.body.replaceChildren(...needs.map((need) => needRow(need, () => this.flip(false))),
      ...working.map((job) => jobRow(job, { node: job.state === "working" ? stateRing("running", 15) : icon("clock", 15), tone: null }, h("span.desk-trail", null, pips(job.done, job.total), job.startedAt && elapsed(job.startedAt)))),
      ...finished.map((job) => jobRow(job, { node: icon(job.state === "failed" ? "warning" : "check", 14, 2.4), tone: job.state === "failed" ? "warn" : "good" }, null)));
  }
  end() { this.flip(false); this.offs.forEach((off) => off()); }
}
