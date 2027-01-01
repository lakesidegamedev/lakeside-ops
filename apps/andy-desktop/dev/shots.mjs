// Opens the window in a browser against the sample server and takes pictures.
import { chromium } from "playwright-core";
import { mkdir, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { sample } from "./server.mjs";

const out = process.env.SHOTS ?? "dev/shots", only = process.argv.slice(2);
await mkdir(out, { recursive: true });
const cache = path.join(homedir(), ".cache/ms-playwright"), build = (await readdir(cache)).filter((n) => n.startsWith("chromium-")).sort().at(-1);
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? path.join(cache, build, "chrome-linux64/chrome"), args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
let bad = 0;
async function shot(name, query, act = async () => {}, { width = 1280, height = 820, long = 0, as = "owner", side = false, quiet = false } = {}) {
  if (only.length && !only.some((o) => name.startsWith(o))) return;
  const fake = sample({ long, as, side, quiet }), url = await fake.start(), page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1.5 });
  page.on("console", (m) => { if (m.type() === "error") { bad++; console.log(name, "console:", m.text()); } });
  page.on("pageerror", (e) => { bad++; console.log(name, "error:", e.message); });
  await page.goto(`${url}/?${query}`);
  await pause(1400);
  try { await act(page); await page.screenshot({ path: path.join(out, name + ".png") }); console.log("took", name); } catch (error) { bad++; console.log(name, "failed:", error.message.split("\n")[0]); await page.screenshot({ path: path.join(out, name + "-failed.png") }); }
  await page.close();
  await fake.stop();
}
const thread = (id) => async (p) => { await p.click(`[data-id="${id}"]`); await pause(900); };
const ask = async (p, words) => { await p.fill(".composer textarea", words); await p.keyboard.press("Enter"); };
await shot("connect", "paired=0");
await shot("home", "");
await shot("home-light", "look=light");
await shot("chat-working", "", thread("thr_turn"));
await shot("chat-brief", "", thread("thr_brief"));
await shot("chat-brief-light", "look=light", thread("thr_brief"));
await shot("chat-ring", "", thread("thr_ring"));
await shot("chat-pages", "", async (p) => { await thread("thr_pages")(p); await p.evaluate(() => { const s = document.querySelector(".scroller"); s.dispatchEvent(new WheelEvent("wheel", { deltaY: -9 })); s.scrollTop -= 560; }); await pause(500); });
await shot("chat-approval", "", thread("thr_release"));
const desk = async (p) => { await thread("thr_main")(p); await p.click(".desk-line"); await pause(700); };
await shot("main-folded", "", thread("thr_main"), { side: true, width: 1440, height: 900 });
await shot("main-open", "", desk, { side: true, width: 1440, height: 900 });
await shot("main-open-light", "look=light", desk, { side: true, width: 1440, height: 900 });
await shot("main-small", "", thread("thr_main"), { side: true, width: 820, height: 700 });
await shot("spin", "", async (p) => { await ask(p, "Any alt ring worth a look?"); await pause(950); });
await shot("landed", "", async (p) => { await ask(p, "Any alt ring worth a look?"); await pause(2600); });
await shot("writing", "", async (p) => { await ask(p, "Any alt ring worth a look?"); await pause(5900); });
await shot("steps", "look=light", async (p) => { await ask(p, "Any alt ring worth a look?"); await pause(8000); });
await shot("dashboard", "", async (p) => { await p.click('[data-go="Dashboard"]'); await pause(2400); });
await shot("dashboard-light", "look=light", async (p) => { await p.click('[data-go="Dashboard"]'); await pause(2400); });
await shot("palette", "folder=1", async (p) => { await p.keyboard.press("Control+k"); await pause(300); await p.keyboard.type("turn"); await pause(700); });
await shot("effort", "", async (p) => { await p.click(".effort"); await pause(700); });
await shot("model", "", async (p) => { await p.keyboard.press("Control+k"); await pause(200); await p.keyboard.type("model"); await pause(200); await p.keyboard.press("Enter"); await pause(900); });
await shot("tools", "", async (p) => { await thread("thr_brief")(p); await p.click(".plus"); await pause(600); });
await shot("slash", "", async (p) => { await thread("thr_brief")(p); await p.fill(".composer textarea", "/"); await pause(600); });
await shot("settings", "tools=key", async (p) => { await p.keyboard.press("Control+,"); await pause(800); });
await shot("alerts", "", async (p) => { await p.click(".home-row.thin"); await pause(700); });
await shot("person", "", async (p) => { await thread("thr_ring")(p); await p.click(".words .name"); await pause(700); });
await shot("code", "folder=1", async (p) => { await thread("thr_pages")(p); await p.keyboard.press("Control+e"); await pause(700); await p.click(".leaf.dir"); await pause(300); await p.click('[data-file="f1:src/party.js"]'); await pause(1200); }, { width: 1480, height: 900 });
await shot("localhost", "", async (p) => { await p.keyboard.press("Control+l"); await pause(1000); }, { width: 1480, height: 900 });
await shot("local-chat", "", async (p) => { await p.click(".effort"); await pause(300); await p.click(".jump"); await pause(700); await p.click('.choice-row:has-text("Llama 5 8B")'); await pause(500); await ask(p, "Where do you run?"); await pause(1300); });
await shot("creator-home", "", async () => {}, { as: "creator" });
await shot("creator-read", "", thread("thr_brief"), { as: "creator" });
await shot("creator-shared", "", thread("thr_pages"), { as: "creator" });
await shot("creator-settings", "", async (p) => { await p.keyboard.press("Control+,"); await pause(800); }, { as: "creator" });
await shot("share", "look=light", async (p) => { await thread("thr_brief")(p); await p.click(".share"); await pause(500); await p.click('.member:has-text("Riley") .pill'); await pause(400); });
await browser.close();
if (bad) { console.log(bad + " problems"); process.exitCode = 1; }
