// A one line question from anywhere.
import { call } from "#native";
import { h } from "./dom.js";
import { Light } from "./light.js";
import { icon } from "./icons.js";
import { applyTone } from "./tones.js";

const boot = await call("boot"), look = boot.kept?.look ?? "dark";
document.documentElement.classList.toggle("light", look === "light" || (look === "system" && matchMedia("(prefers-color-scheme: light)").matches));
document.documentElement.classList.toggle("on-glass", Boolean(boot.glass));
applyTone(boot.kept?.tone);
const orb = new Light("orb", { className: "small-orb" });
const box = h("input", { placeholder: boot.paired ? "Ask Andy" : "Pair this computer in Andy first", disabled: !boot.paired, spellcheck: "true", "aria-label": "Ask Andy" });
const send = h("button.send", { "aria-label": "Send", onclick: go }, icon("up", 19, 2.2));
document.body.className = "quick";
document.body.append(h("div.quick-line", { "data-tauri-drag-region": true }, h("span.plate-orb", null, orb.canvas), box, send));
orb.set({ energy: 0.05, alive: true });
function go() { const text = box.value.trim(); if (!text) return; box.value = ""; call("quick_send", { text }); }
addEventListener("keydown", (event) => { if (event.isComposing) return; if (event.key === "Enter") go(); else if (event.key === "Escape") call("quick_hide"); });
addEventListener("focus", () => { box.focus(); orb.set({ energy: 0.35 }); setTimeout(() => orb.set({ energy: 0.05 }), 700); });
box.focus();
