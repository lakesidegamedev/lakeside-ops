"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createHelp, HELP_CHANNEL } = require("../lib/slim/new-player-help");
function fixture(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keir-help-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let clock = 1800000000000;
  let id = 1;
  const messages = [],
    posted = [];
  const opts = {
    file: path.join(dir, "state"),
    now: () => clock,
    active: () => true,
    staff: ["mod"],
    recent: async () => messages,
    post: async (m) => posted.push(m.messageId),
    log: () => {},
    judge: async (m, reply) => reply("verified answer"),
    ...options,
  };
  let help = createHelp(opts);
  return {
    posted,
    opts,
    restart() {
      help = createHelp(opts);
    },
    send(author, content) {
      const messageId = String(id++),
        at = new Date(clock).toISOString();
      messages.push({ id: messageId, author: { id: author }, timestamp: at });
      help.ingest({
        channelId: HELP_CHANNEL,
        authorId: author,
        messageId,
        content,
        at,
      });
    },
    async flush() {
      clock += 21000;
      await help.tick();
    },
    advance(ms) {
      clock += ms;
    },
  };
}
test("archived gameplay question, off-topic chatter and human handoff", async (t) => {
  const judged = [];
  const f = fixture(t, { judge: async (m, reply) => {
    judged.push(m.content);
    if (/sectors|company/.test(m.content)) await reply("verified answer");
  } });
  f.send("p", "How do you grow sectors now?");
  await f.flush();
  f.send("p", "who built this game developer team?");
  f.send("helper", "I can take this one.");
  await f.flush();
  f.send("p", "How do I bake bread?");
  await f.flush();
  f.send("p", "is there a way to sabotage another persons company");
  await f.flush();
  assert.deepEqual(judged, ["How do you grow sectors now?", "I can take this one.", "How do I bake bread?", "is there a way to sabotage another persons company"]);
  assert.deepEqual(f.posted, ["1", "5"]);
});
test("burst suppression, moderator pause and caps survive restart", async (t) => {
  const f = fixture(t),
    q = "How do I enter an election?";
  for (let i = 0; i < 5; i++) f.send("spam", q);
  await f.flush();
  f.restart();
  f.send("spam", q);
  await f.flush();
  f.send("mod", "!keir-help pause");
  f.send("p", q);
  await f.flush();
  assert.equal(f.posted.length, 0);
  f.send("mod", "!keir-help resume");
  for (let i = 0; i < 5; i++) {
    f.send("p", q);
    await f.flush();
    f.advance(45000);
  }
  assert.equal(f.posted.length, 4);
  f.restart();
  f.send("p2", q);
  await f.flush();
  f.send("p3", q);
  await f.flush();
  assert.equal(f.posted.length, 5);
});
test("reads an unmentioned help question directly when guild discovery is unavailable", async () => {
  const {createHelpWatcher} = require("../lib/slim/new-player-help");
  const received = [];
  let messages = [];
  const watcher = createHelpWatcher({
    recent: async () => messages,
    ingest: (m) => received.push(m.content),
    log: () => {},
  });
  await watcher.tick();
  messages = [{id:"12", author:{id:"p"}, timestamp:new Date().toISOString(), content:"how do you run for office"}];
  await watcher.tick();
  await watcher.tick();
  assert.deepEqual(received, ["how do you run for office"]);
});
test("player mail controls qualify while account and off-topic email stay private", async t => {
  const f = fixture(t);
  for (const q of ["is there a way to block people from emails", "how do I change my login email?", "how do I block people from emails in Gmail?", "how do I block players from emails and recover my password?"]) {
    f.send("p", q);
    await f.flush();
  }
  assert.deepEqual(f.posted, ["1"]);
});

test("a careful help answer can be delivered after four minutes", async (t) => {
  const f = fixture(t);
  f.opts.judge = async (_message, reply) => {
    f.advance(5 * 60000);
    await reply("Verified the prerequisite.");
  };
  f.restart();
  f.send("p", "How do I enter an election?");
  await f.flush();
  assert.deepEqual(f.posted, ["1"]);
});
