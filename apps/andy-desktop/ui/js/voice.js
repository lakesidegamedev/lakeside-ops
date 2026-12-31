// Reads a reply aloud in Andy's voice, one short piece at a time.
import { call } from "#native";
import { icon } from "./icons.js";
import { plainIcon, spinner } from "./parts.js";
import { fail, store } from "./store.js";
import { spoken } from "./text.js";

export const VOICES = [["peter", "Peter"], ["paul", "Paul"], ["michael", "Michael"], ["charles", "Charles"], ["bill", "Bill"], ["eve", "Eve"], ["jane", "Jane"], ["fay", "Fay"], ["emma", "Emma"], ["heart", "Heart"]];
/** A voice that no longer exists becomes the first one. */
export const chosenVoice = () => (VOICES.find(([id]) => id === store.kept.voice) ?? VOICES[0])[0];
let playing = null;

/** Whole sentences, short enough to start speaking at once. */
export function pieces(text, most = 420) {
  const out = [];
  let now = "";
  for (const line of text.split("\n")) {
    let rest = line.trim();
    while (rest) {
      let end = rest.length;
      for (const stop of [". ", "? ", "! "]) { const at = rest.indexOf(stop); if (at >= 0) end = Math.min(end, at + 1); }
      let part = rest.slice(0, Math.min(end, most));
      if (part.length === most && rest.length > most && part.lastIndexOf(" ") > 0) part = part.slice(0, part.lastIndexOf(" "));
      rest = rest.slice(part.length).trim();
      if (now && now.length + part.length > most) { out.push(now); now = ""; }
      now = now ? now + " " + part : part;
      if (out.length === 0 && now.length > 60) { out.push(now); now = ""; }
    }
  }
  if (now) out.push(now);
  return out;
}

export function hush() { playing?.stop(); }

export function speak(message) {
  const button = plainIcon("volume", "Read aloud", start);
  const settle = () => { button.replaceChildren(icon("volume", 15)); button.title = "Read aloud"; };
  async function start() {
    if (playing?.id === message.id) return hush();
    hush();
    const audio = new Audio(), parts = pieces(spoken(message.text));
    let on = true, url = null;
    const me = (playing = { id: message.id, stop() { on = false; audio.pause(); if (url) URL.revokeObjectURL(url); if (playing === me) playing = null; settle(); audio.onended?.(); } });
    const fetchPart = (i) => i < parts.length ? call("speech", { text: parts[i], voice: chosenVoice(), speed: store.kept.speed ?? 1 }) : null;
    button.replaceChildren(spinner(14));
    button.title = "Stop";
    try {
      let next = fetchPart(0);
      for (let i = 0; on && i < parts.length; i++) {
        const bytes = await next;
        next = fetchPart(i + 1);
        next?.catch(() => {});
        if (!on) return;
        url = URL.createObjectURL(new Blob([bytes], { type: "audio/mpeg" }));
        audio.src = url;
        button.replaceChildren(icon("stop", 14, 2.2));
        await new Promise((done, failed) => { audio.onended = done; audio.onerror = failed; audio.play().catch(failed); });
        URL.revokeObjectURL(url);
        url = null;
      }
    } catch (error) { if (on) fail({ message: error?.message || "Andy's voice is unavailable." }); }
    if (on) me.stop();
  }
  return button;
}
