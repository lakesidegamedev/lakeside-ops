// The browser harness: the same calls the Rust side answers, spoken straight
// to the sample server. Never part of the app.
const params = new URLSearchParams(location.search), TOKEN = "sample-token-for-tests-only";
const kept = { look: params.get("look") ?? "dark", ...JSON.parse(params.get("kept") ?? "{}") };
let hear = () => {}, paired = params.get("paired") !== "0";
const following = new Map();
const headers = (more) => ({ authorization: "Bearer " + TOKEN, "x-andy-draws": "people,next,next_do,updates,message,thread,watch,ask_multi", ...more });
async function ask(method, path, body, query, key) {
  const tail = new URLSearchParams(Object.entries(query ?? {}).filter(([, v]) => v != null));
  const answer = await fetch(path + (tail.size ? "?" + tail : ""), { method, headers: headers({ ...(body ? { "content-type": "application/json" } : {}), ...(key ? { "idempotency-key": key } : {}) }), body: body ? JSON.stringify(body) : undefined });
  const value = await answer.json();
  if (!answer.ok) throw { status: answer.status, code: value.error?.code, message: value.error?.message };
  return value;
}
async function follow(id) {
  if (following.has(id)) return;
  following.set(id, true);
  hear({ type: "run-restart", runId: id });
  const answer = await fetch(`/app/v1/runs/${id}/events`, { headers: headers() }), reader = answer.body.pipeThrough(new TextDecoderStream()).getReader();
  let rest = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    rest += value;
    for (let at; (at = rest.indexOf("\n\n")) >= 0; rest = rest.slice(at + 2)) {
      const event = {};
      for (const line of rest.slice(0, at).split("\n")) { const colon = line.indexOf(": "); if (colon > 0) event[line.slice(0, colon)] = line.slice(colon + 2); }
      if (event.event === "done") { following.delete(id); hear({ type: "run-done", runId: id }); return; }
      if (event.data) hear({ type: "run-event", runId: id, name: event.event, data: JSON.parse(event.data) });
    }
  }
}
const FILES = { "src/party.js": "// Works out what each party has in the bank.\nexport async function money(parties) {\n  const totals = new Map();\n  for (const party of parties) {\n    const members = await party.members({ limit: 50 });\n    totals.set(party.id, members.reduce((sum, m) => sum + m.paid, 0));\n  }\n  return totals;\n}\n", "src/turn.js": "export const LENGTH = 60;\n", "README.md": "# Example project\n\nA small sample.\n" };
const SERVERS = [{ key: "engine", name: "Game engine", about: "Turns, health and the economy's pulse" }, { key: "support", name: "Support", about: "Player tickets and suggestions" }];
let way = params.get("tools") ?? "none", port = null, frame = null, lent = true;
const lending = { limit: "half", start: true, memory: 11 };
const local = [{ id: "ollama", name: "Ollama", online: true, base: "http://127.0.0.1:11434", keyed: false, models: [{ id: "llama-5-8b", away: false }, { id: "qwen3.5-coder:14b", away: false }] }];

const plans = [{ id: "plan:claude", name: "Claude", state: "ready", plan: "Max", models: [{ id: "opus", name: "Opus 5.6" }, { id: "sonnet", name: "Sonnet 5.6" }] }, { id: "plan:chatgpt", name: "ChatGPT", state: "out", plan: null, models: [] }, { id: "plan:gemini", name: "Gemini", state: "missing", plan: null, models: [] }, { id: "plan:opencode", name: "OpenCode", state: "ready", plan: null, models: [{ id: "opencode/hy4-flash-free", name: "opencode/Hy4 Flash" }] }];

/** A fifth of a second of silence, long enough to be played. */
const QUIET = (() => { const sound = new Uint8Array(44 + 3200), view = new DataView(sound.buffer), put = (at, words) => { for (let i = 0; i < words.length; i++) sound[at + i] = words.charCodeAt(i); }; put(0, "RIFF"); view.setUint32(4, 36 + 3200, true); put(8, "WAVEfmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, 8000, true); view.setUint32(28, 16000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); put(36, "data"); view.setUint32(40, 3200, true); return sound; })();
const DOES = {
  boot: () => ({ platform: params.get("platform") ?? "windows", glass: false, version: "0.1.0", paired, server: location.origin, device: "Sample computer", sample: "harness", kept, name: "Sample computer" }),
  ready: () => { window.ready = performance.now(); },
  pair: async ({ code }) => { await ask("POST", "/app/v1/pair", { code }); paired = true; return { lasting: true }; },
  sign_out: () => { paired = false; hear({ type: "signed-out" }); },
  api: ({ method, path, body, query, key }) => ask(method, path, body, query, key),
  upload: () => ({ id: "med_1" }),
  speech: ({ text }) => { (window.aloud ??= []).push(text); return QUIET; },
  transcribe: () => ({ text: (window.willHear ?? []).shift() ?? "" }),
  follow: ({ id }) => void follow(id),
  decide: async ({ id, choice }) => ask("POST", `/app/v1/approvals/${id}/respond`, { choice, expectedRevision: "1" }),
  keep: ({ name, value }) => { kept[name] = value; },
  context_menu: ({ items }) => { window.lastMenu = items; },
  pick: ({ id }) => hear({ type: "menu", id }),
  folders: () => (params.get("folder") ? [{ id: "f1", name: "example", path: "/example" }] : []),
  folder_open: () => ({ id: "f1", name: "example", path: "/example" }),
  entries: ({ path }) => path === "src" ? [{ name: "party.js", folder: false }, { name: "turn.js", folder: false }] : [{ name: "src", folder: true }, { name: "README.md", folder: false }],
  read_file: ({ path }) => ({ text: FILES[path], stamp: "1" }),
  write_file: ({ path, text, stamp }) => { if (stamp === "old") throw { code: "changed", message: "Changed." }; FILES[path] = text; return "2"; },
  find_files: ({ query }) => Object.keys(FILES).filter((f) => f.toLowerCase().includes(query.toLowerCase())),
  ports: () => [3000, 5173],
  view_open: ({ view, url }) => { frame ??= document.createElement("iframe"); frame.src = view === "screen" ? "/desktop/live" : "about:blank"; frame.style.cssText = "position:fixed;border:0;background:#fff"; document.body.append(frame); return url; },
  view_place: ({ at }) => { if (!frame) return; frame.hidden = !at; if (at) Object.assign(frame.style, { left: at[0] + "px", top: at[1] + "px", width: at[2] + "px", height: at[3] + "px" }); },
  local_models: () => local,
  local_chat: async ({ ask }) => { const { chat } = ask; window.lastAsk = ask; if (ask.provider.startsWith("plan:")) { hear({ type: "local", chat, kind: "session", session: "s1" }); hear({ type: "local", chat, kind: "ask", call: "c1", own: true, tool: "Run a command", arguments: { command: "npm test" } }); return; } for (const word of "I run on this computer, so nothing you write here leaves it.".split(" ")) { await new Promise((r) => setTimeout(r, 60)); hear({ type: "local", chat, kind: "delta", text: word + " " }); } hear({ type: "local", chat, kind: "done" }); },
  plans_state: () => plans,
  plan_set_up: ({ id, what }) => { window.setUp = [id, what]; const plan = plans.find((p) => p.id === id); if (what === "install") plan.state = "out"; else Object.assign(plan, { state: "ready", models: [{ id: "gemini-4-neon-high", name: "Gemini Neon (High)" }] }); },
  local_answer: (said) => { window.said = said; },
  chats_load: () => [],
  provider_save: () => ({ lasting: true }),
  tools_state: () => ({ way, servers: way === "none" ? [] : SERVERS, relay: { port } }),
  tools_connect: () => { way = "key"; return { lasting: true }; },
  tools_disconnect: () => { way = "none"; },
  relay_do: ({ what }) => { if (what === "start") port = 4100; if (what === "stop") port = null; },
  work_state: () => ({ offered: params.get("lent") !== "0", on: lent, busy: false, state: lent ? "Ready" : "Off", ...lending }),
  work_set: ({ on, ...rest }) => { lent = on ?? lent; Object.assign(lending, rest); return DOES.work_state(); }
};
export async function call(name, args) { return DOES[name]?.(args ?? {}) ?? null; }
export async function listen(heard) { hear = heard; window.hear = heard; }
