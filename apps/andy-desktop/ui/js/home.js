// What opens first: Andy, one sentence on how things stand, and at most three
// rows. Nothing here appears unless it is moving or needs an answer.
import { arrange, h } from "./dom.js";
import { icon } from "./icons.js";
import { presented } from "./approval.js";
import { Composer } from "./composer.js";
import { Light } from "./light.js";
import { arrive, fadeIn, swap } from "./motion.js";
import { elapsed, pill, stateRing, ticker } from "./parts.js";
import { alertsSheet, reviewSheet } from "./sheets.js";
import { moving, on, openThread, pendingApprovals, quiet, store, STUDIO, thread } from "./store.js";
import { stamp, doing, headline, storm } from "./text.js";

export function openRun(run) { if (thread(run.threadId) && run.threadId !== STUDIO) openThread(run.threadId); else reviewSheet(run.id); }

export function home() {
  const orb = new Light("orb", { className: "hero" }), first = h("span"), second = h("span.muted"), rows = h("div.home-rows"), composer = new Composer(null), kept = new Map();
  const node = h("div.home", null, h("div.home-middle", null, h("div.hero-box", null, orb.canvas), h("h1", null, first, second)), h("div.home-foot", null, rows, composer.node));
  let start = true;

  const row = (id, is, build) => {
    let known = kept.get(id);
    if (!known || known.is !== is) {
      const made = build();
      if (known) known.node.replaceWith(made); else fadeIn(made, 14);
      kept.set(id, (known = { is, node: made }));
    }
    return known.node;
  };
  const line = ({ ring, title, detail, trail, act }) => h("div.card.home-row", { role: "button", tabindex: "0", onclick: act, onkeydown: (e) => { if (e.key === "Enter" && e.target === e.currentTarget) act(); } }, ring, h("div.grow", null, h("b.clip", null, title), h("small.muted.clip", null, detail)), trail);

  function draw() {
    const going = moving(), waiting = quiet() ? [] : pendingApprovals(), alerts = store.alerts;
    const [one, two] = headline({ moving: going.length, waiting: waiting.length, alerts: alerts.length });
    swap(first, one);
    swap(second, two);
    orb.set({ storm: Math.max(0, ...going.map(storm)), energy: going.length ? 0.4 : 0.05, warm: waiting.length ? 0.18 : 0, alive: true, working: going.length > 0 });
    const shown = waiting.slice(0, 2).map((approval) => {
      const look = presented(approval), run = store.runs.find((r) => r.approval === approval);
      return row("a" + approval.id, look.headline + thread(approval.threadId)?.title, () => line({ ring: stateRing("waiting"), title: thread(approval.threadId)?.title || look.kind, detail: look.headline, trail: pill("Review", (e) => { e.stopPropagation(); openRun(run); }), act: () => openRun(run) }));
    });
    for (const run of going.slice(0, Math.max(0, 3 - shown.length - (alerts.length ? 1 : 0)))) {
      shown.push(row("r" + run.id, run.status + doing(run) + thread(run.threadId)?.title, () => line({ ring: stateRing(run.status), title: thread(run.threadId)?.title || run.title || "Andy", detail: doing(run), trail: h("span.foot.muted", null, elapsed(run.startedAt)), act: () => openRun(run) })));
    }
    if (alerts.length) shown.push(row("alerts", alerts.map((a) => a.id).join(), () => h("button.card.home-row.thin", { onclick: alertsSheet }, h("span", { "data-severity": alerts[0].severity }, icon("warning", 17)), h("span.grow.clip", null, alerts.length > 1 ? `${alerts.length} alerts` : alerts[0].title), icon("chevron-right", 14))));
    const last = store.threads.find((t) => !t.archived);
    if (!shown.length && last) shown.push(row("last", last.id + last.title + last.preview, () => line({ ring: null, title: last.title || "New conversation", detail: last.preview, trail: h("small.muted", null, ticker(() => stamp(last.updatedAt))), act: () => openThread(last.id) })));
    arrange(rows, shown);
    if (start) { shown.forEach((n, i) => arrive(n, i)); start = false; }
    for (const [id, known] of kept) if (!shown.includes(known.node)) kept.delete(id);
  }
  const offs = [on("desk", draw), on("runs", draw), on("threads", draw), on("alerts", draw)];
  draw();
  composer.focus();
  return { node, orb, end() { offs.forEach((off) => off()); composer.end(); orb.end(); } };
}
