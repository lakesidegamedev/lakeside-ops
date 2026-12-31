import assert from "node:assert/strict";
import test from "node:test";
import { Bell, interrupts, isStop, Listener, narration, pauseAfter, resample, sayable, sentences } from "../../ui/js/speech.js";

const RATE = 16_000;
/** Seconds of quiet or of something like a voice, over the hum of a room. */
const quiet = (s) => Float32Array.from({ length: s * RATE }, (_, i) => Math.sin(i * 0.05) * 0.002);
const voice = (s) => Float32Array.from({ length: s * RATE }, (_, i) => Math.sin(i * 0.06) * 0.12 * (0.6 + 0.4 * Math.sin(i / 700)));
function feed(listener, ...sounds) {
  const heard = [];
  for (const sound of sounds) for (let at = 0; at + 512 <= sound.length; at += 512) { const news = listener.feed(sound.slice(at, at + 512)); if (news) heard.push(news); }
  return heard;
}

test("a turn starts with a voice, rests with a pause and goes on when the voice does", () => {
  const listener = new Listener();
  assert.deepEqual(feed(listener, quiet(2)), []);
  assert.deepEqual(feed(listener, voice(1), quiet(0.7)), ["start", "rest"]);
  assert.deepEqual(feed(listener, voice(0.5)), ["more"]);
  assert.deepEqual(feed(listener, quiet(1)), ["rest"]);
  assert.ok(listener.quiet > 0.9);
  // A little from before the first word is kept, and nothing of the two seconds before that.
  assert.ok(listener.seconds > 3 && listener.seconds < 3.7);
  assert.equal(listener.sound().length, listener.parts.length * 1024);
  listener.clear();
  assert.deepEqual(feed(listener, quiet(1)), []);
});
test("a click is not a turn, a loud room is learned, and a turn never passes a minute", () => {
  assert.deepEqual(feed(new Listener(), quiet(1), voice(0.032), quiet(1)), []);
  assert.deepEqual(feed(new Listener(), quiet(1), voice(0.1), quiet(1)), ["start", "noise"]);
  const loud = new Listener(), room = (s) => quiet(s).map((x) => x * 2.4);
  feed(loud, room(8));
  assert.deepEqual(feed(loud, room(4)), []);
  assert.deepEqual(feed(loud, voice(1), room(1)), ["start", "rest"]);
  assert.ok(feed(new Listener(), quiet(1), voice(62)).includes("full"));
});
test("sound from any microphone arrives at 16 kHz", () => {
  assert.equal(resample(new Float32Array(48_000), 48_000).length, 16_000);
  assert.equal(resample(new Float32Array(44_100), 44_100).length, 16_000);
  assert.ok(Math.abs(resample(new Float32Array(480).fill(0.5), 48_000)[10] - 0.5) < 1e-6);
});
test("talking over him is told apart from his own voice", () => {
  const saying = "The worker restarted during the last turn.";
  assert.equal(interrupts("the worker restarted during", saying), false);
  assert.equal(interrupts("hmm", saying), false);
  assert.equal(interrupts("what about the other server", saying), true);
  assert.equal(interrupts("Wait", saying), true);
  assert.equal(isStop("Hold on."), true);
  assert.equal(isStop("Stop the worker"), false);
  assert.ok(pauseAfter("check the queue and") > pauseAfter("Check the queue."));
});
test("he says what he is doing after a while, once", () => {
  const steps = [{ label: "Checking the worker log…" }, { label: "Said this already", kind: "update" }, { label: "Thinking" }];
  assert.equal(narration(steps, [], 3), null);
  assert.equal(narration(steps, [], 7), "Checking the worker log.");
  assert.equal(narration(steps, ["Checking the worker log."], 7), null);
  assert.ok(narration(steps, ["Checking the worker log."], 21));
});
test("sentences stay the same while more is written", () => {
  const whole = "Turns are fine. Version 4.1 is out! Is the worker behind? It is. Yes, by one build.\nThe next line has no end";
  const all = sentences(whole);
  assert.deepEqual(all, ["Turns are fine.", "Version 4.1 is out!", "Is the worker behind?", "It is. Yes, by one build.", "The next line has no end"]);
  for (let i = 1; i < whole.length; i++) { const now = sentences(whole.slice(0, i)).slice(0, -1); assert.deepEqual(now, all.slice(0, now.length)); }
  assert.ok(sentences("word ".repeat(400)).every((s) => s.length <= 430));
  assert.deepEqual(sayable({ text: "It is done now. More is com", status: "streaming" }), ["It is done now."]);
  assert.deepEqual(sayable({ text: "It is done now. More came", status: "final" }), ["It is done now.", "More came"]);
});
test("things that happen together make one sound, the most pressing", () => {
  let now = 10_000, due = [];
  const rung = [], bell = new Bell((kind) => rung.push(kind), { now: () => now, later: (act) => due.push(act) }), pass = (ms) => { now += ms; due.splice(0).forEach((act) => act()); };
  bell.hear("done"); bell.hear("failed"); bell.hear("needs"); pass(250);
  bell.hear("done"); pass(300);
  assert.deepEqual(rung, ["failed"]);
  now += 3000;
  bell.hear("done"); pass(250); bell.hear("needs"); pass(250);
  assert.deepEqual(rung, ["failed", "done", "needs"]);
});
