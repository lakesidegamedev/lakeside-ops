// How hard Andy works, and which model has the job.
import { h } from "./dom.js";
import { icon } from "./icons.js";
import { calm, swap } from "./motion.js";
import { brand, modelName } from "./models.js";
import { mark, modelMark, sheet } from "./parts.js";
import { chosenEffort, chosenModel, current, guestIn, LEVELS, level, setEffort, store } from "./store.js";
import { modelSheet } from "./picker.js";

/** Shows how hard Andy is working and opens the choice. The word fades to the new one when he settles on a size for the job. */
export class EffortPill {
  constructor(open) {
    this.word = h("span.word");
    this.node = h("button.effort", { onclick: open, "aria-label": "Effort", title: "How hard Andy works" }, h("span.effort-face", null, this.word));
  }

  update({ fixed = null, chosen = null, deciding = false, working = false }) {
    const now = level(working && !deciding ? chosen ?? fixed : fixed);
    this.node.dataset.level = now?.id ?? "auto";
    swap(this.word, now?.name ?? "Auto");
    this.node.setAttribute("aria-valuetext", deciding && !fixed ? "Deciding" : now?.name ?? "Auto");
  }
}

/** Fades from one face to the next for as long as it is on the page. */
function turns(node, faces, hold) {
  let at = 0;
  const show = () => faces.forEach((face, i) => face.classList.toggle("on", i === at));
  show();
  if (faces.length < 2 || calm()) return;
  const timer = setInterval(() => { if (!node.isConnected) return clearInterval(timer); at = (at + 1) % faces.length; show(); }, hold);
}

/** Which model has the work. While he decides, the marks of everyone who may do it fade from one to the next. */
export class ModelNow {
  constructor() { this.node = h("div.model-now"); }
  update(model, deciding) {
    if (this.model === model && this.deciding === deciding) return;
    this.model = model;
    this.deciding = deciding;
    if (deciding) {
      const makers = [...new Set(store.levels.flatMap((l) => (l.models?.length ? l.models : [l.model])).map((m) => m && brand(m)).filter(Boolean))];
      const faces = makers.map((maker) => h("span.turn", null, mark(maker, 17, 0.35))), marks = h("span.turns", { "aria-label": "Choosing a model" }, faces);
      this.node.replaceChildren(marks);
      return turns(marks, faces, 1600);
    }
    if (!model) return this.node.replaceChildren();
    const maker = brand(model);
    this.node.replaceChildren(mark(maker, 17, 0.35), h("span.model-name", { "data-brand": maker }, modelName(model)));
  }
}

/** The models that share a level, fading from one to the next. Which one it is depends on what is left of each plan. */
function modelTurns(models) {
  const faces = models.map((m) => h("small.muted.turn", null, modelName(m), modelMark(m, 16)));
  const node = h("span.turns", { "aria-label": models.map(modelName).join(" or ") }, faces);
  turns(node, faces, 2400);
  return node;
}

/** Effort first, then the model for anyone who wants a particular one. */
export function effortSheet() {
  // How hard he works in a shared chat is up to whoever shared it.
  if (guestIn(current())) return;
  sheet("Effort", (body, close) => {
    const now = chosenEffort(), model = chosenModel();
    const row = (item) => {
      const level = item && !model && store.levels.find((l) => l.id === item.id);
      const used = level && (level.models?.length > 1 ? level.models : level.model ? [level.model] : null);
      return h("button.choice-row", { "data-level": item?.id ?? "auto", "aria-pressed": String((item?.id ?? null) === now), onclick: () => { setEffort(item?.id ?? null); close(); } },
        h("span.lead", null, item ? h("i.dot") : icon("wand", 17)),
        h("span.grow", null, h("b", null, item?.name ?? "Auto"), h("small.muted", null, item?.fits ?? "Andy sizes up each message")),
        used && modelTurns(used), (item?.id ?? null) === now && icon("check", 15, 2.4));
    };
    body.append(h("div.choice-rows", null, row(null), LEVELS.map(row)),
      store.can.models && h("button.card.jump", { onclick: () => { close(); modelSheet(); } }, h("b.grow", null, "Model"), model && modelMark(model, 16), h("span.foot.muted", null, model ? modelName(model) : "Automatic"), icon("chevron-right", 14)),
      model && h("p.foot.muted", null, "This conversation always uses the model you picked. Effort changes how long it thinks."));
  });
}
