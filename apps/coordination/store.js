"use strict";

const { DatabaseSync } = require("node:sqlite");
const { randomUUID, createHash } = require("node:crypto");

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function requireThat(condition, message, status = 400) {
  if (!condition) throw new RequestError(status, message);
}

function field(value, name, limit = 4000) {
  requireThat(typeof value === "string" && value.trim() && value.length <= limit, `Invalid ${name}`);
  return value.trim();
}

function openStore(file, { now = Date.now, leaseMs = 15 * 60_000 } = {}) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS task (
      id TEXT PRIMARY KEY, project TEXT NOT NULL, outcome TEXT NOT NULL,
      constraints TEXT NOT NULL, acceptance TEXT NOT NULL, origin TEXT NOT NULL,
      agent TEXT, offered_to TEXT, claim TEXT, expires INTEGER, state TEXT NOT NULL,
      checkpoint TEXT, result TEXT, created INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS task_queue ON task(project, state, created);
    CREATE TABLE IF NOT EXISTS message (
      id INTEGER PRIMARY KEY, task TEXT, project TEXT NOT NULL, sender TEXT NOT NULL,
      recipient TEXT NOT NULL, body TEXT NOT NULL, created INTEGER NOT NULL, received INTEGER
    );
    CREATE INDEX IF NOT EXISTS mailbox ON message(project, recipient, id);
    CREATE TABLE IF NOT EXISTS notice (
      id TEXT PRIMARY KEY, task TEXT NOT NULL REFERENCES task(id), kind TEXT NOT NULL,
      body TEXT NOT NULL, recipient TEXT, posted TEXT, answer TEXT
    );
    CREATE INDEX IF NOT EXISTS notices_by_task ON notice(task);
    CREATE UNIQUE INDEX IF NOT EXISTS notices_by_post ON notice(posted) WHERE posted IS NOT NULL;
    CREATE TABLE IF NOT EXISTS notice_watch (
      notice TEXT PRIMARY KEY, target TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS archived_notice_post (
      notice TEXT PRIMARY KEY, message TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reconsideration (
      task TEXT NOT NULL, fingerprint TEXT NOT NULL, notice TEXT NOT NULL,
      PRIMARY KEY(task, fingerprint)
    );
    CREATE TABLE IF NOT EXISTS receipt (
      project TEXT NOT NULL, actor TEXT NOT NULL, key TEXT NOT NULL,
      digest TEXT NOT NULL, response TEXT NOT NULL, PRIMARY KEY(project, actor, key)
    );
  `);
  const sql = (query) => db.prepare(query);
  function visibleTask(actor, id) {
    const task = sql("SELECT * FROM task WHERE id=? AND project=?").get(field(id, "task", 100), actor.project);
    requireThat(task && (actor.role === "keir" || task.agent === actor.id), "Unknown assignment", 404);
    return task;
  }

  function ownedTask(actor, input) {
    const task = visibleTask(actor, input.task);
    requireThat(actor.role === "worker" && task.state === "running" && task.claim === input.claim && task.expires > now(),
      "Assignment claim expired or belongs to another run", 409);
    return task;
  }

  function summary(task) {
    const { claim, origin, checkpoint, result, ...publicFields } = task;
    return { ...publicFields, origin: JSON.parse(origin), checkpoint: JSON.parse(checkpoint), result: JSON.parse(result) };
  }

  function addNotice(task, kind, body, recipient = null) {
    const id = randomUUID();
    sql("INSERT INTO notice(id,task,kind,body,recipient) VALUES(?,?,?,?,?)").run(id, task.id, kind, body, recipient);
    return id;
  }

  const handlers = {
    submit(actor, input) {
      requireThat(actor.role === "keir" && actor.intake !== false, "New assignments are paused", 403);
      const origin = {
        channel: field(input.origin?.channel, "channel", 24),
        message: field(input.origin?.message, "message", 24),
        developer: field(input.origin?.developer, "developer", 24),
      };
      requireThat(Object.values(origin).every(value => /^\d{17,22}$/.test(value)), "Invalid Discord origin");
      const id = randomUUID();
      sql("INSERT INTO task(id,project,outcome,constraints,acceptance,origin,state,created) VALUES(?,?,?,?,?,?,'ready',?)")
        .run(id, actor.project, field(input.outcome, "outcome"), field(input.constraints, "constraints"),
          field(input.acceptance, "acceptance"), JSON.stringify(origin), now());
      return { id };
    },
    claim(actor, input) {
      requireThat(actor.role === "worker", "Worker credential required", 403);
      // Disallow concurrent assignments per agent identity. A restart can pick up
      // its own expired claim, or another runner can explicitly recover it.
      const active = sql("SELECT id FROM task WHERE agent=? AND project=? AND state='running' AND expires>?")
        .get(actor.id, actor.project, now());
      requireThat(!active, "Agent already holds an active assignment", 409);
      const task = input.task
        ? sql("SELECT * FROM task WHERE id=? AND project=?").get(field(input.task, "task", 100), actor.project)
        : sql("SELECT * FROM task WHERE project=? AND ((state='ready' AND (agent IS NULL OR agent=?)) OR (state='handoff' AND offered_to=?)) ORDER BY agent IS NULL, created LIMIT 1")
          .get(actor.project, actor.id, actor.id);
      if (!task) return null;
      const offered = task.state === "handoff" && task.offered_to === actor.id;
      const ready = task.state === "ready" && (!task.agent || task.agent === actor.id || (input.task && task.checkpoint));
      const expired = input.task && task.state === "running" && task.expires <= now() && (task.agent === actor.id || task.checkpoint);
      requireThat(ready || expired || offered, "Assignment is unavailable for claim", 409);
      const claim = randomUUID();
      const expires = now() + leaseMs;
      sql("UPDATE task SET agent=?,offered_to=NULL,claim=?,expires=?,state='running' WHERE id=?").run(actor.id, claim, expires, task.id);
      const answers = sql("SELECT id,body AS question,answer FROM notice WHERE task=? AND kind='question' AND answer IS NOT NULL").all(task.id);
      const previous = sql("SELECT kind FROM notice WHERE task=? ORDER BY rowid DESC LIMIT 1").get(task.id);
      return { ...summary(task), reconsidered: previous?.kind === "superseded", state: "running", agent: actor.id, offered_to: null, claim, expires, answers };
    },
    renew(actor, input) {
      const task = ownedTask(actor, input);
      const expires = now() + leaseMs;
      sql("UPDATE task SET expires=? WHERE id=?").run(expires, task.id);
      return { expires };
    },
    checkpoint(actor, input) {
      const task = ownedTask(actor, input);
      const checkpoint = {
        progress: field(input.progress, "progress"),
        next: field(input.next, "next step"),
        artifact: field(input.artifact, "recoverable artifact", 1000),
      };
      sql("UPDATE task SET checkpoint=? WHERE id=?").run(JSON.stringify(checkpoint), task.id);
      return checkpoint;
    },
    handoff(actor, input) {
      const task = ownedTask(actor, input);
      const recipient = field(input.to, "worker", 100);
      requireThat(task.checkpoint, "Save a recoverable checkpoint before a handoff", 409);
      requireThat(recipient !== actor.id && actor.workers.includes(recipient), "Unknown project worker", 404);
      sql("UPDATE task SET state='handoff',offered_to=?,claim=NULL,expires=NULL WHERE id=?").run(recipient, task.id);
      return { id: task.id, offeredTo: recipient };
    },
    question(actor, input) {
      const task = ownedTask(actor, input);
      requireThat(task.checkpoint, "Save a recoverable checkpoint before parking", 409);
      const body = field(input.body, "question", 1200);
      const recipient = input.to == null ? null : field(input.to, "recipient", 100);
      requireThat(!recipient || (recipient !== actor.id && actor.recipients.includes(recipient)), "Unknown project recipient", 404);
      const id = addNotice(task, "question", body, recipient);
      if (input.waitFor) {
        requireThat(!recipient && ["github","human"].includes(input.waitFor),"Invalid wait condition");
        sql("INSERT INTO notice_watch VALUES(?,?)").run(id,input.waitFor);
      }
      if (recipient) sql("INSERT INTO message(project,sender,recipient,body,created) VALUES(?,?,?,?,?)")
        .run(actor.project, actor.id, recipient, JSON.stringify({ question: id, body }), now());
      sql("UPDATE task SET state='waiting',claim=NULL,expires=NULL WHERE id=?").run(task.id);
      return { id };
    },
    waiting(actor) {
      requireThat(actor.role === "worker", "Worker credential required", 403);
      return sql(`SELECT t.id,t.origin,t.outcome,n.id AS notice,n.body,w.target AS waitFor FROM task t JOIN notice n ON n.task=t.id LEFT JOIN notice_watch w ON w.notice=n.id
        WHERE t.project=? AND t.agent=? AND t.state='waiting' AND n.kind='question'
        AND n.answer IS NULL AND n.recipient IS NULL ORDER BY t.created`)
        .all(actor.project,actor.id).map(t=>({...t,origin:JSON.parse(t.origin)}));
    },
    reconsider(actor,input) {
      const task = visibleTask(actor,input.task);
      const reviewResult = actor.role === "keir" && actor.intake !== false;
      requireThat(reviewResult || (actor.role === "worker" && task.agent === actor.id),"Assigned worker or coordinator required",403);
      const fingerprint = field(input.fingerprint,"evidence fingerprint",100);
      const notice = field(input.notice,"notice",100);
      if (sql("SELECT 1 FROM reconsideration WHERE task=? AND fingerprint=?").get(task.id,fingerprint)) return {ready:false};
      const kind = reviewResult ? "result" : "question";
      requireThat(task.state === (reviewResult ? "done" : "waiting"),"Assignment already advanced",409);
      const changed = sql("UPDATE notice SET kind='superseded' WHERE id=? AND task=? AND kind=? AND recipient IS NULL AND answer IS NULL AND rowid=(SELECT MAX(rowid) FROM notice WHERE task=?)").run(notice,task.id,kind,task.id);
      requireThat(changed.changes,"Notice already answered or superseded",409);
      // Keep Discord's original receipt for audit and edit that same message when
      // the recheck finishes. Only the current notice may accept a reply to it.
      sql("INSERT INTO archived_notice_post SELECT id,posted FROM notice WHERE id=? AND posted IS NOT NULL").run(notice);
      sql("UPDATE notice SET posted=NULL WHERE id=?").run(notice);
      sql("INSERT INTO reconsideration VALUES(?,?,?)").run(task.id,fingerprint,notice);
      sql("UPDATE task SET state='ready',result='null' WHERE id=?").run(task.id);
      return {ready:true};
    },
    reply(actor, input) {
      const notice = sql("SELECT n.*,t.state FROM notice n JOIN task t ON t.id=n.task WHERE n.id=? AND n.recipient=? AND t.project=? AND n.kind='question'")
        .get(field(input.question, "question", 100), actor.id, actor.project);
      requireThat(notice, "Unknown question", 404);
      requireThat(!notice.answer && notice.state === "waiting", "Question already answered", 409);
      sql("UPDATE notice SET answer=? WHERE id=?").run(field(input.body, "answer", 2000), notice.id);
      sql("UPDATE task SET state='ready' WHERE id=?").run(notice.task);
      return { task: notice.task };
    },
    finish(actor, input) {
      const task = ownedTask(actor, input);
      const result = { summary: field(input.summary, "result", 1000), evidence: field(input.evidence, "evidence", 400) };
      sql("UPDATE task SET state='done',claim=NULL,expires=NULL,result=? WHERE id=?").run(JSON.stringify(result), task.id);
      return { id: addNotice(task, "result", `${result.summary}\nEvidence: ${result.evidence}`) };
    },
    status(actor, input) {
      if (input.task) return summary(visibleTask(actor, input.task));
      requireThat(actor.role === "keir", "Keir credential required", 403);
      const channel = field(input.channel, "channel", 24);
      const base = "SELECT * FROM task WHERE project=? AND json_extract(origin, '$.channel')=?";
      const task = input.originMessage
        ? sql(base + " AND json_extract(origin, '$.message')=? ORDER BY created DESC LIMIT 1")
          .get(actor.project, channel, field(input.originMessage, "Discord message", 24))
        : sql(base + " AND json_extract(origin, '$.developer')=? ORDER BY created DESC LIMIT 1")
          .get(actor.project, channel, field(input.developer, "developer", 24));
      return task ? summary(task) : null;
    },
    send(actor, input) {
      const task = input.task ? visibleTask(actor, input.task) : null;
      if (task && actor.role === "worker") ownedTask(actor, input);
      const recipient = task ? "" : field(input.to, "recipient", 100);
      requireThat(task || actor.recipients.includes(recipient), "Unknown project recipient", 404);
      const result = sql("INSERT INTO message(task,project,sender,recipient,body,created) VALUES(?,?,?,?,?,?)")
        .run(task?.id ?? null, actor.project, actor.id, recipient, field(input.body, "message"), now());
      return { id: result.lastInsertRowid };
    },
    inbox(actor, input) {
      const after = input.after ?? 0;
      requireThat(Number.isSafeInteger(after) && after >= 0, "Invalid cursor");
      if (input.task) return sql("SELECT * FROM message WHERE task=? AND id>? ORDER BY id LIMIT 100").all(visibleTask(actor, input.task).id, after);
      return sql("SELECT * FROM message WHERE project=? AND recipient=? AND received IS NULL ORDER BY id LIMIT 100").all(actor.project, actor.id);
    },
    acknowledge(actor, input) {
      requireThat(Number.isSafeInteger(input.message) && input.message > 0, "Invalid message");
      const result = sql("UPDATE message SET received=coalesce(received,?) WHERE id=? AND recipient=? AND project=?")
        .run(now(), input.message, actor.id, actor.project);
      requireThat(result.changes, "Unknown delivery", 404);
      return { ok: true };
    },
    notices(actor) {
      requireThat(actor.role === "keir", "Keir credential required", 403);
      return sql(`SELECT n.*,t.origin,w.target AS waitFor,(
        SELECT archived.message FROM notice prior LEFT JOIN archived_notice_post archived ON archived.notice=prior.id
        WHERE prior.task=n.task AND prior.rowid<n.rowid ORDER BY prior.rowid DESC LIMIT 1
      ) AS replaceMessage FROM notice n JOIN task t ON t.id=n.task LEFT JOIN notice_watch w ON w.notice=n.id WHERE t.project=?
      AND n.posted IS NULL AND n.recipient IS NULL AND n.kind IN ('question','result') ORDER BY n.rowid LIMIT 20`)
        .all(actor.project).map(row => ({ ...row, origin: JSON.parse(row.origin) }));
    },
    posted(actor, input) {
      requireThat(actor.role === "keir", "Keir credential required", 403);
      const result = sql("UPDATE notice SET posted=? WHERE id=? AND posted IS NULL AND recipient IS NULL AND task IN (SELECT id FROM task WHERE project=?)")
        .run(field(input.message, "Discord message", 24), field(input.notice, "notice", 100), actor.project);
      requireThat(result.changes, "Unknown or already posted notice", 404);
      return { ok: true };
    },
    answer(actor, input) {
      requireThat(actor.role === "keir", "Keir credential required", 403);
      const notice = sql("SELECT n.*,t.origin,t.state FROM notice n JOIN task t ON t.id=n.task WHERE n.id=? AND n.kind='question' AND n.recipient IS NULL AND t.project=?")
        .get(field(input.notice, "notice", 100), actor.project);
      requireThat(notice, "Unknown question", 404);
      const origin = JSON.parse(notice.origin);
      requireThat(input.channel === origin.channel && input.developer === origin.developer, "Only the requesting developer can answer here", 403);
      requireThat(notice.posted, "Discord delivery is awaiting confirmation", 425);
      requireThat(notice.posted === input.reference, "Reply to the original question", 409);
      requireThat(!notice.answer && notice.state === "waiting", "Question already answered", 409);
      sql("UPDATE notice SET answer=? WHERE id=?").run(field(input.body, "answer", 2000), notice.id);
      sql("UPDATE task SET state='ready' WHERE id=?").run(notice.task);
      return { task: notice.task };
    },
  };
  const reads = new Set(["status", "inbox", "notices", "waiting"]);
  return {
    close: () => db.close(),
    execute(actor, op, input = {}, key) {
      requireThat(Object.hasOwn(handlers, op), "Unknown operation", 404);
      requireThat(input && typeof input === "object" && !Array.isArray(input), "Invalid input");
      if (reads.has(op)) return handlers[op](actor, input);
      field(key, "idempotency key", 128);
      const digest = createHash("sha256").update(JSON.stringify([op, input])).digest("hex");
      db.exec("BEGIN IMMEDIATE");
      try {
        const previous = sql("SELECT digest,response FROM receipt WHERE project=? AND actor=? AND key=?").get(actor.project, actor.id, key);
        requireThat(!previous || previous.digest === digest, "Idempotency key reused for different input", 409);
        const result = previous ? JSON.parse(previous.response) : handlers[op](actor, input);
        if (!previous) sql("INSERT INTO receipt VALUES(?,?,?,?,?)").run(actor.project, actor.id, key, digest, JSON.stringify(result));
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

module.exports = { openStore, RequestError };
