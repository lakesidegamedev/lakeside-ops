// Everything the window knows. Screens listen for the part they draw and are
// told once per change, however many things moved at the same moment.
import { call, listen } from "#native";
import { localName, counted, modelName } from "./models.js";
import { parse, plain, reportIn } from "./text.js";

const ACTIVE = new Set(["queued", "running", "waiting", "stopping"]);
export const isActive = (run) => ACTIVE.has(run?.status);
export const STUDIO = "thr_studio_approvals";
export const LEVELS = [
  { id: "low", name: "Low", fits: "Quick answers" },
  { id: "medium", name: "Medium", fits: "Everyday questions" },
  { id: "medium_high", name: "Medium high", fits: "Work with several steps" },
  { id: "high", name: "High", fits: "Hard problems" },
  { id: "max", name: "Max", fits: "The biggest jobs" }
];
export const level = (id) => LEVELS.find((l) => l.id === id) ?? null;

export const store = {
  boot: null, me: null, can: {}, threads: [], runs: [], messages: new Map(), earlier: new Map(), drafts: new Map(), queued: new Map(),
  watches: [], desk: { needs: [], working: [], finished: [], since: null, later: [] }, board: null, boardMissing: false, widgets: [], widgetsLoaded: false, refreshing: new Set(), alerts: [], commands: [], providers: [], levels: [],
  local: [], selected: null, page: "home", options: { model: null, effort: null, fullAccess: false },
  offline: false, returned: false, error: null, kept: {}, cache: {}, photos: new Map()
};

// Telling the screens ---------------------------------------------------------------

const ears = new Map();
let due = null;
export function on(topic, heard) {
  if (!ears.has(topic)) ears.set(topic, new Set());
  ears.get(topic).add(heard);
  return () => ears.get(topic)?.delete(heard);
}
export function tell(...topics) {
  if (!due) {
    due = new Set();
    queueMicrotask(() => {
      const now = due;
      due = null;
      for (const topic of now) for (const heard of [...(ears.get(topic) ?? [])]) { try { heard(topic); } catch (error) { console.error(error); } }
    });
  }
  for (const topic of topics) due.add(topic);
}
/** Steps of working agents. With several at once they come many times a second, so they are drawn together: soon in the chat on screen, about once a second everywhere else. */
const NEAR = 150, FAR = 900, STEPS = new Set(["run.progress", "run.update", "run.note"]);
let steps = null, stepsAt = 0;
export function tellSteps(threadId) {
  const at = Math.max(Date.now(), stepsAt + (threadId === store.selected ? NEAR : FAR));
  steps ??= { topics: new Set(["runs"]), due: Infinity };
  steps.topics.add("thread:" + threadId);
  if (steps.due <= at) return;
  clearTimeout(steps.timer);
  steps.due = at;
  steps.timer = setTimeout(() => { const now = steps.topics; steps = null; stepsAt = Date.now(); tell(...now); }, at - Date.now());
}
/** Something that happened once, with its details. */
export const shout = (topic, detail) => { for (const heard of [...(ears.get(topic) ?? [])]) heard(detail); };

export const keep = (name, value) => { store.kept[name] = value; return call("keep", { name, value }).catch(() => {}); };
const api = (method, path, { body = null, query = null, key = null } = {}) => call("api", { method, path: "/app/v1" + path, body, query, key });
export { api };

export function fail(error) {
  if (!error || error.code === "cancelled" || error.status === 401) return;
  // Losing touch has its own quiet line. It is not an error to read.
  if (error.code === "network" && store.offline) return;
  store.error = error.message || "Something went wrong. Try again.";
  tell("notice");
}
export const clearError = () => { store.error = null; tell("notice"); };
export const toast = (words, action = null) => shout("toast", action ? { words, action } : words);

// Finding things ------------------------------------------------------------------------

export const thread = (id) => store.threads.find((t) => t.id === id) ?? null;
export const current = () => thread(store.selected);
export const runOf = (threadId) => store.runs.find((r) => r.threadId === threadId && isActive(r)) ?? null;
export const runBy = (id) => store.runs.find((r) => r.id === id) ?? null;
export const messagesOf = (id) => store.messages.get(id) ?? [];
let draftSave = 0;
function persistDrafts() {
  clearTimeout(draftSave);
  draftSave = setTimeout(() => {
    const out = {};
    for (const [id, text] of store.drafts) {
      if (!text || id.startsWith("thr_pending_")) continue;
      out[id] = text.slice(0, 16_000);
      if (Object.keys(out).length >= 40) break;
    }
    keep("drafts", out);
  }, 400);
}
export const draft = (id) => store.drafts.get(id ?? "home") ?? "";
export const setDraft = (id, words, loud = true) => {
  const key = id ?? "home";
  if (words) store.drafts.set(key, words); else store.drafts.delete(key);
  persistDrafts();
  if (loud) tell("draft");
};
export const liveThreads = () => store.threads.filter((t) => !t.archived && runOf(t.id));
export const pendingApprovals = () => store.runs.filter((r) => isActive(r) && r.approval?.status === "pending").map((r) => r.approval);
export const moving = () => store.runs.filter((r) => ["queued", "running", "stopping"].includes(r.status)).sort((a, b) => new Date(a.startedAt) - new Date(b.startedAt));
export const children = (id) => store.threads.filter((t) => !t.archived && t.parentThreadId === id);
export const chosenEffort = () => { const t = current(); return t ? level(t.effort?.mode)?.id ?? null : store.options.effort; };
export const chosenModel = () => { const t = current(); return t ? t.model ?? null : store.options.model; };
export const fullAccess = () => current()?.fullAccess ?? store.options.fullAccess;
export const modelOf = (run) => run.route?.model ?? thread(run.threadId)?.model ?? store.levels.find((l) => l.id === run.route?.level)?.model ?? null;
/** A chat somebody shared with you, and what you may do in it. */
export const guestIn = (item) => Boolean(item?.yourRole) && item.yourRole !== "owner";
export const readOnly = (item) => item?.yourRole === "read";
/** Whose request a run is answering, when it is not yours. Nobody but the owner of a chat can steer or stop it then. */
export const askedBy = (run) => {
  const who = run && messagesOf(run.threadId).find((m) => m.role === "owner" && m.runId === run.id)?.author;
  return who && who !== store.me?.owner?.displayName ? who : null;
};
/** Only Andy's owner decides, so for anyone else a waiting run is waiting for them. */
export const isOwner = () => (store.me?.tier ?? "owner") === "owner";
export const waitingWords = () => (isOwner() ? "Needs your answer" : "Waiting for approval");
export const deciding = (run) => !run.route && !run.local && (run.status === "queued" || run.status === "running") && run.id.startsWith("run_pending_");

let serial = 0;
const now = () => new Date().toISOString();
const byNewest = (a, b) => new Date(b.updatedAt) - new Date(a.updatedAt);

function putThread(next) {
  const at = store.threads.findIndex((t) => t.id === next.id);
  if (at < 0) store.threads.unshift(next); else store.threads[at] = { ...store.threads[at], ...next };
  store.threads.sort(byNewest);
  tell("threads", "thread:" + next.id);
}
function putRun(run) {
  run.progress ??= [];
  const at = store.runs.findIndex((r) => r.id === run.id);
  if (at < 0) store.runs.unshift(run); else store.runs[at] = run;
  store.runs.sort(byNewest);
  tell("runs", "thread:" + run.threadId);
}
function putMessage(threadId, message) {
  const list = messagesOf(threadId).slice(), at = list.findIndex((m) => m.id === message.id);
  if (at < 0) list.push(message); else list[at] = { ...list[at], ...message };
  store.messages.set(threadId, list);
  tell("thread:" + threadId);
}
const dropMessage = (threadId, id) => { store.messages.set(threadId, messagesOf(threadId).filter((m) => m.id !== id)); tell("thread:" + threadId); };

function summarise(threadId) {
  const item = thread(threadId);
  if (!item) return;
  const last = messagesOf(threadId).findLast((m) => m.role !== "owner" && m.text && m.status !== "streaming");
  if (last) item.preview = plain(last.text).slice(0, 200);
  tell("threads");
}

// Starting --------------------------------------------------------------------------------

export async function begin() {
  await listen(hear);
  const boot = await call("boot");
  store.boot = boot;
  store.kept = boot.kept ?? {};
  const cache = store.kept.cache;
  if (store.kept.drafts && typeof store.kept.drafts === "object") {
    for (const [id, words] of Object.entries(store.kept.drafts)) if (typeof words === "string" && words) store.drafts.set(id, words);
  }
  if (boot.paired && cache) {
    // Last time's picture, so the window opens full while the news loads.
    store.me = cache.me ?? null;
    store.can = cache.me?.capabilities ?? {};
    store.threads = cache.threads ?? [];
    store.widgets = cache.widgets ?? [];
    store.widgetsLoaded = store.widgets.length > 0;
    store.levels = cache.levels ?? [];
    for (const [id, list] of cache.messages ?? []) store.messages.set(id, list);
  }
  call("chats_load").then((chats) => {
    store.local = Array.isArray(chats) ? chats : [];
    for (const chat of store.local) { putThread(chat.thread); store.messages.set(chat.thread.id, chat.messages); for (const run of chat.runs ?? []) store.runs.push(run); }
    tell("threads", "runs");
  }).catch(() => {});
  return boot;
}

let caching = 0, cached = "";
function remember() {
  clearTimeout(caching);
  caching = setTimeout(() => {
    if (!store.boot?.paired) return;
    const threads = store.threads.filter((t) => !t.local && !t.id.startsWith("thr_pending_")).slice(0, 40);
    const messages = threads.slice(0, 12).map((t) => [t.id, messagesOf(t.id).filter((m) => m.status !== "streaming" && !m.pending).slice(-40)]).filter(([, list]) => list.length);
    const next = { me: store.me, threads, widgets: store.widgets, levels: store.levels, messages }, is = JSON.stringify(next);
    if (is === cached) return;
    cached = is;
    keep("cache", next);
  }, 4000);
}

export async function load() {
  const known = Boolean(store.me), extras = () => Promise.allSettled([loadAlerts(), loadCommands(), loadModels()]);
  const [me] = await Promise.allSettled([api("GET", "/me"), overview(false, known), known && extras()]);
  if (me.status === "fulfilled") {
    store.me = me.value;
    store.can = me.value.capabilities ?? {};
    tell("me", "threads");
    if (!known) { extras(); loadDesk(); loadWatches(); }
    if (store.can.dashboard) loadWidgets();
    // Someone else's computer has the Workboard and nothing else.
    if (guest()) { goTo("board"); store.offline = false; store.error = null; tell("notice"); }
  } else if (me.reason?.status !== 401) fail(me.reason);
  if (store.selected) loadMessages(store.selected);
}

export async function retryConnection() {
  try {
    await api("GET", "/me");
    store.offline = false;
    store.returned = true;
    tell("notice");
    setTimeout(() => { store.returned = false; tell("notice"); }, 2200);
    await load();
  } catch {
    toast("Still offline. Will keep trying.");
  }
}

async function overview(quiet = false, includeSide = true) {
  try {
    const [threads, runs] = await Promise.all([api("GET", "/threads", { query: { limit: 50 } }), api("GET", "/runs", { query: { status: "recent", limit: 50 } })]);
    const mine = store.threads.filter((t) => t.local || t.id.startsWith("thr_pending_"));
    const fresh = (threads.items ?? []).filter((t) => t.id !== STUDIO);
    // A move still on its way to the server is newer than this list.
    if (pinning) for (const one of fresh) one.pinned = thread(one.id)?.pinned ?? null;
    // One opened from a link or an older page stays until it is left.
    const before = new Map(store.threads.map((t) => [t.id, t.job]));
    const open = current();
    if (open && !open.local && !fresh.some((t) => t.id === open.id) && !mine.includes(open)) fresh.push(open);
    store.threads = [...mine, ...fresh].sort(byNewest);
    jobsMoved(before, fresh);
    takeRuns(runs.items ?? []);
    joinShared();
    tell("threads", "runs");
    remember();
    loadBoard();
    if (includeSide) { loadWatches(); loadDesk(); }
  } catch (error) { if (quiet) throw error; if (error?.status !== 404) fail(error); }
}

/** Runs in chats others shared are not in the list of your own, so the chat says which one is going. */
async function joinShared() {
  for (const item of store.threads) {
    if (!guestIn(item) || !item.activeRunId || following.has(item.activeRunId)) continue;
    try {
      const run = await api("GET", "/runs/" + item.activeRunId);
      if (item.id === store.selected) await loadMessages(item.id);
      putRun(run);
      if (isActive(run)) follow(run);
    } catch { /* It ended while we looked. */ }
  }
}

/** While a shared chat is open, what others write in it shows within seconds. */
let watching = false;
export async function watchShared() {
  const item = current();
  if (watching || !item?.shared || item.local || !store.boot?.paired || runOf(item.id)) return;
  watching = true;
  try {
    const fresh = await api("GET", "/threads/" + item.id), moved = fresh.updatedAt !== item.updatedAt || fresh.activeRunId;
    if (!moved) return;
    putThread(fresh);
    await loadMessages(item.id);
    if (fresh.activeRunId && !following.has(fresh.activeRunId)) { const run = await api("GET", "/runs/" + fresh.activeRunId); putRun(run); if (isActive(run)) follow(run); }
  } catch (error) {
    // The person who shared it has taken it back.
    if (error?.status === 404 && guestIn(item)) { drop(item.id); toast("That chat is no longer shared with you"); }
  } finally { watching = false; }
}
function drop(id) { store.threads = store.threads.filter((t) => t.id !== id); if (store.selected === id) goHome(); tell("threads"); }

export async function chatPeople(id, method = "GET", who = null, role = null) {
  const value = await api(method, `/threads/${id}/people${who ? "/" + who : ""}`, role ? { body: { role } } : {}), item = thread(id);
  if (item) putThread({ ...item, people: value.items, shared: value.items.length > 0 });
  return value;
}
export async function leaveChat(id, me) {
  await api("DELETE", `/threads/${id}/people/${me}`);
  drop(id);
}

function takeRuns(items) {
  let changed = false;
  for (const run of items) {
    const known = runBy(run.id);
    // The open line knows more than this list does.
    if (known && isActive(known) && following.has(run.id) && isActive(run)) continue;
    if (known && known.updatedAt === run.updatedAt && known.status === run.status) continue;
    putRun(run);
    changed = true;
    if (known && isActive(known)) over(run);
  }
  for (const run of store.runs) if (isActive(run) && !run.local) follow(run);
  for (const id of [...store.queued.keys()]) release(id);
  if (changed) tell("runs", "threads");
}

export async function refresh() {
  if (!store.boot?.paired) return;
  try {
    // Someone may have shared a chat since the last look.
    if (store.can.people) await overview(true);
    else { const runs = await api("GET", "/runs", { query: { status: "recent", limit: 50 } }); takeRuns(runs.items ?? []); loadBoard(); loadWatches(); loadDesk(); }
  } catch { if (guest()) loadBoard(); return; }
  loadAlerts();
}

export async function loadCommands() { if (!store.can.commands) return; try { store.commands = (await api("GET", "/commands")).items ?? []; tell("commands"); } catch { /* The next visit tries again. */ } }
export async function loadModels() {
  if (!store.can.models) return;
  try {
    const value = await api("GET", "/models");
    store.levels = (value.levels ?? []).map((l) => ({ id: l.id, model: l.model || value.current?.model, models: l.models ?? [] }));
    store.providers = (value.providers ?? []).map((p) => ({ id: p.slug, name: p.name || p.slug, models: (p.models ?? []).filter((m) => typeof m === "string" && m) })).filter((p) => p.models.length);
    tell("models");
  } catch { /* The picker says so. */ }
}

const whole = new Set();
export async function loadMessages(id) {
  if (thread(id)?.local || id.startsWith("thr_pending_")) return;
  try {
    let all = [], before = null;
    while (all.length < 300) {
      const page = await api("GET", `/threads/${id}/messages`, { query: { limit: all.length ? 100 : 40, before } });
      const items = page.items ?? [];
      // Everything before the newest page was read when this chat was first opened.
      const known = all.length ? null : messagesOf(id), from = known?.length && items.length ? known.findIndex((m) => m.id === items[0].id) : -1;
      if (from > 0 && whole.has(id)) { all = [...known.slice(0, from), ...items]; break; }
      all = [...items, ...all];
      if (!before && !messagesOf(id).length) { store.messages.set(id, all); tell("thread:" + id); }
      before = page.nextCursor;
      if (!before || !items.length) break;
    }
    whole.add(id);
    store.earlier.set(id, before || null);
    const mine = messagesOf(id).filter((m) => (m.status === "streaming" || m.pending) && !all.some((o) => o.id === m.id));
    store.messages.set(id, [...all, ...mine]);
    tell("thread:" + id);
    remember();
  } catch (error) { if (!messagesOf(id).length) fail(error); }
}

export async function loadEarlier(id) {
  const before = store.earlier.get(id);
  if (!before || thread(id)?.local) return 0;
  try {
    const page = await api("GET", `/threads/${id}/messages`, { query: { limit: 50, before } });
    const items = page.items ?? [];
    store.earlier.set(id, items.length ? page.nextCursor || null : null);
    if (items.length) {
      const existing = messagesOf(id), seen = new Set(existing.map((m) => m.id));
      store.messages.set(id, [...items.filter((m) => !seen.has(m.id)), ...existing]);
      tell("thread:" + id);
    }
    return items.length;
  } catch (error) { fail(error); return 0; }
}

// Going places --------------------------------------------------------------------------------

export function goHome(compose = false) { store.selected = null; store.page = "home"; tell("page"); if (compose) shout("compose"); }
export function goTo(page) { store.selected = null; store.page = page; tell("page"); if (page === "dashboard") loadWidgets(); if (page === "board") loadBoard(); }
/** A finished job that was put away opens like any other. */
async function fetchThread(id) {
  if (!id) return;
  try { putThread(await api("GET", "/threads/" + id)); } catch (error) { return void fail(error); }
  if (thread(id)) openThread(id);
}
export function openThread(id) {
  if (!thread(id)) return void fetchThread(id);
  store.selected = id;
  store.page = "chat";
  tell("page");
  loadMessages(id);
  const run = runOf(id);
  if (run && !run.local) follow(run);
}
export function startChat(words) { setDraft(null, words); goHome(true); }
/** More to say about something that was decided. It goes to the job that came of it, or to the main chat. */
export async function addNote(item) {
  const id = item.jobThreadId ?? store.threads.find((t) => t.main)?.id, words = `About my answer to "${item.title}": `;
  if (!id) return startChat(words);
  await openThread(id);
  setDraft(id, words);
  shout("compose");
}
export function askAndy(words) {
  const open = current();
  if (!open || open.local || runOf(open.id)) return startChat(words);
  setDraft(open.id, words);
  shout("compose");
}

// Following a run --------------------------------------------------------------------------------

const following = new Set();
const streaming = new Map();
function follow(run) {
  if (following.has(run.id) || run.id.startsWith("run_pending_")) return;
  following.add(run.id);
  call("follow", { id: run.id }).catch(() => following.delete(run.id));
}

async function check(id) {
  const run = runBy(id);
  try {
    const value = await api("GET", "/runs/" + id);
    putRun(value);
    if (run) { await loadMessages(run.threadId); summarise(run.threadId); release(run.threadId); if (isActive(run)) over(value); }
  } catch (error) { if (error?.status === 404 && run) { run.status = "failed"; putRun(run); } }
}

function hear(news) {
  switch (news.type) {
    case "run-event": return onEvent(news.runId, news.name, news.data ?? {});
    case "work": return void dispatchEvent(new CustomEvent("andy-work", { detail: news }));
    case "run-restart": {
      const run = runBy(news.runId), id = streaming.get(news.runId);
      // The words come again from the start.
      if (run && id) putMessage(run.threadId, { id, text: "" });
      return;
    }
    case "run-check": return void check(news.runId);
    case "run-done": following.delete(news.runId); if (isActive(runBy(news.runId))) check(news.runId); return;
    case "offline": store.offline = true; store.returned = false; return tell("notice");
    case "online":
      if (news.seen) { store.offline = false; store.returned = true; setTimeout(() => { store.returned = false; tell("notice"); }, 2200); }
      store.offline = false;
      tell("notice");
      return void load();
    case "signed-out": return shout("signed-out");
    case "window": return shout("window", news);
    case "local": return onLocal(news);
    default: return shout(news.type, news);
  }
}

/** Whether the newest words in a chat are a question with answers to pick from. */
const asksNow = (id) => { const last = messagesOf(id).findLast((m) => m.role !== "owner" && m.text); return Boolean(last) && parse(last.text).some((b) => b.type === "ask"); };
/** Says once that a run ended, whether that was heard live or found out later. */
const told = new Set();
function over(run) {
  if (told.has(run.id) || !["done", "failed"].includes(run.status)) return;
  told.add(run.id);
  const item = thread(run.threadId), title = item?.title || "Andy";
  // A thread of its own work is over when the work is, and the server knows that a moment later.
  if (item?.job && run.status === "done") return void setTimeout(() => overview(true).catch(() => {}), 1500);
  if (run.status === "failed") return shout("finished", { threadId: run.threadId, outcome: "failed", title, body: run.error?.message || "Andy could not finish this." });
  shout("finished", { threadId: run.threadId, outcome: asksNow(run.threadId) ? "needs" : "done", title, body: item?.preview || "Andy is done." });
}
/** Work in a thread of its own that changed since the last look. */
const JOBS = { done: ["done", "Andy is done."], failed: ["failed", "Andy could not finish this."], waiting: ["needs", "Andy needs your answer."] };
function jobsMoved(before, fresh) {
  for (const item of fresh) {
    const was = before.get(item.id);
    if (was && item.job && was !== item.job && JOBS[item.job]) shout("finished", { threadId: item.id, outcome: JOBS[item.job][0], title: item.title || "Andy", body: item.preview || JOBS[item.job][1] });
  }
}

function onEvent(id, name, data) {
  const run = runBy(id);
  if (!run) return;
  const at = data.at ?? now(), threadId = run.threadId, topic = "thread:" + threadId;
  const done = () => { run.endedAt = at; run.updatedAt = at; run.note = null; if (run.approval?.status === "pending") run.approval = { ...run.approval, status: "withdrawn" }; following.delete(id); streaming.delete(id); };
  switch (name) {
    case "run.started":
      if (run.status === "queued") run.status = "running";
      if (level(data.route?.level)) run.route = data.route;
      break;
    case "message.started":
      if (!data.messageId) return;
      streaming.set(id, data.messageId);
      return putMessage(threadId, { id: data.messageId, role: "andy", text: messagesOf(threadId).find((m) => m.id === data.messageId)?.text ?? "", status: "streaming", runId: id, createdAt: at });
    case "message.delta": {
      const messageId = data.messageId || streaming.get(id);
      if (!messageId || !data.delta) return;
      streaming.set(id, messageId);
      const known = messagesOf(threadId).find((m) => m.id === messageId);
      // The words of a reply change in place. Only its own row is redrawn.
      if (known) { known.text += data.delta; known.status = "streaming"; return tell("words:" + threadId); }
      return putMessage(threadId, { id: messageId, role: "andy", text: data.delta, status: "streaming", runId: id, createdAt: at });
    }
    case "message.completed": {
      const messageId = data.messageId || streaming.get(id);
      if (!messageId) return;
      streaming.delete(id);
      putMessage(threadId, { id: messageId, role: "andy", text: data.text ?? "", names: data.names ?? [], status: data.status || "final", runId: id, createdAt: at });
      return summarise(threadId);
    }
    case "run.progress": {
      if (!data.step?.id) return;
      const steps = run.progress.filter((s) => !s.id.startsWith("step_opt_")), found = steps.findIndex((s) => s.id === data.step.id);
      if (found < 0) steps.push(data.step); else steps[found] = data.step;
      run.progress = steps.slice(-80);
      break;
    }
    case "run.update": {
      // He has gone back to work, so what he just wrote moves up between his steps.
      if (!data.step?.id) return;
      const messageId = data.messageId || streaming.get(id);
      if (messageId) { streaming.delete(id); dropMessage(threadId, messageId); }
      if (!run.progress.some((s) => s.id === data.step.id)) run.progress = [...run.progress.filter((s) => !s.id.startsWith("step_opt_")), data.step];
      break;
    }
    case "run.note": if (data.note) run.note = data.note; break;
    case "approval.requested":
      run.approval = data.approval;
      run.status = "waiting";
      shout("needs-you", { threadId, title: thread(threadId)?.title || "Andy", body: data.approval?.title || "Andy needs your answer." });
      break;
    case "approval.resolved":
      if (run.approval?.id !== data.approvalId) return;
      run.approval = { ...run.approval, status: data.status || "withdrawn" };
      if (run.status === "waiting" && ["approved", "rejected"].includes(data.status)) run.status = "running";
      break;
    case "run.completed":
      run.status = "done"; run.error = null; done();
      if (data.messageId) run.resultMessageId = data.messageId;
      if (store.can.dashboard) loadWidgets();
      loadWatches();
      over(run);
      release(threadId); remember();
      break;
    case "run.failed":
      run.status = "failed"; run.error = data.error ?? { message: "Andy could not finish this." }; done();
      over(run);
      release(threadId);
      break;
    case "run.cancelled": run.status = "cancelled"; done(); handBack(threadId); break;
    case "goal.updated": { const item = thread(data.goal?.threadId); if (item) item.goal = data.goal; return tell("threads", topic); }
    default: return;
  }
  run.updatedAt = at;
  if (STEPS.has(name)) tellSteps(threadId); else tell("runs", topic);
}

// Sending ---------------------------------------------------------------------------------------------

export async function send(words, { attachments = [], to = store.selected, voice = false } = {}) {
  const text = words.trim();
  if (!text && !attachments.length) return;
  if (thread(to)?.local) return sendLocal(thread(to), text);
  if (text.startsWith("/") && !attachments.length && store.can.commands) return command(text, to);
  const model = chosenModel();
  if (model) keep("modelUse", counted(store.kept.modelUse, model));
  let id = to;
  const stamp = ++serial, title = text.slice(0, 60) || "Picture";
  const owner = { id: `msg_pending_${stamp}`, role: "owner", text: text || "Sending a picture", createdAt: now(), status: "final", pending: true };
  const optimistic = (threadId) => {
    putMessage(threadId, owner);
    putRun({ id: `run_pending_${stamp}`, threadId, status: "queued", title: text.slice(0, 80), startedAt: owner.createdAt, updatedAt: owner.createdAt, progress: [{ id: `step_opt_${stamp}`, label: "Thinking", state: "running" }] });
  };
  if (id && runOf(id)) return queue(id, text);
  clearError();
  if (!id) {
    // The conversation is on screen before the server has heard of it.
    id = `thr_pending_${stamp}`;
    putThread({ id, title, preview: "", updatedAt: now(), fullAccess: store.options.fullAccess, model: store.options.model, effort: { mode: store.options.effort ?? "auto" } });
    optimistic(id);
    store.selected = id;
    store.page = "chat";
    tell("page");
    try {
      const body = { title };
      const { model, effort, fullAccess } = store.options;
      if (fullAccess) body.fullAccess = true;
      let made = await api("POST", "/threads", { body });
      if (model || effort) made = await api("PATCH", "/threads/" + made.id, { body: { ...(model ? { model } : {}), ...(effort ? { effort } : {}) } });
      store.options = { model: null, effort: null, fullAccess: false };
      rename(id, made);
      id = made.id;
    } catch (error) { undo(id, stamp, text); store.threads = store.threads.filter((t) => t.id !== id); if (store.selected === id) goHome(); tell("threads"); return fail(error); }
  } else {
    optimistic(id);
    const item = thread(id);
    if (!item.title || item.title === "New conversation") item.title = title;
    putThread({ ...item, preview: text.slice(0, 120), updatedAt: now() });
  }
  try {
    const answer = await api("POST", `/threads/${id}/messages`, { body: { text, attachments: attachments.map((a) => ({ id: a })), ...(voice ? { voice: true } : {}) } });
    if (!answer.message || !answer.run) throw { message: "Andy returned an unexpected response." };
    const list = messagesOf(id).slice(), at = list.findIndex((m) => m.id === owner.id);
    // The same row stays on screen; it only learns its real name.
    if (at >= 0) list[at] = { ...answer.message, row: owner.id };
    store.messages.set(id, list);
    const waiting = runBy(`run_pending_${stamp}`), stopping = waiting?.status === "stopping";
    store.runs = store.runs.filter((r) => r !== waiting);
    const run = answer.run;
    if (!run.progress?.length && isActive(run)) run.progress = waiting?.progress ?? [];
    putRun(run);
    follow(run);
    if (stopping) stop(run.id);
  } catch (error) { undo(id, stamp, text); fail(error); }
}

function undo(threadId, stamp, words) {
  dropMessage(threadId, `msg_pending_${stamp}`);
  store.runs = store.runs.filter((r) => r.id !== `run_pending_${stamp}`);
  const home = threadId.startsWith("thr_pending_") ? null : threadId;
  if (!draft(home).trim()) setDraft(home, words);
  tell("runs", "thread:" + threadId);
}

/** The server's name for a conversation that was already on screen. */
function rename(from, made) {
  store.messages.set(made.id, messagesOf(from));
  store.messages.delete(from);
  for (const run of store.runs) if (run.threadId === from) run.threadId = made.id;
  if (store.drafts.has(from)) { store.drafts.set(made.id, store.drafts.get(from)); store.drafts.delete(from); persistDrafts(); }
  if (store.photos.has(from)) { store.photos.set(made.id, store.photos.get(from)); store.photos.delete(from); }
  store.threads = store.threads.filter((t) => t.id !== from);
  if (store.selected === from) store.selected = made.id;
  putThread(made);
  shout("renamed", { from, to: made.id });
  tell("threads", "runs");
}

export async function steer(words, threadId) {
  const run = runOf(threadId);
  if (!run) return send(words, { to: threadId });
  if (!store.can.steer || run.local || (guestIn(thread(threadId)) && askedBy(run)) || run.id.startsWith("run_pending_")) return queue(threadId, words);
  try { await api("POST", `/runs/${run.id}/steer`, { body: { text: words } }); toast("Andy has it"); }
  catch { if (runOf(threadId)) queue(threadId, words); else send(words, { to: threadId }); }
}

export function queue(threadId, words) {
  const text = words.trim();
  if (!text) return;
  store.queued.set(threadId, store.queued.has(threadId) ? store.queued.get(threadId) + "\n" + text : text);
  tell("queue");
}
export function unqueue(threadId) { const words = store.queued.get(threadId); store.queued.delete(threadId); tell("queue"); return words; }
function release(threadId) {
  if (!store.queued.has(threadId) || runOf(threadId)) return;
  // The server closes the finished run a moment after saying so.
  setTimeout(() => { if (!runOf(threadId) && store.queued.has(threadId)) send(unqueue(threadId), { to: threadId }); }, 400);
}
function handBack(threadId) {
  const words = unqueue(threadId);
  if (words) setDraft(threadId, [draft(threadId), words].filter(Boolean).join("\n"));
}

export async function stop(id) {
  const run = runBy(id);
  if (!run || run.status === "stopping") return;
  run.status = "stopping";
  putRun(run);
  if (run.local) return void call("local_stop", { chat: run.threadId });
  if (id.startsWith("run_pending_")) return;
  try { const next = await api("POST", `/runs/${id}/stop`); if (next?.id) putRun(next); } catch (error) { fail(error); check(id); }
}

/** Older servers have no nudge, and a chat on this computer has no one to nudge. */
export const canNudge = (item) => !item.local && !guestIn(item) && store.commands.some((one) => one.name === "nudge");

export async function command(text, to = store.selected) {
  try {
    let id = to;
    if (!id) { const made = await api("POST", "/threads", { body: { title: "New conversation" } }); putThread(made); id = made.id; openThread(id); }
    const value = await api("POST", `/threads/${id}/commands`, { body: { input: text } });
    if (value.summary) toast(value.summary);
    if (value.parentMessage) putMessage(id, value.parentMessage);
    let target = id;
    if (value.thread) {
      if (value.action === "archived_thread") { store.threads = store.threads.filter((t) => t.id !== value.thread.id); if (store.selected === value.thread.id) goHome(); tell("threads"); }
      else putThread(value.thread);
      if (value.action === "switch_thread") { target = value.thread.id; openThread(target); }
    }
    if (value.ownerMessage) putMessage(target, value.ownerMessage);
    if (value.message) putMessage(target, value.message);
    if (value.run) { putRun(value.run); if (isActive(value.run)) follow(value.run); }
    if (value.action === "open_desktop") shout("open-pane", "screen");
    if (value.action === "reload_messages") { whole.delete(target); store.messages.set(target, []); loadMessages(target); }
  } catch (error) { fail(error); }
}

export async function fork(parentId, title, { history = true, prompt = null } = {}) {
  try {
    const body = { title: title.trim() || "Linked conversation", copyHistory: history };
    if (prompt?.trim()) body.prompt = prompt.trim();
    const value = await api("POST", `/threads/${parentId}/fork`, { body });
    if (value.parentMessage) putMessage(parentId, value.parentMessage);
    if (!value.thread) return;
    putThread(value.thread);
    if (value.message) putMessage(value.thread.id, value.message);
    if (value.run) putRun(value.run);
    openThread(value.thread.id);
    toast(`Opened ${value.thread.title}`);
  } catch (error) { fail(error); }
}

/** The conversations kept at the top, in order. The server holds the order, so every device shows the same one. */
export const MAX_PINS = 12;
export const pins = () => store.threads.filter((t) => !t.archived && !t.local && Number.isInteger(t.pinned)).sort((a, b) => a.pinned - b.pinned);
let pinning = 0;
const place = (ids) => { for (const one of store.threads) { const at = ids.indexOf(one.id); one.pinned = at < 0 ? null : at; } tell("threads"); };
export async function pin(ids) {
  if (ids.length > MAX_PINS) return toast(`You can pin up to ${MAX_PINS} chats`);
  const before = pins().map((t) => t.id);
  place(ids);
  pinning += 1;
  try { await api("PUT", "/threads/order", { body: { ids } }); }
  catch (error) { place(before); fail(error); }
  finally { pinning -= 1; }
}

export async function archive(id) {
  const item = thread(id);
  if (!item) return;
  store.threads = store.threads.filter((t) => t.id !== id);
  if (store.selected === id) goHome();
  tell("threads");
  if (item.local) { store.local = store.local.filter((c) => c.thread.id !== id); saveLocal(); toast("Archived"); return; }
  try {
    await api("PATCH", "/threads/" + id, { body: { archived: true } });
    toast("Archived", ["Undo", () => unarchive(item)]);
  } catch (error) { putThread(item); fail(error); }
}
export async function unarchive(item) {
  const id = typeof item === "string" ? item : item?.id;
  if (!id) return;
  try {
    const restored = await api("PATCH", "/threads/" + id, { body: { archived: false } });
    putThread(restored);
    toast("Restored");
  } catch (error) { fail(error); }
}

// Settings of a conversation --------------------------------------------------------------------------

async function change(values, shown) {
  const item = current();
  if (!item) { Object.assign(store.options, shown.options); return tell("choice"); }
  const before = { ...item };
  putThread({ ...item, ...shown.thread });
  tell("choice");
  if (item.local) return;
  try {
    const saved = await api("PATCH", "/threads/" + item.id, { body: values });
    putThread(saved);
    // An answer is sized when its message is sent, so say which one a change is for.
    const choice = "effort" in values ? level(values.effort)?.name ?? "Auto" : "The new model";
    if (saved.applies === "now") toast("Starting again with your change");
    else if (saved.applies === "next") toast(choice + " starts with your next message");
  } catch (error) { putThread(before); fail(error); }
  tell("choice");
}
export const setModel = (model) => change({ model }, { options: { model }, thread: { model, provider: null } });
export const setEffort = (effort) => change({ effort: effort ?? "auto" }, { options: { effort }, thread: { effort: { mode: effort ?? "auto" } } });
export const setFullAccess = (on) => change({ fullAccess: on }, { options: { fullAccess: on }, thread: { fullAccess: on } });
const saveTitle = (id, title) => api("PATCH", "/threads/" + id, { body: { title } }).then(putThread, fail);
export const renameThread = (id, title) => { const item = thread(id); if (item?.local) { item.title = title; saveLocal(); return tell("threads", "thread:" + id); } return saveTitle(id, title); };

// Approvals, alerts and widgets ------------------------------------------------------------------------

export async function decide(approval, choice) {
  if (approval.localCall) {
    const run = runBy(approval.runId);
    await call("local_answer", { call: approval.localCall, yes: choice === "approve" });
    if (run) { run.approval = null; run.status = "running"; putRun(run); }
    return;
  }
  const run = runBy(approval.runId);
  try {
    const value = await call("decide", { id: approval.id, choice });
    loadBoard();
    if (run) {
      run.approval = value.approval ?? { ...approval, status: choice === "reject" ? "rejected" : "approved" };
      if (run.status === "waiting") run.status = "running";
      putRun(run);
      follow(run);
    }
  } catch (error) { if (error?.status === 409) check(approval.runId); throw error; }
}

/** Everyone but the owner sees the Workboard only. */
export const guest = () => Boolean(store.me) && !store.can.chat && Boolean(store.can.board);

/** What waits for a decision here: the steps in chats, and whatever only the Workboard has. */
export const waitingCount = () => quiet() ? 0 : new Set([...pendingApprovals().map((a) => a.id), ...(store.board?.decisions ?? []).filter((d) => d.canDecide).map((d) => d.id)]).size;
export function takeBoard(value) {
  store.board = value;
  store.boardMissing = false;
  tell("board");
}
export async function loadBoard() {
  try {
    const fresh = await api("GET", "/board");
    if (JSON.stringify(fresh) !== JSON.stringify(store.board)) { store.board = fresh; store.boardMissing = false; tell("board"); }
  } catch (error) { if (error?.status === 404 && !store.boardMissing) { store.boardMissing = true; tell("board"); } }
}
export const boardThread = (id) => api("GET", `/board/threads/${id}`);
export async function startShared(body) { const made = await api("POST", "/board/threads", { body }); loadBoard(); return made; }

// Side threads and what Andy still watches ----------------------------------------------------------------

export const sideThread = (card) => store.threads.find((t) => t.card === card && !t.archived) ?? null;
export async function startSideThread(card, { title, goal, effort, named }) {
  const value = await api("POST", `/threads/${store.selected}/cards`, { body: { card, title, goal, named, ...(effort ? { effort } : {}) } });
  if (value.thread) putThread(value.thread);
  if (value.run) { putRun(value.run); if (isActive(value.run)) follow(value.run); }
}
const going = (watch) => watch.state !== "done" && watch.state !== "replaced";
/** What the work in a thread is still waiting for. */
export const unfinished = (id) => store.watches.filter((w) => w.threadId === id && going(w)).sort((a, b) => new Date(b.startedAt) - new Date(a.startedAt))[0] ?? null;
export const watchesFor = (id) => store.watches.filter((w) => (w.threadId === id || w.parentThreadId === id) && going(w));
export async function loadWatches() {
  if (!store.can.watches) return;
  try {
    const items = (await api("GET", "/watches")).items ?? [];
    if (JSON.stringify(items) !== JSON.stringify(store.watches)) { store.watches = items; tell("watches"); }
  } catch { /* The next look brings them. */ }
}
/** What needs an answer, what he works on and what finished since the last look. */
export async function loadDesk() {
  if (!store.can.desk) return;
  try {
    const desk = await api("GET", "/desk");
    for (const list of ["needs", "ready"]) if (desk[list]) desk[list] = desk[list].filter((need) => !answered.has(need.id));
    if (JSON.stringify(desk) !== JSON.stringify(store.desk)) { store.desk = desk; tell("desk"); }
  } catch { /* The next look brings it. */ }
}
const answered = new Set();
/** Every question that is open, whether it asks for the reader or only lies ready for them. */
export const openNeeds = () => [...store.desk.needs, ...(store.desk.ready ?? [])];
/** With Ultra on nothing may ask, ring or count. */
export const quiet = () => store.desk.ultra?.on === true;
const without = (id) => ({ ...store.desk, needs: store.desk.needs.filter((n) => n.id !== id), ready: store.desk.ready?.filter((n) => n.id !== id) });
/** Yes to the questions that were on screen. One that came up since stays. */
export async function yesToAll(needs) {
  for (const need of needs) answered.add(need.id);
  store.desk = { ...store.desk, needs: store.desk.needs.filter((n) => !answered.has(n.id)), ready: store.desk.ready?.filter((n) => !answered.has(n.id)) };
  tell("desk");
  try {
    const { missed } = await api("POST", "/desk", { body: { yes: needs.map(({ id, asked }) => ({ id, asked: asked ?? "" })) } });
    if (missed) fail({ message: `${missed} of them did not go through. ${missed === 1 ? "It is" : "They are"} still on the list.` });
  } catch (error) { fail(error); }
  for (const need of needs) answered.delete(need.id);
  loadDesk();
}
/** Archives finished jobs. Their conversations can be brought back. */
export async function archiveJobs(ids) {
  store.desk = { ...store.desk, over: (store.desk.over ?? []).filter((job) => !ids.includes(job.threadId)) };
  for (const item of store.threads) if (ids.includes(item.id)) item.archived = true;
  tell("desk");
  tell("threads");
  try { await api("POST", "/desk", { body: { archive: ids } }); } catch (error) { fail(error); refresh(); }
  loadDesk();
}
/** Opens a finished job to say what is not right about it. */
export async function tellAbout(job) {
  await openThread(job.threadId);
  shout("compose");
}
/** Answers a question from another thread without leaving this one. */
export async function answerThere(need, words) {
  answered.add(need.id);
  store.desk = without(need.id);
  tell("desk");
  try {
    if (!thread(need.threadId)) putThread(await api("GET", "/threads/" + need.threadId));
    await send(words, { to: need.threadId });
  } catch (error) { fail(error); }
  // By now his own list knows. If it did not arrive, the question comes back.
  setTimeout(() => { answered.delete(need.id); loadDesk(); }, 4000);
}
const answeredCards = new Set();
/** Answers a side thread's question from its card in the main chat. The same as answering it there or from the list. */
export async function answerCard(message, threadId, words) {
  if (answeredCards.has(message.id)) return;
  answeredCards.add(message.id);
  // If it did not arrive, the card still stands and can be used again.
  setTimeout(() => answeredCards.delete(message.id), 20_000);
  await answerThere(openNeeds().find((n) => n.kind !== "approval" && n.threadId === threadId) ?? { id: threadId, threadId }, words);
}
/** Takes a question off the list without an answer. It stays in its own conversation. */
export async function closeNeed(need) {
  store.desk = without(need.id);
  tell("desk");
  try { await api("POST", "/desk", { body: { close: need.threadId, asked: need.asked } }); } catch (error) { fail(error); }
  loadDesk();
}
async function setMode(mode, on) {
  store.desk = { ...store.desk, [mode]: { ...store.desk[mode], on } };
  // What asked until now lies ready the moment Ultra is on, and asks again once it is off.
  if (mode === "ultra") store.desk = { ...store.desk, needs: on ? [] : openNeeds(), ready: on ? openNeeds() : [] };
  tell("board");
  tell("desk");
  try { await api("POST", "/desk", { body: { [mode]: on } }); } catch (error) { fail(error); }
  loadDesk();
}
/** Lets him work through the night, or stops it. */
export const setNight = (on) => setMode("night", on);
/** Lets him go ahead with everything the owner asked for, or has him ask again. */
export const setUltra = (on) => setMode("ultra", on);
/** Opens the place where something was asked, ready for a question about it. */
export function askAbout(need) {
  const open = need.threadId !== STUDIO && thread(need.threadId);
  if (open) openThread(need.threadId);
  const id = open ? need.threadId : store.threads.find((t) => t.main)?.id;
  if (need.kind === "approval" && id && !draft(id)) setDraft(id, `About "${need.text}": `);
  shout("compose");
}
/** A suggestion that is not wanted now. He does not make it again. */
export async function notNow(card) {
  store.desk = { ...store.desk, later: [...store.desk.later, card] };
  tell("desk");
  try { await api("POST", "/desk", { body: { later: card } }); }
  catch (error) { store.desk = { ...store.desk, later: store.desk.later.filter((one) => one !== card) }; tell("desk"); fail(error); }
}
/** Puts one finished line away. The thread and the work behind it carry on, and trouble brings the line back. */
export function putAway(message) {
  keep("putAway", [...(store.kept.putAway ?? []).filter((id) => id !== message), message].slice(-300));
  tell("watches");
}
export const isAway = (message) => {
  if (!store.kept.putAway?.includes(message.id)) return false;
  const report = reportIn(message);
  return Boolean(report) && unfinished(report.thread)?.state !== "trouble";
};

const clearing = new Set();
export async function loadAlerts() {
  if (store.me?.alerts?.enabled === false || !store.can.alerts) return;
  try {
    const items = ((await api("GET", "/alerts", { query: { status: "active", limit: 50 } })).items ?? []).filter((a) => !clearing.has(a.id));
    if (JSON.stringify(items) !== JSON.stringify(store.alerts)) { store.alerts = items; tell("alerts"); }
  } catch { /* The next look brings them. */ }
}
export async function dismiss(ids) {
  for (const id of ids) clearing.add(id);
  store.alerts = store.alerts.filter((a) => !ids.includes(a.id));
  tell("alerts");
  try { await api("POST", "/alerts/dismiss", { body: { ids } }); }
  catch (error) { for (const id of ids) clearing.delete(id); loadAlerts(); fail(error); }
}

let ordering = 0;
export async function loadWidgets() {
  if (!store.can.dashboard) return;
  try {
    const items = (await api("GET", "/widgets")).items ?? [];
    // A move that is not saved yet wins over the server's older order.
    if (ordering) return;
    for (const widget of items) if (store.widgets.find((w) => w.id === widget.id)?.updatedAt !== widget.updatedAt) store.refreshing.delete(widget.id);
    const same = store.widgetsLoaded && JSON.stringify(items) === JSON.stringify(store.widgets);
    store.widgets = items;
    store.widgetsLoaded = true;
    if (same) return;
    tell("widgets");
    remember();
  } catch (error) { if (!store.widgetsLoaded) fail(error); }
}
export function moveWidget(id, onto) {
  const from = store.widgets.findIndex((w) => w.id === id), to = store.widgets.findIndex((w) => w.id === onto);
  if (from < 0 || to < 0 || from === to) return;
  const next = store.widgets.slice();
  next.splice(to, 0, ...next.splice(from, 1));
  store.widgets = next;
  tell("widgets");
  clearTimeout(ordering);
  ordering = setTimeout(async () => {
    try { await api("PUT", "/widgets/order", { body: { ids: store.widgets.map((w) => w.id) } }); } catch (error) { fail(error); }
    ordering = 0;
  }, 700);
}
const widgetCall = (id, method, tail = "", body = null) => api(method, `/widgets/${id}${tail}`, { body }).catch((error) => { fail(error); loadWidgets(); });
export function resizeWidget(id, size) { store.widgets = store.widgets.map((w) => (w.id === id ? { ...w, size } : w)); tell("widgets"); widgetCall(id, "PATCH", "", { size }); }
export function removeWidget(id) { store.widgets = store.widgets.filter((w) => w.id !== id); tell("widgets"); widgetCall(id, "DELETE"); }
export async function refreshWidget(id) {
  store.refreshing.add(id);
  tell("widgets");
  await widgetCall(id, "POST", "/refresh");
  // The numbers land within a few seconds; look often until they do.
  for (let i = 0; i < 10 && store.refreshing.has(id); i++) { await new Promise((r) => setTimeout(r, 3000)); await loadWidgets(); }
  store.refreshing.delete(id);
  tell("widgets");
}

/** One message to one player. The same card is the same message, however often it is pressed. */
export const messagePlayer = (note, words, key) => api("POST", "/player-messages", { body: { to: note.to, text: words, ...(current() && !current().local ? { threadId: store.selected } : {}) }, key });

// Chats with a model on this computer ----------------------------------------------------------------------

/** Chats on your own plan start with every studio tool you have. `servers: null` is all of them. */
export const onPlan = (local) => Boolean(local?.provider.startsWith("plan:"));
export function newLocal(provider, model, name = null) {
  const id = `local_${Date.now().toString(36)}`;
  const item = { id, title: "New conversation", preview: "", updatedAt: now(), local: { provider, model, name, servers: provider.startsWith("plan:") ? null : [] }, model };
  store.local.unshift({ thread: item, messages: [], runs: [] });
  putThread(item);
  store.messages.set(id, []);
  openThread(id);
  shout("compose");
}
let saving = 0;
function saveLocal() {
  clearTimeout(saving);
  saving = setTimeout(() => {
    const chats = store.threads.filter((t) => t.local).slice(0, 200).map((t) => ({ thread: t, messages: messagesOf(t.id).filter((m) => m.status !== "streaming"), runs: store.runs.filter((r) => r.threadId === t.id && !isActive(r)).slice(0, 60) }));
    call("chats_save", { chats }).catch(fail);
  }, 600);
}
export function setLocal(id, values) {
  const item = thread(id), before = item.local, moved = values.provider && values.provider !== before.provider;
  // Another program does not know what this one was told, so it starts fresh and gets the chat so far.
  item.local = { ...before, ...(moved ? { session: null, servers: onPlan(values) === onPlan(before) ? before.servers : onPlan(values) ? null : [] } : {}), ...values };
  if (values.model) item.model = values.model; saveLocal(); tell("thread:" + id, "threads", "choice"); }

async function sendLocal(item, text) {
  if (runOf(item.id)) return queue(item.id, text);
  const stamp = ++serial, at = now();
  putMessage(item.id, { id: `msg_local_${Date.now()}_${stamp}`, role: "owner", text, createdAt: at, status: "final" });
  if (item.title === "New conversation") item.title = text.slice(0, 60);
  putThread({ ...item, preview: text.slice(0, 120), updatedAt: at });
  putRun({ id: `run_local_${Date.now()}_${stamp}`, local: true, threadId: item.id, status: "running", title: text.slice(0, 80), startedAt: at, updatedAt: at, progress: [], note: `Waiting for ${localName(item.local)}…` });
  const messages = messagesOf(item.id).filter((m) => m.text).map((m) => ({ role: m.role === "owner" ? "owner" : "andy", text: m.text }));
  try { await call("local_chat", { ask: { chat: item.id, provider: item.local.provider, model: item.local.model, messages, servers: item.local.servers ?? (onPlan(item.local) ? null : []), ...(item.local.session ? { session: item.local.session } : {}) } }); }
  catch (error) { onLocal({ chat: item.id, kind: "failed", message: error?.message }); }
}

/** The one line that says what a program on this computer is about to do. */
const wants = (what) => String(["command", "what", "file_path", "path", "url", "query", "reason"].map((name) => what?.[name]).find((v) => typeof v === "string" && v.trim()) ?? "It wants to do something on this computer.").slice(0, 400);
function onLocal(news) {
  const run = runOf(news.chat);
  if (!run) return;
  const live = messagesOf(news.chat).findLast((m) => m.status === "streaming"), topic = "thread:" + news.chat;
  const close = (status) => {
    run.status = status; run.endedAt = now(); run.updatedAt = run.endedAt; run.note = null; run.approval = null;
    if (live) putMessage(news.chat, { id: live.id, status: status === "done" ? "final" : status });
    summarise(news.chat); saveLocal(); tell("runs", topic);
    if (status === "cancelled") handBack(news.chat); else release(news.chat);
  };
  switch (news.kind) {
    case "delta":
      if (live) { live.text += news.text; return tell("words:" + news.chat); }
      run.note = null;
      return putMessage(news.chat, { id: `msg_local_${Date.now()}_${++serial}`, role: "andy", text: news.text, createdAt: now(), status: "streaming", runId: run.id });
    case "session": { const item = thread(news.chat); item.local = { ...item.local, session: news.session }; return saveLocal(); }
    case "thinking": if (run.note !== "Thinking it over…") { run.note = "Thinking it over…"; tellSteps(news.chat); } return;
    case "update":
      if (live) { run.progress.push({ id: `said_${++serial}`, kind: "update", label: live.text, names: [] }); dropMessage(news.chat, live.id); }
      return tell("runs", topic);
    case "step": {
      const at = run.progress.findIndex((s) => s.id === news.id), step = { id: news.id, label: news.label, state: news.state };
      if (at < 0) run.progress.push(step); else run.progress[at] = step;
      run.note = null;
      return tellSteps(news.chat);
    }
    case "ask":
      run.status = "waiting";
      run.approval = { id: news.call, localCall: news.call, runId: run.id, threadId: news.chat, status: "pending", title: news.own ? `${news.tool}?` : `Use ${news.tool.replaceAll("_", " ")}?`, own: Boolean(news.own), summary: news.own ? wants(news.arguments) : "This model wants to use a studio tool that can change something.", detail: JSON.stringify(news.arguments, null, 2), choices: [{ id: "approve", label: "Allow once", style: "primary" }, { id: "reject", label: "Not now", style: "destructive" }] };
      return tell("runs", topic);
    case "done": return close("done");
    case "stopped": return close("cancelled");
    case "failed":
      // A conversation it no longer has would fail for ever. The next message starts a new one with the chat so far.
      if (!live) { const item = thread(news.chat); item.local = { ...item.local, session: null }; }
      run.error = { message: news.message || "The model could not answer." }; return close("failed");
  }
}
