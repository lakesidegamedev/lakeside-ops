// Three short sounds: he is done, he needs you, something went wrong. They are
// made here from plain tones, so there is no file to load.
import { store } from "./store.js";
import { Bell } from "./speech.js";

const TUNES = {
  done: [[659.3, 0, 0.32], [987.8, 0.11, 0.5]],
  needs: [[784, 0, 0.26], [1046.5, 0.13, 0.26], [1318.5, 0.26, 0.6]],
  failed: [[440, 0, 0.34], [329.6, 0.17, 0.62]]
};
let context = null;

function play(kind) {
  if (HARNESS) (window.rung ??= []).push(kind);
  try {
    context ??= new AudioContext();
    context.resume();
    const start = context.currentTime + 0.03;
    for (const [pitch, after, length] of TUNES[kind]) for (const [times, loud] of [[1, 0.11], [2, 0.022]]) {
      const tone = context.createOscillator(), gain = context.createGain(), at = start + after;
      tone.frequency.value = pitch * times;
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(loud, at + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
      tone.connect(gain).connect(context.destination);
      tone.start(at);
      tone.stop(at + length + 0.05);
    }
    // The sound card is given back once it is quiet.
    setTimeout(() => { if (context.currentTime > start + 1) context.suspend(); }, 2500);
  } catch { /* A computer without sound still shows everything. */ }
}
const bell = new Bell(play);
export const soundsOn = () => store.kept.sounds !== false;
export function chime(kind) { if (soundsOn() && !store.closed) bell.hear(kind); }
