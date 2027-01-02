// The cards that open over the window: alerts, all work, one approval,
// settings and pairing.
import { call } from "#native";
import { h } from "./dom.js";
import { icon } from "./icons.js";
import { approvalCard, settledApproval } from "./approval.js";
import { Light, repaint } from "./light.js";
import { fadeIn, leave, spring } from "./motion.js";
import { ask, line, openLink, pill, segments, sheet, spinner, stateRing, ticker, toggle } from "./parts.js";
import { StepList } from "./steps.js";
import { TONE_LIST, applyTone } from "./tones.js";
import { chime, soundsOn } from "./chimes.js";
import { VOICES, chosenVoice, setReading } from "./voice.js";
import { api, quiet, newLocal, askAndy, dismiss, isActive, isOwner, keep, loadAlerts, on, openThread, refresh, runBy, stop, store, STUDIO, thread } from "./store.js";
import { modelName } from "./models.js";
import { figure, stamp, webLink } from "./text.js";

const ALERTS = { sentry: "Sentry", deploy: "Deployment", console: "Deployment", turn: "Turn health", promote: "Release", quota: "Quota", ollama: "Quota", incident: "Production" };
const STATES = { queued: "Queued", running: "Running", waiting: "Waiting for an answer", stopping: "Stopping", done: "Done", failed: "Failed", cancelled: "Stopped" };

export function alertsSheet() {
  sheet("Alerts", (body, close) => {
    const list = h("div.stack"), cards = new Map(), top = h("div.row.spread");
    const draw = () => {
      top.replaceChildren(...(store.alerts.length ? [h("span.sub.muted", null, `${store.alerts.length} open`), pill("Clear all", () => dismiss(store.alerts.map((a) => a.id)))] : [h("span.sub.muted", null, "All clear.")]));
      for (const [id, node] of cards) if (!store.alerts.some((a) => a.id === id)) { cards.delete(id); leave(node, [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(.96)" }]); }
      for (const alert of store.alerts) if (!cards.has(alert.id)) {
        const url = webLink(alert.actionUrl), node = h("article.card.alert", null,
          h("div.alert-head.foot.muted", null, h("i.dot", { "data-severity": alert.severity }), h("b", null, ALERTS[alert.kind] ?? "Alert"), h("span.grow.clip", null, alert.targetLabel), ticker(() => stamp(alert.updatedAt ?? alert.createdAt), "tiny")),
          h("b.callout", null, alert.title), alert.summary && h("p.foot.muted", null, alert.summary),
          h("div.row", null, alert.prompt && pill("Ask Andy", () => { close(); askAndy(alert.prompt); }), url && alert.actionLabel && pill(alert.actionLabel, () => openLink(url), { quiet: true }), h("span.grow"), h("button.link.foot.muted", { onclick: () => dismiss([alert.id]) }, "Dismiss")));
        cards.set(alert.id, node);
        list.append(node);
      }
    };
    body.append(top, list);
    draw();
    loadAlerts();
    return on("alerts", draw);
  });
}

export function reviewSheet(id) {
  sheet("Review", (body) => {
    let is = "";
    const draw = () => {
      const run = runBy(id), approval = run?.approval, now = `${approval?.id}${approval?.status}${run?.status}`;
      if (now === is) return;
      is = now;
      if (!approval) return void body.replaceChildren(h("p.sub.muted", null, "This is already settled."));
      if (approval.status === "pending") return void body.replaceChildren(approvalCard(approval));
      const steps = new StepList({ shown: 4 });
      steps.update(run.progress ?? []);
      body.replaceChildren(settledApproval(approval), steps.node, run.error?.message ? h("p.foot.danger", null, run.error.message) : "");
    };
    draw();
    return on("runs", draw);
  });
}

export function usageSheet() {
  sheet("Usage", (body) => {
    const out = h("div.stack", null, h("div.waiting.foot.muted", null, spinner(14), "Loading usage"));
    let data = null, span = "7d";
    const fmtSec = (v) => (typeof v === "number" && Number.isFinite(v) ? `${v.toFixed(1)} s` : "None");
    const fmtPct = (v) => (typeof v === "number" && Number.isFinite(v) ? `${v.toFixed(1)}%` : "None");
    const fmtTok = (v) => (typeof v === "number" && Number.isFinite(v) ? figure(v) : "0");
    const draw = () => {
      if (!data) return;
      const win = data.windows?.[span] ?? {}, ev = data.everywhere ?? {};
      const models = (data.models ?? []).slice(0, 8);
      const quotas = data.quotas ?? [];
      const comp = ev.windows?.[span]?.compressionTokens ?? ev.compressionTokens ?? 0;
      const seg = segments([["24h", "24 hours"], ["7d", "7 days"]], span, (next) => { span = next; draw(); });
      const cards = h("div.stats", null,
        h("div.card.stat", null, h("div.foot.muted", null, "Cache hit"), h("div.stat-line.number", null, h("strong", null, fmtPct(win.cacheHitPct)))),
        h("div.card.stat", null, h("div.foot.muted", null, "p50 / p90"), h("div.stat-line.number", null, h("strong", null, fmtSec(win.p50Seconds)), win.p90Seconds != null && h("span.muted", null, fmtSec(win.p90Seconds)))),
        h("div.card.stat", null, h("div.foot.muted", null, "Turns"), h("div.stat-line.number", null, h("strong", null, String(win.turns ?? 0)), win.failedTurns > 0 && h("span.danger", null, `${win.failedTurns} failed`))),
        h("div.card.stat", null, h("div.foot.muted", null, "Compression"), h("div.stat-line.number", null, h("strong", null, fmtTok(comp)))));
      const facts = h("div.card.facts", null,
        line("Input tokens", fmtTok(win.inputTokens ?? 0)),
        line("Output tokens", fmtTok(win.outputTokens ?? 0)),
        line("Cached tokens", fmtTok(win.cachedTokens ?? 0)),
        win.listPriceUsd != null && line("List weight", `$${Number(win.listPriceUsd).toFixed(2)}`));
      const quotaRows = quotas.length ? section("Plan headroom", ...quotas.map((q) => h("div.fact", null,
        h("span.grow.clip", null, h("b", null, `${q.provider} · ${q.period}`)),
        h("span.number.foot.muted", null, `${Number(q.usedPct ?? 0).toFixed(0)}% used`)))) : null;
      const modelRows = models.length ? section("Models (7 days)", ...models.map((m) => h("div.fact", null,
        h("span.grow.clip", null, h("b", null, modelName(m.model || "Unknown")), m.provider && h("small.muted", null, m.provider)),
        h("span.number.foot.muted", null, `${m.turns ?? 0} turns · ${fmtPct(m.cacheHitPct)} · ${fmtSec(m.p50Seconds)}${m.listPriceUsd != null ? ` · $${Number(m.listPriceUsd).toFixed(2)}` : ""}`)))) : null;
      const note = data.note ? h("p.foot.muted.hint", null, data.note) : null;
      out.replaceChildren(seg, cards, facts, ...(quotaRows ? [quotaRows] : []), ...(modelRows ? [modelRows] : []), ...(note ? [note] : []));
    };
    body.append(out);
    api("GET", "/usage").then((fresh) => { data = fresh; draw(); }, (error) => {
      out.replaceChildren(h("p.sub.muted", null, error?.status === 404 ? "This server does not report usage yet." : error?.message || "Usage could not be loaded."));
    });
  }, { wide: true });
}

export function activitySheet() {
  sheet("All work", (body, close) => {
    const filters = { all: () => true, needs: (r) => r.status === "waiting" || (r.approval?.status === "pending" && isActive(r)), running: (r) => ["queued", "running", "stopping"].includes(r.status), done: (r) => !isActive(r) };
    const empty = { all: "Nothing yet.", needs: "Nothing needs you.", running: "Andy is not working on anything.", done: "Nothing finished yet." };
    let filter = "all";
    const list = h("div.stack"), open = new Set();
    const draw = () => {
      const runs = store.runs.filter(filters[filter]).slice(0, 80);
      list.replaceChildren(...(runs.length ? runs.map((run) => {
        const card = h("article.card.run", null, h("button.run-head", { "aria-expanded": String(open.has(run.id)), onclick: () => { if (open.has(run.id)) open.delete(run.id); else open.add(run.id); draw(); } }, stateRing(run.status, 16), h("span.grow", null, h("b", null, run.title || thread(run.threadId)?.title || "Work"), h("small.muted", null, `${STATES[run.status] ?? run.status}, ${stamp(run.updatedAt)}`))));
        if (run.status === "failed" && run.error?.message) card.append(h("p.foot.danger", null, run.error.message));
        if (open.has(run.id)) {
          const steps = new StepList({ shown: 8 });
          steps.update(run.progress ?? []);
          card.append(steps.node, h("div.row", null, thread(run.threadId) && run.threadId !== STUDIO ? pill("Open thread", () => { close(); openThread(run.threadId); }) : run.approval && pill("Review", () => { close(); reviewSheet(run.id); }), isActive(run) && pill("Stop", () => stop(run.id), { quiet: true, disabled: run.status === "stopping" })));
        }
        return card;
      }) : [h("p.sub.muted", null, empty[filter])]));
    };
    body.append(segments([["all", "All"], ["needs", "Needs you"], ["running", "Running"], ["done", "Finished"]], filter, (next) => { filter = next; draw(); }), list);
    draw();
    refresh();
    return on("runs", draw);
  });
}

// Settings --------------------------------------------------------------------------------------

const watching = matchMedia("(prefers-color-scheme: light)");
export function applyLook(look = store.kept.look ?? "dark") {
  const light = look === "light" || (look === "system" && watching.matches);
  document.documentElement.classList.toggle("light", light);
  applyTone(store.kept.tone);
  repaint();
}
watching.addEventListener("change", () => applyLook());
/** While Ultra is on the edges of the window glow, so it is never on without being seen. */
export function applyGlow() { document.documentElement.dataset.glow = quiet() ? store.kept.glow ?? "soft" : "off"; }
export function setLook(look) { store.kept.look = look; keep("look", look); call("set_look", { look }).catch(() => {}); applyLook(look); }

function tones() {
  const row = h("div.tones", { role: "radiogroup", "aria-label": "Colour" });
  const mark = (id) => { for (const b of row.children) b.setAttribute("aria-checked", String(b.dataset.tone === id)); };
  for (const { id, name, swatch } of TONE_LIST) row.append(h("button.tone", { role: "radio", title: name, "aria-label": name, "data-tone": id, style: { background: swatch }, onclick: () => { store.kept.tone = id; keep("tone", id); applyLook(); mark(id); } }));
  mark(store.kept.tone ?? "ice");
  return row;
}

const section = (title, ...rows) => h("section.setting", null, h("h4.group", null, title), h("div.card.facts", null, rows));

export function settingsSheet(at) {
  sheet("Settings", (body, close) => {
    const me = store.me, boot = store.boot, speed = h("input", { type: "range", min: 0.8, max: 1.3, step: 0.05, value: store.kept.speed ?? 1, "aria-label": "Speed", oninput: () => { say(); } });
    const shown = h("span.foot.muted.number"), say = () => { shown.textContent = Number(speed.value).toFixed(2); };
    speed.onchange = () => keep("speed", Number(speed.value));
    say();
    const zoom = segments([["0.9", "Small"], ["1", "Normal"], ["1.12", "Large"]], String(store.kept.zoom ?? 1), (next) => { keep("zoom", Number(next)); applyZoom(); });
    const local = h("div.providers"), plans = h("div.providers"), tools = h("div.tools-setting");
    body.append(
      section("Look", h("div.fact.tall", null, segments([["system", "System"], ["light", "Light"], ["dark", "Dark"]], store.kept.look ?? "dark", setLook)), h("div.fact", null, h("span", null, "Colour"), tones()), h("div.fact", null, h("span", null, "Text size"), h("div.half", null, zoom)), h("div.fact", null, h("span", null, "Glow with Ultra"), h("div.half", null, segments([["off", "Off"], ["soft", "Soft"], ["strong", "Strong"]], store.kept.glow ?? "soft", (next) => { store.kept.glow = next; keep("glow", next); applyGlow(); })))),
      store.can.speech && section("Voice", h("div.fact", null, h("span", null, "Andy's voice"), h("div.half", null, h("select.pick", { "aria-label": "Andy's voice", onchange: (e) => keep("voice", e.target.value) }, VOICES.map(([id, name]) => h("option", { value: id, selected: id === chosenVoice() }, name))))), h("div.fact", null, h("span", null, "Speed"), h("div.half.row", null, speed, shown)), h("div.fact", null, h("span", null, "Read replies aloud"), toggle(Boolean(store.kept.speakReplies), setReading, "Read replies aloud"))),
      section("Sounds", h("div.fact", null, h("span.grow", null, h("b", null, "Sounds"), h("small.muted", null, "When he is done, needs you, or could not finish")), toggle(soundsOn(), (now) => { keep("sounds", now); if (now) chime("done"); }, "Sounds"))),
      h("section.setting", { id: "local" }, h("h4.group", null, "Your models"), plans, local),
      h("section.setting", { id: "tools" }, h("h4.group", null, "Studio tools"), tools),
      lendingSection(),
      section("Connection", line("Server", boot.server ? new URL(boot.server).host : "Not connected"), line("This device", me?.device?.name ?? boot.device ?? boot.name), line("Quick question", boot.platform === "macos" ? "Cmd Shift Space" : "Ctrl Shift Space"), line("Version", boot.version)),
      boot.paired && pill("Sign out of this device", async () => { if (await ask("Sign out of this device?", "You will need a new pairing code to connect again.", "Sign out", { danger: true })) { close(); call("sign_out"); } }, { quiet: true, wide: true, danger: true }));
    ownPlans(plans, close);
    localProviders(local);
    studioTools(tools);
    if (at) requestAnimationFrame(() => body.querySelector("#" + at)?.scrollIntoView({ block: "start" }));
  }, { wide: true });
}
const LENT = { light: "A quarter of the processor, 10 GB of memory", half: "Half the processor, 16 GB of memory", most: "Three quarters of the processor, 32 GB of memory" };
/** Lets the studio run builds here while nobody is at the keyboard. Only shown where the server takes this computer. */
function lendingSection() {
  const row = h("div.fact"), much = h("div.fact"), start = h("div.fact"), holder = h("section.setting", { hidden: true }, h("h4.group", null, "This computer"), h("div.card.facts", null, row, much, start), h("p.foot.muted.hint", null, "Runs the studio's checks after five minutes without you. It stops for a game at once, and a minute after you come back."));
  const draw = (state) => {
    holder.hidden = !state?.offered;
    if (!state?.offered) return;
    const set = async (change) => draw(await call("work_set", change).catch(() => null));
    row.replaceChildren(h("span.grow", null, h("b", null, "Help with builds when idle"), h("small.muted", null, state.state)), toggle(state.on, (on) => set({ on }), "Help with builds when idle"));
    much.replaceChildren(h("span.grow", null, h("b", null, "May use up to"), h("small.muted", null, LENT[state.limit] ?? LENT.half)), h("div.half", null, segments([["light", "Light"], ["half", "Half"], ["most", "Most"]], state.limit ?? "half", (limit) => set({ limit }))));
    start.replaceChildren(h("span.grow", null, h("b", null, "Open with Windows"), h("small.muted", null, "Andy waits by the clock")), toggle(state.start !== false, (next) => set({ start: next }), "Open with Windows"));
  };
  const heard = (event) => { if (!holder.isConnected) return removeEventListener("andy-work", heard); draw(event.detail); };
  addEventListener("andy-work", heard);
  call("work_state").then(draw, () => {});
  return holder;
}
/** Words grow with a big screen, so a 5K window is read and not squinted at. */
export function applyZoom() { document.documentElement.style.fontSize = 16 * (store.kept.zoom ?? 1) * Math.min(1.5, Math.max(1, Math.min(innerHeight / 1300, innerWidth / 1900))) + "px"; }
addEventListener("resize", applyZoom);

const GOOGLE = { terms: "https://ai.google.dev/gemini-api/terms#unpaid-services", offer: "https://blog.google/innovation-and-ai/technology/developers-tools/google-ai-ultra-eligible-coding-agents/", over: new Date("2027-01-10T08:00:00Z") };
/** The owner's own Claude, ChatGPT, Gemini and OpenCode, each through its maker's own program. */
async function ownPlans(holder, close) {
  let looking = 0, opened = null;
  const wrong = h("p.foot.danger");
  const words = (p) => opened?.id === p.id && p.state !== "ready" ? "Finish in the window that opened" : p.state === "missing" ? "Not installed" : p.state === "out" ? "Not signed in" : [p.plan && `${p.plan} plan`, `${p.models.length} ${p.models.length === 1 ? "model" : "models"} ready`].filter(Boolean).join(", ");
  const go = async (p, what) => {
    wrong.textContent = "";
    try { await call("plan_set_up", { id: p.id, what }); opened = { id: p.id, until: Date.now() + 600_000 }; look(); } catch (error) { wrong.textContent = error?.message ?? "The terminal did not open."; }
  };
  const draw = (all) => holder.replaceChildren(h("div.card.facts", null, all.map((p) => h("div.fact", { "data-plan": p.id }, h("i.dot", { "data-severity": p.state === "ready" ? "good" : "off" }), h("span.grow", null, h("b", null, p.name), h("small.muted", null, words(p))),
    p.state === "missing" ? h("button.link.foot", { onclick: () => go(p, "install") }, "Install") : p.state === "out" ? h("button.link.foot", { onclick: () => go(p, "signin") }, "Sign in") : [p.id === "plan:opencode" && h("button.link.foot.muted", { onclick: () => go(p, "signin") }, "Add a sign-in"), h("button.link.foot", { onclick: () => { close(); newLocal(p.id, p.models[0].id, p.models[0].name); } }, "New chat")]))),
    wrong, h("p.foot.muted.hint", null, "Runs on this computer, on your own plan, with your studio tools. Pick one under Model. You sign in with the maker, and Andy never sees it."),
    new Date() < GOOGLE.over && h("p.foot.muted.hint", null, "Google AI Ultra also works inside OpenCode until January 9. Google may use what you send that way to improve its products, and people may read it, so keep private data out. See ", h("button.link", { onclick: () => openLink(GOOGLE.terms) }, "Google's terms"), " and ", h("button.link", { onclick: () => openLink(GOOGLE.offer) }, "the offer")) || "");
  async function look() {
    const mine = ++looking;
    const all = await call("plans_state").catch(() => []) ?? [];
    if (mine !== looking) return;
    draw(all);
    // A sign-in happens in another window, so keep looking until it shows or the owner walks away.
    if (opened && (Date.now() > opened.until || all.find((p) => p.id === opened.id)?.state === "ready")) { opened = null; draw(all); }
    if (opened) setTimeout(() => { if (mine === looking && holder.isConnected) look(); }, 4000);
  }
  holder.append(h("div.card.facts", null, h("div.fact.waiting.foot.muted", null, spinner(13), "Looking")));
  look();
}

/** Where a key from each service goes, so nobody has to look up an address. */
const KEYED = [["Claude", "https://api.anthropic.com/v1"], ["OpenAI", "https://api.openai.com/v1"], ["Gemini", "https://generativelanguage.googleapis.com/v1beta/openai"], ["OpenCode", "https://opencode.ai/zen/v1"], ["OpenRouter", "https://openrouter.ai/api/v1"]];
/** Ollama on this computer, and any service that speaks the OpenAI format. */
async function localProviders(holder) {
  let editing = null;
  const load = async () => { const found = await call("local_models").catch(() => []); draw(found); };
  const field = (label, props) => { const input = h("input", props); return [h("label.field-label", null, h("span.foot.muted", null, label), input), input]; };
  function form(provider, found) {
    const [a, name] = field("Name", { value: provider?.name ?? "", placeholder: "My provider" }), [b, base] = field("Address", { value: provider?.base ?? "", placeholder: "https://api.example.com/v1", spellcheck: "false" }), [c, key] = field("Key", { type: "password", placeholder: provider?.keyed ? "Saved. Type to replace it." : "Optional", autocomplete: "off" });
    const wrong = h("p.foot.danger");
    const quick = !provider && h("div.chips", null, KEYED.map(([title, address]) => h("button.chip", { onclick: () => { name.value = title; base.value = address; key.focus(); } }, title)));
    return h("div.form", null, quick, a, b, c, wrong, h("div.row", null, pill("Save", async () => {
      try { const { lasting } = await call("provider_save", { id: provider?.id ?? null, name: name.value, base: base.value, key: key.value || null }); key.value = ""; editing = null; if (!lasting) wrong.textContent = "The key works until you close Andy. This computer's key store did not answer."; load(); }
      catch (error) { wrong.textContent = error?.message ?? "That was not saved."; }
    }), pill("Cancel", () => { editing = null; draw(found); }, { quiet: true })));
  }
  function draw(found) {
    holder.replaceChildren(h("div.card.facts", null, found.map((p) => editing === p.id ? form(p, found) : h("div.fact", null, h("i.dot", { "data-severity": p.online ? "good" : "off" }), h("span.grow", null, h("b", null, p.name), h("small.muted", null, p.online ? `${p.models.length} ${p.models.length === 1 ? "model" : "models"} ready` : p.id === "ollama" ? "Not running on this computer" : p.refused ? "That key was not accepted" : "Not answering")),
      p.id !== "ollama" && [h("button.link.foot.muted", { onclick: () => { editing = p.id; draw(found); } }, "Edit"), h("button.link.foot.muted", { onclick: async () => { await call("provider_remove", { id: p.id }); load(); } }, "Remove")])),
      editing === "new" ? form(null, found) : h("button.fact.add", { onclick: () => { editing = "new"; draw(found); holder.querySelector("input")?.focus(); } }, icon("plus", 16), "Add an API key")), h("p.foot.muted.hint", null, "These chats are kept on this computer and go straight to the model, not through Andy. Keys are kept in the system key store."));
  }
  holder.append(h("div.card.facts", null, h("div.fact.waiting.foot.muted", null, spinner(13), "Looking")));
  load();
}

/** The studio's tools, through the paired device or a personal key. */
async function studioTools(holder) {
  const draw = async () => {
    const state = await call("tools_state").catch(() => null);
    if (!state) return void holder.replaceChildren(h("p.foot.muted", null, "Studio tools did not answer."));
    const wrong = h("p.foot.danger"), card = h("div.card.facts");
    if (state.way !== "none") {
      card.append(...state.servers.map((s) => h("div.fact", null, h("span.grow", null, h("b", null, s.name), h("small.muted", null, s.about)), state.relay?.port && h("button.link.foot.muted", { onclick: async (event) => { const button = event.currentTarget; try { await call("relay_do", { what: "copy", server: s.key }); button.textContent = "Copied"; setTimeout(() => (button.textContent = "Copy setup"), 1500); } catch (error) { wrong.textContent = error?.message; } } }, "Copy setup"))),
        h("div.fact", null, h("span.grow", null, h("b", null, "Use from other programs"), h("small.muted", null, "Opens them to this computer only, behind their own key")), toggle(Boolean(state.relay?.port), async (on) => { try { await call("relay_do", { what: on ? "start" : "stop" }); } catch (error) { wrong.textContent = error?.message; } draw(); }, "Use from other programs")));
      if (state.way === "key") card.append(h("button.fact.add.danger", { onclick: async () => { await call("tools_disconnect"); draw(); } }, "Remove this key"));
    } else {
      const key = h("input", { type: "password", placeholder: "Your personal tools key", autocomplete: "off", "aria-label": "Personal tools key" });
      card.append(h("div.form", null, h("p.sub.muted", null, "Make a personal key on the Agents page of the studio console, with the tools you want here. It can only do what you can."), key, wrong, h("div.row", null, pill("Connect", async (event) => { event.currentTarget.disabled = true; try { await call("tools_connect", { key: key.value, gateway: null }); key.value = ""; draw(); } catch (error) { wrong.textContent = error?.message ?? "That key was not accepted."; event.target.disabled = false; } }))));
    }
    holder.replaceChildren(card, state.way !== "none" ? wrong : "");
  };
  draw();
}

/** Which studio tools a local model may use in this chat. */
export function localToolsSheet(id, setLocal) {
  sheet("Studio tools", async (body, close) => {
    const state = await call("tools_state").catch(() => null), kept = thread(id)?.local?.servers, on = new Set(kept ?? []);
    if (!state || state.way === "none") return void body.append(h("p.sub.muted", null, "Connect the studio tools first."), pill("Open settings", () => { close(); settingsSheet("tools"); }));
    if (kept === null) for (const server of state.servers) on.add(server.key);
    body.append(h("div.card.facts", null, state.servers.map((s) => h("div.fact", null, h("span.grow", null, h("b", null, s.name), h("small.muted", null, s.about)), toggle(on.has(s.key), (yes) => { if (yes) on.add(s.key); else on.delete(s.key); setLocal(id, { servers: [...on] }); }, s.name)))), h("p.foot.muted.hint", null, "Tools that only look things up run by themselves. Anything that can change something asks you first."));
  }, { className: "small" });
}

// Pairing ------------------------------------------------------------------------------------------

export function connectScreen(done) {
  const boot = store.boot, orb = new Light("orb", { className: "hero" }), wrong = h("p.foot.warn", { role: "alert" });
  const server = h("input", { value: boot.server ?? boot.sample ?? "https://andy.lakesidegames.net", spellcheck: "false", "aria-label": "Server" });
  const code = h("input", { placeholder: "ABCD-EFGH", spellcheck: "false", autocomplete: "one-time-code", autofocus: true, "aria-label": "Pairing code", oninput: () => { code.value = code.value.toUpperCase(); } });
  const button = pill("Connect", () => {}, { wide: true });
  button.type = "submit";
  const node = h("div.connect", null, h("div.connect-inner", null, h("div.connect-orb", null, orb.canvas), h("h1", null, "Andy"), h("p.muted", null, "Pair this computer once and you are in."),
    h("form.card.form", { onsubmit: async (event) => {
      event.preventDefault();
      if (button.disabled) return;
      button.disabled = true;
      button.replaceChildren(spinner(16));
      wrong.textContent = "";
      orb.set({ energy: 0.7, storm: 1 });
      try {
        const value = await call("pair", { server: server.value, code: code.value, name: boot.name });
        store.boot = { ...(await call("boot")), sample: boot.sample };
        if (!value.lasting && !boot.sample) store.error = "This computer's key store did not answer, so you will need to pair again next time.";
        await leave(node, [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(1.04)" }]);
        orb.end();
        done();
      } catch (error) { wrong.textContent = error?.message ?? "That did not work. Try again."; button.disabled = false; button.replaceChildren("Connect"); orb.set({ energy: 0.05, storm: 0 }); code.select(); }
    } }, h("label.field-label", null, h("span.foot.muted", null, "Server"), server), h("label.field-label", null, h("span.foot.muted", null, "Pairing code"), code), wrong, button, h("p.tiny.muted", null, "Get a one-time code from your Andy server. It works once and expires quickly."))));
  orb.set({ energy: 0.05, alive: true });
  document.querySelector(".stage").append(node);
  fadeIn(node, 20, spring(0.6, 0.1));
  requestAnimationFrame(() => code.focus());
  return node;
}
