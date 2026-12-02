"use strict";
const fs = require("node:fs");
const { prefilter } = require("./public");
const { DEFAULT_WAKE_TIMEOUT_MS } = require("./config");

const HELP_CHANNEL = "1495932687058206822";
const minute = 60000;
const gameplay =
  /\b(?:game|player|party|parties|office|campaign|ballot|election|petition|committee|senat\w*|bill|law|politic\w*|state|turn|resource|mine|mining|build\w*|sectors?|corp\w*|business|charter|bank|character|candidate|run for|race|capacity|bargain\w*|delegates?|influence|legislat\w*|country|nation|shortage|energy|market|union|district|constituency|tutorial|getting started|what do i do)\b/i;

function gameHelpQuestion(content) {
  // Players call the in-game mailbox "emails". Recognize sender controls
  // without admitting login email, account recovery, or external mail apps.
  const text = /\b(?:gmail|outlook|yahoo|hotmail|icloud|protonmail)\b/i.test(content)
    ? content
    : content.replace(/\bblock(?:ing)? (?:people|someone|players?|characters?) from (?:sending (?:me )?)?(?:e-?mails?|messages)\b/gi, "block player messages");
  return prefilter(text).action === "judge" && gameplay.test(text);
}

function createHelp({
  file,
  active,
  staff,
  judge,
  post,
  recent,
  log,
  now = Date.now,
  replyTimeoutMs = DEFAULT_WAKE_TIMEOUT_MS,
}) {
  // Reservations survive retries, uncertain deliveries, and restarts.
  let state = { attempts: [], replies: [], paused: false, muted: {} };
  if (fs.existsSync(file)) state = JSON.parse(fs.readFileSync(file, "utf8"));
  const save = () => {
    fs.writeFileSync(file + ".tmp", JSON.stringify(state), { mode: 0o600 });
    fs.renameSync(file + ".tmp", file);
  };
  const pending = new Map(),
    bursts = new Map();
  let running = false,
    revision = 0;
  function limited(entries, id) {
    return (
      entries.filter((e) => now() - e.at < 10 * minute).length >= 5 ||
      entries.filter((e) => e.id === id && now() - e.at < 30 * minute).length >=
        4
    );
  }
  function ingest(m) {
    if (m.channelId !== HELP_CHANNEL || !m.authorId) return;
    revision++;
    if (
      staff.includes(m.authorId) &&
      /^!keir-help (pause|resume)$/i.test(m.content.trim())
    ) {
      state.paused = /pause$/i.test(m.content.trim());
      pending.clear();
      save();
      return;
    }
    const t = Date.parse(m.at);
    if (
      !active() ||
      state.paused ||
      !Number.isFinite(t) ||
      now() - t > 2 * minute
    )
      return;
    for (const [key, times] of bursts)
      if (now() - times.at(-1) >= minute) bursts.delete(key);
    const times = (bursts.get(m.authorId) || []).filter((x) => t - x < minute);
    times.push(t);
    bursts.set(m.authorId, times);
    if (times.length >= 5) {
      state.muted[m.authorId] = now() + 10 * minute;
      save();
    }
    const previous = pending.get(m.authorId);
    // Giving a human the floor also covers unthreaded answers.
    pending.clear();
    if (state.muted[m.authorId] > now()) return;
    const content =
      previous && t - Date.parse(previous.at) <= 20000
        ? previous.content + "\n" + m.content
        : m.content;
    pending.set(m.authorId, { ...m, content: content.slice(0, 2000) });
  }
  async function tick() {
    if (running) return;
    running = true;
    try {
      for (const [id, m] of pending) {
        if (now() - Date.parse(m.at) < 20000) continue;
        pending.delete(id);
        if (now() - Date.parse(m.at) >= 4 * minute) continue;
        const startedAt = now();
        const permitted = () =>
          active() &&
          !state.paused &&
          !(state.muted[id] > now()) &&
          now() - startedAt < replyTimeoutMs + minute;
        if (
          !permitted() ||
          !gameHelpQuestion(m.content)
        )
          continue;
        for (const key of ["attempts", "replies"])
          state[key] = state[key].filter((e) => now() - e.at < 30 * minute);
        for (const key of Object.keys(state.muted))
          if (state.muted[key] <= now()) delete state.muted[key];
        if (
          limited(state.attempts, id) ||
          limited(state.replies, id) ||
          state.attempts.some((e) => e.msg === m.messageId)
        )
          continue;
        const rev = revision;
        const clear = async () => {
          const latest = await recent();
          return (
            Array.isArray(latest) &&
            latest.some((x) => x.id === m.messageId) &&
            !latest.some(
              (x) =>
                BigInt(x.id) > BigInt(m.messageId) &&
                !x.author?.bot &&
                !x.webhook_id,
            ) &&
            latest.filter(
              (x) =>
                x.author?.id === id && now() - Date.parse(x.timestamp) < minute,
            ).length < 5 &&
            rev === revision &&
            permitted()
          );
        };
        if (!(await clear())) continue;
        state.attempts.push({ id, msg: m.messageId, at: now() });
        save();
        await judge(m, async (text) => {
          if (
            !(await clear()) ||
            limited(state.replies, id) ||
            state.replies.some((e) => e.msg === m.messageId)
          )
            throw Error("help reply suppressed");
          state.replies.push({ id, msg: m.messageId, at: now() });
          save();
          await post(m, text);
        });
      }
    } catch (e) {
      log("new-player-help: " + e.message);
    } finally {
      running = false;
    }
  }
  return { ingest, tick };
}
// This known channel has its own cursor. Guild-wide discovery has a separate
// rate limit and its channel snapshots can lag a newly posted message.
function createHelpWatcher({ recent, ingest, log, now = Date.now }) {
  const started = now();
  let cursor = 0n, busy = false, retryAt = 0;
  async function tick() {
    if (busy || now() < retryAt) return;
    busy = true;
    try {
      const messages = await recent();
      for (const m of messages.slice().reverse()) {
        const id = BigInt(m.id);
        if (id <= cursor) continue;
        if (Date.parse(m.timestamp) >= started && !m.author?.bot && !m.webhook_id) {
          ingest({ channelId: HELP_CHANNEL, channelName: "new-player-help", messageId: m.id,
            authorId: m.author?.id, authorName: m.author?.global_name || m.author?.username,
            content: m.content || "", at: m.timestamp });
        }
        cursor = id;
      }
    } catch (e) {
      retryAt = now() + (e.retryMs || 30000);
      log("new-player-help read: " + e.message);
    } finally { busy = false; }
  }
  return { tick };
}
module.exports = { createHelp, createHelpWatcher, HELP_CHANNEL };
