// What is on Andy's desk, folded into one line on top of the main chat: what
// needs an answer, what he is working on and what finished since the last look.
import { h } from "./dom.js";
import { icon } from "./icons.js";
import { animate, spring } from "./motion.js";
import { elapsed, pill, plainIcon, stateRing, toggle } from "./parts.js";
import { answerThere, api, askAbout, closeNeed, decide, archiveJobs, tellAbout, yesToAll, loadDesk, on, openThread, runOf, setNight, setUltra, store, STUDIO, thread } from "./store.js";
import { isQuestion } from "./approval.js";
import { reviewSheet } from "./sheets.js";
import { deskWords, doing, stamp, yesNo } from "./text.js";

/** One small bar for each step of his plan. A long plan is drawn as ten. */
export function pips(done, total) {
  if (!total) return null;
  const shown = Math.min(10, total), full = Math.floor((done / total) * shown);
  return h("span.pips", { role: "img", "aria-label": `${done} of ${total} steps done` }, Array.from({ length: shown }, (_, i) => h("i", { "data-is": i < full ? "done" : i === full ? "now" : null })));
}

/** Opens the chat at the question itself, which can stand further up than the newest words. */
function answer(need) {
  openThread(need.threadId);
  if (need.asked) setTimeout(() => document.querySelector(`.chat:not(.going) [data-message="${CSS.escape(String(need.asked))}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" }), 250);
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
      : [pill("Answer", () => answer(need))];
  const means = (need.choices ?? []).filter((c) => c.detail).map((c) => h("p.foot.muted", null, h("b", null, c.label + ": "), c.detail));
  return h("div.desk-need", { "data-id": need.id, "data-quiet": store.desk.ultra?.on ? "" : null }, h("span.side-mark", null, stateRing("waiting", 15)),
    h("div.grow", null, h("div.desk-top", null, h("button.desk-name", { onclick: () => review(need) }, need.title), need.at && h("span.tiny.muted", null, stamp(need.at))), h("p", null, need.text), need.about && h("p.foot.muted", null, need.about), approval?.summary && h("p.foot.muted", null, approval.summary), means, h("div.row", null, answers), wrong),
    need.asked && plainIcon("x", "Take this off the list", () => closeNeed(need), 14));
}

const MODES = {
  ultra: ["bolt", "Ultra", setUltra, "For while you are awake. He goes ahead with what you asked for.", "What you asked for goes live without asking. He settles questions himself and leaves his own ideas ready for when you want them. The Workboard lists what he let through and why."],
  night: ["moon", "Night shift", setNight, "For while you sleep. He fixes broken turns himself and gets other fixes ready, so one tap ships them in the morning.", "What you asked for still goes live, and so does a fix for broken turns or a critical security hole. Other fixes are ready for you in the morning."]
};
function modeRow(mode, on) {
  const [mark, name, set, off, going] = MODES[mode];
  return h("div.desk-night", { "data-mode": mode }, h("span.side-mark", null, icon(mark, 15)), h("span.grow", null, h("b", null, name), h("small.muted", null, on ? going : off)), toggle(on, set, name));
}

/** What a resting job waits for, and when he looks again. */
const restLine = (job) => job.nextAt ? `${job.waits || "Nothing for you to do"}. He looks again at ${stamp(job.nextAt)}` : job.line;
/** A few rows under one short line, with one button for all of them. */
function group(words, button, rows) { return rows.length ? [h("div.desk-group.foot.muted", null, h("span.grow", null, words), button), ...rows] : []; }
/** A job that is done says so, and asks only to be put away. */
function overRow(job) {
  return h("div.desk-over", { "data-id": job.threadId }, jobRow(job, { node: icon(job.state === "failed" ? "warning" : "check", 14, 2.4), tone: job.state === "failed" ? "warn" : "good" }, job.at && h("span.desk-trail", null, stamp(job.at))),
    h("div.row", null, pill("Archive", () => archiveJobs([job.threadId]), { quiet: true }), pill("Tell Andy", () => tellAbout(job), { quiet: true })));
}

function jobRow(job, mark, trail) {
  const run = runOf(job.threadId);
  return h("button.desk-job", { "data-id": job.threadId, onclick: () => openThread(job.threadId) }, h("span.side-mark", { "data-tone": mark.tone }, mark.node), h("span.grow", null, h("b.clip", null, job.title), h("small.clip.muted", null, run && run.status !== "waiting" ? doing(run) : job.state === "resting" ? restLine(job) : job.line)), trail);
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
  get shown() { const { needs, working, finished, over = finished } = store.desk; return Boolean(store.desk.night) || needs.length + working.length + over.length > 0; }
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
    const { needs, ready = [], working, finished, over = finished, since, night, ultra } = store.desk, listed = Boolean(store.desk.over), day = new Date().toDateString();
    const is = JSON.stringify([day, needs, ready, working, over, night?.on, ultra?.on, this.open, this.open && [...needs, ...ready].map((n) => store.runs.find((r) => r.approval?.id === n.id)?.approval?.status), this.open && working.map((w) => { const run = runOf(w.threadId); return run && [run.status, doing(run)]; })]);
    if (is === this.is) return;
    this.is = is;
    this.node.hidden = !this.shown;
    this.node.parentElement?.classList.toggle("has-desk", this.shown);
    const [loud, quiet] = deskWords({ needs: needs.length, working: working.filter((w) => w.state !== "resting").length, resting: working.filter((w) => w.state === "resting").length, finished: over.length, since: listed ? null : since, ready: ready.length, night: night?.on, ultra: ultra?.on });
    this.line.replaceChildren(h("span.grow.clip", null, h("b", null, loud), quiet && h("span.muted", null, quiet)), icon(this.open ? "chevron-up" : "chevron-down", 14, 2.2));
    this.line.setAttribute("aria-expanded", String(this.open));
    this.body.hidden = !this.open;
    this.foot.hidden = !this.open || !night;
    this.foot.replaceChildren(...(ultra ? [modeRow("ultra", ultra.on)] : []), ...(night ? [modeRow("night", night.on)] : []));
    if (!this.open) return void this.body.replaceChildren();
    const plain = [...needs, ...ready].filter((need) => need.plain), rows = (list) => list.map((need) => needRow(need, () => this.flip(false)));
    const all = plain.length > 1 && pill(`Yes to all ${plain.length}`, () => yesToAll(plain));
    this.body.replaceChildren(...(all && needs.length ? group(`${plain.length} of these only need a yes or no.`, all, rows(needs)) : rows(needs)), ...group("Ready when you want it. Nothing here is urgent.", !needs.length && all, rows(ready)),
      ...working.map((job) => jobRow(job, { node: job.state === "working" ? stateRing("running", 15) : icon("clock", 15), tone: null }, h("span.desk-trail", null, pips(job.done, job.total), job.startedAt ? elapsed(job.startedAt) : job.since && stamp(job.since)))),
      ...(listed ? group(over.length === 1 ? "Finished. Archive it, or tell Andy what is not right." : "Finished. Archive them, or tell Andy what is not right.", over.length > 1 && pill("Archive all", () => archiveJobs(over.map((job) => job.threadId)), { quiet: true }), over.map(overRow)) : over.map(overRow)));
  }
  end() { this.flip(false); this.offs.forEach((off) => off()); }
}
