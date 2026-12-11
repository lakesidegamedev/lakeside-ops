"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createApprovedRepairs } = require("../lib/slim/approved-repairs");
const { createPublicJudge } = require("../lib/slim/public-judge");
const { createStaffReply } = require("../lib/slim/staff-mentions");

test("an approved repair notifies operations, resumes after a restart and wakes Keir on completion", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keir-approved-repairs-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  const wakes = [];
  let lane = "now";
  let deliver = false;
  let active = "active";
  const options = {
    file: path.join(dir, "repairs.json"), mayAct: () => true, ticketStatus: async () => active, log() {},
    wakeTicket: async (ticket, event) => wakes.push([ticket, event.id]),
    mcp: { call: async (_server, tool, args, write) => {
      calls.push({ tool, args, write });
      if (tool === "kanban_add") return { id: 21 };
      if (tool === "kanban_get") return { id: 21, lane };
      if (!deliver) throw new Error("Discord unavailable");
      return { posted: true };
    } },
  };
  const data = { id: "decision-1234567890", kind: "decision", payload: { changeClass: "data", question: "Return the six sites?",
    options: [{ label: "Return the sites", detail: "Keep their existing builds" }, { label: "Leave the sites as they are" }] } };
  const initial = createApprovedRepairs(options);
  assert.equal(initial.record(4321, data, { status: "answered", text: "B) Leave the sites as they are" }, "developer"), false);
  assert.equal(initial.record(4321, data, { status: "declined", text: "No" }, "developer"), false);
  assert.equal(initial.record(4321, data, { status: "answered", text: "A) Return the sites" }, "developer"), true);
  await initial.tick();
  assert.equal(calls.find(item => item.tool === "kanban_add").args.start, true);
  const restarted = createApprovedRepairs(options);
  deliver = true;
  active = "paused";
  const before = calls.length;
  await restarted.tick();
  assert.equal(calls.length, before);
  active = "active";
  await restarted.tick();
  assert.equal(calls.filter(item => item.tool === "kanban_add").length, 1);
  const notices = calls.filter(item => item.tool === "support_notify_ops_heal");
  assert.equal(notices.length, 2);
  assert.deepEqual(notices[0].args, notices[1].args);
  assert.match(notices[1].args.plan, /Keep their existing builds/);
  lane = "done";
  await restarted.tick();
  await restarted.tick();
  assert.deepEqual(wakes, [[4321, "repair-complete:decision-1234567890"]]);
});

test("staff instructions in the ticket are picked up as work", async () => {
  const content = "Can you go ahead and push the return and refund please?";
  const reply = createStaffReply({ ticketForChannel: () => 4321,
    readTicket: async () => ({ number: 4321, conversation: { channelId: "ticket-channel" } }),
    enqueue: async (ticket, event) => {
      assert.equal(ticket, 4321);
      assert.equal(event.text, content);
      return "queued";
    },
  });
  const text = await reply({ channelId: "ticket-channel", content, access: "engineering", authorId: "developer" });
  assert.match(text, /picked up ticket #4321.*follow through here/);
});

test("the trusted analyst checks current Discord roles before answering the access request", async () => {
  const guildId = "100000000000000001";
  const channelId = "100000000000000002";
  const authorId = "100000000000000003";
  const roles = [{ id: guildId, name: "@everyone" }, { id: "chair", name: "Central Bank Chair" }];
  let offered;
  const judge = createPublicJudge({
    cfg: { stateDir: "/tmp", operationsIds: [authorId] }, analysis: true,
    discord: async (_method, route) => route.endsWith("/roles") ? roles : route.endsWith(channelId) ? {
      guild_id: guildId, name: "central-banks", type: 0,
      permission_overwrites: [{ id: guildId, type: 0, deny: "1024" }, { id: "chair", type: 0, allow: "1024" }],
    } : [],
    toolServer: { open: async ({ tools }) => { offered = tools; return { close() {} }; } },
    sessions: { wake: async ({ prompt }) => {
      const byName = Object.fromEntries(offered.map(tool => [tool.name, tool.handler]));
      if (!byName.channel_access) return byName.acknowledge();
      assert.match(prompt, /use channel_access before you answer/);
      assert.deepEqual(await byName.channel_access({ role: "FOMC" }), { channel: "central-banks", allowView: ["Central Bank Chair"],
        denyView: ["@everyone"], individualOverrides: false, matchingRoles: [] });
      return byName.answer({ text: "The chair role can see this channel. There’s no FOMC role yet.", basis: "Current channel settings and server roles" });
    } },
  });
  const message = { authorId, guildId, channelId, access: "engineering", channelName: "central-banks", content: "Can we let FOMC members into this chat?" };
  assert.match((await judge(message)).text, /chair role can see/);
  assert.equal((await judge({ ...message, authorId: "ordinary-developer" })).text, "Understood.");
});

test("owner approval applies a bounded support repair and wakes verification without a handoff", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keir-executable-repair-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "repairs.json");
  const calls = [];
  const wakes = [];
  const approved = { id: "decision-retired-companies", kind: "decision", payload: {
    changeClass: "data",
    question: "Remove the old links?",
    options: [{ label: "Clear the old links", detail: "Keep managers and finances." }, { label: "Leave them unchanged" }],
    retiredCompanyRepair: { records: [{ _id: "a".repeat(24) }] },
  } };
  const options = {
    file, mayAct: () => true, ticketStatus: async () => "active", log() {},
    isOwner: actor => actor === "owner",
    wakeTicket: async (_ticket, event) => wakes.push(event),
    executeRetiredRepair: async ({ ticket, approvalId, plan, starting }) => {
      calls.push({ ticket, approvalId, plan });
      starting();
      return { status: "verified", runId: "heal-audit-1" };
    },
    mcp: { call: async (_server, tool) => { throw Error("Unexpected manual handoff: " + tool); } },
  };
  const answer = { status: "answered", text: "A) Clear the old links" };
  const worker = createApprovedRepairs(options);
  assert.equal(worker.record(4321, approved, answer, "developer"), false);
  assert.equal(worker.record(4321, approved, answer, "owner"), true);
  await worker.tick();
  await createApprovedRepairs(options).tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].approvalId, approved.id);
  assert.equal(wakes.length, 1);
  assert.ok(wakes[0].text.includes("heal-audit-1"));
});
