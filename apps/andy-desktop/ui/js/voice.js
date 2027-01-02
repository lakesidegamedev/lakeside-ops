// Andy's voice: one mouth for the whole window, so two things are never said at
// once. A button reads one reply, "Read replies aloud" reads each new one, and
// a spoken conversation (talk.js) uses the same mouth.
import { call } from "#native";
import { presented } from "./approval.js";
import { icon } from "./icons.js";
import { plainIcon, spinner } from "./parts.js";
import { sayable, sentences } from "./speech.js";
import { fail, keep, messagesOf, on, runOf, store, thread } from "./store.js";
import { spoken } from "./text.js";

export const VOICES = [["peter", "Peter"], ["paul", "Paul"], ["michael", "Michael"], ["charles", "Charles"], ["bill", "Bill"], ["eve", "Eve"], ["jane", "Jane"], ["fay", "Fay"], ["emma", "Emma"], ["heart", "Heart"]];
/** A voice that no longer exists becomes the first one. */
export const chosenVoice = () => (VOICES.find(([id]) => id === store.kept.voice) ?? VOICES[0])[0];

class Mouth {
  constructor() { this.lines = []; this.audio = new Audio(); this.turn = 0; this.id = null; this.watch = new Set(); }
  get busy() { return Boolean(this.now) || this.lines.length > 0; }
  /** What is being said, to tell an echo from the owner. */
  get saying() { return [this.last, this.now?.text].filter(Boolean).join(" "); }
  tell() { for (const heard of this.watch) heard(); }

  say(id, lines) {
    if (!lines.length) return;
    this.id = id;
    this.lines.push(...lines.map((text) => ({ text })));
    if (!this.running) this.run(this.turn);
    else if (this.now && !this.ahead) this.ahead = this.fetch();
  }
  /** The next few sentences in one breath. The first is short, so it starts at once. */
  fetch() {
    if (!this.lines.length) return null;
    let text = this.lines.shift().text;
    while (this.now && this.lines.length && text.length + this.lines[0].text.length < 300) text += " " + this.lines.shift().text;
    const sound = call("speech", { text, voice: chosenVoice(), speed: store.kept.speed ?? 1 });
    sound.catch(() => {});
    return { text, sound };
  }
  async run(turn) {
    this.running = true;
    try {
      while (turn === this.turn) {
        const next = this.ahead ?? this.fetch();
        this.ahead = null;
        if (!next) break;
        this.now = next;
        this.tell();
        const bytes = await next.sound;
        if (turn !== this.turn) return;
        this.ahead = this.fetch();
        const url = URL.createObjectURL(new Blob([bytes], { type: "audio/mpeg" }));
        this.audio.src = url;
        this.loud = true;
        this.tell();
        try { await new Promise((done, failed) => { this.done = done; this.audio.onended = done; this.audio.onerror = failed; if (!this.held) this.audio.play().catch((error) => (this.held || error?.name === "AbortError" ? null : failed(error))); }); }
        finally { URL.revokeObjectURL(url); }
        if (turn !== this.turn) return;
        this.last = next.text;
        this.now = null;
      }
    } catch (error) { if (turn === this.turn) fail({ message: error?.message || "Andy's voice is unavailable." }); }
    if (turn === this.turn) this.stop();
  }
  /** Waits in the middle of a word while it is not clear whether he is being interrupted. */
  pause() { this.held = true; this.audio.pause(); }
  resume() { if (!this.held) return; this.held = false; if (this.now && this.loud) this.audio.play().catch(() => {}); }
  stop() {
    if (!this.running && !this.lines.length) return;
    this.turn++;
    this.lines = [];
    this.now = this.ahead = this.id = this.last = null;
    this.running = this.held = this.loud = false;
    this.audio.pause();
    this.done?.();
    this.tell();
  }
}
export const mouth = new Mouth();
export const hush = () => mouth.stop();

/** Follows one chat and hands over each new sentence once. */
export class Follower {
  constructor(say) { this.say = say; this.id = null; this.known = new Set(); this.said = new Map(); }
  begin(id) {
    this.id = id;
    this.since = Date.now();
    this.said.clear();
    this.known = new Set(messagesOf(id).map((m) => m.id));
    this.approval = runOf(id)?.approval?.id ?? null;
  }
  look() {
    if (!this.id) return;
    for (const message of messagesOf(this.id)) {
      if (message.role !== "andy" || this.known.has(message.id)) continue;
      const done = message.status !== "streaming";
      // History that loads late is not news. The two clocks may differ a little.
      if (done && !this.said.has(message.id) && new Date(message.createdAt) < this.since - 30_000) { this.known.add(message.id); continue; }
      const lines = sayable(message), from = this.said.get(message.id) ?? 0;
      if (lines.length > from) { this.said.set(message.id, lines.length); this.say(message.id, lines.slice(from)); }
      if (done) this.known.add(message.id);
    }
    const approval = runOf(this.id)?.approval;
    if (approval?.status === "pending" && approval.id !== this.approval) { this.approval = approval.id; this.say(approval.id, [presented(approval).headline, "It is on your screen."]); }
  }
}

/** A button that reads one reply. */
export function speak(message) {
  const button = plainIcon("volume", "Read aloud", () => (mouth.id === message.id ? hush() : (hush(), mouth.say(message.id, sentences(spoken(message.text))))));
  let was = "";
  const draw = () => {
    if (was && !button.isConnected) return void mouth.watch.delete(draw);
    const is = mouth.id !== message.id ? "still" : mouth.loud ? "loud" : "soon";
    if (is === was) return;
    was = is;
    button.replaceChildren(is === "loud" ? icon("stop", 14, 2.2) : is === "soon" ? spinner(14) : icon("volume", 15));
    button.title = is === "still" ? "Read aloud" : "Stop";
  };
  draw();
  button.addEventListener("click", () => { mouth.watch.add(draw); draw(); });
  return button;
}

// Every new reply, read as it is written ------------------------------------------------------

let calling = false;
const reader = new Follower((id, lines) => mouth.say(id, lines));
const reading = () => Boolean(store.kept.speakReplies) && store.can.speech && !calling && !store.closed && !thread(store.selected)?.local;
/** A spoken conversation has the mouth to itself. */
export function duringCall(now) { calling = now; reader.begin(store.selected); }
function follow() {
  if (!reading()) return;
  if (reader.id !== store.selected) { hush(); reader.begin(store.selected); }
  reader.look();
}
/** Kept for next time. Turning it on starts with the next reply. */
export function setReading(now) { hush(); reader.begin(store.selected); keep("speakReplies", now); }
export function startReading() {
  reader.begin(store.selected);
  let watched = null, offs = [];
  const watch = () => {
    if (watched !== store.selected) { offs.forEach((off) => off()); watched = store.selected; offs = watched ? [on("thread:" + watched, follow), on("words:" + watched, follow)] : []; }
    follow();
  };
  on("page", watch);
  on("threads", watch);
  on("runs", follow);
  on("renamed", ({ from, to }) => { if (reader.id === from) reader.id = to; });
}
