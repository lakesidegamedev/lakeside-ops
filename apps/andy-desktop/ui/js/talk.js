// A spoken conversation. The microphone stays open, a pause sends what was
// said, and Andy answers aloud in the chat that is on screen.
import { call } from "#native";
import { h, say as put } from "./dom.js";
import { icon } from "./icons.js";
import { Light } from "./light.js";
import { fadeIn, swap } from "./motion.js";
import { plainIcon } from "./parts.js";
import { interrupts, isStop, Listener, narration, pauseAfter, resample, words } from "./speech.js";
import { fail, on, readOnly, runOf, send, steer, store, tell, thread } from "./store.js";
import { storm } from "./text.js";
import { duringCall, Follower, mouth } from "./voice.js";

const WORDS = { starting: "Opening the microphone", listening: "Listening", hearing: "Listening", thinking: "Thinking", speaking: "Speaking", muted: "Microphone off" };

class Talk {
  constructor() { this.on = false; this.listener = new Listener(); this.follower = new Follower((id, lines) => { this.quiet = Date.now(); mouth.say(id, lines); }); }
  get can() { return Boolean(store.can.listen && store.can.speech && navigator.mediaDevices?.getUserMedia && window.AudioWorkletNode); }
  /** A model on this computer keeps every word here, so nothing is spoken to Andy's server from its chat. */
  fits(id) { const item = thread(id); return !item?.local && !readOnly(item); }

  async start() {
    if (this.on || !this.can || !this.fits(store.selected)) return;
    this.on = true;
    this.muted = false;
    this.ready = false;
    mouth.stop();
    duringCall(true);
    this.follow(this.place());
    const turn = (this.turn = {});
    this.offs = [on("runs", () => this.look()), on("page", () => this.look()), on("renamed", ({ from, to }) => { if (this.id === from) { this.id = this.follower.id = to; this.hook(); } })];
    mouth.watch.add((this.watch = () => this.draw()));
    tell("talk");
    try {
      const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
      if (this.turn !== turn) return void mic.getTracks().forEach((t) => t.stop());
      this.mic = mic;
      try { this.context = new AudioContext({ sampleRate: 16_000 }); } catch { this.context = new AudioContext(); }
      await this.context.audioWorklet.addModule("ear.js");
      if (this.turn !== turn) return;
      const ear = new AudioWorkletNode(this.context, "ear", { numberOfOutputs: 0 });
      this.context.createMediaStreamSource(mic).connect(ear);
      this.rest = new Float32Array(0);
      ear.port.onmessage = ({ data }) => { if (this.turn === turn) this.sound(data); };
      await this.context.resume();
      mic.getTracks()[0].onended = () => { if (this.turn === turn) { this.end(); fail({ message: "The microphone was disconnected." }); } };
      this.ready = true;
      this.clock = setInterval(() => this.tick(), 400);
      this.draw();
    } catch (error) {
      if (this.turn !== turn) return;
      this.end();
      fail({ message: error?.name === "NotAllowedError" ? "Andy may not use the microphone. Allow it in this computer's privacy settings, then try again." : error?.name === "NotFoundError" ? "No microphone was found on this computer." : "The microphone did not open. Another program may be using it." });
    }
  }

  end() {
    if (!this.on) return;
    this.on = false;
    this.turn = null;
    clearInterval(this.clock);
    this.offs.forEach((off) => off());
    this.unhook?.();
    this.mic?.getTracks().forEach((t) => t.stop());
    this.context?.close().catch(() => {});
    this.mic = this.context = null;
    mouth.watch.delete(this.watch);
    mouth.stop();
    this.forget();
    duringCall(false);
    this.light?.end();
    this.node?.remove();
    this.light = this.node = null;
    tell("talk");
  }
  toggle() { if (this.on) this.end(); else this.start(); }
  mute() { this.muted = !this.muted; this.forget(); mouth.resume(); this.draw(); }
  forget() { this.listener.clear(); this.heard = null; this.asked = null; }

  // Hearing -------------------------------------------------------------------------------------

  sound(data) {
    if (this.muted) return;
    const fresh = resample(data, this.context.sampleRate), all = new Float32Array(this.rest.length + fresh.length);
    all.set(this.rest);
    all.set(fresh, this.rest.length);
    let at = 0;
    for (; at + 512 <= all.length; at += 512) this.piece(all.slice(at, at + 512));
    this.rest = all.slice(at);
    this.level = Math.max((this.level ?? 0) * 0.86, Math.min(1, (this.listener.level ?? 0) * 9));
    if (this.listener.talking) this.glow();
  }
  piece(piece) {
    switch (this.listener.feed(piece)) {
      case "start": this.over = mouth.busy; if (this.over) mouth.pause(); this.draw(); break;
      case "more": this.heard = this.asked = null; break;
      case "noise": mouth.resume(); this.draw(); break;
      case "rest": this.understand(); break;
      case "full": this.understand(true); break;
    }
    if (this.heard && this.listener.resting && this.listener.quiet >= pauseAfter(this.heard)) this.submit();
  }
  /** Reads what was said while the pause is still short, so the answer starts the moment the turn is over. */
  async understand(now = false) {
    const asked = (this.asked = {}), turn = this.turn;
    let text = "";
    try { text = ((await call("transcribe", this.listener.sound())).text ?? "").trim(); }
    catch (error) { if (this.turn === turn && this.asked === asked) { this.forget(); mouth.resume(); fail(error); } return; }
    if (this.turn !== turn || this.asked !== asked) return;
    if (!words(text).length || (this.over && !interrupts(text, mouth.saying))) { this.forget(); mouth.resume(); return this.draw(); }
    if (this.over) mouth.stop();
    this.over = false;
    this.heard = text;
    if (now) this.submit(); else this.draw();
  }
  submit() {
    const text = this.heard;
    this.forget();
    this.quiet = Date.now();
    if (isStop(text)) { mouth.stop(); return this.draw(); }
    this.words = text;
    if (this.id && runOf(this.id)) {
      // A stray word while Andy works should not steer him. A phrase should.
      if (words(text).length >= 2) { this.narrated = []; steer(text, this.id); }
      return this.draw();
    }
    mouth.stop();
    this.follow(this.id);
    send(text, { to: this.id, voice: true });
    // A new conversation is on screen before the server has named it.
    if (!this.id && store.page === "chat") this.follow(store.selected);
    this.draw();
  }

  // Answering --------------------------------------------------------------------------------------

  /** The chat being talked about. The dashboard or the Workboard can be opened without losing it. */
  place() { return store.page === "chat" ? store.selected : store.page === "home" ? null : this.id ?? null; }
  follow(id) { this.id = id; this.narrated = []; this.quiet = Date.now(); this.follower.begin(id); this.hook(); }
  hook() {
    this.unhook?.();
    const offs = this.id ? [on("thread:" + this.id, () => this.look()), on("words:" + this.id, () => this.look())] : [];
    this.unhook = () => offs.forEach((off) => off());
  }
  look() {
    if (!this.on) return;
    const id = this.place();
    if (!this.fits(id)) return this.end();
    if (id !== this.id) { mouth.stop(); this.follow(id); }
    this.follower.look();
    const run = store.runs.find((r) => r.threadId === this.id);
    if (run?.status === "failed" && run.id !== this.failed && new Date(run.updatedAt) > this.follower.since) { this.failed = run.id; mouth.say(run.id, ["That did not finish. The reason is on your screen."]); }
    this.draw();
  }
  tick() {
    const run = this.id && runOf(this.id);
    if (!run || run.status !== "running" || mouth.busy || this.listener.talking) { this.quiet = Date.now(); return; }
    const line = narration(run.progress ?? [], this.narrated, (Date.now() - this.quiet) / 1000);
    if (!line) return;
    this.narrated.push(line);
    mouth.say("step", [line]);
    this.quiet = Date.now();
  }

  // What it looks like --------------------------------------------------------------------------------

  get state() {
    if (!this.ready) return "starting";
    const run = this.id && runOf(this.id);
    if (this.listener.talking && !this.muted) return "hearing";
    if (mouth.busy) return "speaking";
    if (run && run.status !== "waiting") return "thinking";
    return this.muted ? "muted" : "listening";
  }
  bar() {
    if (this.node) return this.node;
    this.light = new Light("orb", { className: "small-orb" });
    this.said = h("b");
    this.line = h("small.muted.clip");
    this.mic_ = plainIcon("mic", "Turn the microphone off", () => this.mute(), 17);
    this.node = h("div.talk.glass", { role: "status", "aria-label": "Talking with Andy" }, h("span.plate-orb", null, this.light.canvas), h("span.grow", null, this.said, this.line), this.mic_, plainIcon("x", "End", () => this.end(), 17));
    this.words = "";
    this.draw();
    fadeIn(this.node, 14);
    return this.node;
  }
  glow() { const state = this.state, busy = this.id && runOf(this.id); this.light?.set({ energy: state === "hearing" ? 0.25 + this.level * 0.75 : state === "speaking" ? 0.6 : state === "thinking" ? 0.85 : 0.08, storm: state === "thinking" ? storm(busy) : 0, warm: 0, alive: true, working: ["hearing", "speaking", "thinking"].includes(state) }); }
  draw() {
    if (!this.on || !this.node) return;
    const state = this.state;
    this.node.dataset.state = state;
    swap(this.said, WORDS[state]);
    put(this.line, this.heard ?? this.words ?? "");
    this.line.hidden = !this.line.textContent;
    this.mic_.setAttribute("aria-pressed", String(Boolean(this.muted)));
    this.mic_.title = this.muted ? "Turn the microphone on" : "Turn the microphone off";
    this.mic_.setAttribute("aria-label", this.mic_.title);
    this.mic_.replaceChildren(icon(this.muted ? "mic-off" : "mic", 17));
    this.glow();
  }
}
export const talk = new Talk();
