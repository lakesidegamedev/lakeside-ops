// Draws a reply: comfortable words, and real controls for charts, figures,
// tables, choices and messages to players.
import { arrange, h } from "./dom.js";
import { icon } from "./icons.js";
import { chartCard, statsCard } from "./charts.js";
import { calm, onFrame } from "./motion.js";
import { face, discordBadge, isPerson, peopleCard, rich } from "./names.js";
import { copy, openLink, pill, sheet, spinner } from "./parts.js";
import { answersFor, chosenOf, closed, inline, isDigit, pace, parse, Reader, yesNo } from "./text.js";
import { inMain, reportLine, splitCard, threadCard } from "./threads.js";
import { inlineWidget } from "./widgets.js";
import { keep, messagePlayer, shout, store } from "./store.js";

const PENDING = { chart: "Drawing a chart", stats: "Adding the figures", ask: "One question", widget: "Placing the widget", people: "Looking up the names", next: "Lining up what is next", table: "Laying out a table", message: "Writing the message", thread: "Setting up a thread", report: "One moment", image: "Loading an image" };

function table({ header, rows }) {
  const numeric = header.map((_, c) => c > 0 && rows.length > 0 && rows.every((r) => !r[c] || (r[c].length <= 14 && [...r[c]].some(isDigit))));
  const body = h("tbody");
  let all = false;
  const more = h("button.link.foot", { onclick: () => { all = !all; draw(); } });
  const draw = () => {
    body.replaceChildren(...(all ? rows : rows.slice(0, 12)).map((row) => h("tr", null, row.map((cell, c) => h("td", { class: numeric[c] ? "right number" : null }, rich(cell, { names: table.names }))))));
    more.textContent = all ? "Show fewer" : `Show all ${rows.length}`;
  };
  draw();
  return h("div.card.table", null, h("div.sideways", null, h("table", null, h("thead", null, h("tr", null, header.map((t, c) => h("th", { class: numeric[c] ? "right" : null }, rich(t))))), body)), rows.length > 12 && more);
}

const CODE_FOLD = 40, CODE_PREVIEW = 18;
function code({ code: source, language }, streaming = false) {
  const lines = source.split("\n"), count = lines.length;
  const foldable = !streaming && count > CODE_FOLD;
  let wrapped = false, collapsed = foldable;
  const words = h("pre", null, collapsed ? lines.slice(0, CODE_PREVIEW).join("\n") : source);
  const wrap = h("button.link.tiny.muted", { "aria-pressed": "false", onclick: () => { wrapped = !wrapped; words.classList.toggle("wrap", wrapped); wrap.setAttribute("aria-pressed", String(wrapped)); wrap.textContent = wrapped ? "No wrap" : "Wrap"; } }, "Wrap");
  const button = h("button.link.tiny.muted", { onclick: () => copy(source, button) }, icon("copy", 13), "Copy");
  const meta = h("span.tiny.muted", null, `${language || "Code"}${count > 1 ? ` · ${count} lines` : ""}`);
  const more = foldable ? h("button.link.foot.code-more", { onclick: () => { collapsed = !collapsed; words.textContent = collapsed ? lines.slice(0, CODE_PREVIEW).join("\n") : source; more.textContent = collapsed ? `Show all ${count} lines` : "Show fewer lines"; } }, `Show all ${count} lines`) : null;
  const node = h("div.card.code", null, h("div.code-head", null, meta, h("span.code-tools", null, wrap, button)), words, more);
  node.dataset.streaming = streaming ? "1" : "0";
  return node;
}

function picture({ alt, url }) {
  const holder = h("button.picture", { "aria-label": alt || "Picture", onclick: () => lightbox(url, alt) }, h("span.waiting.foot.muted", null, spinner(14), "Loading image"));
  const image = h("img", { alt, referrerpolicy: "no-referrer", onload: () => holder.replaceChildren(image), onerror: () => holder.replaceChildren(h("span.waiting.foot", null, icon("image", 15), alt || "Open image")) });
  image.src = url;
  return holder;
}
function lightbox(url, alt) {
  sheet("", (body, close) => { body.append(h("img", { src: url, alt, onclick: close, referrerpolicy: "no-referrer" }), h("div.row.end", null, pill("Open in browser", () => openLink(url), { quiet: true }), pill("Close", close))); }, { className: "lightbox" });
}

/** A choice Andy needs. Pressing answers it; typing something else always works. */
function choice(ask, choose, answer) {
  const items = ask.items ?? [ask], several = items.length > 1, said = (answer ?? "").split("\n");
  const card = h("div.card.choice", null, several && h("div.strong", null, rich(ask.question)));
  if (!choose) {
    let any = false;
    items.forEach((item, i) => {
      const start = `${i + 1}. ${item.question}: `, mine = several ? said.find((line) => line.startsWith(start))?.slice(start.length) : answer, chosen = mine == null ? [] : chosenOf(several ? { ...item, multi: true } : item, mine);
      any ||= chosen.length > 0;
      card.append(h("div.strong", null, rich(item.question)), ...item.options.map((option) => { const is = chosen.includes(option); return h("div.answered", { "data-mine": String(is) }, icon(is ? "circle-check" : "circle", 16, 2), h("span.grow", null, option)); }));
    });
    if (answer != null && !any) card.append(h("p.foot.muted", null, "You answered in your own words."));
    return card;
  }
  const picked = items.map(() => new Set()), ready = () => picked.every((set) => set.size);
  const send = pill("Send", () => choose(several ? answersFor(items, picked) : ask.options.filter((o) => picked[0].has(o)).join(", ")), { wide: true, disabled: true });
  items.forEach((item, i) => {
    const ticks = several || item.multi, buttons = [];
    card.append(h("div.asked", null, h("div.strong", null, rich(item.question)), item.detail && h("p.foot.muted", null, rich(item.detail))));
    item.options.forEach((option, at) => {
      const button = h("button.option", { onclick: () => {
        if (!ticks) return choose(option);
        if (picked[i].has(option)) picked[i].delete(option); else { if (!item.multi) picked[i].clear(); picked[i].add(option); }
        buttons.forEach((one, n) => one.setAttribute("aria-pressed", String(picked[i].has(item.options[n]))));
        send.disabled = !ready();
      }, "aria-pressed": ticks ? "false" : null }, h("span.grow", null, option, item.details?.[at] && h("small.muted", null, item.details[at])), ticks && h("i.tick", null, icon("check", 12, 3)));
      buttons.push(button);
      card.append(button);
    });
  });
  if (several || ask.multi) card.append(send);
  card.append(h("button.link.foot.own-words", { onclick: () => shout("compose") }, yesNo(ask.options) ? "Ask a question" : "Say something else"));
  return card;
}

async function noteKey(note) {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(note.to + "\n" + note.text)));
  return "note-" + [...hash.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Words Andy has ready for one player, sent only when the owner presses Send. */
function playerNote(note, names) {
  const person = names.find((n) => n.name === note.to && isPerson(n));
  let words = note.text, editing = false, stage = "ready", why = "";
  const text = h("div.note-text"), foot = h("div.row");
  const box = h("textarea", { "aria-label": "Message", maxlength: 1800, oninput: () => { words = box.value; } });
  const draw = () => {
    if (editing) { box.value = words; text.replaceChildren(box); box.style.height = "auto"; box.style.height = box.scrollHeight + 2 + "px"; } else text.replaceChildren(words);
    foot.replaceChildren(...(stage === "sent" ? [h("span.sent", null, icon("check", 15, 2.4), "Sent")] : [
      store.can.playerMessages && pill(stage === "sending" ? "Sending" : "Send", send, { disabled: stage === "sending" }),
      pill(editing ? "Done" : "Edit", () => { editing = !editing; draw(); if (editing) box.focus(); }, { quiet: true, disabled: stage === "sending" }),
      pill("Copy", (event) => copy(words, event.currentTarget), { quiet: true })
    ].filter(Boolean)), why ? h("p.foot.warn", null, why) : "");
  };
  async function send() {
    if (!words.trim() || stage === "sending") return;
    editing = false; stage = "sending"; why = ""; draw();
    try {
      const key = await noteKey(note);
      await messagePlayer(note, words.trim(), key);
      keep("sentNotes", [...(store.kept.sentNotes ?? []), key].slice(-200));
      stage = "sent";
    } catch (error) { stage = "ready"; why = error?.message || "This did not send. Try again in a moment."; }
    draw();
  }
  noteKey(note).then((key) => { if (store.kept.sentNotes?.includes(key)) { stage = "sent"; draw(); } });
  draw();
  return h("div.card.note", null, h("div.note-head", null, person && face(person, 38), h("div", null, h("div.who", null, note.to, person?.discord && discordBadge(person.discord)), note.reason && h("div.foot.muted", null, note.reason))), text, foot);
}

/** The newest letters are still fading in. */
function soften(source) {
  const runs = inline(closed(source)), out = [];
  let left = 14;
  for (let i = runs.length - 1; i >= 0; i--) {
    const run = runs[i], letters = [...run.text], cut = Math.max(0, letters.length - left);
    for (let at = letters.length - 1; at >= cut; at--) out.unshift({ ...run, text: letters[at], fade: (0.08 + 0.065 * (14 - left--)).toFixed(3) });
    if (cut) out.unshift({ ...run, text: letters.slice(0, cut).join("") });
  }
  return out;
}

function draw(block, soft, options) {
  const words = (text) => (soft ? rich(text, { names: options.names, seen: options.seen, runs: soften(text) }) : rich(text, options));
  switch (block.type) {
    case "paragraph": return h("p", null, words(block.text));
    case "heading": return h(block.level <= 1 ? "h3" : "h4", null, words(block.text));
    case "item": return h("div.item", { "data-depth": block.depth }, h("span.marker.number", { "aria-hidden": "true" }, block.marker), h("span.grow", null, words(block.text)));
    case "quote": return h("blockquote", null, words(block.text));
    case "divider": return h("hr");
    case "code": return code(block, options.streaming);
    case "image": return picture(block);
    case "table": table.names = options.names; return table(block);
    case "chart": return chartCard(block);
    case "stats": return statsCard(block.stats);
    case "people": return peopleCard(block.rows, options.names ?? []);
    case "message": return playerNote(block, options.names ?? []);
    case "widget": return inlineWidget(block.id);
    case "thread": return threadCard(block, options.message, options.answer);
    case "split": return splitCard(block.cards, options.message);
    case "report": return reportLine(block, options.message);
    case "ask": return choice(block, options.choose, options.answer);
    case "pending": return h("div.waiting.foot.muted", null, spinner(13), PENDING[block.kind] ?? "One moment");
    default: return null;
  }
}

/** A reply that redraws only the part that changed. */
export class Words {
  constructor() {
    this.node = h("div.words");
    this.parts = [];
    this.reader = new Reader();
    this.keys = new WeakMap();
  }
  key(block) {
    if (block.type === "code") return `code:${block.language}:${block.code.length}:${block.code.slice(-16)}`;
    if (!this.keys.has(block)) this.keys.set(block, JSON.stringify(block));
    return this.keys.get(block);
  }
  show(text, { streaming = false, soft = false, names = [], choose = null, answer = null, message = "" } = {}) {
    const blocks = (streaming ? this.reader.read(text, true) : parse(text)).filter((b) => b.type !== "next");
    let offers = 0;
    for (const block of blocks) if (block.type === "thread") block.index = offers++;
    // Jobs that stand side by side are one list.
    if (offers && inMain()) for (let at = 0; at < blocks.length; at++) {
      let end = at;
      while (blocks[end]?.type === "thread") end++;
      if (end > at) blocks.splice(at, end - at, { type: "split", cards: blocks.slice(at, end) });
    }
    const seen = new Set(), last = blocks.length - 1, named = names.map((n) => n.name).join("\n");
    const next = blocks.map((block, index) => {
      const fading = soft && index === last, chooser = index === last && block.type === "ask" ? choose : null;
      const is = this.key(block) + fading + streaming + Boolean(chooser) + named + (block.type === "ask" || block.type === "thread" ? answer : ""), known = this.parts[index];
      if (known?.is === is) return known;
      // Code that grows is added to, so a long listing is not built again for every letter.
      if (streaming && block.type === "code" && known?.streaming && known?.code != null && known.language === block.language && block.code.startsWith(known.code)) {
        const pre = known.node.querySelector("pre");
        if (pre) pre.append(block.code.slice(known.code.length));
        return { ...known, is, code: block.code };
      }
      return { is, streaming, code: block.type === "code" ? block.code : null, language: block.language, node: draw(block, fading, { names, seen, choose: chooser, answer, message, streaming }) };
    });
    this.parts = next;
    arrange(this.node, next.map((p) => p.node));
  }
}

/** Lets a reply out at a steady pace. The network delivers it in lumps. */
export class Reply {
  constructor(message, options) {
    this.words = new Words();
    this.node = this.words.node;
    // Opening a conversation part way through shows what is already there.
    this.live = message.status === "streaming" && !calm();
    this.shown = this.live && message.text.length <= 160 ? 0 : message.text.length;
    this.update(message, options);
  }
  update(message, options = this.options) {
    this.options = options;
    const text = message.text;
    if (this.text != null && !text.startsWith(this.text)) this.shown = text.length;
    this.text = text;
    this.message = message;
    if (!this.live || calm()) this.shown = text.length;
    if (this.shown < text.length) this.run(); else if (!this.stop) this.draw(false);
  }
  run() {
    if (this.stop) return;
    let since = 0, quiet = 0;
    this.stop = onFrame((step) => {
      since += step;
      if (since < 0.028) return;
      since = 0;
      const waiting = this.text.length - this.shown;
      if (waiting > 0) { this.shown += pace(waiting); quiet = 0; this.draw(true); return; }
      if (++quiet < 8) return;
      this.stop = null;
      this.draw(false);
      return false;
    });
  }
  draw(soft) {
    const whole = this.shown >= this.text.length, done = whole && this.message.status !== "streaming";
    let end = this.shown;
    // Never half of a two part character.
    const code = this.text.charCodeAt(end - 1);
    if (code >= 0xd800 && code < 0xdc00) end++;
    this.words.show(this.text.slice(0, end), { streaming: !done, soft, names: done ? this.options.names : [], choose: done ? this.options.choose : null, answer: this.options.answer, message: this.message.id });
  }
  end() { this.stop?.(); this.stop = null; }
}
