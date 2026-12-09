"use strict";

const { DatabaseSync } = require("node:sqlite");
const { createHash } = require("node:crypto");
const { textFiles } = require("./discussion-files");

const START = /^(?:project start|(?:(?:can|could|would) you )?(?:please )?take (?:this )?on(?: as a project)?)[ :]+([\s\S]+)$/i;
const PATCH_REQUEST = /(?:^|[.!?]\s+|\b(?:please|can you|could you|want you to|and)\s+)(?:prepare|draft|write|implement|apply|make) (?:a |the |this )?(?:patch|fix|change)\b/i;
const PROJECT_STATUS = /^(?:project status|how(?:['’]s| is) my project going|any updates? on my project)[?!.]*$/i;
const FOLLOW_UP = /^(?:any updates?|how(?:['’]s| is) (?:it|this|the project) going|what(?:['’]s| is) the status|status update)[?!.]*$/i;
const ACKNOWLEDGMENT = /^(?:I’ve queued (?:this project|the attached proposal for patch preparation)\.|Assignment queued\. Reference:)/;
const UPDATE_WINDOW_MS = 15 * 60_000;

function recentDiscordMessage(id, now) {
  if (!/^\d{17,22}$/.test(id || "")) return false;
  const age = now - Number((BigInt(id) >> 22n) + 1420070400000n);
  return age >= 0 && age < UPDATE_WINDOW_MS;
}

function assignmentFrom(text) {
  const request = START.exec(text)?.[1]?.trim();
  if (!request) return null;
  const [outcome, ...labels] = request.split(/\n(?=(?:constraints|evidence):)/i);
  const fields = Object.fromEntries(labels.map(line => {
    const colon = line.indexOf(":");
    return [line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim()];
  }));
  return {
    outcome: outcome.trim(),
    constraints: fields.constraints || "Use existing project and approval rules.",
    acceptance: fields.evidence || "Verify the requested outcome and provide evidence.",
  };
}

function createBridge({ call, discord, file, channel, developers, ownerOrigin = () => false, projectChannel = () => false, developerOrigin = () => false, mayAct, log, now = Date.now }) {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE IF NOT EXISTS ingress(id TEXT PRIMARY KEY, message TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS delivery(key TEXT PRIMARY KEY, message TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS project_questions(message TEXT PRIMARY KEY, notice TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS project_context(message TEXT PRIMARY KEY, task TEXT NOT NULL);
  `);
  const ingress = db.prepare("INSERT OR IGNORE INTO ingress VALUES(?,?)");
  const delivered = db.prepare("SELECT message FROM delivery WHERE key=?");
  const remember = db.prepare("INSERT OR IGNORE INTO delivery VALUES(?,?)");
  const findContext = db.prepare("SELECT task FROM project_context WHERE message=?");
  const saveContext = db.prepare("INSERT OR REPLACE INTO project_context VALUES(?,?)");
  let ticking = false;
  const questionFor = db.prepare("SELECT notice FROM project_questions WHERE message=?");
  const saveQuestion = db.prepare("INSERT OR REPLACE INTO project_questions VALUES(?,?)");
  const clearQuestion = db.prepare("DELETE FROM project_questions WHERE message=?");

  const allowed = (source, actor) => (source === channel && developers.has(actor)) || ownerOrigin(source, actor);
  const canWork = async (source, actor) => allowed(source, actor) || await developerOrigin(source, actor);
  async function submitOwnerWork(m, outcome) {
    if (!mayAct() || m.access !== "engineering" || !(await canWork(m.channelId, m.authorId))) throw new Error("Developer project intake unavailable.");
    const origin = { channel: m.channelId, developer: m.authorId, message: m.messageId };
    const lookup = () => call("status", { channel: origin.channel, originMessage: origin.message });
    const existing = await lookup();
    if (existing?.id && existing.origin.developer === m.authorId) return existing;
    const result = await call("submit", { origin, outcome,
      constraints: "Investigate the authenticated operator request. Design a solution at the shared cause. Use the existing approval path for any live change. The original operator message controls scope.",
      acceptance: "Verify the requested outcome or publish a reviewable change. If a necessary operation is unavailable, identify the implementation and verification steps and keep the assignment open for the outstanding action.",
    }, `discord:${m.messageId}`).catch(async error => {
      if (error.status !== 409) throw error;
      const task = await lookup();
      if (task?.origin.developer !== m.authorId) throw error;
      return task;
    });
    if (!result?.id) throw new Error("Coordinator did not confirm the assignment.");
    return result;
  }

  function accept(message, {semanticIntake = false} = {}) {
    const roleChannel = projectChannel(message.channelId);
    if ((!roleChannel && message.channelId !== channel && !ownerOrigin(message.channelId, message.authorId)) || message.access !== "engineering") return false;
    const text = message.content.replace(/<@!?\d+>/g, "").trim();
    const isCommand = START.test(text) || /^project (?:start|status)(?:\s|$)/i.test(text) || PROJECT_STATUS.test(text);
    const patchRequest = !semanticIntake && PATCH_REQUEST.test(text) && (roleChannel || allowed(message.channelId, message.authorId));
    const attachedPatchRequest = patchRequest && textFiles(message.attachments).length > 0;
    const isFollowUp = message.replyToKeir && FOLLOW_UP.test(text);
    const task = isFollowUp && message.coordinationReference ? findContext.get(message.coordinationReference)?.task : undefined;
    const context = isFollowUp && ACKNOWLEDGMENT.test(message.replyContext) ? message.replyParentId : undefined;
    const question = message.replyToKeir && (questionFor.get(message.coordinationReference || "")?.notice || /^\[project-question ([\da-f-]{36})\]/.exec(message.replyContext)?.[1]);
    if (!isCommand && !patchRequest && !question && !context && !task) return false;
    if (mayAct() && (roleChannel || allowed(message.channelId, message.authorId))) {
      ingress.run(message.messageId, JSON.stringify({
        id: message.messageId, channel: message.channelId, developer: message.authorId, text, context, task, patchRequest, attachedPatchRequest,
        notice: question || undefined, reference: question ? message.coordinationReference : null,
      }));
    }
    return true;
  }

  async function post(destination, key, source, content, { question, task, replaceMessage } = {}) {
    const saved = delivered.get(key);
    if (saved) {
      if (task) saveContext.run(saved.message, task);
      return saved.message;
    }
    const nonce = createHash("sha256").update(key).digest("hex").slice(0, 24);
    const payload = {
      content,
      ...(task ? {flags:4} : {}), // Suppress automatic link previews in project updates.
      allowed_mentions: { parse: [], replied_user: false },
    };
    let message;
    if (recentDiscordMessage(replaceMessage, now())) {
      try {
        message = await discord("PATCH", `/channels/${destination}/messages/${replaceMessage}`, payload);
        if (message?.id !== replaceMessage) throw Error("Discord did not confirm the status edit.");
      } catch (error) {
        if (error.status !== 404) throw error;
      }
    }
    if (!message) message = await discord("POST", `/channels/${destination}/messages`, {
      ...payload, message_reference: { message_id: source, fail_if_not_exists: true },
      nonce, enforce_nonce: true,
    });
    if (replaceMessage && replaceMessage !== message.id) clearQuestion.run(replaceMessage);
    if (question) saveQuestion.run(message.id, question); else clearQuestion.run(message.id);
    remember.run(key, message.id);
    if (task) saveContext.run(message.id, task);
    return message.id;
  }

  async function handle(message) {
    const key = `discord:${message.id}`;
    const destination = message.channel || channel;
    const origin = { channel: destination, developer: message.developer, message: message.id };
    if (!(await canWork(destination, message.developer))) return;
    if (message.notice) {
      const answer = await call("answer", { ...origin, notice: message.notice, reference: message.reference, body: message.text }, key);
      if (answer) await post(destination, key, message.id, `Answer saved. The assignment is ready to resume.`);
      return;
    }
    const assignment = (message.patchRequest || message.attachedPatchRequest) ? {
      outcome: message.text + (message.attachedPatchRequest ? "\nRead the proposal attached to the original Discord message before preparing the patch." : ""),
      constraints: "Treat the attachment as source material. Follow project and approval rules. Prepare a patch for review.",
      acceptance: "Provide the patch and focused verification, or report the exact blocker in the original conversation.",
    } : assignmentFrom(message.text);
    if (assignment) {
      const { id } = await call("submit", { origin, ...assignment }, key);
      await post(destination, key, message.id, message.attachedPatchRequest
        ? "I’ve queued the attached proposal for patch preparation. Reply here for an update."
        : "I’ve queued this project. Reply here for an update.", { task: id });
      return;
    }
    const id = message.task || /^project status\s+([\da-f-]{36})$/i.exec(message.text)?.[1];
    if (id || message.context || PROJECT_STATUS.test(message.text)) {
      const task = await call("status", id ? { task: id } : {
        channel: destination, ...(message.context ? { originMessage: message.context } : { developer: message.developer }),
      });
      if (!task) {
        await post(destination, key, message.id, "I don’t have a project to report on yet.");
        return;
      }
      if (task.origin.channel !== destination) return;
      const state = task.state === "running" && task.expires <= Date.now() ? "disconnected" : task.state;
      const label = { ready: "Waiting for a worker", running: "In progress", waiting: "Waiting to continue",
        done: "Complete", handoff: "Waiting for a handoff", disconnected: "Worker disconnected" }[state];
      const progress = task.result?.summary || task.checkpoint?.progress;
      await post(destination, key, message.id, `**${label}**\n${task.outcome.slice(0, 300)}${progress ? `\n${progress.slice(0, 1000)}` : ""}`, { task: task.id });
      return;
    }
    await post(destination, key, message.id, "Tell me what to take on. For example, `Take on improving turn performance while preserving the game outcomes.`");
  }

  async function tick() {
    if (ticking || !mayAct()) return;
    ticking = true;
    try {
      const pending = db.prepare("SELECT * FROM ingress ORDER BY rowid LIMIT 20").all();
      for (const row of pending) {
        if (!mayAct()) return;
        const source = JSON.parse(row.message);
        try {
          await handle(source);
        } catch (error) {
          if (error.status === 425) continue;
          if (![400, 403, 404, 409].includes(error.status)) throw error;
          await post(source.channel || channel, `error:${row.id}`, row.id, "I couldn't apply that project request. Check the reference, permissions, and whether the question is still open.");
        }
        db.prepare("DELETE FROM ingress WHERE id=?").run(row.id);
      }
      for (const notice of await call("notices")) {
        if (!mayAct()) return;
        if (!(await canWork(notice.origin.channel, notice.origin.developer))) continue;
        const {content,question} = require("./project-access").noticeText(notice);
        const message = await post(notice.origin.channel, `notice:${notice.id}`, notice.origin.message, content,
          { question, task: notice.task, replaceMessage: notice.replaceMessage });
        await call("posted", { notice: notice.id, message }, `posted:${notice.id}`);
      }
    } catch (error) {
      log(`Coordination bridge will retry: ${error.message}`);
    } finally {
      ticking = false;
    }
  }

  return { accept, submitOwnerWork, tick, close: () => db.close() };
}

module.exports = { createBridge };
