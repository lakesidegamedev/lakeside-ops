// Side threads seen from the chat they came from: the offer, the work while it
// goes on, one quiet line when it ends, and whatever Andy still watches.
import { h, say } from "./dom.js";
import { icon } from "./icons.js";
import { elapsed, menu, pill, plainIcon, stateRing } from "./parts.js";
import { current, messagesOf, notNow, on, openThread, putAway, runOf, send, sideThread, startSideThread, store, tell, thread, unfinished, waitingWords, watchesFor } from "./store.js";
import { stamp, doing } from "./text.js";

const DECLINE = "Do it here instead.";
const RINGS = { trouble: "failed", ready: "waiting" };

/** Draws again when something it shows has changed, and stops listening once it is gone. */
function living(topics, read, draw) {
  const holder = h("div");
  let is = null;
  const offs = topics.map((topic) => on(topic, () => {
    if (!holder.isConnected) return void offs.forEach((off) => off());
    look();
  }));
  const look = () => { const now = read(); if (now === is) return; is = now; holder.replaceChildren(...[draw()].flat().filter(Boolean)); };
  look();
  return holder;
}

/** The offer, then the live thread once it is started. It is the same card all along. */
export function threadCard(offer, message, answer) {
  const card = `${message}:${offer.index}`;
  return living(["threads", "runs"], () => { const item = sideThread(card), run = item && runOf(item.id); return JSON.stringify(item ? [item.id, item.title, item.preview, run?.id, run?.status, run && doing(run)] : null); }, () => {
    const item = sideThread(card);
    return item ? liveCard(item) : proposal(offer, card, answer);
  });
}

/** How long a thread he starts himself may take to arrive. */
const ARRIVES = 30_000;
/** In the main chat a card that was not started is his own idea, and an idea can wait. */
export const inMain = () => Boolean(current()?.main && store.can.desk);

/** The parts of one request, or the things he would do next, as one list. Each row turns into the live thread when it starts. */
export function splitCard(cards, message) {
  const said = messagesOf(store.selected).find((m) => m.id === message), born = said ? new Date(said.createdAt).getTime() : Date.now(), kept = cards.map((offer) => ({ offer, card: `${message}:${offer.index}`, born }));
  if (cards.some((c) => c.start) && Date.now() - born < ARRIVES) setTimeout(() => tell("desk"), ARRIVES - (Date.now() - born) + 50);
  return h("div.card.split", null, kept.map((one) => living(["threads", "runs", "desk"], () => {
    const item = sideThread(one.card), run = item && runOf(item.id);
    return JSON.stringify(item ? [item.id, item.title, item.preview, item.job, run?.id, run?.status, run && doing(run)] : [store.desk.later.includes(one.card), Date.now() - one.born < ARRIVES]);
  }, () => {
    const item = sideThread(one.card);
    return item ? partRow(item, one.offer) : ideaRow(one);
  })));
}

const JOB_MARKS = { done: ["good", () => icon("check", 14, 2.4)], failed: ["warn", () => icon("warning", 14, 2.2)], waiting: [null, () => stateRing("waiting", 15)] };
function partRow(item, offer) {
  const run = runOf(item.id), waiting = run?.status === "waiting", [tone, mark] = (!run && JOB_MARKS[item.job]) || [null, () => (run || item.job ? stateRing(run?.status ?? "queued", 15) : icon("chat", 15))];
  return h("button.split-job", { "data-id": item.id, onclick: () => openThread(item.id) }, h("span.side-mark", { "data-tone": tone }, mark()),
    h("span.grow", null, h("b.clip", null, item.title), h("small.clip.muted", null, waiting ? run.approval?.title || waitingWords() : run ? doing(run) : JOB_MARKS[item.job] ? item.preview : offer.why || offer.goal)),
    waiting ? h("span.tiny.warn", null, "Review") : run ? elapsed(run.startedAt) : icon("chevron-right", 13));
}

function ideaRow({ offer, card, born }) {
  // One he is starting himself shows as on its way until its thread arrives.
  if (offer.start && Date.now() - born < ARRIVES) return h("div.split-job", null, h("span.side-mark", null, stateRing("queued", 15)), h("span.grow", null, h("b.clip", null, offer.title), h("small.clip.muted", null, offer.why || "Starting")));
  // It ran long ago and was put away since, so there is nothing to start.
  if (offer.start && Date.now() - born > 3_600_000) return h("div.split-job", null, h("span.side-mark", null, icon("check", 14, 2.4)), h("span.grow", null, h("b.clip.muted", null, offer.title)));
  const wrong = h("p.foot.danger", { role: "alert", hidden: true }), later = store.desk.later.includes(card);
  const title = h("input", { value: offer.title, "aria-label": "Title" }), goal = h("textarea", { value: offer.goal, rows: 5, "aria-label": "What he should do" }), form = h("div.offer-words", { hidden: true }, title, goal);
  const start = pill("Start", async () => {
    if (!title.value.trim() || !goal.value.trim()) return;
    start.disabled = true;
    say(start, "Starting");
    wrong.hidden = true;
    try { await startSideThread(card, { title: title.value.trim(), goal: goal.value.trim(), effort: offer.effort, named: title.value.trim() !== offer.title }); }
    catch (error) { wrong.hidden = false; say(wrong, error?.message || "This did not start. Try again in a moment."); start.disabled = false; say(start, "Start"); }
  }, { quiet: later });
  const words = h("button.idea-words.grow", { "aria-expanded": "false", title: "See and change what he would do", onclick: () => { form.hidden = !form.hidden; words.setAttribute("aria-expanded", String(!form.hidden)); } }, h("b", null, offer.title), h("small.muted", null, offer.why || offer.goal));
  return h("div.next-job", { "data-later": later || null }, h("div.idea-head", null, words, h("div.row", null, start, later ? h("span.foot.muted", null, "Not now") : pill("Not now", () => notNow(card), { quiet: true }))), form, wrong);
}

function liveCard(item) {
  const run = runOf(item.id), waiting = run?.status === "waiting";
  return h("button.card.side-thread", { "data-id": item.id, onclick: () => openThread(item.id) },
    h("span.side-mark", null, run ? stateRing(run.status, 16) : icon("chat", 16)),
    h("span.grow", null, h("b.clip", null, item.title), h("small.clip.muted", null, waiting ? run.approval?.title || waitingWords() : run ? doing(run) : item.preview)),
    waiting ? h("span.tiny.warn", null, "Review") : run ? elapsed(run.startedAt) : icon("chevron-right", 14));
}

function proposal(offer, card, answer) {
  const wrong = h("p.foot.danger", { role: "alert", hidden: true });
  const title = h("input", { value: offer.title, "aria-label": "Title" }), goal = h("textarea", { value: offer.goal, rows: 5, "aria-label": "What he should do" });
  const shown = h("div.offer-words", null, h("b", null, offer.title), h("p.sub.muted", null, offer.goal)), form = h("div.offer-words", { hidden: true }, title, goal);
  const start = pill("Start", async () => {
    if (!title.value.trim() || !goal.value.trim()) return;
    start.disabled = true;
    say(start, "Starting");
    wrong.hidden = true;
    try { await startSideThread(card, { title: title.value.trim(), goal: goal.value.trim(), effort: offer.effort, named: title.value.trim() !== offer.title }); }
    catch (error) { wrong.hidden = false; say(wrong, error?.message || "This did not start. Try again in a moment."); start.disabled = false; say(start, "Start"); }
  });
  const edit = pill("Edit", () => { form.hidden = !form.hidden; shown.hidden = !form.hidden; say(edit, form.hidden ? "Edit" : "Done"); if (form.hidden) { say(shown.firstChild, title.value); say(shown.lastChild, goal.value); } else title.focus(); }, { quiet: true });
  return h("div.card.offer", null, h("div.foot.muted.offer-head", null, icon("chat", 14), "New thread"), shown, form, wrong,
    answer === DECLINE ? h("p.foot.muted", null, "Kept in this chat") : h("div.row", null, start, edit, answer == null && pill("Keep it here", () => send(DECLINE), { quiet: true })));
}

/** One line for a finished thread. It shows a tick only once nothing is left to land. */
export function reportLine(report, message) {
  const hide = () => putAway(message);
  // He asked something there, and it has not been answered since.
  const waits = () => report.waits && thread(report.thread)?.job === "waiting";
  return living(["watches", "threads"], () => JSON.stringify([unfinished(report.thread) ?? null, waits()]), () => {
    const left = unfinished(report.thread), asks = waits();
    return h("div.report-line", { oncontextmenu: (event) => { event.preventDefault(); menu([["Open", () => openThread(report.thread)], ["Put away", hide]]); } },
      h("button.report-open", { onclick: () => openThread(report.thread) },
        h("span.side-mark", { "data-tone": left || report.waits ? null : report.worked ? "good" : "warn" }, left ? stateRing(RINGS[left.state] ?? "running", 14) : asks ? stateRing("waiting", 14) : report.waits ? icon("chat", 14) : icon(report.worked ? "check" : "warning", 14, 2.4)),
        h("span.grow", null, h("b.clip", null, report.title), h("small.clip.muted", null, left?.title ?? report.line)), thread(report.thread)?.updatedAt && h("span.tiny.muted", null, stamp(thread(report.thread).updatedAt)), icon("chevron-right", 13)),
      plainIcon("x", "Put away", hide, 13));
  });
}

/** Only what is still open counts as watched. */
const watchTitle = (list) => {
  const over = list.filter((w) => w.state === "done" || w.state === "replaced").length, left = list.length - over, jobs = (n) => (n === 1 ? "job" : "jobs");
  return left ? `Watching ${left} ${jobs(left)}${over ? ` · ${over} finished` : ""}` : `${over} finished ${jobs(over)}`;
};

const step = (watch) => (watch.steps ?? []).find((s) => s.state === "failed" || s.state === "now")?.label ?? watch.line ?? "";

/** What Andy keeps an eye on after his answer, folded into one line once there are several. */
export function watchLines(id, reported) {
  let open = false;
  const node = h("div.watches");
  const line = (watch) => h("button.report-open", { onclick: () => openThread(watch.threadId), disabled: watch.threadId === id }, h("span.side-mark", null, stateRing(RINGS[watch.state] ?? "running", 14)), h("span.grow", null, h("b.clip", null, watch.title), h("small.clip.muted", null, step(watch))));
  let is = null;
  return {
    node,
    update() {
      const list = watchesFor(id).filter((w) => !reported().has(w.threadId)), now = JSON.stringify([list, open]);
      if (now === is) return list.length > 0;
      is = now;
      const fold = list.length > 1 && h("button.report-open", { "aria-expanded": String(open), onclick: () => { open = !open; this.update(); } }, h("span.side-mark", null, stateRing(list.some((w) => w.state === "trouble") ? "failed" : "running", 14)), h("span.grow", null, h("b.clip", null, watchTitle(list)), h("small.clip.muted", null, list.map((w) => w.title).join(", "))), icon(open ? "chevron-down" : "chevron-right", 13));
      node.replaceChildren(...[fold, ...(fold && !open ? [] : list.map(line))].filter(Boolean));
      return list.length > 0;
    }
  };
}
