// One conversation: his request, the steps, Andy's words, and one working line.
import { arrange, h } from "./dom.js";
import { icon } from "./icons.js";
import { approvalCard, settledApproval } from "./approval.js";
import { Composer } from "./composer.js";
import { animate, calm, fadeIn, launch, leave, onFrame, spring } from "./motion.js";
import { copy, pill, plainIcon, sheet, toggle } from "./parts.js";
import { Reply } from "./reply.js";
import { StepList, Working } from "./steps.js";
import { speak } from "./voice.js";
import { answerCard, api, children, draft, fork, isActive, loadEarlier, readOnly, messagesOf, on, openThread, isAway, send, setDraft, store, thread } from "./store.js";
import { askerOf, minutes, openQuestion, parse, plain, reportIn, stamp, stepRows, webLink } from "./text.js";
import { Desk } from "./desk.js";
import { watchLines } from "./threads.js";

const NEAR = 1400;
const reportCache = new WeakMap();
function cachedReport(message) {
  const key = message?.text ?? "";
  const hit = reportCache.get(message);
  if (hit?.text === key) return hit.value;
  const value = reportIn(message);
  if (message && typeof message === "object") reportCache.set(message, { text: key, value });
  return value;
}

function timeMark(message, before) {
  const at = new Date(message.createdAt), now = new Date(), today = at.toDateString() === now.toDateString();
  if (before && at - new Date(before.createdAt) <= 5 * 60_000) return null;
  return h("div.time.tiny.muted", null, today ? "Today " + stamp(at) : stamp(at));
}

const isPhoto = (line) => line.startsWith("![") && line.includes("](https://");

function ownerRow(message, editable) {
  const lines = message.text.split("\n"), words = lines.filter((l) => !isPhoto(l)).join("\n").trim();
  const photos = lines.filter(isPhoto).flatMap((l) => parse(l)).filter((b) => b.type === "image" && webLink(b.url));
  const who = message.author && message.author !== store.me?.owner?.displayName && thread(store.selected)?.shared ? message.author : null;
  const copyBtn = words && plainIcon("copy", "Copy", () => copy(words, copyBtn), 13);
  const editBtn = editable && words && plainIcon("pencil", "Edit in composer", () => { setDraft(store.selected, words); document.querySelector(".chat:not(.going) .composer textarea")?.focus(); }, 13);
  const acts = !who && (copyBtn || editBtn) ? h("div.owner-actions", null, editBtn, copyBtn) : null;
  return h("div.owner" + (who ? ".other" : ""), null, who && h("span.tiny.muted.author", null, who), photos.map((p) => h("img.sent-photo", { src: p.url, alt: p.alt, loading: "lazy", referrerpolicy: "no-referrer" })), words && h("div.bubble", null, words), acts);
}

class Row {
  constructor(message) {
    this.node = h("div.message", { "data-role": message.role === "owner" ? "owner" : "andy" });
    this.built = false;
    this.id = message.id;
  }
  /** Everything this row shows. The same again means nothing to do. */
  update(message, { before, run, latest, open = latest, answer }) {
    const settled = run && !isActive(run) ? run : null;
    const is = [message.id, message.text.length, message.text.slice(-24), message.status, message.names?.length ?? 0, settled?.id, settled?.status, settled?.progress?.length, latest, open, answer, before?.createdAt].join("|");
    this.now = { message, before, run: settled, latest, open, answer };
    this.stale = this.stale || is !== this.is;
    this.is = is;
    if (this.built && this.stale) this.build();
    if (!this.built && !this.node.style.height) this.node.style.height = Math.round(Math.ceil(message.text.length / 78) * 26 + 56) + "px";
  }
  words(message) { this.reply?.update(message); }
  build() {
    const { message, before, run, latest, open, answer } = this.now;
    this.stale = false;
    this.node.style.height = "";
    if (!this.built) this.node.classList.remove("away");
    this.built = true;
    const time = timeMark(message, before);
    if (message.role === "owner") return void this.node.replaceChildren(...[time, ownerRow(message, !readOnly(thread(store.selected)))].filter(Boolean));
    const options = { names: message.names ?? [], choose: askerOf(message) ? (words) => answerCard(message, askerOf(message), words) : open && !readOnly(thread(store.selected)) ? (words) => send(words) : null, answer };
    if (this.reply) this.reply.update(message, options); else this.reply = new Reply(message, options);
    const parts = [time];
    if (run && stepRows(run.progress ?? []).length) parts.push(this.summary(run));
    parts.push(this.reply.node);
    if (message.status === "failed" || message.status === "cancelled") parts.push(h("div.row.ended", null, h("span.foot" + (message.status === "failed" ? ".danger" : ".muted"), null, message.status === "failed" ? "This did not finish." : "Stopped."), latest && !thread(store.selected)?.local && !readOnly(thread(store.selected)) && pill("Carry on", () => send(store.can.commands ? "/continue" : "Carry on."), { quiet: true })));
    if (message.status !== "streaming" && message.text && !cachedReport(message)) parts.push(this.actions(message, latest));
    if (run?.approval && run.approval.status !== "pending") parts.push(settledApproval(run.approval));
    arrange(this.node, parts.filter(Boolean));
  }
  summary(run) {
    if (this.steps?.id === run.id) return this.steps.node;
    const count = stepRows(run.progress).reduce((sum, r) => sum + (r.said ? 0 : r.count), 0), seconds = run.endedAt ? Math.floor((new Date(run.endedAt) - new Date(run.startedAt)) / 1000) : 0;
    const words = `${count} ${count === 1 ? "step" : "steps"}` + (seconds >= 1 ? ` in ${seconds < 60 ? seconds + "s" : minutes(seconds)}` : "");
    let list = null;
    const button = h("button.summary.foot.muted", { "aria-expanded": "false", onclick: () => {
      if (list) { list.node.remove(); list = null; } else { list = new StepList({ shown: 40 }); list.update(run.progress); holder.append(list.node); fadeIn(list.node, -6, spring(0.3, 0)); }
      button.setAttribute("aria-expanded", String(Boolean(list)));
    } }, words, icon("chevron-right", 12, 2.4));
    const holder = h("div.finished-steps", null, button);
    this.steps = { id: run.id, node: holder };
    return holder;
  }
  actions(message, latest) {
    const copyPlain = plainIcon("copy", "Copy text", () => copy(plain(message.text), copyPlain));
    const copyMd = plainIcon("code", "Copy Markdown", () => copy(message.text, copyMd), 14);
    const local = thread(store.selected)?.local, canWrite = !local && !readOnly(thread(store.selected));
    const retryBtn = latest && canWrite && store.can.commands && plainIcon("refresh", "Retry", () => send("/retry"), 14);
    return h("div.actions", null, copyPlain, copyMd, store.can.speech && !local && speak(message), retryBtn, latest && canWrite && store.can.fork && plainIcon("branch", "Branch from here", () => branch()), h("span.tiny.muted.said-at", null, stamp(message.createdAt)));
  }
  /** Far off screen a row keeps its height and gives back everything inside it. */
  empty() {
    if (!this.built || this.now.message.status === "streaming") return;
    this.node.style.height = this.node.offsetHeight + "px";
    this.node.classList.add("away");
    this.reply?.end();
    this.reply = null;
    this.steps = null;
    this.node.replaceChildren();
    this.built = false;
  }
}

function branch() { const item = thread(store.selected); if (item) fork(item.id, item.title + " branch"); }

// The picture on a follow-up that does a job.
const NEXT = { review: "eye", audit: "shield", live: "rocket", fix: "wrench", test: "flask", watch: "clock", thread: "chat-plus", undo: "undo" };

/** What could come next. Shown for a while, then out of the way, and back on scroll. */
class FollowUps {
  constructor(id) { this.id = id; this.node = h("div.follow-ups"); }
  offer(message) {
    const key = message ? message.id : null;
    if (key === this.source) return;
    this.source = key;
    this.steps = message ? parse(message.text).findLast((b) => b.type === "next")?.steps ?? [] : [];
    this.show();
  }
  show() {
    clearTimeout(this.timer);
    if (!this.steps?.length || draft(this.id)) return this.hide();
    if (!this.node.childElementCount) this.steps.forEach((step, i) => {
      const button = h("button.follow.glass", { title: step.say === step.label ? null : step.say, "data-do": step.do || null, onclick: () => { this.steps = []; this.hide(); send(step.say); } }, NEXT[step.do] && icon(NEXT[step.do], 15, 2), h("span", null, step.label));
      this.node.append(button);
      animate(button, [{ transform: "scale(.86)", opacity: 0 }, { transform: "none", opacity: 1 }], { ...spring(0.45, 0.28), delay: i * 70 });
    });
    this.timer = setTimeout(() => { if (!this.node.matches(":hover,:focus-within")) this.hide(); else this.show(); }, 15_000);
  }
  hide() { clearTimeout(this.timer); for (const node of [...this.node.children]) leave(node, [{ opacity: 1 }, { opacity: 0, transform: "translateY(8px)" }]); }
}

export class Chat {
  constructor(id) {
    this.id = id;
    this.rows = new Map();
    this.byNode = new WeakMap();
    this.pinned = true;
    this.began = performance.now();
    this.earlierBtn = h("button.link.foot.muted.load-earlier", { hidden: true, onclick: () => this.fetchOlder() }, "Load earlier messages");
    this.column = h("div.column", { role: "log", "aria-label": "Conversation" });
    this.scroller = h("div.scroller", { tabindex: "-1" }, this.column);
    this.latest = h("button.round.glass.latest", { "aria-label": "Latest", title: "Latest", onclick: () => this.follow(true) }, icon("down", 17, 2));
    this.latest.hidden = true;
    this.next = new FollowUps(id);
    this.composer = new Composer(id);
    this.foot = h("div.foot-area", null, this.latest, this.next.node, this.composer.node);
    this.findHits = [];
    this.findAt = -1;
    this.findCount = h("span.tiny.muted.number");
    this.findInput = h("input", { placeholder: "Find in conversation", "aria-label": "Find in conversation", spellcheck: "false", oninput: () => this.find(), onkeydown: (e) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); this.toggleFind(false); }
      else if (e.key === "Enter") { e.preventDefault(); this.stepFind(e.shiftKey ? -1 : 1); }
    } });
    this.findBar = h("div.find-bar.glass", { hidden: true }, icon("search", 15), this.findInput, this.findCount, plainIcon("chevron-up", "Previous match", () => this.stepFind(-1), 14), plainIcon("chevron-down", "Next match", () => this.stepFind(1), 14), plainIcon("x", "Close find", () => this.toggleFind(false), 14));
    this.node = h("div.chat", null, this.findBar, this.scroller, this.foot);
    this.node.addEventListener("dragover", (event) => { if (event.dataTransfer?.types?.includes("Files")) event.preventDefault(); });
    this.node.addEventListener("drop", (event) => {
      if (event.target.closest(".field") || !event.dataTransfer?.files?.length) return;
      event.preventDefault();
      this.composer.take([...event.dataTransfer.files]);
    });
    this.watch = new IntersectionObserver((entries) => this.seen(entries), { root: this.scroller, rootMargin: `${NEAR}px 0px` });
    this.sizes = new ResizeObserver(() => { this.node.style.setProperty("--foot", this.foot.offsetHeight + "px"); if (this.pinned) this.glide(); });
    this.sizes.observe(this.column);
    this.sizes.observe(this.foot);
    this.sizes.observe(this.scroller);
    this.scroller.addEventListener("scroll", () => this.scrolled(), { passive: true });
    this.scroller.addEventListener("wheel", (event) => { if (event.deltaY < 0) this.let(); this.next.show(); }, { passive: true });
    this.offs = this.listen();
    this.topDesk();
    this.draw();
    requestAnimationFrame(() => { this.jump(); this.opened = true; });
    this.composer.focus();
  }
  listen() {
    return [on("thread:" + this.id, () => this.draw()), on("words:" + this.id, () => this.flow()), on("threads", () => { this.topDesk(); this.family(); }), on("desk", () => this.draw()), on("watches", () => this.draw()), on("typing", (id) => { if (id === this.id) this.next.hide(); }), on("find-in-chat", () => this.toggleFind(true))];
  }
  toggleFind(open = this.findBar.hidden) {
    this.findBar.hidden = !open;
    if (!open) { this.clearFind(); this.composer.focus(); return; }
    this.findInput.focus();
    this.findInput.select();
    if (this.findInput.value.trim()) this.find();
  }
  clearFind() {
    for (const row of this.rows.values()) row.node.classList.remove("find-hit");
    this.findHits = [];
    this.findAt = -1;
    this.findCount.textContent = "";
  }
  async find() {
    const q = this.findInput.value.trim().toLowerCase();
    clearTimeout(this.findTimer);
    this.clearFind();
    if (!q) return;
    const localIds = this.messages.filter((m) => (m.text ?? "").toLowerCase().includes(q)).map((m) => m.id);
    this.findHits = localIds;
    this.findAt = localIds.length ? localIds.length - 1 : -1;
    this.paintFind();
    if (q.length >= 2 && !thread(this.id)?.local) {
      const round = (this.findRound = (this.findRound ?? 0) + 1);
      this.findTimer = setTimeout(async () => {
        try {
          const remote = await api("GET", "/search", { query: { q: this.findInput.value.trim(), threadId: this.id, limit: 25 } });
          if (round !== this.findRound || this.findBar.hidden) return;
          const seen = new Set(this.findHits);
          const extra = (remote.items ?? []).map((it) => it.messageId || it.id).filter((mid) => mid && !seen.has(mid));
          if (extra.length) { this.findHits = [...extra, ...this.findHits]; this.paintFind(); }
        } catch { /* Older servers may not support threadId search. */ }
      }, 180);
    }
  }
  stepFind(by) {
    if (!this.findHits.length) return;
    this.findAt = (this.findAt + by + this.findHits.length) % this.findHits.length;
    this.paintFind();
  }
  paintFind() {
    for (const row of this.rows.values()) row.node.classList.remove("find-hit");
    if (!this.findHits.length) { this.findCount.textContent = "0"; return; }
    this.findCount.textContent = `${this.findAt + 1} / ${this.findHits.length}`;
    const targetId = this.findHits[this.findAt];
    const node = this.column.querySelector(`[data-message="${CSS.escape(targetId)}"]`);
    if (node) { node.classList.add("find-hit"); this.let(); node.scrollIntoView({ block: "center", behavior: calm() ? "auto" : "smooth" }); }
  }
  async fetchOlder() {
    if (this.loadingOlder) return;
    this.loadingOlder = true;
    this.earlierBtn.disabled = true;
    const before = this.scroller.scrollHeight, top = this.scroller.scrollTop;
    const got = await loadEarlier(this.id);
    this.loadingOlder = false;
    this.earlierBtn.disabled = false;
    if (got) requestAnimationFrame(() => { this.scroller.scrollTop = top + (this.scroller.scrollHeight - before); this.was = this.scroller.scrollTop; });
  }
  rename(id) { this.offs.forEach((off) => off()); this.id = id; this.watched = null; this.next.id = id; this.composer.rename(id); this.offs = this.listen(); this.draw(); }
  get messages() { return messagesOf(this.id).filter((m) => m.role === "owner" || (m.text && !isAway(m))); }

  /** The main chat carries everything he works on along its top. */
  topDesk() {
    if (this.desk || !store.can.desk || !thread(this.id)?.main) return;
    this.desk = new Desk();
    this.node.prepend(this.desk.node);
    this.node.classList.toggle("has-desk", this.desk.shown);
  }

  /** Only the words of the newest reply changed. */
  flow() {
    const message = this.messages.findLast((m) => m.status === "streaming"), row = message && this.rows.get(message.row ?? message.id);
    if (!row?.reply) return this.draw();
    row.words(message);
    const active = store.runs.find((r) => r.threadId === this.id && isActive(r)) ?? null;
    if (this.working) this.working.update(active ?? this.lastRun, true);
  }

  draw() {
    const messages = this.messages, runsById = new Map(), activeByThread = new Map();
    for (const r of store.runs) {
      runsById.set(r.id, r);
      if (isActive(r) && !activeByThread.has(r.threadId)) activeByThread.set(r.threadId, r);
    }
    const run = activeByThread.get(this.id) ?? null, begins = messages.findIndex((m) => run && m.role !== "owner" && m.runId === run.id), wanted = [];
    this.earlierBtn.hidden = !store.earlier.get(this.id);
    if (!this.earlierBtn.hidden) wanted.push(this.earlierBtn);
    if (this.links) wanted.push(this.links);
    const keys = new Set();
    // Jobs report in the main chat, so a question there can have their lines under it and still be open.
    const asking = !run && thread(this.id)?.main ? openQuestion(messages) : null;
    // O(N) backward pass for each message's owner reply instead of O(N^2) forward slicing.
    const answers = new Array(messages.length).fill(null);
    let nextOwnerOrAsk = null;
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.role !== "owner") {
        const next = messages[i + 1];
        const asksHere = m.text?.includes("```ask\n") && !m.text.includes("```report\n");
        answers[i] = (!next || next.role === "owner" || !asksHere) ? (next?.role === "owner" ? next.text : null) : (nextOwnerOrAsk?.role === "owner" ? nextOwnerOrAsk.text : null);
        if (asksHere) nextOwnerOrAsk = m;
      } else {
        nextOwnerOrAsk = m;
      }
    }
    messages.forEach((message, i) => {
      // He can start by himself, so his steps go with his own reply and not under the last thing you wrote.
      if (i === begins) wanted.push(this.stepsFor(run));
      const key = message.row ?? message.id;
      keys.add(key);
      let row = this.rows.get(key);
      const fresh = !row;
      if (!row) { row = new Row(message); this.rows.set(key, row); this.byNode.set(row.node, row); this.watch.observe(row.node); }
      row.update(message, { before: messages[i - 1], run: message.role === "owner" ? null : runsById.get(message.runId) ?? null, latest: i === messages.length - 1 && !run, open: !run && (i === messages.length - 1 || message.id === asking), answer: answers[i] });
      row.node.dataset.message = message.id;
      if (!row.built && (i >= messages.length - 8 || message.status === "streaming")) row.build();
      wanted.push(row.node);
      if (fresh && this.opened && message.pending) { this.pinned = true; launch(row.node.lastChild); } else if (fresh && this.opened && message.role !== "owner") fadeIn(row.node, 0, { duration: 220, easing: "ease-out" });
    });
    if (begins < 0) wanted.push(this.stepsFor(run));
    for (const [key, row] of this.rows) if (!keys.has(key)) { this.watch.unobserve(row.node); this.byNode.delete(row.node); row.reply?.end(); this.rows.delete(key); }
    if (run && run.status !== "waiting") {
      if (this.lastRun?.startedAt !== run.startedAt || !this.working) this.working = new Working(run);
      this.lastRun = run;
      this.working.update(run, messages.at(-1)?.status === "streaming");
      wanted.push(this.working.node);
    } else this.working = null;
    if (run?.approval?.status === "pending") {
      if (this.approval?.dataset.id !== run.approval.id) { this.approval = approvalCard(run.approval); if (this.opened) fadeIn(this.approval, 24, spring(0.5, 0.2)); }
      wanted.push(this.approval);
    } else this.approval = null;
    this.watched ??= watchLines(this.id, () => new Set([...this.messages.map((m) => cachedReport(m)?.thread), ...(this.desk ? [...store.desk.working, ...store.desk.needs].map((w) => w.threadId) : [])].filter(Boolean)));
    if (this.watched.update()) wanted.push(this.watched.node);
    const wrong = this.failure(messages, run);
    if (wrong) {
      if (!this.trouble || this.troubleText !== wrong) {
        this.troubleText = wrong;
        this.trouble = h("div.trouble", null, h("p.sub.danger", null, wrong), !thread(this.id)?.local && !readOnly(thread(this.id)) && pill("Try again", () => send(store.can.commands ? "/retry" : messages.at(-1).text), { quiet: true }));
      }
      wanted.push(this.trouble);
    } else {
      this.trouble = null;
      this.troubleText = null;
    }
    arrange(this.column, wanted.filter(Boolean));
    const last = messages.at(-1);
    this.next.offer(!run && !readOnly(thread(this.id)) && last && last.role !== "owner" && (last.status ?? "final") === "final" ? last : null);
    this.goal();
    if (this.pinned) this.glide();
  }

  /** His steps sit just above what he writes, below everything before it, and stay until he is done. */
  stepsFor(run) {
    if (!run) { this.steps = null; return null; }
    if (this.stepsRun !== run.startedAt || !this.steps) { this.steps = new StepList({ live: true }); this.stepsRun = run.startedAt; }
    this.steps.update(run.progress ?? []);
    return this.steps.count ? this.steps.node : null;
  }
  failure(messages, run) {
    if (run || messages.at(-1)?.role !== "owner") return null;
    const last = store.runs.find((r) => r.threadId === this.id);
    return last?.status === "failed" ? last.error?.message || "Andy could not finish this." : null;
  }

  family() {
    const item = thread(this.id), parent = item && thread(item.parentThreadId), kids = children(this.id).filter((k) => !k.card).slice(0, 3);
    const is = [parent?.id, parent?.title, ...kids.map((k) => k.id + k.title)].join("|");
    if (is === this.familyIs) return;
    this.familyIs = is;
    const link = (to, name, note) => h("button.link.foot.muted.family-link", { onclick: () => openThread(to.id) }, icon(name, 13), `${note}: ${to.title}`);
    this.links = parent || kids.length ? h("div.family", null, parent && link(parent, "undo", "Part of"), kids.map((k) => link(k, "branch", "Linked"))) : null;
    this.draw();
  }

  goal() {
    const goal = thread(this.id)?.goal, on_ = goal && ["active", "paused"].includes(goal.status), is = on_ ? JSON.stringify(goal) : "";
    if (is === this.goalIs) return;
    this.goalIs = is;
    this.banner?.remove();
    this.banner = null;
    this.node.classList.toggle("has-goal", Boolean(on_));
    if (!on_) return;
    const open = this.goalOpen, part = Math.min(1, (goal.turnsUsed ?? 0) / Math.max(1, goal.maxTurns ?? 10));
    const ring = h("span.goal-ring", { style: { "--part": part * 360 + "deg" } });
    this.banner = h("div.goal-banner.glass", null, h("button.goal-line", { "aria-expanded": String(Boolean(open)), onclick: () => { this.goalOpen = !this.goalOpen; this.goalIs = null; this.goal(); } }, ring, h("b.grow.foot" + (open ? "" : ".clip"), null, goal.objective), h("span.foot.muted.number", null, goal.status === "paused" ? "Paused" : `${goal.turnsUsed ?? 0} of ${goal.maxTurns ?? 10}`)),
      open && h("div.goal-more", null, (goal.subgoals ?? []).map((s) => h("div.step", null, h("span.tick-mark" + (s.done ? ".good" : ""), null, icon(s.done ? "check" : "circle", 12, 2.4)), h("span.foot" + (s.done ? ".muted" : ""), null, s.text))), h("div.row", null, pill(goal.status === "paused" ? "Resume" : "Pause", () => send(goal.status === "paused" ? "/goal resume" : "/goal pause"), { quiet: true }), pill("Clear goal", () => send("/goal clear"), { quiet: true }))));
    this.node.prepend(this.banner);
  }

  // Staying with the newest words ---------------------------------------------------------------

  get gap() { return this.scroller.scrollHeight - this.scroller.clientHeight - this.scroller.scrollTop; }
  jump() { this.scroller.scrollTop = this.scroller.scrollHeight; this.was = this.scroller.scrollTop; }
  let() { if (this.gap > 0 || this.scroller.scrollTop > 0) { this.pinned = false; this.stop?.(); this.stop = null; } }
  follow(now) { this.pinned = now; this.latest.hidden = true; this.glide(); }
  glide() {
    // New words are followed smoothly. Opening a chat, or its history arriving, goes straight to the end.
    if (!this.opened || calm() || (!this.stop && (this.gap > 500 || performance.now() - this.began < 1500))) return this.jump();
    if (this.stop) return;
    this.stop = onFrame((step) => {
      const gap = this.gap;
      if (!this.pinned || gap < 0.6) { this.stop = null; return false; }
      this.scroller.scrollTop += Math.max(0.6, gap * (1 - Math.exp(-step * 15)));
      this.was = this.scroller.scrollTop;
    });
  }
  scrolled() {
    const gap = this.gap, now = this.scroller.scrollTop;
    if (this.stop && now >= (this.was ?? 0) - 2) return;
    if (this.stop) { this.stop(); this.stop = null; }
    this.pinned = gap < 40;
    this.was = now;
    const hide = this.pinned || gap < 160;
    if (this.latest.hidden !== hide) { this.latest.hidden = hide; if (!hide) animate(this.latest, [{ transform: "scale(.5)", opacity: 0 }, { transform: "none", opacity: 1 }], spring(0.35, 0.3)); }
  }

  /** Rows are filled in shortly before they come into view and emptied long after. */
  seen(entries) {
    const top = this.scroller.scrollTop;
    const toEmpty = [], toBuild = [];
    for (const entry of entries) {
      const row = this.byNode.get(entry.target);
      if (!row || row.built === entry.isIntersecting) continue;
      if (!entry.isIntersecting) toEmpty.push(row);
      else toBuild.push({ row, before: row.node.offsetHeight, above: row.node.offsetTop + row.node.offsetHeight <= top });
    }
    for (const row of toEmpty) row.empty();
    let moved = 0;
    for (const item of toBuild) item.row.build();
    for (const item of toBuild) if (item.above) moved += item.row.node.offsetHeight - item.before;
    if (moved) { this.scroller.scrollTop = top + moved; this.was = this.scroller.scrollTop; }
  }

  end() {
    this.offs.forEach((off) => off());
    this.stop?.();
    this.watch.disconnect();
    this.sizes.disconnect();
    clearTimeout(this.next.timer);
    clearTimeout(this.findTimer);
    this.desk?.end();
    for (const row of this.rows.values()) row.reply?.end();
    this.composer.end();
  }
}

export function linkedSheet(id) {
  sheet("New linked thread", (body, close) => {
    const title = h("input", { placeholder: "What is it about?", autofocus: true }), first = h("textarea", { placeholder: "First message (optional)", rows: 3 });
    let history = false;
    body.append(h("div.stack", null, title, first, h("div.belt-row", null, h("span.grow", null, "Bring this conversation's history"), toggle(false, (now) => (history = now), "Bring history")), pill("Start", () => { close(); fork(id, title.value, { history, prompt: first.value }); }, { wide: true })));
  }, { className: "small" });
}
