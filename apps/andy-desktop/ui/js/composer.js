// The one place to talk to Andy: words, pictures and every tool. While he
// works, the same box steers him.
import { call } from "#native";
import { clamp, h, style } from "./dom.js";
import { appleIcon, icon } from "./icons.js";
import { EffortPill, effortSheet } from "./effort.js";
import { animate, fadeIn, leave, spring } from "./motion.js";
import { localName, modelName } from "./models.js";
import { modelMark, pill, plainIcon, spinner, toggle } from "./parts.js";
import { modelSheet } from "./picker.js";
import { talk } from "./talk.js";
import { setReading } from "./voice.js";
import { askedBy, chosenEffort, chosenModel, clearError, command, deciding, draft, fullAccess, guestIn, isOwner, level, messagesOf, on, queue, readOnly, retryConnection, runOf, send, setDraft, setFullAccess, shout, steer, stop, store, thread, toast, unqueue } from "./store.js";

const KINDS = ["image/png", "image/jpeg", "image/webp"];
let photoSerial = 0;

/** Big pictures are made smaller here, so they arrive quickly. */
async function shrink(file) {
  const picture = await createImageBitmap(file), longest = Math.max(picture.width, picture.height), ratio = Math.min(1, 2048 / longest);
  if (ratio === 1 && KINDS.includes(file.type) && file.size < 3_000_000) return { blob: file, kind: file.type };
  const canvas = new OffscreenCanvas(Math.round(picture.width * ratio), Math.round(picture.height * ratio));
  canvas.getContext("2d").drawImage(picture, 0, 0, canvas.width, canvas.height);
  return { blob: await canvas.convertToBlob({ type: "image/jpeg", quality: 0.84 }), kind: "image/jpeg" };
}

export class Composer {
  constructor(id = null) {
    this.id = id;
    this.photos = store.photos.get(id ?? "home") ?? [];
    this.box = h("textarea", { rows: 1, "aria-label": "Message", spellcheck: "true", maxlength: 32_000, oninput: () => this.typed(), onkeydown: (event) => this.key(event), onpaste: (event) => this.pasted(event) });
    this.plus = h("button.bare.plus", { "aria-label": "Tools", title: "Tools", onclick: () => this.belt() }, icon("plus", 21, 1.6));
    this.trail = h("div.trail");
    this.strip = h("div.photos");
    this.effort = new EffortPill(effortSheet);
    this.mic = h("button.bare.mic", { "aria-label": "Talk to Andy", title: "Talk to Andy", onclick: () => talk.start() }, icon("mic", 18));
    this.field = h("div.field.glass", null, this.strip, h("div.field-row", null, this.plus, this.box, this.trail));
    this.above = h("div.above");
    this.reading = h("div.reading.foot.muted", { hidden: true }, icon("eye", 15), "You can read this chat. Ask whoever shared it if you want to write.");
    this.node = h("div.composer", null, this.above, this.reading, this.field);
    this.picker = h("input", { type: "file", accept: KINDS.join(","), multiple: true, hidden: true, onchange: () => { this.take([...this.picker.files]); this.picker.value = ""; } });
    this.node.append(this.picker);
    this.offs = [on("draft", () => this.read()), on("notice", () => this.notices()), on("queue", () => this.queued()), on("runs", () => this.draw()), on("choice", () => this.draw()), on("compose", () => this.focus()), on("me", () => this.draw()), on("threads", () => this.draw()), on("talk", () => this.talking())];
    this.field.addEventListener("dragover", (event) => { event.preventDefault(); this.field.classList.add("dropping"); });
    this.field.addEventListener("dragleave", () => this.field.classList.remove("dropping"));
    this.field.addEventListener("drop", (event) => { event.preventDefault(); this.field.classList.remove("dropping"); this.take([...event.dataTransfer.files]); });
    this.field.addEventListener("pointerdown", (event) => { if (!event.target.closest("button,textarea,input")) { event.preventDefault(); this.box.focus(); } });
    this.read();
    this.pictures();
    this.notices();
    this.queued();
    this.talking();
    this.draw();
  }

  get run() { return this.id ? runOf(this.id) : null; }
  get local() { return thread(this.id)?.local ?? null; }
  /** Somebody else's question is being answered: it is not yours to steer or stop. */
  get theirs() { return guestIn(thread(this.id)) ? askedBy(this.run) : null; }
  get busy() { return Boolean(this.run) && this.run.status !== "waiting"; }
  focus() { requestAnimationFrame(() => { this.box.focus(); this.box.setSelectionRange(this.box.value.length, this.box.value.length); }); }
  rename(id) { this.id = id; this.draw(); }

  /** The bar of a spoken conversation sits on whichever box is on screen. */
  talking() { if (talk.on) this.above.append(talk.bar()); else this.above.querySelector(".talk")?.remove(); this.draw(); }

  read() { const words = draft(this.id); if (this.box.value !== words) { this.box.value = words; this.slashDismissed = null; this.grow(); this.slash(); this.draw(); } }
  typed() { setDraft(this.id, this.box.value, false); this.slashDismissed = null; this.grow(); this.slash(); this.draw(); shout("typing", this.id); }
  grow() {
    this.box.style.height = "auto";
    // Seven lines, then it scrolls.
    const most = parseFloat(getComputedStyle(this.box).lineHeight || 24) * 7 + 22;
    this.box.style.height = clamp(this.box.scrollHeight, 0, most) + "px";
    this.box.style.overflowY = this.box.scrollHeight > most ? "auto" : "hidden";
  }

  key(event) {
    if (event.isComposing) return;
    if (this.palette?.isConnected && ["ArrowDown", "ArrowUp", "Tab"].includes(event.key)) { event.preventDefault(); return this.step(event.key === "ArrowUp" ? -1 : 1, event.key === "Tab"); }
    if (event.key === "ArrowUp" && !this.box.value && this.id && !event.shiftKey && !event.metaKey && !event.ctrlKey) {
      const prev = messagesOf(this.id).findLast((m) => m.role === "owner" && m.text)?.text;
      if (prev) { event.preventDefault(); setDraft(this.id, prev); this.focus(); return; }
    }
    if (event.key === "Escape") {
      if (this.open) { event.preventDefault(); this.belt(false); }
      else if (this.palette?.isConnected) { event.preventDefault(); this.slashDismissed = this.box.value; this.palette.remove(); }
      return;
    }
    if (event.key !== "Enter" || event.shiftKey) return;
    event.preventDefault();
    if (this.palette?.isConnected && this.pick(true)) return;
    this.submit(event.altKey);
  }

  submit(later = false) {
    const words = this.box.value.trim(), ready = this.photos.filter((p) => p.media).map((p) => p.media);
    if (!words && !ready.length) return;
    if (this.photos.some((p) => !p.media && !p.failed)) return;
    this.belt(false);
    setDraft(this.id, "");
    if (this.run && !words.startsWith("/")) { if (later || this.theirs) queue(this.id, words); else steer(words, this.id); return; }
    for (const photo of this.photos) URL.revokeObjectURL(photo.url);
    this.photos.length = 0;
    this.pictures();
    send(words, { attachments: ready, to: this.id });
  }

  draw() {
    const run = this.run, words = this.box.value.trim(), empty = !words && !this.photos.length, busy = this.busy, waiting = run?.status === "waiting", local = this.local, theirs = this.theirs, look = readOnly(thread(this.id));
    this.reading.hidden = !look;
    this.field.hidden = look;
    this.box.placeholder = theirs ? `Andy is answering ${theirs}` : busy ? (store.can.steer && !local ? "Steer Andy" : "What next?") : waiting ? (isOwner() ? "Reply, or decide above" : "Waiting for approval") : local ? `Ask ${localName(local)}` : "Ask Andy";
    const shape = local ? "local" : "andy";
    if (empty && !waiting && !local) this.effort.update({ fixed: chosenEffort(), chosen: run?.route?.level ?? null, deciding: run ? deciding(run) : false, working: busy });
    const is = [shape, empty, busy, waiting, run?.status === "stopping", store.can.steer, local?.model, theirs, guestIn(thread(this.id)), talk.on, talk.can, this.photos.some((p) => !p.media && !p.failed)].join();
    if (is === this.is) return;
    this.is = is;
    const circle = (name, label, act, quiet) => h(`button.send${quiet ? ".quiet" : ""}`, { onclick: act, "aria-label": label, title: label }, icon(name, quiet ? 16 : 19, 2.2));
    const parts = [];
    const mic = talk.can && !talk.on && !local && this.mic;
    if (run) {
      if (empty) {
        if (busy && !local) parts.push(this.effort.node);
        if (mic) parts.push(mic);
        if (theirs) { this.trail.replaceChildren(...parts); return; }
        const button = circle("stop", "Stop", () => stop(this.run?.id), true);
        button.disabled = run.status === "stopping";
        button.classList.add("filled");
        parts.push(button);
      } else {
        const canSteer = store.can.steer && !local && !theirs;
        if (canSteer) parts.push(circle("list-plus", "Send when he is done", () => this.submit(true), true));
        parts.push(circle(canSteer ? "bolt" : "list-plus", canSteer ? "Steer now" : "Send when done", () => this.submit(!canSteer)));
      }
    } else if (empty) parts.push(local ? h("button.effort.model", { onclick: modelSheet, title: "Change model" }, h("span.effort-face", null, modelMark(local.model, 14), h("span.word", null, localName(local)))) : this.effort.node, ...(mic ? [mic] : []));
    else {
      const button = circle("up", "Send", () => this.submit());
      button.disabled = this.photos.some((p) => !p.media && !p.failed);
      parts.push(button);
    }
    const before = this.trail.lastChild;
    this.trail.replaceChildren(...parts);
    const last = parts.at(-1);
    if (before && last !== this.effort.node && last !== this.mic && last !== before) animate(last, [{ transform: "scale(.6)", opacity: 0 }, { transform: "none", opacity: 1 }], spring(0.35, 0.35));
  }

  // Pictures ------------------------------------------------------------------------

  pasted(event) { const files = [...event.clipboardData.files]; if (files.length) { event.preventDefault(); this.take(files); } }
  take(files) {
    if (this.local || !store.can.attachments || this.run) return;
    let skipped = false;
    for (const file of files) {
      if (!file.type.startsWith("image/")) { skipped = true; continue; }
      if (this.photos.length >= 4) { skipped = true; break; }
      const photo = { id: ++photoSerial, url: URL.createObjectURL(file), file };
      this.photos.push(photo);
      this.upload(photo);
    }
    if (skipped) toast("Attach up to 4 PNG, JPEG, or WebP images.");
    this.pictures();
    this.draw();
  }
  async upload(photo) {
    photo.failed = false;
    try { const { blob, kind } = await shrink(photo.file); photo.media = (await call("upload", new Uint8Array(await blob.arrayBuffer()), { headers: { "x-kind": kind } })).id; if (!photo.media) throw new Error(); }
    catch { photo.failed = true; }
    this.pictures();
    this.draw();
  }
  pictures() {
    store.photos.set(this.id ?? "home", this.photos);
    this.strip.hidden = !this.photos.length;
    this.strip.replaceChildren(...this.photos.map((photo) => h("div.photo", null, h("img", { src: photo.url, alt: "" }),
      photo.failed ? h("button.again", { "aria-label": "Try the upload again", title: "Try again", onclick: () => { this.upload(photo); this.pictures(); } }, icon("refresh", 18)) : !photo.media && h("span.again", null, spinner(18)),
      h("button.drop", { "aria-label": "Remove picture", onclick: () => { this.photos.splice(this.photos.indexOf(photo), 1); URL.revokeObjectURL(photo.url); this.pictures(); this.draw(); } }, icon("x", 11, 3)))));
  }

  // Above the box ----------------------------------------------------------------------

  notices() {
    const words = store.error ?? (store.offline ? "Reconnecting to Andy" : store.returned ? "Andy is back" : null);
    if (words === this.noticed) return;
    this.noticed = words;
    const old = this.notice;
    this.notice = null;
    if (old) leave(old);
    if (!words) return;
    const node = (this.notice = h(`div.notice.glass${store.error ? ".bad" : ""}`, { role: "status" }, !store.error && (store.returned ? h("span.good", null, icon("check", 15, 2.6)) : spinner(15)), h("span.grow", null, words), store.error ? plainIcon("x", "Dismiss", clearError, 14) : store.offline && pill("Retry now", () => retryConnection(), { quiet: true })));
    this.above.prepend(node);
    fadeIn(node, 16, spring(0.4, 0.22));
  }
  queued() {
    const words = store.queued.get(this.id);
    if (words === this.waiting) return;
    this.waiting = words;
    this.line?.remove();
    if (!words) return;
    this.line = h("div.queued.glass", null, icon("list-plus", 15), h("span.clip.grow", null, "Next: " + words), plainIcon("x", "Take it back", () => { const back = unqueue(this.id); if (back) setDraft(this.id, [draft(this.id), back].filter(Boolean).join("\n")); }, 13));
    this.above.append(this.line);
    fadeIn(this.line, 12);
  }

  // Commands ------------------------------------------------------------------------------

  slash() {
    const typed = this.box.value;
    if (!typed.startsWith("/") || typed.includes("\n") || this.local || typed === this.slashDismissed) { this.palette?.remove(); return; }
    const space = typed.indexOf(" "), head = typed.slice(1, space < 0 ? undefined : space).toLowerCase(), rest = space < 0 ? null : typed.slice(space + 1).toLowerCase();
    const all = store.commands, found = rest != null ? all.filter((c) => c.name === head) : [...all.filter((c) => c.name.startsWith(head)), ...all.filter((c) => !c.name.startsWith(head) && c.name.includes(head))];
    this.found = found;
    this.at = 0;
    if (!found.length) { this.palette?.remove(); return; }
    const list = h("div.commands", { role: "listbox" }, found.map((c, i) => h("button.command", { role: "option", onpointerenter: () => { this.at = i; this.mark(); }, onclick: () => { this.at = i; this.pick(false); } }, h("span.lead.muted", null, appleIcon(c.icon, 17, 1.7)), h("span.grow", null, h("b", null, c.name[0].toUpperCase() + c.name.slice(1)), h("small.muted" + (rest == null ? ".clip" : ""), null, c.description)))),
      rest != null && found[0].choices?.length > 0 && h("div.chips", null, found[0].choices.filter((c) => !rest || c.toLowerCase().includes(rest)).map((c) => pill(c, () => { setDraft(this.id, ""); command(`/${found[0].name} ${c}`, this.id); }, { quiet: true }))));
    if (this.palette?.isConnected) this.palette.replaceChildren(list);
    else { this.belt(false); this.palette = h("div.palette.glass", null, list); this.above.append(this.palette); fadeIn(this.palette, 10, spring(0.32, 0.1)); }
    this.mark();
  }
  mark() { [...this.palette.querySelectorAll(".command")].forEach((n, i) => { n.setAttribute("aria-selected", String(i === this.at)); if (i === this.at) n.scrollIntoView({ block: "nearest" }); }); }
  step(by, fill) { if (fill) return this.pick(false); this.at = (this.at + by + this.found.length) % this.found.length; this.mark(); }
  pick(enter) {
    const item = this.found[this.at], typed = this.box.value.trim();
    if (!item) return false;
    if (enter && typed.includes(" ")) return false;
    if (!item.argHint || (enter && typed === "/" + item.name && item.argHint.includes("optional"))) { setDraft(this.id, ""); command("/" + item.name, this.id); return true; }
    setDraft(this.id, `/${item.name} `);
    this.focus();
    return true;
  }

  // Tools -------------------------------------------------------------------------------------

  belt(open = !this.open) {
    if (Boolean(open) === Boolean(this.open)) return;
    this.open = open;
    this.plus.classList.toggle("open", open);
    if (!open) { const old = this.tools; this.tools = null; leave(old, [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(12px) scale(.98)" }]); removeEventListener("pointerdown", this.outside, true); return; }
    const tile = (name, title, act) => h("button.tile", { onclick: () => { this.belt(false); act(); } }, icon(name, 21, 1.6), title);
    const jump = (name, title, value, act) => h("button.belt-row", { onclick: () => { this.belt(false); act(); } }, icon(name, 18), h("b.grow", null, title), value, icon("chevron-right", 13));
    const effort = level(chosenEffort()), model = chosenModel(), busy = this.busy, body = [];
    if (this.local) body.push(h("div.belt-rows", null, jump("cpu", "Model", h("span.foot.muted.clip", null, localName(this.local)), modelSheet), jump("plug", "Studio tools", h("span.foot.muted", null, this.local.servers === null ? "All on" : this.local.servers?.length ? `${this.local.servers.length} on` : "Off"), () => shout("local-tools", this.id))));
    else {
      body.push(h("div.tiles", null, store.can.attachments && !busy && tile("image", "Picture", () => this.picker.click()), tile("code", "Code", () => shout("open-pane", "code")), tile("globe", "Localhost", () => shout("open-pane", "preview")), store.can.desktop && tile("monitor", "His screen", () => shout("open-pane", "screen")), store.can.goals && tile("target", "Goal", () => { setDraft(this.id, "/goal "); this.focus(); })),
        h("div.belt-rows", null, store.can.models && jump("cpu", "Model", h("span.foot.muted.clip", null, model ? modelName(model) : "Automatic"), modelSheet), !guestIn(thread(this.id)) && jump("gauge", "Effort", h("span.foot", { "data-level": effort?.id ?? "auto" }, effort?.name ?? "Auto"), effortSheet),
          store.can.fullAccess && h("div.belt-row", null, icon("bolt", 18), h("span.grow", null, h("b", null, "Full access"), h("small.muted", null, "Andy acts without stopping to ask")), toggle(fullAccess(), setFullAccess, "Full access")),
          store.can.speech && h("div.belt-row", null, icon("volume", 18), h("span.grow", null, h("b", null, "Read replies aloud"), h("small.muted", null, "Each new reply is spoken as he writes it")), toggle(Boolean(store.kept.speakReplies), setReading, "Read replies aloud"))),
        store.can.commands && h("div.chips", null, [["ticket", "Tickets", "/tickets"], ["shippingbox", "Deploy", "/deploy"], ["arrow.clockwise", "Retry", "/retry"], ["arrow.triangle.branch", "Fork", "/fork"]].map(([sign, name, words]) => h("button.chip", { disabled: (busy && words !== "/fork") || (!this.id && ["/fork", "/retry"].includes(words)), onclick: () => { this.belt(false); command(words, this.id); } }, appleIcon(sign, 14), name)), h("button.chip", { onclick: () => { this.belt(false); setDraft(this.id, "/"); this.focus(); } }, icon("terminal", 14), "All")));
    }
    this.tools = h("div.belt.glass", null, body);
    this.above.append(this.tools);
    animate(this.tools, [{ opacity: 0, transform: "translateY(26px) scale(.96)" }, { opacity: 1, transform: "none" }], spring(0.38, 0.2));
    this.outside = (event) => { if (!this.node.contains(event.target)) this.belt(false); };
    addEventListener("pointerdown", this.outside, true);
  }

  end() { this.offs.forEach((off) => off()); removeEventListener("pointerdown", this.outside, true); }
}
