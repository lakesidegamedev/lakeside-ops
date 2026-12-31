// How hard Andy works, and which model has the job. While he decides, both
// spin like a slot machine and land with a small overshoot.
import { h, style, wait } from "./dom.js";
import { icon } from "./icons.js";
import { Light } from "./light.js";
import { animate, calm, onFrame, spring, swap } from "./motion.js";
import { brand, modelName } from "./models.js";
import { mark, modelMark, sheet } from "./parts.js";
import { chosenEffort, chosenModel, current, guestIn, LEVELS, level, setEffort, store } from "./store.js";
import { modelSheet } from "./picker.js";

const SPEED = 13, BACK = 1.2;

/** Steady while it spins, then a slowing run into its answer. */
export class Spin {
  constructor(count, now) { this.count = count; this.from = 0; this.began = now; this.goal = null; this.landing = 0; }
  at(now) {
    const passed = Math.max(0, now - this.began);
    // Gathers speed for a moment before it is a blur.
    if (this.goal == null) return this.from + SPEED * (passed - 0.16 * (1 - Math.exp(-passed / 0.16)));
    const part = Math.min(1, passed / this.landing) - 1;
    return this.from + (this.goal - this.from) * (1 + (BACK + 1) * part ** 3 + BACK * part ** 2);
  }
  land(index, now) {
    if (this.goal != null) return;
    this.from = this.at(now);
    this.began = now;
    const slope = BACK + 3, nearest = this.from + (SPEED * 0.9) / slope;
    let goal = Math.floor(nearest / this.count) * this.count + index;
    while (goal < nearest) goal += this.count;
    this.goal = goal;
    this.landing = Math.min(1.4, Math.max(0.9, ((goal - this.from) * slope) / SPEED));
  }
}

const clock = () => performance.now() / 1000;

/** Rows on a small drum, turning behind a window. */
function drum(rows, { height, tilt, fade, blur, stretch }) {
  const node = h("span.reel"), slots = [-1, 0, 1, 2].map(() => h("span.slot"));
  node.append(...slots);
  let shown = [];
  return {
    node,
    draw(spin, now) {
      const position = spin.at(now), row = Math.floor(position), part = position - row, fast = spin.goal == null;
      node.classList.toggle("fast", fast && blur);
      slots.forEach((slot, i) => {
        const step = i - 1, away = part - step, index = (((row + step) % rows.length) + rows.length) % rows.length;
        if (shown[i] !== index) { shown[i] = index; slot.replaceChildren(rows[index].cloneNode(true)); }
        slot.style.transform = `translateY(${away * height}px) perspective(120px) rotateX(${-tilt * away}deg) scaleY(${fast && stretch ? 1.3 : 1})`;
        slot.style.opacity = Math.max(0, 1 - Math.abs(away) * fade).toFixed(3);
      });
    }
  };
}

/** The moment the reel lands: a ring runs outward and sparks fly. */
function burst(pillNode, tint, power) {
  if (calm()) return;
  const reach = 46, box = [pillNode.offsetWidth, pillNode.offsetHeight], ratio = Math.min(2, devicePixelRatio || 1);
  const canvas = h("canvas.burst", { width: (box[0] + reach * 2) * ratio, height: (box[1] + reach * 2) * ratio, style: { width: box[0] + reach * 2 + "px", height: box[1] + reach * 2 + "px" } });
  pillNode.append(canvas);
  const g = canvas.getContext("2d"), color = getComputedStyle(pillNode).getPropertyValue("--tint").trim() || tint;
  g.scale(ratio, ratio);
  let passed = 0;
  onFrame((step) => {
    passed += step;
    const part = Math.min(1, passed / 0.9);
    g.clearRect(0, 0, canvas.width, canvas.height);
    if (part >= 1 || !canvas.isConnected) { canvas.remove(); return false; }
    const out = 1 - (1 - part) ** 3, grow = 26 * out * (0.5 + power * 0.5);
    g.strokeStyle = g.fillStyle = color;
    g.globalCompositeOperation = "source-over";
    g.globalAlpha = (1 - part) * (0.35 + 0.5 * power);
    g.lineWidth = 0.4 + 2.2 * (1 - part);
    g.beginPath();
    g.roundRect(reach - grow, reach - grow, box[0] + grow * 2, box[1] + grow * 2, box[1] / 2 + grow);
    g.stroke();
    g.globalCompositeOperation = "lighter";
    g.globalAlpha = 1 - part;
    for (let i = 0; i < Math.floor(4 + 18 * power); i++) {
      const angle = i * 2.39996 + 0.4, push = (18 + ((i * 0.618) % 1) * 26) * (0.55 + 0.45 * power), r = (1 - part) * (1 + ((i * 0.377) % 1) * 1.3);
      g.beginPath();
      g.arc(reach + box[0] / 2 + Math.cos(angle) * (box[0] / 2 + push * out), reach + box[1] / 2 + Math.sin(angle) * (box[1] / 2 + push * out) + 20 * part * part, r, 0, 7);
      g.fill();
    }
  });
}

/** Shows how hard Andy is working and opens the choice. `light` tells the glass around it how much to catch. */
export class EffortPill {
  constructor(light, open) {
    this.light = light;
    this.word = h("span.word");
    this.face = h("span.effort-face", null, this.word);
    this.halo = h("i.halo", { "aria-hidden": "true" });
    this.node = h("button.effort", { onclick: open, "aria-label": "Effort", title: "How hard Andy works" }, this.halo, this.face);
    this.state = {};
    this.round = 0;
  }

  update({ fixed = null, chosen = null, deciding = false, working = false }) {
    const before = this.state;
    this.state = { fixed, chosen, deciding, working };
    if (before.deciding !== deciding || before.chosen !== chosen || before.fixed !== fixed) this.turn();
    this.draw();
  }

  draw() {
    const { fixed, chosen, working } = this.state, spinning = Boolean(this.spin);
    const now = spinning ? null : level(working ? chosen ?? fixed : fixed);
    const alight = working && now ? now : null, heat = now ? (working ? now.heat : now.heat * 0.35) : 0;
    this.node.dataset.level = now?.id ?? "auto";
    this.node.classList.toggle("alight", Boolean(alight));
    this.node.classList.toggle("burning", Boolean(alight?.burns));
    style(this.node, { "--heat": alight?.heat ?? 0, "--edge": heat });
    if (!spinning) { swap(this.word, now?.name ?? "Auto"); this.node.setAttribute("aria-valuetext", now?.name ?? "Auto"); }
    if (this.lit !== alight?.id) { this.lit = alight?.id; this.light(alight); this.stoke(alight); }
  }

  /** The fire outlives the work by a moment so it can die down. */
  stoke(now) {
    if (now?.burns && !calm()) {
      this.fire ??= new Light("flame", { className: "fire" });
      if (!this.fire.canvas.isConnected) this.node.prepend(this.fire.canvas);
      clearTimeout(this.out);
      this.fire.now ??= { energy: 0, warm: 0 };
      this.fire.set({ energy: now.heat, alive: true, working: true });
    } else if (this.fire) {
      this.fire.set({ energy: 0 });
      clearTimeout(this.out);
      this.out = setTimeout(() => { this.fire?.end(); this.fire = null; }, 1100);
    }
  }

  async turn() {
    const round = ++this.round, { fixed, chosen, deciding } = this.state;
    if (fixed || calm()) return this.settle();
    if (deciding) {
      if (this.spin && this.spin.goal == null) return;
      this.began = clock();
      this.spin = new Spin(LEVELS.length, this.began);
      this.reel = drum(LEVELS.map((l) => h("span", { "data-level": l.id }, l.name)), { height: 20, tilt: 58, fade: 0.62, blur: true, stretch: true });
      this.face.replaceChildren(this.reel.node);
      onFrame(() => { if (!this.spin || !this.reel?.node.isConnected) return false; this.reel.draw(this.spin, clock()); });
      return this.draw();
    }
    if (!this.spin) return;
    const index = LEVELS.findIndex((l) => l.id === chosen);
    if (index < 0) return this.settle();
    if (this.spin.goal == null) {
      // An answer that comes back at once still gets a real spin.
      await wait(Math.max(0, 0.85 - (clock() - this.began)) * 1000);
      if (round !== this.round || !this.spin) return;
      this.spin.land(index, clock());
    }
    await wait((this.spin.began + this.spin.landing - clock()) * 1000);
    if (round !== this.round) return;
    this.settle();
    const power = LEVELS[index].heat;
    burst(this.node, "white", power);
    const kick = 1 + 0.16 * power + 0.03;
    await animate(this.face, [{ transform: "none" }, { transform: `scale(${kick})` }], { duration: 90, easing: "ease-out" }).finished.catch(() => {});
    animate(this.face, [{ transform: `scale(${kick})` }, { transform: "none" }], spring(0.55, 0.55));
  }
  settle() {
    this.spin = null;
    this.reel = null;
    if (!this.word.isConnected || this.word.parentNode !== this.face) this.face.replaceChildren(this.word);
    this.draw();
  }
  end() { this.round++; this.spin = null; clearTimeout(this.out); this.fire?.end(); this.fire = null; this.light(null); }
}

/** Which model has the work. The marks roll past; the right one lands and lights up. */
export class ModelReel {
  constructor() { this.node = h("div.model-reel"); this.round = 0; }
  async update(model, deciding) {
    if (this.model === model && this.deciding === deciding) return;
    this.model = model;
    this.deciding = deciding;
    const round = ++this.round;
    if (calm()) return this.show(model, false);
    if (deciding) {
      if (this.spin) return;
      const seen = new Set();
      this.rows = [...store.levels.map((l) => l.model), "deepseek", "gemini", "claude"].filter((m) => { const maker = brand(m) ?? m; return m && !seen.has(maker) && seen.add(maker); });
      this.began = clock();
      this.spin = new Spin(this.rows.length, this.began);
      const reel = drum(this.rows.map((m) => modelMark(m, 17, 0.5)), { height: 19, tilt: 62, fade: 0.7, blur: true });
      reel.node.classList.add("marks");
      this.node.replaceChildren(reel.node);
      onFrame(() => { if (!this.spin || !reel.node.isConnected) return false; reel.draw(this.spin, clock()); });
      return;
    }
    if (!this.spin) return this.show(model, Boolean(model) && this.shown !== undefined && this.shown !== model);
    const index = this.rows.findIndex((m) => brand(m) === brand(model));
    if (!model || index < 0) { this.spin = null; return this.show(model, Boolean(model)); }
    if (this.spin.goal == null) {
      await wait(Math.max(0, 0.85 - (clock() - this.began)) * 1000);
      if (round !== this.round || !this.spin) return;
      this.spin.land(index, clock());
    }
    await wait((this.spin.began + this.spin.landing - clock()) * 1000);
    if (round !== this.round) return;
    this.spin = null;
    this.show(model, true);
  }
  show(model, lit) {
    this.shown = model;
    if (!model) return this.node.replaceChildren();
    const maker = brand(model), name = h("span.model-name", { "data-brand": maker }, modelName(model)), sign = mark(maker, 17, 0.35);
    this.node.replaceChildren(sign, name);
    this.node.classList.toggle("lit", lit);
    if (!lit) return;
    animate(sign, [{ transform: "scale(.6)", opacity: 0 }, { transform: "none", opacity: 1 }], spring(0.35, 0.5));
    animate(name, [{ opacity: 0, filter: "blur(4px)" }, { opacity: 1, filter: "blur(0)" }], { duration: 350, easing: "ease-out" });
    setTimeout(() => this.node.classList.remove("lit"), 1500);
  }
}

/** The models that share a level, fading from one to the next. Which one it is depends on what is left of each plan. */
function modelTurns(models) {
  const faces = models.map((m) => h("small.muted.turn", null, modelName(m), modelMark(m, 16)));
  const node = h("span.turns", { "aria-label": models.map(modelName).join(" or ") }, faces);
  let at = 0;
  const show = () => faces.forEach((face, i) => face.classList.toggle("on", i === at));
  show();
  if (models.length > 1 && !calm()) {
    const timer = setInterval(() => { if (!node.isConnected) return clearInterval(timer); at = (at + 1) % faces.length; show(); }, 2400);
  }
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
        h("span.lead", null, item ? (item.burns ? icon("flame", 17, 2) : h("i.dot", { style: { "--heat": item.heat } })) : icon("wand", 17)),
        h("span.grow", null, h("b", null, item?.name ?? "Auto"), h("small.muted", null, item?.fits ?? "Andy sizes up each message")),
        used && modelTurns(used), (item?.id ?? null) === now && icon("check", 15, 2.4));
    };
    body.append(h("div.choice-rows", null, row(null), LEVELS.map(row)),
      store.can.models && h("button.card.jump", { onclick: () => { close(); modelSheet(); } }, h("b.grow", null, "Model"), model && modelMark(model, 16), h("span.foot.muted", null, model ? modelName(model) : "Automatic"), icon("chevron-right", 14)),
      model && h("p.foot.muted", null, "This conversation always uses the model you picked. Effort changes how long it thinks."));
  });
}
