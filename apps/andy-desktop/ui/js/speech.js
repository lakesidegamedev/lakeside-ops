// The rules of a spoken conversation: when somebody is talking, when they are
// done, and what counts as talking over Andy. No sound and no page in here, so
// every rule can be tested.
import { filler, spoken } from "./text.js";

const LETTER = (c) => c.toLowerCase() !== c.toUpperCase() || (c >= "0" && c <= "9") || c === "'" || c === "’";
export function words(text) {
  const out = [];
  let now = "";
  for (const c of text.toLowerCase() + " ") if (LETTER(c)) now += c; else if (now) { out.push(now); now = ""; }
  return out;
}

/** True when the owner talks over Andy, not when the microphone caught a little of what Andy is saying. */
export function interrupts(text, saying) {
  const said = words(text);
  if (["stop", "wait", "andy", "hold", "pause"].includes(said[0])) return true;
  if (said.length < 2) return false;
  const own = new Set(words(saying)), fresh = said.filter((w) => !own.has(w)).length;
  return fresh >= 2 && fresh / said.length >= 0.5;
}

const STOPS = new Set(["stop", "wait", "pause", "hold on", "never mind", "nevermind", "okay stop", "ok stop", "andy stop", "stop andy", "be quiet"]);
export const isStop = (text) => STOPS.has(words(text).join(" "));

const OPEN = new Set(["and", "but", "so", "or", "the", "a", "to", "with", "because", "um", "uh", "like", "then", "for", "of", "in", "is"]);
/** How many seconds of silence end the turn. Longer when the sentence is still open. */
export function pauseAfter(text) {
  if (OPEN.has(words(text).at(-1))) return 2;
  return ".?!".includes(text.trim().at(-1) ?? " ") ? 0.9 : 1.2;
}

const SIGNS = ["Still on it.", "This one takes a moment. I am still working.", "Still going. I will tell you as soon as I have it."];
/** The newest step nobody has heard yet, or a sign of life after a longer silence. Null while there is no need to speak. */
export function narration(steps, said, silence) {
  if (silence <= 6) return null;
  const step = steps.findLast((s) => s.kind !== "update" && !filler(s.label));
  if (step) {
    let line = step.label.trim();
    while (line.endsWith(".") || line.endsWith("…")) line = line.slice(0, -1);
    if (!said.includes(line + ".")) return line + ".";
  }
  return silence > 20 ? SIGNS[said.length % SIGNS.length] : null;
}

const MOST = 420;
/** Whole sentences. The same words always split the same way, however many more follow, so a reply can be read while it is written. */
export function sentences(text) {
  const out = [];
  for (const line of text.split("\n")) {
    let from = 0;
    for (let i = 0; i < line.length; i++) {
      const ends = ".?!".includes(line[i]) && line[i + 1] === " " && i - from >= 12, full = i - from >= MOST && line[i] === " ";
      if (ends || full) { out.push(line.slice(from, i + 1).trim()); from = i + 1; }
    }
    out.push(line.slice(from).trim());
  }
  return out.filter(Boolean);
}
/** What of a reply can be said by now. The last sentence waits until it is whole. */
export function sayable(message) {
  const done = message.status !== "streaming", all = sentences(spoken(message.text, !done));
  return done ? all : all.slice(0, -1);
}

/** Sound at any rate as 16 kHz, which is what the listener on the server hears. */
export function resample(sound, from, to = 16_000) {
  if (from === to) return sound;
  const step = from / to, out = new Float32Array(Math.floor(sound.length / step));
  for (let i = 0; i < out.length; i++) {
    const start = Math.floor(i * step), end = Math.max(start + 1, Math.floor((i + 1) * step));
    let sum = 0;
    for (let at = start; at < end; at++) sum += sound[at] ?? 0;
    out[i] = sum / (end - start);
  }
  return out;
}

/** Hears where speech starts and rests, one 32 ms piece of 16 kHz sound at a time. */
export class Listener {
  constructor() { this.floor = 0.004; this.before = []; this.clear(); }
  clear() { this.parts = []; this.talking = false; this.resting = false; this.quiet = 0; this.voiced = 0; this.loud = 0; }
  get seconds() { return (this.parts.length * 512) / 16_000; }

  /** "start" when somebody begins, "rest" when they pause, "more" when they carry on, "noise" when it was nothing, "full" after a minute. */
  feed(piece) {
    let sum = 0;
    for (const x of piece) sum += x * x;
    const level = (this.level = Math.sqrt(sum / piece.length)), length = piece.length / 16_000;
    const speech = level > Math.max(0.007, this.floor * (this.talking ? 2 : 3));
    // The room is learned quickly when it goes quiet and slowly when it does not.
    if (!speech) this.floor += (level - this.floor) * (level < this.floor ? 0.25 : 0.02);
    else if (!this.talking) this.floor += (level - this.floor) * 0.004;
    if (!this.talking) {
      this.before.push(piece);
      // A third of a second from before the first word, so it is not cut off.
      if (this.before.length > 12) this.before.shift();
      this.loud = speech ? this.loud + 1 : Math.max(0, this.loud - 1);
      if (this.loud < 3) return null;
      this.talking = true;
      this.parts = this.before.splice(0);
      this.voiced = this.loud * length;
      this.quiet = 0;
      return "start";
    }
    this.parts.push(piece);
    if (speech) {
      this.voiced += length;
      // One click after the last word is not a new sentence.
      this.loud += 1;
      if (this.loud < 3 && this.resting) return null;
      this.quiet = 0;
      if (this.resting) { this.resting = false; return "more"; }
      return this.seconds >= 58 ? "full" : null;
    }
    this.loud = 0;
    this.quiet += length;
    if (this.resting || this.quiet < 0.6) return null;
    if (this.voiced < 0.16) { this.clear(); return "noise"; }
    this.resting = true;
    return "rest";
  }

  /** Everything heard since the first word, as 16 bit sound. */
  sound() {
    const out = new Int16Array(this.parts.reduce((sum, p) => sum + p.length, 0));
    let at = 0;
    for (const piece of this.parts) for (const x of piece) out[at++] = Math.max(-1, Math.min(1, x)) * 32_767;
    return new Uint8Array(out.buffer);
  }
}

const RANK = { done: 1, needs: 2, failed: 3 };
/** Which sound to make for what just happened. Things that land together make one sound, the most pressing. */
export class Bell {
  constructor(ring, { gather = 250, rest = 1500, now = () => Date.now(), later = (act, ms) => setTimeout(act, ms) } = {}) { Object.assign(this, { ring, gather, rest, now, later, last: 0, was: null, next: null }); }
  hear(kind) {
    if (this.next) { if (RANK[kind] > RANK[this.next]) this.next = kind; return; }
    this.next = kind;
    this.later(() => {
      const next = this.next, at = this.now();
      this.next = null;
      if (at - this.last < this.rest && RANK[next] <= RANK[this.was]) return;
      this.last = at;
      this.was = next;
      this.ring(next);
    }, this.gather);
  }
}
