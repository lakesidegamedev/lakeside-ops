// A pretend Andy with invented people and numbers, for building and testing
// the window without a real server. Listens on this computer only.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

// The real app only sends what is on this list, so a request it would refuse is refused here too.
const ROUTES = readFileSync(new URL("../core/src/routes.rs", import.meta.url), "utf8").split("\n").filter((l) => l.startsWith('    ("')).map((l) => l.split('"')).map((p) => [p[1], p[3].split("/").slice(3)]);
const OWN_PATH = new Set(["pair", "media", "auth", "desktop", "approvals", "voice", "tools"]);
const listed = (method, parts) => OWN_PATH.has(parts[0]) || ROUTES.some(([verb, shape]) => verb === method && shape.length === parts.length && shape.every((want, i) => want === ":id" || want === parts[i]));
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "out");
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
const fence = (kind, value) => "```" + kind + "\n" + JSON.stringify(value) + "\n```";

const NAMES = [
  { name: "Morgan Testwell", kind: "player", id: "p1", country: "US", countryName: "United States", state: "Ohio", party: "Example Party", discord: { id: "100000000000000001", name: "morgan.test" } },
  { name: "Riley Sampleton", kind: "player", id: "p2", country: "US", countryName: "United States", discord: { id: "100000000000000002", name: "riley" } },
  { name: "Jordan Placeholder", kind: "player", id: "p3", country: "CA", countryName: "Canada", banned: true },
  { name: "Example Tool Works", kind: "company", id: "c1", ticker: "EXTW", price: 41.27, country: "US", countryName: "United States", head: "Morgan Testwell" }
];
const BRIEF = ["Turns are quicker than last week, and one release needs you.",
  fence("stats", [{ label: "Turn time", value: "39 s", change: "-6 s", good: true }, { label: "Players today", value: "412", change: "+8%", good: true }]),
  fence("chart", { type: "line", title: "Turn time this week", unit: "s", x: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"], series: [{ name: "Turn time", values: [47, 45, 46, 44, 41, 40, 39] }], target: 45, note: "Under the 45 second goal since Thursday." }),
  "The overnight backup check passed.", fence("ask", { question: "Which one first?", options: ["Review the release", "Go through tickets"], multi: false })].join("\n\n");
const RING = ["**One pair needs a look: Morgan Testwell and Riley Sampleton share a device.** They are both in the United States and own shares in Example Tool Works.",
  fence("people", [{ who: ["Morgan Testwell", "Riley Sampleton"], detail: "Same device and browser. Six logins within 15 minutes.", value: "99.7%", tone: "bad" }, { who: ["Jordan Placeholder"], detail: "Matched to a banned account.", value: "98%", tone: "warn" }]),
  fence("next", ["Pull their login history", { do: "audit", label: "Look for more pairs", say: "Go through every account made this week and look for more pairs on one device." }, { do: "watch", label: "Watch the pair for a week" }])].join("\n\n");
const DELETE = ["**Riley can delete the account now.** The button was failing because an old sale was still open, and that sale has closed.",
  fence("message", { to: "Riley Sampleton", reason: "Could not delete the account. It works now.", text: "Hi Riley, it's the studio. Deleting your account failed the other day because of a fault on our side. It's fixed, so you can go ahead whenever you like. Sorry for the trouble." }),
  fence("next", ["Check nobody else is stuck", "Watch for it for a week"])].join("\n\n");
const TABLE = ["Here is how the three busiest pages compare.", "| Page | Visits | Load time |\n| --- | --- | --- |\n| Company | 18,204 | 0.6 s |\n| Elections | 9,310 | 0.8 s |\n| Party | 4,120 | 1.9 s |",
  "The party page is slowest because it asks for every member at once. I would load the first fifty:", "```js\nconst members = await party.members({ limit: 50 });\nrender(members);\n```", "1. Ship the smaller list\n2. Watch the load time for a day\n3. Do the same on the company page"].join("\n\n");
const LONG = Array.from({ length: 14 }, (_, i) => `**Part ${i + 1}.** The turn spent most of its time working out party money, because it asked for every member of every party one by one. Asking once for all of them brings the same numbers back in a fraction of the time.\n\n- Before: ${40 + i} seconds\n- After: ${9 + (i % 4)} seconds`).join("\n\n");
const PLAIN = "I checked the current state. Nothing else needs your approval right now, and I will report the next step here.";

const step = (id, label, state = "done", more = {}) => ({ id, label, state, ...more });
const person = (id, role, text, minutes, more = {}) => ({ id, role, text, createdAt: ago(minutes), status: "final", names: [], ...more });
const LEVELS = [["low", "Low", "deepseek-v4-flash"], ["medium", "Medium", "deepseek-v4-flash"], ["medium_high", "Medium high", "gemini-helium", "claude-sonnet-5.6"], ["high", "High", "gemini-helium", "claude-sonnet-5.6"], ["max", "Max", "claude-opus-5.6", "gemini-4-neon"]].map(([id, name, ...models]) => ({ id, name, model: models[0], models, reasoning: id }));
const MODELS = { current: { provider: "gemini", model: "gemini-4-hydrogen" }, levels: LEVELS, providers: [
  { slug: "google", name: "Google", models: ["gemini-4-hydrogen", "gemini-4-flash", "gemini-4-pro"] }, { slug: "anthropic", name: "Anthropic", models: ["claude-opus-5.6", "claude-sonnet-5.6", "claude-haiku-5"] },
  { slug: "openai", name: "OpenAI", models: ["gpt-6", "gpt-6-mini"] },
  { slug: "ollama-cloud", name: "Ollama Cloud", models: ["deepseek-v4-pro", "deepseek-v4-flash", "qwen3.5-coder", "kimi-k3", "glm-5", "minimax-m3", "mistral-large-3", "llama-5-70b"] }] };
const COMMANDS = [["goal", "target", "Set a goal and keep working until it is met", "goal"], ["tickets", "ticket", "Go through open support tickets", ""], ["deploy", "shippingbox", "Check what is live", ""], ["branch", "arrow.triangle.branch", "Continue in a copy of this conversation", "optional name"], ["retry", "arrow.clockwise", "Try the last message again", ""], ["compress", "archivebox", "Shorten what Andy remembers of this conversation", ""], ["reasoning", "brain", "How long Andy thinks", "level", ["low", "medium", "high"]], ["stop", "stop", "Stop what Andy is doing", ""], ["nudge", "hand.tap", "Get stalled work moving, or ask for an update", ""]].map(([name, icon, description, argHint, choices = []]) => ({ name, icon, description, argHint, choices }));

export function sample({ long = 0, quick = 1, quiet = false, as = "owner", side = false } = {}) {
  const token = "sample-token-for-tests-only", seen = [];
  const threads = [
    { id: "thr_turn", title: "Turn health check", preview: "Check why the last turn paused.", updatedAt: ago(1), effort: { mode: "auto" }, goal: { threadId: "thr_turn", objective: "Find why the last turn paused and verify worker health", status: "active", turnsUsed: 1, maxTurns: 10, subgoals: [{ id: "g1", text: "Inspect last turn record", done: true }, { id: "g2", text: "Confirm worker log and retry state", done: false }] } },
    { id: "thr_release", title: "Release readiness", preview: "The website change is live. The worker deploy is still pending.", updatedAt: ago(2) },
    { id: "thr_worker_sub", title: "Worker queue check", preview: "Checking worker backlog and retry timing separately.", updatedAt: ago(4), parentThreadId: "thr_release" },
    { id: "thr_brief", title: "Morning brief", preview: "Turns are quicker than last week, and one release needs you.", updatedAt: ago(24) },
    { id: "thr_deploy", title: "Worker deploy check", preview: "The deploy check timed out before it could confirm the build.", updatedAt: ago(56) },
    { id: "thr_ring", title: "Shared devices", preview: "One pair needs a look.", updatedAt: ago(1500) },
    { id: "thr_pages", title: "Slow pages", preview: "The party page is slowest.", updatedAt: ago(2900) }
  ];
  const messages = {
    thr_turn: [person("m_t1", "owner", "Check why the last turn paused.", 1)],
    thr_release: [person("m_r1", "owner", "Which part of the fix is live?", 9), person("m_r2", "andy", "The website change is live. The worker deploy is still pending, so I have not marked the fix fully live yet.", 8, { runId: "run_waiting" })],
    thr_worker_sub: [], thr_brief: [person("m_b1", "owner", "What needs attention today?", 28), person("m_b2", "andy", BRIEF, 24, { runId: "run_brief" })],
    thr_deploy: [person("m_d1", "owner", "Verify the worker deploy.", 60), person("m_d2", "andy", "The deploy check timed out before it could confirm the worker build. I did not mark the deploy as verified.", 56, { runId: "run_failed", status: "failed" })],
    thr_ring: [person("m_a1", "owner", "Any alt ring worth a look?", 1505), person("m_a2", "andy", RING, 1500, { names: NAMES }), person("m_a3", "owner", "Did Riley manage to delete the account?", 1490), person("m_a4", "andy", DELETE, 1488, { names: NAMES })],
    thr_pages: [person("m_p1", "owner", "Which pages are slow?", 2905), person("m_p2", "andy", BRIEF, 2904), person("m_p3", "owner", "Go through tickets", 2903), person("m_p4", "andy", TABLE, 2900)]
  };
  if (long) { threads.push({ id: "thr_long", title: "A very long conversation", preview: PLAIN, updatedAt: ago(4000) }); messages.thr_long = Array.from({ length: long }, (_, i) => person("m_l" + i, i % 2 ? "andy" : "owner", i % 2 ? [PLAIN, TABLE, LONG.slice(0, 1400), BRIEF][(i >> 1) % 4] : `Question ${i / 2 + 1}: how did that go?`, 5000 - i)); }
  let watches = [], desk = { needs: [], working: [], finished: [], since: null, later: [] };
  if (side) {
    threads.push({ id: "thr_main", title: "Main chat", main: true, preview: "The runoff pages are fixed.", updatedAt: ago(0.5) }, { id: "thr_done", title: "Runoff pages", preview: "Fixed.", updatedAt: ago(30), parentThreadId: "thr_main", card: "run_1:1", job: "done" }, { id: "thr_going", title: "Bond payouts", preview: "Checking the last payment.", updatedAt: ago(1), parentThreadId: "thr_main", card: "run_1:2", job: "working" });
    messages.thr_going = [person("m_g1", "owner", "Check the bond payouts", 1)];
    messages.thr_main = [person("m_s1", "andy", fence("report", { thread: "thr_done", title: "Runoff pages", state: "done", line: "Fixed in [the pull request](https://example.com/1) and checked" }), 30), person("m_s2", "andy", fence("report", { thread: "thr_brief", title: "Party money", state: "done", line: "Merged, and waiting for the next release" }), 20),
      person("m_s3", "owner", "Work out why banks stopped lending", 3), person("m_s4", "andy", "This needs a few turns of checking, so it deserves its own thread.\n\n" + fence("thread", { title: "Bank lending", goal: "Find out why banks stopped lending this week, fix the cause and check it on the next two turns.", effort: "high" }) + "\n\n" + fence("thread", { title: "Close four answered tickets", goal: "Close the four tickets nobody has replied to since they were answered.", why: "Nobody has replied in two hours." }), 2)];
    desk = { since: ago(95), later: [], needs: [{ kind: "question", id: "thr_brief", threadId: "thr_brief", title: "Old household money", text: "Convert the old currency one for one, or at the rate from the day it changed?", options: ["One for one", "That day's rate", "Show me both"], choices: [], asked: "m_b2" }, { kind: "question", id: "thr_ring", threadId: "thr_ring", title: "Party page speed", text: "Merge the faster party page?", about: "Party pages take about four seconds to open today. I would pick Yes: it is tested and easy to undo.", options: ["Yes", "No"], choices: [{ label: "Yes", detail: "It goes into the next game update." }, { label: "No", detail: "The draft stays open." }], asked: "m_a4" }], night: { on: false, working: false, away: 0 }, ultra: { on: false },
      working: [{ threadId: "thr_going", title: "Bond payouts", line: "Checking the last payment", done: 3, total: 5, startedAt: ago(12), state: "working" }, { threadId: "thr_turn", title: "Treasury step review", line: "A second reader is trying to break the fix", done: 1, total: 3, startedAt: ago(4), state: "working" }, { threadId: "thr_worker", title: "Old bond prices", line: "Waiting for the next release", waits: "Waiting for the next release", since: ago(26), nextAt: ago(-34), done: 0, total: 0, startedAt: null, state: "resting" }],
      finished: [{ threadId: "thr_done", title: "Runoff pages", line: "Fixed and checked", state: "done", at: ago(30) }], ready: [], over: [{ threadId: "thr_done", title: "Runoff pages", line: "Fixed and checked", state: "done", at: ago(30), new: true }, { threadId: "thr_ring2", title: "Map colours", line: "Live since the last release", state: "done", at: ago(1440), new: false }] };
    desk.needs.push({ kind: "question", id: "thr_night", threadId: "thr_night", title: "Overnight: slow vote page", text: "Ship the quicker vote page?", about: "", options: ["Yes", "No"], choices: [{ label: "Yes", detail: "It goes live for players with the next release." }, { label: "No", detail: "It stays a draft." }], asked: "m_n1" });
    for (const need of desk.needs) Object.assign(need, { at: ago(75), plain: need.options[0] === "Yes" });
    watches = [{ id: "wch_1", threadId: "thr_brief", parentThreadId: "thr_main", title: "Waiting for the release", state: "watching", line: "", steps: [{ key: "a", label: "Checks running", state: "now" }], startedAt: ago(20) }, { id: "wch_2", threadId: "thr_pages", parentThreadId: "thr_main", title: "Party page speed", state: "watching", steps: [{ key: "a", label: "Looking again tomorrow", state: "now" }], startedAt: ago(15) }];
  }
  const choices = [{ id: "approve", label: "Approve", style: "primary", requiresUnlock: true }, { id: "reject", label: "Reject", style: "destructive" }];
  const approval = { id: "apr_release", runId: "run_waiting", threadId: "thr_release", revision: 1, title: "Merge PR #1234 into development?", summary: "Merges the exact tested revision after required checks pass. This does not deploy to production.", target: { label: "example/project#1234" }, choices, status: "pending", createdAt: ago(7) };
  const runs = [
    { id: "run_running", threadId: "thr_turn", status: "running", title: "Check why the last turn paused", startedAt: ago(1), updatedAt: ago(0), route: { level: "high", model: "gemini-4-hydrogen" }, note: "Checking what stopped the last turn before it finished…", progress: [step("s0", "Reading how the last turn ended"), step("s1", "The turn did finish, but it stopped for four minutes while working out party money. I'm checking what it was waiting for.", "done", { kind: "update", names: [] }), step("s2", "Comparing it with the turns before"), step("s3", "Checking the worker log", "running")] },
    { id: "run_waiting", threadId: "thr_release", status: "waiting", title: "Release readiness check", startedAt: ago(9), updatedAt: ago(2), progress: [step("r1", "Checking which build is live"), step("r2", "Comparing the website and worker deploys")], approval },
    { id: "run_brief", threadId: "thr_brief", status: "done", title: "Morning brief", startedAt: ago(28), updatedAt: ago(24), endedAt: ago(24), progress: [step("b1", "Checked overnight activity"), step("b2", "Read the turn record")] },
    { id: "run_failed", threadId: "thr_deploy", status: "failed", title: "Verify the worker deploy", startedAt: ago(60), updatedAt: ago(56), endedAt: ago(56), error: { message: "The deploy check timed out before it could confirm the worker build." }, progress: [step("d1", "Checking the live worker build", "failed")] }
  ];
  if (side) runs.push({ id: "run_going", threadId: "thr_going", status: "running", title: "Bond payouts", startedAt: ago(1), updatedAt: ago(0), progress: [step("g1", "Checking the last payment", "running")] });
  if (quiet) runs.splice(0, 2);
  let alerts = [
    { id: "al_1", kind: "sentry", severity: "critical", title: "New error group: Checkout timeout", summary: "7 events in the last hour. Most affected players never reach the payment step.", targetLabel: "EX-123", actionLabel: "Open the report", actionUrl: "https://example.com/issues/123", prompt: "Investigate EX-123 (Checkout timeout) and report the cause.", createdAt: ago(12), updatedAt: ago(12) },
    { id: "al_2", kind: "deploy", severity: "warning", title: "Worker is one build behind", summary: "The website updated 40 minutes ago. The worker has not picked it up.", targetLabel: "worker", prompt: "Check why the worker is one build behind.", createdAt: ago(41), updatedAt: ago(38) }
  ];
  let widgets = [
    { id: "wid_players", title: "Players today", size: "small", accent: "mint", symbol: "person.2", ask: "How many people played today?", blocks: [{ type: "figure", value: "412", label: "Up on yesterday", change: "+8%", good: true }] },
    { id: "wid_disk", title: "Disk used", size: "small", accent: "violet", symbol: "internaldrive", ask: "", blocks: [{ type: "progress", style: "ring", value: 0.62, label: "", detail: "" }] },
    { id: "wid_turns", title: "Turn times", size: "medium", accent: "blue", symbol: "clock", ask: "How have turns been running?", blocks: [{ type: "figure", value: "39 s", label: "", change: "4 s faster", good: true }, { type: "chart", style: "area", unit: "s", x: ["2 AM", "4 AM", "6 AM", "8 AM", "10 AM", "12 PM", "2 PM", "4 PM", "6 PM", "8 PM"], series: [{ name: "Turn time", values: [41, 40, 43, 45, 44, 41, 46, 42, 40, 39] }] }] },
    { id: "wid_tickets", title: "Waiting on us", size: "medium", accent: "amber", symbol: "ticket", ask: "Which tickets need an answer?", blocks: [{ type: "list", empty: "No open tickets", items: [{ title: "Bond payout not showing", detail: "Checking the last payment", value: "3h", tone: "warn" }, { title: "Party page is blank on iPad", detail: "New", value: "5h" }] }] },
    { id: "wid_health", title: "Game health", size: "large", accent: "coral", symbol: "waveform.path.ecg", ask: "", blocks: [{ type: "status", items: [{ label: "Website", tone: "good", detail: "Quick" }, { label: "Turns", tone: "good", detail: "On time" }, { label: "Backups", tone: "warn", detail: "9h old" }] }, { type: "text", text: "Everything players touch is fine.", quiet: true }] }
  ].map((w) => ({ ...w, updatedAt: ago(3) }));

  const lines = new Map(), events = new Map(), notes = new Map();
  let serial = 0, down = false;
  function tellRun(id, name, data) {
    const list = events.get(id) ?? [];
    events.set(id, list);
    const event = { id: String(list.length + 1), name, data: { ...data, at: new Date().toISOString() } };
    list.push(event);
    for (const out of lines.get(id) ?? []) write(out, event);
  }
  const write = (out, e) => out.write(`id: ${e.id}\nevent: ${e.name}\ndata: ${JSON.stringify(e.data)}\n\n`);
  const over = (id) => { for (const out of lines.get(id) ?? []) out.end("event: done\ndata: {}\n\n"); lines.delete(id); };

  async function answer(run, prompt) {
    const low = prompt.toLowerCase(), hard = low.includes("alt ring") || low.includes("long"), stopped = () => run.status === "cancelled";
    const nap = (ms) => wait(ms / quick);
    const progress = (id, label, state = "running") => { const s = step(`${run.id}_${id}`, label, state); const at = run.progress.findIndex((x) => x.id === s.id); if (at < 0) run.progress.push(s); else run.progress[at] = s; tellRun(run.id, "run.progress", { step: s }); };
    const note = (words) => { run.note = words; tellRun(run.id, "run.note", { note: words }); };
    const write = async (words, pause = 26) => { const messageId = `msg_a${++serial}`; tellRun(run.id, "message.started", { messageId }); for (let i = 0; i < words.length && !stopped(); i += 7) { tellRun(run.id, "message.delta", { messageId, delta: words.slice(i, i + 7) }); await nap(pause); } return messageId; };
    await nap(120);
    if (stopped()) return;
    run.status = "running";
    tellRun(run.id, "run.started", { route: run.route });
    note(hard ? "Looking for accounts that share a device…" : "Looking at what is running right now…");
    progress("a", hard ? "Looking up shared devices" : "Checking what is live"); await nap(900);
    progress("a", hard ? "Looking up shared devices" : "Checking what is live", "done");
    progress("b", "Reading the last day of activity"); await nap(700); progress("b", "Reading the last day of activity", "done");
    if (hard) {
      const words = "Two accounts use the same device. I'm checking when they log in before I call it.", messageId = await write(words);
      if (stopped()) return;
      const said = step(`${run.id}_say`, words, "done", { kind: "update", names: [] });
      run.progress.push(said);
      tellRun(run.id, "run.update", { messageId, step: said });
      note("Comparing when both accounts log in…");
      progress("c", "Comparing login times"); await nap(1400); progress("c", "Comparing login times", "done");
      progress("d", "Checking for shared trades"); await nap(1000); progress("d", "Checking for shared trades", "done");
    }
    if (stopped()) return;
    const text = low.includes("alt ring") ? RING : low.includes("delete") ? DELETE : low.includes("long") ? LONG : low.includes("slow") ? TABLE : low.includes("today") ? BRIEF : PLAIN;
    const messageId = await write(text, low.includes("long") ? 12 : 22);
    if (stopped()) return;
    messages[run.threadId].push(person(messageId, "andy", text, 0, { runId: run.id, names: NAMES.filter((n) => text.includes(n.name)) }));
    tellRun(run.id, "message.completed", { messageId, text, status: "final", names: NAMES.filter((n) => text.includes(n.name)) });
    Object.assign(run, { status: "done", endedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), note: null });
    tellRun(run.id, "run.completed", { messageId });
    over(run.id);
  }
  function ask(threadId, text) {
    const low = text.toLowerCase(), route = low.includes("alt ring") || low.includes("long") ? { level: "high", model: "claude-sonnet-5.6" } : { level: "medium", model: "gemini-4-flash" };
    const message = person(`msg_o${++serial}`, "owner", text, 0), run = { id: `run_${++serial}`, threadId, status: "queued", title: text.slice(0, 80), startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), progress: [], route };
    (messages[threadId] ??= []).push(message);
    runs.unshift(run);
    const thread = threads.find((t) => t.id === threadId);
    Object.assign(thread, { preview: text.slice(0, 120), updatedAt: run.updatedAt });
    answer(run, text);
    return { message, run };
  }

  // The Workboard: one step waiting, one already decided on Discord, and one thread with someone else.
  const crew = [{ id: "owner", name: "Sam Sample", tier: "owner", avatarUrl: null }, { id: "usr_1", name: "Morgan Testwell", tier: "developer", avatarUrl: null }, { id: "usr_2", name: "Riley Sampleton", tier: "creator", avatarUrl: null }];
  const post = { kind: "discord", label: "#dev-bot", url: "https://discord.com/channels/1/2/3" }, app = (who, seen) => ({ kind: "app", person: who, seen });
  const shared = [{ id: "brd_1", title: "Runoff pages for Russia", decisionId: null, createdBy: "owner", members: ["owner", "usr_1"], updatedAt: ago(12), working: false, unread: true, last: { author: "usr_1", text: "The first round page links to the runoff now." } }];
  const said = { brd_1: [{ id: "1", author: "owner", text: "Can you look at the runoff pages?", at: ago(40) }, { id: "2", author: "usr_1", text: "The first round page links to the runoff now.", at: ago(12) }] };
  const whole = (id) => ({ thread: shared.find((t) => t.id === id), posts: said[id] });
  let shares = ["usr_1"];
  const board = () => ({ me: "owner", people: crew, threads: shared, decisions: [
    { ...approval, ...(runs.find((r) => r.id === "run_waiting")?.approval ?? {}), studio: true, places: [app("owner", true), ...shares.map((who) => app(who, false)), post], decidedBy: null, decidedAt: null, sharedWith: shares, canDecide: runs.find((r) => r.id === "run_waiting")?.approval?.status === "pending" },
    { ...approval, id: "apr_old", runId: "ext_old", title: "Release the latest game update", status: "approved", why: "It carries what you asked for: Bank lending.", undo: "Say: take back the last release.", jobThreadId: "thr_brief", studio: true, places: [app("owner", true), app("usr_1", true), post], decidedBy: { person: "usr_1", name: "Morgan Testwell", avatarUrl: null, where: "discord" }, decidedAt: ago(95), sharedWith: [], canDecide: false }] });

  const guests = {}, roster = (id) => ({ items: guests[id] ?? threads.find((t) => t.id === id).people ?? [], yours: threads.find((t) => t.id === id).yourRole === "owner", you: as === "owner" ? "owner" : "usr_2", roles: ["read", "creator", "editor"], available: crew.filter((c) => c.id !== "owner" && !(guests[id] ?? []).some((g) => g.id === c.id)).map(({ id: who, name }) => ({ id: who, name })) });
  for (const one of threads) one.yourRole = "owner";
  if (as !== "owner") {
    // Someone else's window: a chat of their own, one they may write in and one they may only read.
    const mine = [{ id: "usr_2", name: "Riley Sampleton", role: "creator" }], from = "Sam Sample";
    threads.splice(0, threads.length, { id: "thr_ring", title: "Story ideas", preview: "Three close races.", updatedAt: ago(5), yourRole: "owner", people: [], shared: false },
      { id: "thr_pages", title: "Slow pages", preview: "The party page is slowest.", updatedAt: ago(9), yourRole: "creator", people: mine, shared: true, from },
      { id: "thr_brief", title: "Morning brief", preview: "Turns are quicker.", updatedAt: ago(24), yourRole: "read", people: [{ ...mine[0], role: "read" }], shared: true, from });
    for (const id of ["thr_pages", "thr_brief"]) for (const m of messages[id]) if (m.role === "owner") m.author = from;
    runs.length = 0;
  }
  const problem = (status, code, message) => ({ status, value: { error: { code, message } } });
  function route(method, parts, query, body, key) {
    const [kind, id, what] = parts, thread = threads.find((t) => t.id === id), run = runs.find((r) => r.id === id), widget = widgets.find((w) => w.id === id);
    const at = `${method} ${kind}${id && !["order", "dismiss", "speech", "link", "revoke"].includes(id) ? "/:id" : id ? "/" + id : ""}${what ? "/" + what : ""}`;
    switch (at) {
      case "GET me": return { device: { id: "dev_1", name: "Sample computer" }, server: { name: "Andy", apiVersion: 1 }, capabilities: { chat: true, board: true, speech: true, listen: true, fullAccess: true, attachments: true, steer: true, dashboard: true, names: true, effort: true, playerMessages: true, ...(side ? { mainChat: true, watches: true, threadOrder: true, desk: true } : {}), ...(as === "owner" ? { alerts: true, commands: true, models: true, fork: true, goals: true, desktop: true, approvals: true, people: true } : { people: true, fullAccess: false, dashboard: false, speech: false, playerMessages: false }) }, tier: as, owner: { displayName: as === "owner" ? "Sam Sample" : "Riley Sampleton" }, alerts: { enabled: as === "owner" } };
      case "GET threads": return { items: threads.filter((t) => !t.archived), nextCursor: null };
      case "POST threads": { const made = { id: `thr_${++serial}`, title: body.title || "New conversation", yourRole: "owner", preview: "", updatedAt: new Date().toISOString(), effort: { mode: "auto" }, fullAccess: Boolean(body.fullAccess) }; threads.unshift(made); messages[made.id] = []; return made; }
      case "GET threads/:id/people": return roster(id);
      case "PUT threads/:id/people": case "DELETE threads/:id/people": {
        const list = (guests[id] ??= []), at = list.findIndex((one) => one.id === parts[3]);
        if (method === "DELETE") list.splice(at, 1); else if (at >= 0) list[at].role = body.role; else list.push({ id: parts[3], name: crew.find((c) => c.id === parts[3]).name, role: body.role });
        Object.assign(thread, { people: list, shared: list.length > 0 });
        return roster(id);
      }
      case "PUT threads/order": for (const one of threads) { const at = body.ids.indexOf(one.id); one.pinned = at < 0 ? null : at; } return { items: threads.filter((t) => t.pinned != null) };
      case "GET threads/:id": return thread ?? problem(404, "not_found", "That conversation is gone.");
      case "PATCH threads/:id": { const { effort, ...rest } = body; Object.assign(thread, rest, effort ? { effort: { mode: effort } } : {}); return thread; }
      case "POST threads/:id/fork": { const made = { id: `thr_${++serial}`, title: body.title, preview: "", updatedAt: new Date().toISOString(), parentThreadId: id }; threads.unshift(made); messages[made.id] = body.copyHistory ? [...messages[id]] : []; return { thread: made, ...(body.prompt ? ask(made.id, body.prompt) : {}) }; }
      case "POST threads/:id/cards": { const made = { id: `thr_${++serial}`, title: body.title, preview: body.goal, updatedAt: new Date().toISOString(), parentThreadId: id, card: body.card }; threads.unshift(made); messages[made.id] = []; return { thread: made, run: ask(made.id, body.goal).run }; }
      case "GET watches": return { items: watches };
      case "GET desk": return desk;
      case "POST desk": if (body.seen) desk = { ...desk, finished: [] }; for (const mode of ["night", "ultra"]) if (body[mode] != null) desk = { ...desk, [mode]: { on: body[mode] } }; if (body.ultra != null) desk = body.ultra ? { ...desk, ready: [...desk.ready, ...desk.needs], needs: [] } : { ...desk, needs: [...desk.needs, ...desk.ready], ready: [] }; if (body.archive) desk = { ...desk, over: desk.over.filter((j) => !body.archive.includes(j.threadId)) }; if (body.yes) { const ids = body.yes.map((one) => one.id), keep = (n) => !ids.includes(n.id); desk = { ...desk, needs: desk.needs.filter(keep), ready: desk.ready.filter(keep), missed: 0 }; } if (body.close) desk = { ...desk, needs: desk.needs.filter((n) => n.threadId !== body.close) }; if (body.later) desk = { ...desk, later: [...desk.later, body.later] }; return desk;
      case "POST threads/:id/commands": return body.input === "/retry" ? { action: "started_run", summary: "Trying again", ...ask(id, "Try that again.") } : body.input === "/nudge" ? { kind: "steered", summary: "Asked Andy where he stands" } : { action: "done", summary: "Done" };
      case "GET threads/:id/messages": { const all = messages[id] ?? [], end = query.get("before") ? all.findIndex((m) => m.id === query.get("before")) : all.length, start = Math.max(0, end - Number(query.get("limit") ?? 50)); return { items: all.slice(start, end), nextCursor: start > 0 ? all[start].id : null }; }
      case "POST threads/:id/messages": return ask(id, body.text);
      case "GET commands": return as === "owner" ? { items: COMMANDS } : problem(404, "not_found", "Not found.");
      case "GET models": return as === "owner" ? MODELS : problem(404, "not_found", "Not found.");
      case "GET usage": return {
        windows: {
          "24h": { turns: 18, inputTokens: 142000, outputTokens: 19400, cachedTokens: 118000, cacheHitPct: 83.1, p50Seconds: 11.4, p90Seconds: 29.8, listPriceUsd: 0.94, unpricedTurns: 0, failedTurns: 0 },
          "7d": { turns: 112, inputTokens: 890000, outputTokens: 134000, cachedTokens: 730000, cacheHitPct: 82.0, p50Seconds: 13.1, p90Seconds: 41.2, listPriceUsd: 6.12, unpricedTurns: 0, failedTurns: 2 }
        },
        models: [
          { provider: "ollama-cloud", model: "deepseek-v4.1-flash", turns: 70, inputTokens: 540000, outputTokens: 80000, cachedTokens: 465000, cacheHitPct: 86.2, p50Seconds: 10.4, p90Seconds: 28.0, listPriceUsd: 2.1, unpricedTurns: 0, failedTurns: 1 },
          { provider: "claude", model: "claude-sonnet-5.6", turns: 42, inputTokens: 350000, outputTokens: 54000, cachedTokens: 265000, cacheHitPct: 76.5, p50Seconds: 18.8, p90Seconds: 49.0, listPriceUsd: 4.02, unpricedTurns: 0, failedTurns: 1 }
        ],
        quotas: [
          { provider: "claude", period: "weekly", usedPct: 44.5, remainingPct: 55.5, resetsAt: null, source: "reported", readAt: Date.now() / 1000, state: "open" }
        ],
        everywhere: {
          windows: {
            "24h": { calls: 24, inputTokens: 150000, outputTokens: 21000, cachedTokens: 120000, compressionTokens: 6400 },
            "7d": { calls: 150, inputTokens: 960000, outputTokens: 145000, cachedTokens: 750000, compressionTokens: 42000 }
          },
          compressionTokens: 42000
        },
        note: "Prices are public list prices, used to compare models. The studio pays flat plans."
      };
      case "GET search": {
        const q = (query.get("q") || "").trim().toLowerCase(), tid = (query.get("threadId") || "").trim();
        if (!q) return { items: [], words: [], more: false };
        const pool = tid ? [[tid, messages[tid] ?? []]] : Object.entries(messages);
        const items = [];
        for (const [threadId, list] of pool) for (const m of list) if ((m.text ?? "").toLowerCase().includes(q)) items.push({ kind: "message", threadId, messageId: m.id, snippet: m.text.slice(0, 120) });
        return { items: items.slice(0, Number(query.get("limit") ?? 25)), words: q.split(" ").filter(Boolean), more: false };
      }
      case "GET runs": return { items: query.get("status") === "active" ? runs.filter((r) => !r.endedAt) : runs };
      case "GET runs/:id": return run ?? problem(404, "not_found", "That run is gone.");
      case "POST runs/:id/stop": run.status = "cancelled"; run.endedAt = new Date().toISOString(); tellRun(id, "run.cancelled", {}); over(id); return run;
      case "POST runs/:id/steer": return { accepted: true };
      case "GET alerts": return as === "owner" ? { items: alerts } : problem(404, "not_found", "Not found.");
      case "POST alerts/dismiss": alerts = alerts.filter((a) => !body.ids.includes(a.id)); return { dismissed: body.ids };
      case "GET widgets": return as === "owner" ? { items: widgets } : problem(404, "not_found", "Not found.");
      case "PUT widgets/order": widgets = body.ids.map((w) => widgets.find((x) => x.id === w)).filter(Boolean); return { items: widgets };
      case "PATCH widgets/:id": Object.assign(widget, body); return widget;
      case "DELETE widgets/:id": widgets = widgets.filter((w) => w.id !== id); return { deleted: true };
      case "POST widgets/:id/refresh": setTimeout(() => { widget.updatedAt = new Date().toISOString(); }, 1200); return { status: "refreshing" };
      case "POST player-messages": if (!notes.has(key)) notes.set(key, body); return { sent: true, id: `note_${notes.size}` };
      case "POST media": return { id: `med_${++serial}` };
      case "POST auth/revoke": return { revoked: true };
      case "POST desktop/link": return { url: `${self.url}/desktop/live` };
      case "POST approvals/:id/respond": {
        const owner = runs.find((r) => r.approval?.id === id);
        if (owner?.approval.status !== "pending" || String(owner.approval.revision) !== String(body.expectedRevision)) return problem(409, "approval_changed", "This changed while you were reading. Look again.");
        const status = body.choice === "reject" ? "rejected" : "approved";
        owner.approval = { ...owner.approval, status };
        owner.status = "running";
        tellRun(owner.id, "approval.resolved", { approvalId: id, status });
        setTimeout(() => { const text = status === "approved" ? "Merged. The worker is picking it up now." : "Left alone. Nothing was merged.", messageId = `msg_a${++serial}`; messages[owner.threadId].push(person(messageId, "andy", text, 0, { runId: owner.id })); tellRun(owner.id, "message.completed", { messageId, text }); Object.assign(owner, { status: "done", endedAt: new Date().toISOString() }); tellRun(owner.id, "run.completed", { messageId }); over(owner.id); }, 1500 / quick);
        return { approval: owner.approval };
      }
      case "GET board": return board();
      case "PUT board/:id/apr_release": shares = body.people; return board();
      case "GET board/:id/brd_1": shared[0].unread = false; return whole("brd_1");
      case "POST board/:id": {
        const made = { id: "brd_2", title: body.title, decisionId: body.decisionId ?? null, createdBy: "owner", members: ["owner", ...body.people], updatedAt: new Date().toISOString(), working: false, unread: false, last: null };
        shared.unshift(made);
        said.brd_2 = body.text ? [{ id: "9", author: "owner", text: body.text, at: made.updatedAt }] : [];
        return whole("brd_2");
      }
      case "GET board/:id/brd_2": return whole("brd_2");
      case "POST board/:id/brd_1": said.brd_1.push({ id: `p${++serial}`, author: "owner", text: body.text, at: new Date().toISOString() }); return whole("brd_1");
      case "GET tools": return self.tools ? { servers: [{ key: "engine", name: "Game engine", about: "Turns, health and the economy's pulse" }, { key: "support", name: "Support", about: "Player tickets and suggestions" }] } : problem(404, "not_found", "Not offered.");
      default: return problem(404, "not_found", "There is nothing here.");
    }
  }

  const server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://localhost"), parts = url.pathname.split("/").filter(Boolean);
    if (parts[0] === "desktop") { response.setHeader("content-type", "text/html"); return response.end("<title>His screen</title><body style='margin:0;background:#203040;color:#fff;font:20px system-ui;display:grid;place-items:center;height:100vh'>Andy's screen"); }
    if (parts[0] === "favicon.ico") { response.statusCode = 204; return response.end(); }
    if (parts[0] !== "app") {
      const file = path.join(OUT, path.normalize(url.pathname === "/" ? "index.html" : url.pathname));
      if (!file.startsWith(OUT)) { response.statusCode = 403; return response.end(); }
      try { const type = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" }[path.extname(file)] ?? "application/octet-stream"; const bytes = await readFile(file); response.setHeader("content-type", type); return response.end(bytes); } catch { response.statusCode = 404; return response.end(); }
    }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    if (down) return request.socket.destroy();
    const reply = (status, value) => { response.statusCode = status; response.setHeader("content-type", "application/json"); response.end(JSON.stringify(value)); };
    const inside = parts.slice(2), raw = Buffer.concat(chunks);
    seen.push({ method: request.method, path: url.pathname, key: request.headers["idempotency-key"], last: request.headers["last-event-id"], draws: request.headers["x-andy-draws"] });
    if (inside[0] === "pair") { const { code } = JSON.parse(raw); return code === "ABCD-EFGH" ? reply(200, { token, device: { id: "dev_1", name: "Sample computer" }, server: { name: "Andy" } }) : reply(401, { error: { code: "invalid_code", message: "That code did not work. Ask for a new one." } }); }
    if (request.headers.authorization !== "Bearer " + token) return reply(401, { error: { code: "unauthorized", message: "Pair again." } });
    if (inside[0] === "runs" && inside[2] === "events") {
      const id = inside[1], after = Number(request.headers["last-event-id"] ?? 0), run = runs.find((r) => r.id === id);
      if (!run) return reply(404, { error: { code: "not_found", message: "Gone." } });
      response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
      response.write(": hello\n\n");
      for (const event of (events.get(id) ?? []).slice(after)) write(response, event);
      if (run.endedAt) return response.end("event: done\ndata: {}\n\n");
      if (!lines.has(id)) lines.set(id, new Set());
      lines.get(id).add(response);
      const beat = setInterval(() => response.write(": still here\n\n"), 15_000);
      return void response.on("close", () => { clearInterval(beat); lines.get(id)?.delete(response); });
    }
    if (inside[0] === "voice") { response.setHeader("content-type", "audio/mpeg"); return response.end(Buffer.from([0xff, 0xfb, 0x90, 0])); }
    // Deciding how hard to work takes a moment, and the answer waits for it.
    if (request.method === "POST" && inside[0] === "threads" && inside[2] === "messages") await wait(1400 / quick);
    const kind = request.headers["content-type"] ?? "", body = kind.startsWith("application/json") && raw.length ? JSON.parse(raw) : {};
    if (!listed(request.method, inside)) return reply(400, { error: { code: "not_listed", message: `${request.method} ${url.pathname} is not in routes.rs` } });
    const value = route(request.method, inside, url.searchParams, body, request.headers["idempotency-key"]);
    if (value.status && value.value?.error) reply(value.status, value.value); else reply(200, value);
  });
  const self = {
    token, seen, notes, tools: false, server,
    async start(port = 0) { await new Promise((done) => server.listen(port, "127.0.0.1", done)); return (self.url = `http://127.0.0.1:${server.address().port}`); },
    /** What a closed lid or a lost network looks like from the outside. */
    sleep(on) { down = on; if (on) server.closeAllConnections(); },
    stop() { server.closeAllConnections(); return new Promise((done) => server.close(done)); }
  };
  return self;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const fake = sample({ long: Number(process.env.ANDY_LONG ?? 0), quick: Number(process.env.ANDY_QUICK ?? 1), quiet: process.env.ANDY_QUIET === "1" });
  fake.tools = process.env.ANDY_TOOLS === "1";
  console.log("Sample Andy at " + (await fake.start(Number(process.env.PORT ?? 4177))) + ", pairing code ABCD-EFGH");
}
