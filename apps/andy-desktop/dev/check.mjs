// Drives the window in a browser: what must always hold, and what it costs.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { readdir } from "node:fs/promises";
import { rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { sample } from "./server.mjs";

const cache = path.join(homedir(), ".cache/ms-playwright");
const find = async () => path.join(cache, (await readdir(cache)).filter((n) => n.startsWith("chromium-")).sort().at(-1), "chrome-linux64/chrome");
/** What the pretend microphone hears, over and over: a second and a half that rises and falls like words, then quiet. */
function humming(file) {
  const rate = 48_000, length = 12 * rate, sound = Buffer.alloc(44 + length * 2);
  sound.write("RIFF", 0); sound.writeUInt32LE(36 + length * 2, 4); sound.write("WAVEfmt ", 8); sound.writeUInt32LE(16, 16); sound.writeUInt16LE(1, 20); sound.writeUInt16LE(1, 22); sound.writeUInt32LE(rate, 24); sound.writeUInt32LE(rate * 2, 28); sound.writeUInt16LE(2, 32); sound.writeUInt16LE(16, 34); sound.write("data", 36); sound.writeUInt32LE(length * 2, 40);
  for (let i = 2 * rate; i < 3.5 * rate; i++) { const t = i / rate; let x = 0; for (let k = 1; k < 14; k++) x += Math.sin(2 * Math.PI * (130 + 25 * Math.sin(5 * t)) * k * t) / k; sound.writeInt16LE(Math.round(x * 5200 * (0.55 + 0.45 * Math.sin(2 * Math.PI * 4 * t))), 44 + i * 2); }
  writeFileSync(file, sound);
}
const HEARD = path.join(tmpdir(), `andy-heard-${process.pid}.wav`);
humming(HEARD);
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? (await find()), args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--autoplay-policy=no-user-gesture-required", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--use-file-for-fake-audio-capture=" + HEARD] });
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
// PART=2/3 runs every third check, starting at the second, so the parts can run side by side.
const [part, parts] = (process.env.PART ?? "1/1").split("/").map(Number);
let failed = 0, turn = 0;
// ONLY=words runs the checks with those words in their name.
const mine = (name) => (process.env.ONLY ? name.includes(process.env.ONLY) : turn++ % parts === part - 1);
async function check(name, options, act) {
  if (!mine(name)) return;
  const fake = sample(options), url = await fake.start(), page = await browser.newPage({ viewport: { width: 1280, height: 820 } }), errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  try { await page.goto(url + "/?" + (options.query ?? "")); await page.waitForSelector(".composer"); await pause(600); await act(page, fake); assert.deepEqual(errors, []); console.log("ok  ", name); }
  catch (error) { failed++; console.log("FAIL", name, "\n    ", error.message.split("\n").slice(0, 6).join("\n     ")); }
  await page.close();
  await fake.stop();
}
const ask = async (p, words) => { await p.fill(".composer textarea", words); await p.keyboard.press("Enter"); };
const open = (p, id) => p.click(`.side [data-id="${id}"]`);
const gap = (p) => p.evaluate(() => { const s = [...document.querySelectorAll(".scroller")].at(-1); return s.scrollHeight - s.clientHeight - s.scrollTop; });

await check("lending the computer can be limited and switched off, and is not offered to anybody else", {}, async (p) => {
  await p.keyboard.press("Control+,");
  const row = p.locator(".setting", { hasText: "Help with builds when idle" });
  await row.waitFor();
  assert.match(await row.innerText(), /You are using it/);
  await row.scrollIntoViewIfNeeded();
  if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT.replace(".png", "-lend.png") });
  assert.match(await row.innerText(), /Half the processor/);
  await row.getByText("Light", { exact: true }).click();
  await row.getByText("A quarter of the processor").waitFor();
  const start = row.getByRole("switch", { name: "Open with Windows" });
  assert.equal(await start.getAttribute("aria-checked"), "true");
  await start.click();
  await p.waitForFunction(() => document.querySelector('[role="switch"][aria-label="Open with Windows"]').getAttribute("aria-checked") === "false");
  await row.getByRole("switch", { name: "Help with builds when idle" }).click();
  await p.waitForFunction(() => [...document.querySelectorAll(".setting small")].some((n) => n.textContent === "Off"));
  await p.evaluate(() => window.hear({ type: "work", offered: true, on: true, busy: true, state: "Running Typecheck" }));
  assert.match(await row.innerText(), /Running Typecheck/);
  await p.evaluate(() => window.hear({ type: "work", offered: false }));
  assert.equal(await row.isVisible(), false);
});

await check("your own plans: set one up, chat on it, and say yes to what it does here", {}, async (p) => {
  await p.keyboard.press("Control+,");
  const row = (id) => p.locator(`[data-plan="plan:${id}"]`);
  await row("claude").waitFor();
  assert.match(await row("claude").innerText(), /Max plan, 2 models ready/);
  await row("gemini").scrollIntoViewIfNeeded();
  if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT.replace(".png", "-plans.png") });
  await row("gemini").getByRole("button", { name: "Install" }).click();
  await row("gemini").getByRole("button", { name: "Sign in" }).click();
  await p.waitForFunction(() => document.querySelector('[data-plan="plan:gemini"]').innerText.includes("1 model ready"));
  assert.deepEqual(await p.evaluate(() => window.setUp), ["plan:gemini", "signin"]);
  await p.click(".providers .fact.add");
  await p.locator(".providers .chip", { hasText: "OpenAI" }).click();
  assert.equal(await p.locator(".providers input").nth(1).inputValue(), "https://api.openai.com/v1");
  await p.keyboard.press("Escape");
  await p.keyboard.press("Control+k");
  await p.keyboard.type("Model");
  await p.keyboard.press("Enter");
  await p.locator(".choice-rows h4", { hasText: "Your plan" }).first().waitFor();
  const pick = p.locator(".choice-row", { hasText: "Opus 5.6" }).last();
  await pick.scrollIntoViewIfNeeded();
  await pause(300);
  if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT.replace(".png", "-pick.png") });
  await pick.click();
  // The page before it leaves first, and has a message box of its own.
  await p.waitForFunction(() => document.querySelectorAll(".composer").length === 1 && document.body.innerText.includes("on your own plan"));
  await ask(p, "Run the tests");
  const card = p.locator(".approval", { hasText: "On this computer" });
  await card.waitFor();
  assert.match(await card.innerText(), /Run a command\?[^]*npm test/);
  const sent = await p.evaluate(() => window.lastAsk);
  assert.deepEqual([sent.provider, sent.model, sent.servers], ["plan:claude", "opus", null]);
  if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT.replace(".png", "-yes.png") });
  await p.click('.approval [data-choice="approve"]');
  await p.evaluate(({ chat }) => { for (const more of [{ kind: "delta", text: "All 12 pass." }, { kind: "done" }]) window.hear({ type: "local", chat, ...more }); }, sent);
  assert.deepEqual(await p.evaluate(() => window.said), { call: "c1", yes: true });
  await ask(p, "Again");
  await p.waitForFunction(() => window.lastAsk.messages.length === 3);
  assert.equal(await p.evaluate(() => window.lastAsk.session), "s1", "it picks up where it left off");
});

await check("a 5K ultrawide window keeps the Workboard and the dashboard beside the chat", {}, async (p) => {
  await p.setViewportSize({ width: 5120, height: 2160 });
  await pause(700);
  const parts = () => p.evaluate(() => [...document.querySelectorAll(".rail-part")].map((n) => n.dataset.part).join());
  assert.equal(await parts(), "board,dashboard");
  assert.equal(await p.evaluate(() => getComputedStyle(document.documentElement).fontSize), "24px");
  await p.waitForSelector(".rail .widget");
  await open(p, "thr_brief");
  await pause(700);
  if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT.replace(".png", "-wide.png") });
  // Nothing reaches past the window, and the page in the middle is not shown twice.
  assert.deepEqual(await p.evaluate(() => [document.documentElement.scrollWidth, document.querySelector(".rail").getBoundingClientRect().right]), [5120, 5120]);
  await p.click('.side [data-go="Dashboard"]');
  await pause(500);
  assert.equal(await parts(), "board");
  await p.keyboard.press("Control+l");
  await pause(700);
  assert.equal(await parts(), "");
  await p.keyboard.press("Control+l");
  await p.setViewportSize({ width: 1280, height: 820 });
  // A slow machine can take longer than a fixed pause to lay a 5K window out small again.
  await p.waitForFunction(() => getComputedStyle(document.documentElement).fontSize === "16px", null, { timeout: 10000 });
  assert.equal(await parts(), "");
});
await check("the background is solid while the window fills the screen", {}, async (p) => {
  await p.evaluate(() => { andy.store.boot.glass = true; hear({ type: "window", full: false, max: false }); });
  assert.equal(await p.evaluate(() => document.documentElement.classList.contains("on-glass")), true);
  await p.evaluate(() => hear({ type: "window", full: true, max: false }));
  assert.equal(await p.evaluate(() => document.documentElement.classList.contains("on-glass")), false);
  await p.evaluate(() => { window.asked = null; });
  await p.keyboard.press("F11");
});
await check("side threads are cards, and a finished one is a line that can be put away", { side: true }, async (p) => {
  await open(p, "thr_main");
  await p.waitForSelector(".split");
  assert.equal(await p.locator(".card.code").count(), 0);
  // Two offers side by side are one list.
  assert.deepEqual([await p.locator(".split").count(), await p.locator(".next-job").count()], [1, 2]);
  await p.waitForSelector(".watches .report-open");
  if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT.replace(".png", "-side.png") });
  const lines = () => p.evaluate(() => [...document.querySelectorAll(".chat:not(.going) .report-line")].map((n) => n.innerText.replaceAll("\n", " | ")));
  const said = await lines();
  assert.deepEqual(said.map((line) => line.split(" | ").slice(0, 2).join(" | ")), ["Runoff pages | Fixed in the pull request and checked", "Party money | Waiting for the release"]);
  assert.ok(said.every((line) => line.split(" | ").length === 3), "each says when");
  // Work with a line of its own is not listed a second time.
  assert.equal(await p.locator(".watches b").innerText(), "Party page speed");
  await p.hover(".report-line");
  await p.click('.report-line >> nth=0 >> [aria-label="Put away"]');
  await p.waitForFunction(() => document.querySelectorAll(".chat:not(.going) .report-line").length === 1);
  await p.click(".next-job .pill >> nth=0");
  await p.waitForSelector("button.split-job");
  assert.equal(await p.locator(".next-job").count(), 1);
  await p.click("button.split-job");
  await p.waitForFunction(() => document.querySelector(".nameplate b").textContent === "Bank lending");
});
await check("opening a chat starts at the newest words", { long: 300 }, async (p) => {
  await p.evaluate(() => { window.tops = []; const watch = () => { const s = document.querySelector(".chat:not(.going) .scroller"); if (s?.querySelector(".message")) window.tops.push(s.scrollHeight - s.clientHeight - s.scrollTop); if (window.tops.length < 60) requestAnimationFrame(watch); }; requestAnimationFrame(watch); });
  await open(p, "thr_long");
  await pause(2200);
  const seen = await p.evaluate(() => window.tops);
  // The very first frames may come before the first layout. Nothing may scroll past after that.
  assert.ok(seen.slice(3).every((g) => g < 60), "gaps while opening: " + seen.map(Math.round).join(" "));
  const [rows, built] = await p.evaluate(() => [document.querySelectorAll(".message").length, document.querySelectorAll(".message > *").length && [...document.querySelectorAll(".message")].filter((m) => m.childElementCount).length]);
  assert.ok(rows >= 290 && built < 60, `${built} of ${rows} rows drawn`);
});
await check("steps stay on screen the whole time he works", {}, async (p) => {
  await p.evaluate(() => { window.lost = []; let most = 0; const look = () => { const live = document.querySelector(".chat:not(.going) .steps"), n = live ? live.querySelectorAll(".step").length : 0, working = document.querySelector(".chat:not(.going) .working"); if (working) { if (n < most) window.lost.push([most, n]); most = Math.max(most, n); const last = document.querySelector(".chat:not(.going) .column").lastElementChild; if (last !== working) window.lost.push("working line is not last"); } requestAnimationFrame(look); }; look(); });
  await ask(p, "Any alt ring worth a look?");
  await p.waitForSelector(".step-part .said");
  const order = await p.evaluate(() => [...document.querySelector(".steps").querySelectorAll(".step, .said")].map((n) => (n.classList.contains("said") ? "said" : "step")).join(" "));
  assert.equal(order.startsWith("step step said"), true, order);
  await p.waitForSelector(".follow", { timeout: 20_000 });
  assert.deepEqual(await p.evaluate(() => window.lost), []);
  assert.equal(await p.locator('.follow[data-do="audit"] svg').count(), 1);
  assert.equal(await p.locator(".follow:not([data-do]) svg").count(), 0);
  assert.equal(await gap(p) < 4, true);
  await p.click(".summary");
  assert.equal(await p.locator(".finished-steps .step").count(), 4);
});
await check("work he starts by himself goes below the answer before it", {}, async (p) => {
  await open(p, "thr_brief");
  await p.waitForSelector(".message[data-role=andy]");
  const order = await p.evaluate(async () => {
    const { store, tell } = window.andy, at = new Date().toISOString();
    store.runs.unshift({ id: "run_self", threadId: "thr_brief", status: "running", title: "Goal", startedAt: at, updatedAt: at, progress: [{ id: "s1", label: "Checking the review", state: "done" }] });
    tell("thread:thr_brief");
    await new Promise((r) => setTimeout(r, 200));
    const kinds = () => [...document.querySelector(".chat:not(.going) .column").children].map((n) => n.classList.contains("steps") || n.querySelector(":scope > .step-part") ? "steps" : n.dataset.role ?? "other");
    const before = kinds();
    store.messages.set("thr_brief", [...store.messages.get("thr_brief"), { id: "msg_self", role: "andy", text: "Next one.", status: "streaming", runId: "run_self", createdAt: at }]);
    tell("thread:thr_brief");
    await new Promise((r) => setTimeout(r, 200));
    return [before, kinds()];
  });
  assert.equal(order[0].lastIndexOf("andy") < order[0].indexOf("steps"), true, order[0].join(" "));
  assert.deepEqual(order[1].slice(order[1].indexOf("steps") - 1, order[1].indexOf("steps") + 2), ["andy", "steps", "andy"], order[1].join(" "));
});
await check("a new chat keeps its place when the server names it", {}, async (p) => {
  await ask(p, "How is it going?");
  await p.waitForSelector(".bubble");
  await p.evaluate(() => { window.first = document.querySelector(".chat:not(.going) .message"); });
  await p.waitForFunction(() => window.andy.store.selected?.startsWith("thr_") && !window.andy.store.selected.includes("pending"));
  await pause(2500);
  assert.equal(await p.evaluate(() => window.first.isConnected), true);
});
await check("a player message is sent once, however often it is pressed", {}, async (p, fake) => {
  await open(p, "thr_ring");
  await p.click('.note .pill:has-text("Send")');
  await p.waitForSelector(".note .sent");
  assert.equal(fake.notes.size, 1);
  assert.equal([...fake.notes.keys()][0].startsWith("note-"), true);
  await open(p, "thr_brief"); await open(p, "thr_ring");
  await p.waitForSelector(".note .sent");
});
await check("an answered question keeps the choice lit", {}, async (p) => {
  await open(p, "thr_brief");
  await p.click('.option:has-text("Go through tickets")');
  await p.waitForSelector('.answered[data-mine="true"]:has-text("Go through tickets")');
});
await check("approving settles it", {}, async (p) => {
  await open(p, "thr_release");
  await p.click('.approval .pill:has-text("Approve merge")');
  await p.waitForSelector(".settled[data-status=approved]");
});
await check("the workboard shows every decision, where it was, and who made it", {}, async (p) => {
  await p.click('[data-go="Workboard"]');
  await p.waitForSelector(".board .approval");
  assert.equal(await p.locator(".board .discord-place").count(), 2);
  assert.match(await p.textContent(".decided"), /Approved by Morgan Testwell on Discord/);
  assert.match(await p.textContent(".decided"), /It carries what you asked for: Bank lending\. To take it back, say: take back the last release\./);
  if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT.replace(".png", "-why.png") });
  assert.equal(await p.locator(".board .approval .face").count(), 2);
  await p.click('.board-acts .pill:has-text("Who can see it")');
  await p.click('.person:has-text("Riley")');
  await p.click('.sheet .pill:has-text("Save")');
  await p.waitForFunction(() => document.querySelectorAll(".board .approval .face").length === 3);
  if (process.env.SHOT) { await pause(900); await p.screenshot({ path: process.env.SHOT }); }
  await p.click('.board .approval .pill:has-text("Approve")');
  await p.waitForFunction(() => !document.querySelector(".board .approval"));
  // More to say after deciding goes to the job that came of it.
  await p.locator(".decided", { hasText: "It carries" }).locator(".link", { hasText: "Add a note" }).click();
  await p.waitForFunction(() => document.querySelector(".composer textarea")?.value.startsWith('About my answer to "Release the latest game update": '));
});
await check("people talk in a shared thread", {}, async (p) => {
  await p.click('[data-go="Workboard"]');
  await p.click(".shared-row");
  await p.waitForSelector(".posts .post >> nth=1");
  await p.fill(".shared textarea", "Thanks, merging it.");
  if (process.env.SHOT) { await pause(500); await p.screenshot({ path: process.env.SHOT + ".thread.png" }); }
  await p.keyboard.press("Enter");
  await p.waitForSelector('.post[data-mine="true"]:has-text("Thanks, merging it.")');
  await p.click('.shared .pill:has-text("Close")');
  await p.click('.board-head .pill:has-text("New")');
  await p.fill('.sheet input[aria-label="Title"]', "Banner colours");
  await p.click('.person:has-text("Morgan")');
  await p.click('.sheet .pill:has-text("Start")');
  await p.waitForSelector('.shared h3:has-text("Banner colours")');
});
await check("dismissed alerts stay gone", {}, async (p) => {
  await p.click(".home-row.thin");
  await p.click('.pill:has-text("Clear all")');
  await p.waitForSelector('text="All clear."');
  await p.keyboard.press("Escape");
  await pause(400);
  assert.equal(await p.locator(".home-row.thin").count(), 0);
});
await check("widgets can be carried to a new place", {}, async (p, fake) => {
  await p.click('[data-go="Dashboard"]');
  await pause(1200);
  const a = await p.locator('[data-id="wid_players"]').boundingBox(), b = await p.locator('[data-id="wid_turns"]').boundingBox();
  await p.mouse.move(a.x + 60, a.y + 60); await p.mouse.down(); await p.mouse.move(a.x + 120, a.y + 70, { steps: 4 }); await p.mouse.move(b.x + 80, b.y + 80, { steps: 8 }); await pause(100); await p.mouse.up();
  await pause(1300);
  assert.equal(fake.seen.some((r) => r.method === "PUT" && r.path.endsWith("/widgets/order")), true);
  assert.notEqual(await p.evaluate(() => window.andy.store.widgets[0].id), "wid_players");
});
await check("less motion means none", { }, async (p) => {
  await p.emulateMedia({ reducedMotion: "reduce" });
  await ask(p, "How is it going?");
  await pause(500);
  assert.equal(await p.evaluate(() => document.getAnimations().filter((a) => a.effect?.target?.closest?.(".model-now, .effort") && a.playState === "running").length), 0);
});
await check("files open, change and save", { query: "folder=1" }, async (p) => {
  await p.keyboard.press("Control+e");
  await p.click(".leaf:has-text('README.md')");
  await p.waitForSelector(".editor-holder");
  await pause(300);
  await p.keyboard.type("Hello ");
  await p.waitForSelector(".unsaved");
  await p.keyboard.press("Control+s");
  await p.waitForSelector(".unsaved", { state: "detached" });
});

await check("a chat stays yours until you add someone, and you say what they can do", {}, async (p, fake) => {
  await open(p, "thr_brief");
  await p.click(".share");
  await p.waitForSelector('.member [aria-label="What Riley Sampleton can do"], .member:has-text("Riley Sampleton") .pill');
  assert.equal(await p.locator(".sheet").innerText().then((t) => t.includes("Only you can see this chat.")), true);
  await p.click('.member:has-text("Riley Sampleton") .pill');
  await p.selectOption('[aria-label="What Riley Sampleton can do"]', "creator");
  await pause(300);
  if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT.replace(".png", "-people.png") });
  assert.equal(await p.inputValue('[aria-label="What Riley Sampleton can do"]'), "creator");
  assert.deepEqual(fake.seen.filter((s) => s.path.includes("/people/")).map((s) => s.method + " " + s.path.split("/").at(-1)), ["PUT usr_2", "PUT usr_2"]);
  await p.keyboard.press("Escape");
  assert.equal(await p.locator(".share .face").count(), 1);
  await p.click(".share");
  await p.click('[aria-label="Remove Riley Sampleton"]');
  await p.waitForSelector('.member:has-text("Riley Sampleton") .pill');
});
await check("a creator gets chats and nothing that is the owner's", { as: "creator" }, async (p, fake) => {
  assert.equal(await p.locator('.side [data-go="Dashboard"]').isVisible(), false);
  await p.click(".plus");
  await pause(300);
  const belt = await p.locator(".belt").innerText();
  for (const word of ["Full access", "Model", "Deploy", "Goal", "His screen"]) assert.equal(belt.includes(word), false, word);
  await p.click(".plus");
  await ask(p, "Find me a close race");
  await p.waitForSelector(".working");
  if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT.replace(".png", "-creator.png") });
  await open(p, "thr_brief");
  await p.waitForSelector(".reading:not([hidden])");
  assert.equal(await p.locator(".chat:not(.going) .field").isVisible(), false);
  assert.equal(await p.locator(".chat:not(.going) .author").first().innerText(), "Sam Sample");
  await open(p, "thr_pages");
  await pause(500);
  assert.equal(await p.locator(".chat:not(.going) .field").isVisible(), true);
  await p.click(".share");
  await p.waitForSelector('.sheet .pill:has-text("Leave this chat")');
  assert.deepEqual([...new Set(fake.seen.map((s) => s.path.split("/")[3]))].filter((k) => ["alerts", "commands", "models", "widgets"].includes(k)), []);
});

await check("pinned chats keep the order they were given, and the server is told", { side: true }, async (p, fake) => {
  const kept = () => p.evaluate(() => window.andy.store.threads.filter((t) => t.pinned != null).sort((a, b) => a.pinned - b.pinned).map((t) => t.id));
  const choose = async (id, words) => { await p.click(`.side [data-id="${id}"]`, { button: "right" }); await p.evaluate((title) => { const id = window.lastMenu.find((m) => m.title === title).id; window.hear({ type: "menu", id }); }, words); await pause(350); };
  await choose("thr_pages", "Pin to top");
  await choose("thr_ring", "Pin to top");
  assert.deepEqual(await kept(), ["thr_ring", "thr_pages"]);
  assert.equal(await p.locator('.side-head:has-text("Pinned")').count(), 1);
  await choose("thr_ring", "Move down");
  assert.deepEqual(await kept(), ["thr_pages", "thr_ring"]);
  await p.dragAndDrop('.side [data-id="thr_ring"]', '.side [data-id="thr_pages"]', { targetPosition: { x: 40, y: 4 } });
  await pause(350);
  assert.deepEqual(await kept(), ["thr_ring", "thr_pages"]);
  if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT.replace(".png", "-pins.png") });
  await choose("thr_ring", "Unpin");
  assert.deepEqual(await kept(), ["thr_pages"]);
  assert.equal(fake.seen.filter((s) => s.path.endsWith("/threads/order")).length, 5);
});

await check("a spoken conversation hears a sentence, sends it and says the answer", { side: true, quick: 3, quiet: true }, async (p, fake) => {
  await open(p, "thr_brief");
  await p.evaluate(() => { window.willHear = ["Any alt ring worth a look?"]; });
  await p.click(".composer .mic");
  await p.waitForSelector('.talk[data-state="listening"]');
  assert.equal(await p.locator(".composer .mic").count(), 0);
  await p.waitForSelector('.talk[data-state="hearing"]', { timeout: 15000 });
  if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT.replace(".png", "-hearing.png") });
  await p.waitForFunction(() => [...document.querySelectorAll(".chat:not(.going) .bubble")].some((n) => n.textContent === "Any alt ring worth a look?"), null, { timeout: 8000 });
  // The answer is said in order, from its first words, and a second hum that is no words changes nothing.
  await p.waitForFunction(() => (window.aloud ?? []).length > 1, null, { timeout: 25000 });
  if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT.replace(".png", "-talk.png") });
  assert.equal(await p.locator(".chat:not(.going) .bubble", { hasText: "Any alt ring" }).count(), 1);
  await p.click('.side [data-go="Dashboard"]');
  await p.waitForSelector(".stage > .talk");
  await p.click('.talk [aria-label="End"]');
  await p.waitForFunction(() => !document.querySelector(".talk"));
  await open(p, "thr_brief");
  await p.waitForSelector(".composer .mic");
});
await check("replies are read as they are written once that is on, and not before", { quick: 3, quiet: true }, async (p) => {
  await open(p, "thr_brief");
  await pause(600);
  await ask(p, "How are turns?");
  await p.waitForFunction(() => !window.andy.store.runs.some((r) => r.threadId === "thr_brief" && !r.endedAt), null, { timeout: 25000 });
  assert.equal(await p.evaluate(() => (window.aloud ?? []).length), 0);
  await p.click(".plus");
  await p.locator(".belt-row", { hasText: "Read replies aloud" }).getByRole("switch").click();
  await p.click(".plus");
  await pause(400);
  // Nothing that is already there is read.
  assert.equal(await p.evaluate(() => (window.aloud ?? []).length), 0);
  await ask(p, "And pages?");
  await p.waitForFunction(() => (window.aloud ?? []).length > 0, null, { timeout: 25000 });
});
await check("a sound for done, for needing you and for failing, and none for what you are watching", { quiet: true }, async (p) => {
  const end = (id, name, data) => p.evaluate(([id, name, data]) => {
    const { store } = window.andy, at = new Date().toISOString();
    store.runs.unshift({ id: "run_" + name + id, threadId: id, status: "running", title: "Work", startedAt: at, updatedAt: at, progress: [] });
    hear({ type: "run-event", runId: "run_" + name + id, name, data });
  }, [id, name, data ?? {}]);
  const rung = () => p.evaluate(() => (window.rung ?? []).join());
  await p.evaluate(() => { document.hasFocus = () => true; });
  await open(p, "thr_brief");
  await end("thr_brief", "run.completed");
  await pause(900);
  assert.equal(await rung(), "");
  await end("thr_deploy", "run.completed");
  await pause(500);
  assert.equal(await rung(), "done");
  // Two things at once make one sound, the more pressing.
  await end("thr_ring", "run.completed");
  await end("thr_brief", "run.failed", { error: { message: "It timed out." } });
  await pause(500);
  assert.equal(await rung(), "done,failed");
  await pause(1500);
  await end("thr_release", "approval.requested", { approval: { id: "a1", title: "Merge it?", status: "pending", choices: [] } });
  await pause(500);
  assert.equal(await rung(), "done,failed,needs");
  await p.keyboard.press("Control+,");
  await p.locator(".fact", { hasText: "When he is done" }).getByRole("switch").click();
  await p.keyboard.press("Escape");
  await end("thr_deploy", "run.failed");
  await pause(500);
  assert.equal(await rung(), "done,failed,needs");
});
await check("threads of the main chat sit under it until they are closed", { side: true }, async (p, fake) => {
  const order = () => p.evaluate(() => [...document.querySelectorAll(".side .main-tile, .side .thread")].slice(0, 3).map((n) => [n.dataset.id, Boolean(n.closest(".linked"))].join()));
  // Finished ones are one line until it is opened.
  assert.deepEqual((await order()).slice(0, 2), ["thr_main,false", "thr_going,true"]);
  assert.equal(await p.locator('.side [data-id="thr_done"]').count(), 0);
  assert.equal(await p.textContent(".main-tile small"), "3 need you, 2 working, 1 waiting on results");
  if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT.replace(".png", "-folded.png") });
  await p.click('.side [data-go="Finished"]');
  assert.deepEqual(await order(), ["thr_main,false", "thr_going,true", "thr_done,true"]);
  assert.equal(await p.locator('.side [data-id="thr_done"]').count(), 1);
  if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT.replace(".png", "-linked.png") });
  // Work that is going has nothing to press by mistake.
  assert.equal(await p.locator('.linked:has([data-id="thr_going"]) [aria-label="Close this thread"]').isVisible(), false);
  await p.hover('.side [data-id="thr_done"]');
  await p.click('.linked:has([data-id="thr_done"]) [aria-label="Close this thread"]');
  await p.waitForFunction(() => !document.querySelector('.side [data-id="thr_done"]'));
  await p.waitForFunction(() => document.querySelector(".toast")?.textContent.includes("Archived") ?? true);
  assert.equal(fake.seen.filter((s) => s.method === "PATCH" && s.path.endsWith("/threads/thr_done")).length, 1);
  // The whole group folds under the main chat, and a job that was put away still opens.
  await p.click('.side [aria-label="Hide the jobs"]');
  assert.equal(await p.locator(".side .linked").count(), 0);
  await p.click('.side [aria-label="Show the jobs"]');
  assert.equal(await p.locator('.side .linked [data-id="thr_going"]').count(), 1);
  await p.evaluate(() => window.andy.openThread("thr_done"));
  await p.waitForFunction(() => window.andy.store.selected === "thr_done");
});

await check("the main chat carries his desk, and a question is answered from there", { side: true }, async (p, fake) => {
  assert.equal(await p.locator('.side-mine .main-tile').innerText().then((t) => t.replaceAll("\n", " | ")), "Main | 3 need you, 2 working, 1 waiting on results");
  await open(p, "thr_main");
  await p.waitForSelector(".desk");
  assert.ok((await p.locator(".desk-line").innerText()).startsWith("Three things need you, two are working, one waiting on results, two finished"));
  assert.equal(await p.locator(".desk-body").isVisible(), false);
  // Folded, it covers nothing of the newest words.
  const clear = await p.evaluate(() => document.querySelector(".desk").getBoundingClientRect().bottom < [...document.querySelectorAll(".chat:not(.going) .composer")].at(-1).getBoundingClientRect().top);
  assert.ok(clear);
  await p.click(".desk-line");
  await p.waitForSelector(".desk-need");
  assert.equal(await p.locator(".desk-job").count(), 5);
  assert.equal(await p.locator(".desk .pips").first().getAttribute("aria-label"), "3 of 5 steps done");
  assert.deepEqual(await p.locator('.desk-need[data-id="thr_ring"] .pill').allInnerTexts(), ["Yes", "No", "Ask a question"]);
  assert.ok((await p.locator('.desk-need[data-id="thr_ring"]').innerText()).includes("It goes into the next game update."));
  assert.equal(await p.locator('.desk-need[data-id="thr_brief"] .pill').last().innerText(), "Something else");
  // One tap answers every plain question, and a finished job can be put away on the spot.
  assert.ok((await p.locator('.desk-job[data-id="thr_worker"]').innerText()).includes("Waiting for the next release. He looks again at"));
  assert.ok((await p.locator('.desk-over[data-id="thr_ring2"]').innerText()).includes("Yesterday"));
  if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT });
  await p.click('.desk-over[data-id="thr_ring2"] .pill:has-text("Archive")');
  await p.waitForFunction(() => document.querySelectorAll(".desk-over").length === 1);
  // The night shift is one switch at the foot of the list.
  await p.click('.desk-night[data-mode="ultra"] .toggle');
  await p.waitForFunction(() => document.querySelector(".desk-line").textContent.includes("ultra on"));
  assert.ok((await p.locator(".desk-line").innerText()).startsWith("Two are working"), "nothing asks any more");
  assert.equal(await p.evaluate(() => document.documentElement.dataset.glow), "soft");
  if (process.env.SHOT) { await pause(1100); await p.screenshot({ path: process.env.SHOT.replace(".png", "-ultra.png") }); }
  await p.click('.desk-night[data-mode="night"] .toggle');
  await p.waitForFunction(() => document.querySelector(".desk-line").textContent.includes("night shift on"));
  assert.equal(await p.locator('.desk-night[data-mode="night"] .toggle').getAttribute("aria-checked"), "true");
  await p.click('.desk-group .pill:has-text("Yes to all 2")');
  await p.waitForFunction(() => document.querySelectorAll(".desk-need").length === 1);
  assert.equal(await p.locator('.desk-need[data-id="thr_brief"]').count(), 1, "a choice is never guessed");
  await p.click(".desk-need .pill >> nth=1");
  await p.waitForFunction(() => !document.querySelector(".desk-need"));
  await pause(400);
  const sent = fake.seen.filter((s) => s.method === "POST" && s.path.endsWith("/threads/thr_brief/messages"));
  assert.equal(sent.length, 1);
  assert.equal(await p.locator(".nameplate b").innerText(), "Main chat");
  // What finished stays on the list until it is put away.
  await p.keyboard.press("Escape");
  assert.ok((await p.locator(".desk-line").innerText()).includes("one finished"));
  assert.equal(await p.locator(".desk-body").isVisible(), false);
});
await check("an idea can wait, and then it stays turned down", { side: true }, async (p, fake) => {
  await open(p, "thr_main");
  await p.waitForSelector(".next-job");
  await p.click('.next-job:has-text("Close four") .pill:has-text("Not now")');
  await p.waitForSelector('.next-job[data-later]');
  await p.waitForFunction(() => document.querySelectorAll(".next-job .pill").length === 3);
  await pause(200);
  assert.equal(fake.seen.filter((s) => s.method === "POST" && s.path.endsWith("/desk")).length, 1);
  await p.click('.next-job:has-text("Bank lending") .idea-words');
  assert.equal(await p.locator('.next-job:has-text("Bank lending") textarea').isVisible(), true);
});
await check("a conversation can be told to get moving from its menu", { side: true }, async (p, fake) => {
  await p.click('.side [data-id="thr_going"]', { button: "right" });
  await p.evaluate(() => window.hear({ type: "menu", id: window.lastMenu.find((m) => m.title === "Get this moving").id }));
  await p.waitForFunction(() => document.querySelector(".toast")?.textContent.includes("where he stands"));
  assert.equal(fake.seen.filter((s) => s.method === "POST" && s.path.endsWith("/threads/thr_going/commands")).length, 1);
});

await check("4.5 features: usage sheet, in-thread find, draft preview, archive undo, slash escape", {}, async (p) => {
  // Usage sheet opens via Ctrl+Shift+U and switches windows.
  await p.keyboard.press("Control+Shift+U");
  await p.waitForSelector('.sheet h2:has-text("Usage")');
  await p.waitForFunction(() => document.querySelector(".sheet").innerText.includes("82.0%"));
  const weekText = await p.locator(".sheet").innerText();
  assert.ok(weekText.includes("42K"));
  assert.ok(weekText.includes("Plan headroom"));
  assert.ok(weekText.includes("Models (7 days)"));
  await p.click('.sheet button[data-id="24h"]');
  await p.waitForFunction(() => document.querySelector(".sheet").innerText.includes("83.1%") && document.querySelector(".sheet").innerText.includes("6,400"));
  await p.keyboard.press("Escape");
  await pause(200);
  // Draft persists in sidebar preview and Escape dismisses slash menu without clearing draft.
  await open(p, "thr_brief");
  await p.waitForSelector('.chat:not(.going) .composer textarea');
  await p.fill('.chat:not(.going) .composer textarea', "/dep");
  await p.waitForSelector('.chat:not(.going) .palette .command');
  await p.keyboard.press("Escape");
  await pause(150);
  assert.equal(await p.inputValue('.chat:not(.going) .composer textarea'), "/dep");
  await p.fill('.chat:not(.going) .composer textarea', "Remember this draft");
  await open(p, "thr_pages");
  await p.waitForSelector('.chat:not(.going) [data-message="m_p4"]');
  await p.waitForFunction(() => document.querySelector('.side [data-id="thr_brief"]').innerText.includes("Draft: Remember this draft"));
  // In-thread find highlights matching message and closes on Escape.
  await p.keyboard.press("Control+f");
  await p.waitForSelector('.chat:not(.going) .find-bar:not([hidden])');
  await p.fill('.chat:not(.going) .find-bar input', "party page");
  await p.waitForSelector('.chat:not(.going) .find-hit');
  await p.keyboard.press("Escape");
  assert.equal(await p.locator('.chat:not(.going) .find-bar').isVisible(), false);
  // Archiving a chat offers Undo in the toast and restores it.
  await p.click('.side [data-id="thr_pages"]', { button: "right" });
  await p.evaluate(() => window.hear({ type: "menu", id: window.lastMenu.find((m) => m.title === "Archive").id }));
  await p.waitForSelector('.toast-act:has-text("Undo")');
  await p.click(".toast-act");
  await p.waitForSelector('.side [data-id="thr_pages"]');
});

// What it costs -----------------------------------------------------------------------------------
async function cost(name, options, before, during, ms) {
  if (!mine(name)) return;
  const fake = sample(options), url = await fake.start(), page = await browser.newPage({ viewport: { width: 1280, height: 820 } }), tools = await page.context().newCDPSession(page);
  await page.goto(url);
  await page.waitForSelector(".composer");
  await before(page);
  await tools.send("Performance.enable");
  const read = async () => Object.fromEntries((await tools.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
  await page.evaluate(() => { window.steps = []; window.long = 0; new PerformanceObserver((l) => { window.long += l.getEntries().length; }).observe({ entryTypes: ["longtask"] }); });
  const a = await read(), began = Date.now();
  await during(page);
  await pause(ms);
  const b = await read(), wall = (Date.now() - began) / 1000, part = (n) => ((b[n] - a[n]) * 1000 / wall).toFixed(1);
  console.log(`cost ${name}: ${part("ScriptDuration")} ms script, ${part("RecalcStyleDuration")} ms style, ${part("LayoutDuration")} ms layout, ${part("TaskDuration")} ms main thread in all, for each second; ${await page.evaluate(() => window.long)} long tasks; ${(b.JSHeapUsedSize / 1e6).toFixed(1)} MB heap; ${b.Nodes} nodes`);
  await page.close();
  await fake.stop();
}
await cost("at rest, nothing running", {}, async (p) => { await p.evaluate(() => { window.andy.store.runs.length = 0; window.andy.goTo("dashboard"); }); await pause(24_000); }, async () => {}, 5000);
await cost("writing a long reply in a 300 message chat", { long: 300 }, async (p) => { await open(p, "thr_long"); await pause(1500); await ask(p, "Tell me the long version"); await p.waitForSelector(".working"); await pause(7500); }, async () => {}, 6000);
await cost("six agents at work, twenty steps a second", { long: 300 }, async (p) => {
  await open(p, "thr_long");
  await p.evaluate(() => {
    const { store } = window.andy, at = new Date().toISOString();
    for (let i = 0; i < 6; i++) {
      store.threads.push({ id: "thr_b" + i, title: "Busy job " + i, preview: "", updatedAt: at, parentThreadId: "thr_main" });
      store.runs.push({ id: "run_b" + i, threadId: "thr_b" + i, status: "running", title: "Busy", startedAt: at, updatedAt: at, progress: [] });
    }
    let n = 0;
    window.busy = setInterval(() => { const i = n++ % 6; window.hear({ type: "run-event", runId: "run_b" + i, name: "run.progress", data: { step: { id: "s" + n, label: "Reading file " + n, state: "running" } } }); }, 50);
  });
  await pause(1500);
}, async () => {}, 6000);
await cost("scrolling 300 messages", { long: 300 }, async (p) => { await open(p, "thr_long"); await pause(1800); await p.mouse.move(800, 400); }, async (p) => { for (let i = 0; i < 60; i++) { await p.mouse.wheel(0, -400); await pause(16); } }, 300);
await browser.close();
rmSync(HEARD, { force: true });
if (failed) process.exit(1);
