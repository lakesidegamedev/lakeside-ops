"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { once } = require("node:events");
const { openStore } = require("./store");
const { createServer } = require("./server");
const { createClient } = require("../agent/lib/coordination-client");
const { createBridge } = require("../agent/lib/slim/coordination");

test("one durable assignment survives a restart and routes exact questions quietly", async t => {
  const dir = mkdtempSync(join(tmpdir(), "coordination-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let now = Date.now();
  const entries = [
    { id: "keir", role: "keir", project: "game" },
    { id: "lead", role: "worker", project: "game" },
    { id: "peer", role: "worker", project: "game" },
    { id: "other", role: "worker", project: "other-game" },
  ].map((entry, index) => ({ ...entry, token: String(index).repeat(42) }));
  const db = join(dir, "server.sqlite");
  let store;
  let offline = false;
  let rejectPosted = false;
  const server = createServer({
    entries,
    store: { execute: (...args) => store.execute(...args) },
  }).listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  store = openStore(db, { now: () => now, leaseMs: 1000 });
  t.after(() => store.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  const [keir, lead, peer, other] = entries.map(({ token }) => createClient({ url, token }));
  const channel = "100000000000000001";
  const developer = "100000000000000002";
  const messages = [];
  const log = [];
  const bridgeProps = {
    call: (...args) => offline || (rejectPosted && args[0] === "posted")
      ? Promise.reject(new Error("offline")) : keir(...args),
    discord: async (method, route, body) => {
      assert.equal(method, "POST");
      assert.equal(route, `/channels/${channel}/messages`);
      const id = String(2000000000000000n + BigInt(messages.length)).padEnd(18, "1");
      messages.push({ ...body, id });
      return { id };
    },
    file: join(dir, "bridge.sqlite"), channel,
    developers: new Set([developer]), mayAct: () => true, log: line => log.push(line),
  };
  let bridge = createBridge(bridgeProps);
  t.after(() => bridge.close());
  const mention = {
    channelId: channel, access: "engineering", authorId: developer, messageId: "100000000000000003",
    content: "<@100000000000000004> project start Improve turn performance\nConstraints: Preserve outcomes\nEvidence: Before and after measurements",
  };
  assert.equal(bridge.accept({ ...mention, content: "Ordinary Keir chat" }), false);
  assert.equal(bridge.accept(mention), true);
  offline = true;
  await bridge.tick();
  assert.equal(messages.length, 0);
  assert.equal(log.length, 1);
  bridge.close();
  bridge = createBridge(bridgeProps);
  offline = false;
  await bridge.tick();
  assert.equal(messages.length, 1);
  assert.equal(messages[0].message_reference.message_id, mention.messageId);

  const claims = await Promise.all([lead("claim", {}, "lead-claim"), peer("claim", {}, "peer-claim")]);
  assert.equal(claims.filter(Boolean).length, 1);
  const assignment = claims.find(Boolean);
  const worker = assignment.agent === "lead" ? lead : peer;
  const helper = worker === lead ? peer : lead;
  const helperId = worker === lead ? "peer" : "lead";
  const claim = { task: assignment.id, claim: assignment.claim };
  await assert.rejects(other("status", { task: assignment.id }), { status: 404 });
  await assert.rejects(worker("submit", {}, "worker-submit"), { status: 403 });
  await worker("checkpoint", { ...claim, progress: "Profile captured", next: "Verify sample", artifact: "private branch agent/turn" }, "save");
  await bridge.tick();
  assert.equal(messages.length, 1);

  const internal = await worker("question", { ...claim, to: helperId, body: "Which trace should we compare?" }, "internal");
  assert.equal((await helper("inbox")).length, 1);
  await assert.rejects(other("reply", { question: internal.id, body: "Wrong project" }, "forbidden"), { status: 404 });
  await helper("reply", { question: internal.id, body: "Use the baseline trace" }, "reply");
  await bridge.tick();
  assert.equal(messages.length, 1);
  const next = await worker("claim", {}, "resume");
  assert.equal(next.answers[0].answer, "Use the baseline trace");
  assert.equal(next.id, assignment.id);
  await worker("question", { task: next.id, claim: next.claim, body: "Can we use last turn as baseline?" }, "ask");
  rejectPosted = true;
  await bridge.tick();
  assert.equal(messages.length, 2);
  const questionPost = messages[1];
  const reply = {
    ...mention, messageId: "100000000000000007", content: "Use last turn",
    replyToKeir: true, replyContext: questionPost.content, coordinationReference: questionPost.id,
  };
  bridge.accept({ ...reply, authorId: "100000000000000009" });
  await bridge.tick();
  assert.equal(messages.length, 2);
  bridge.accept(reply);
  bridge.accept(reply);
  await bridge.tick();
  assert.equal(messages.length, 2);
  rejectPosted = false;
  await bridge.tick();
  await bridge.tick();
  assert.equal(messages.length, 3);

  const resumed = await worker("claim", {}, "resume-after-answer");
  assert.equal(resumed.answers.length, 2);
  now += 1001;
  store.close();
  store = openStore(db, { now: () => now, leaseMs: 1000 });
  const recovery = await helper("claim", { task: resumed.id }, "recover");
  assert.equal(recovery.checkpoint.progress, "Profile captured");
  await assert.rejects(worker("checkpoint", { task: resumed.id, claim: resumed.claim }, "stale"), { status: 404 });
  await helper("handoff", { task: recovery.id, claim: recovery.claim, to: assignment.agent }, "handoff");
  assert.equal(await helper("claim", {}, "no-more-projects"), null);
  const handedOff = await worker("claim", {}, "accept-handoff");
  assert.equal(handedOff.id, assignment.id);
  assert.equal(handedOff.checkpoint.artifact, "private branch agent/turn");
  const finish = { task: handedOff.id, claim: handedOff.claim, summary: "Verified performance improvement", evidence: "Private report" };
  assert.deepEqual(await worker("finish", finish, "finish"), await worker("finish", finish, "finish"));
  await bridge.tick();
  await bridge.tick();
  assert.equal(messages.length, 4);
  assert.match(messages[3].content, /Verified performance improvement/);
  assert.equal(messages[3].message_reference.message_id, mention.messageId);

  const plainRequest = {
    ...mention, messageId: "100000000000000010",
    content: "<@100000000000000004> Could you take on improving documentation for scheduled checks?",
  };
  assert.equal(bridge.accept(plainRequest), true);
  await bridge.tick();
  assert.match(messages[4].content, /^I’ve queued this project/);
  const newTask = await worker("claim", {}, "plain-claim");
  assert.equal(newTask.outcome, "improving documentation for scheduled checks?");
  assert.match(newTask.acceptance, /provide evidence/);
  assert.equal(bridge.accept({
    ...mention, messageId: "100000000000000011", content: "Any update?",
    replyToKeir: true, replyContext: messages[0].content, replyParentId: mention.messageId,
  }), true);
  await bridge.tick();
  assert.match(messages[5].content, /Complete.*Improve turn performance/s);
  assert.doesNotMatch(messages[5].content, /scheduled checks/);
  assert.equal(bridge.accept({
    ...mention, messageId: "100000000000000012", content: "<@100000000000000004> How’s my project going?",
  }), true);
  await bridge.tick();
  assert.match(messages[6].content, /In progress.*scheduled checks/s);
  assert.equal(bridge.accept({
    ...mention, messageId: "100000000000000013", content: "Any update?",
    replyToKeir: true, replyContext: messages[5].content, coordinationReference: messages[5].id,
  }), true);
  await bridge.tick();
  assert.match(messages[7].content, /Complete.*Improve turn performance/s);


});

test("an allowed developer can ask for a patch from an attached proposal", async t => {
  const calls = [];
  const posts = [];
  const developer = "100000000000000001";
  const channel = "100000000000000002";
  const messageId = "100000000000000003";
  const bridge = createBridge({
    file: ":memory:", channel, developers: new Set([developer]), mayAct: () => true,
    call: async (method, input) => {
      calls.push({ method, input });
      return method === "submit" ? { id: "patch" } : [];
    },
    discord: async (_method, _route, body) => { posts.push(body); return { id: "reply" }; },
    log: error => assert.fail(error),
  });
  t.after(() => bridge.close());
  const message = {
    access: "engineering", channelId: channel, authorId: developer, messageId,
    content: "There is no pull request. Read my proposal and prepare a patch.",
    attachments: [{ filename: "message.txt", size: 5165 }],
  };
  assert.equal(bridge.accept({ ...message, content: "Review this proposal" }), false);
  assert.equal(bridge.accept({ ...message, authorId: "100000000000000004" }), false);
  assert.equal(bridge.accept(message), true);
  await bridge.tick();
  assert.equal(calls[0].method, "submit");
  assert.deepEqual(calls[0].input.origin, { channel, developer, message: messageId });
  assert.match(calls[0].input.outcome, /proposal attached to the original Discord message/);
  assert.match(posts[0].content, /queued the attached proposal/);
});

test("an owner investigation survives redelivery, parks on a real decision and resumes in its original channel", async t => {
  const store = openStore(":memory:");
  t.after(() => store.close());
  const broker = { id: "keir", role: "keir", project: "game" };
  const worker = { id: "worker", role: "worker", project: "game" };
  const source = "100000000000000021";
  const owner = "100000000000000022";
  const m = { channelId: source, authorId: owner, access: "engineering", messageId: "100000000000000023" };
  const posts = [];
  const bridge = createBridge({ file: ":memory:", channel: "100000000000000024", developers: new Set(),
    ownerOrigin: (c, a) => c === source && a === owner, mayAct: () => true,
    call: async (...args) => store.execute(broker, ...args), log: err => assert.fail(err),
    discord: async (_method, route, body) => {
      assert.equal(route, `/channels/${source}/messages`);
      posts.push(body);
      return { id: "100000000000000025" };
    },
  });
  t.after(() => bridge.close());
  const outcome = "Find why the monthly report is missing data across regions and verify the shared fix.";
  await assert.rejects(bridge.submitOwnerWork({ ...m, authorId: "player" }, outcome));
  await assert.rejects(bridge.submitOwnerWork({ ...m, channelId: "moderation" }, outcome));
  const result = await bridge.submitOwnerWork(m, outcome);
  assert.equal((await bridge.submitOwnerWork(m, "A paraphrase after reconnection")).id, result.id);
  const task = store.execute(worker, "claim", {}, "claim");
  assert.equal(task.outcome, outcome);
  const lease = { task: task.id, claim: task.claim };
  store.execute(worker, "checkpoint", { ...lease, progress: "Traced the report", next: "Verify both sources", artifact: m.messageId }, "save");
  const question = store.execute(worker, "question", { ...lease, body: "Which reporting calendar should apply across regions?" }, "question");
  await bridge.tick();
  assert.equal(posts[0].message_reference.message_id, m.messageId);
  assert.equal(store.execute(broker, "status", { task: task.id }).state, "waiting");
  assert(bridge.accept({ ...m, messageId: "100000000000000026", content: "Use the fiscal calendar", replyContext: posts[0].content,
    replyToKeir: true, coordinationReference: "100000000000000025" }));
  await bridge.tick();
  assert.equal(store.execute(broker, "status", { task: task.id }).state, "ready");
  assert(question.id);
});

test("only the assigned worker can reconsider a machine blocker once per evidence change", t => {
  const store = openStore(":memory:");
  t.after(() => store.close());
  const worker = {role:"worker",id:"worker",project:"game"};
  const keir = {role:"keir",id:"keir",project:"game"};
  let key = 0;
  const call = (actor,op,args={})=>store.execute(actor,op,args,String(++key));
  const origin={channel:"1".repeat(18),developer:"2".repeat(18),message:"3".repeat(18)};
  const {id} = call(keir,"submit",{outcome:"Check PR",constraints:"Original request",acceptance:"Verify checks",origin});
  const park = () => {
    const {claim}=call(worker,"claim");
    call(worker,"checkpoint",{task:id,claim,artifact:"PR",progress:"Read",next:"Check"});
    return call(worker,"question",{task:id,claim,body:"Waiting for CI"}).id;
  };
  const notice=park();
  const wake={task:id,notice,fingerprint:"revision-one"};
  assert.equal(call(worker,"waiting")[0].notice,notice);
  assert.throws(()=>call({...worker,id:"other"},"reconsider",wake),/Unknown assignment/);
  assert.equal(call(worker,"reconsider",wake).ready,true);
  assert.equal(call(keir,"notices").length,0);
  assert.throws(()=>call(keir,"answer",{notice}),/Unknown question/);
  const next=park();
  assert.equal(call(worker,"reconsider",{...wake,notice:next}).ready,false);
  assert.equal(call(worker,"reconsider",{...wake,notice:next,fingerprint:"revision-two"}).ready,true);
  assert.deepEqual(call(worker,"claim").answers,[]);
});

test("the coordinator can send verified corrections back to the original worker and Discord reply", t => {
  const store=openStore(":memory:");
  t.after(()=>store.close());
  const worker={role:"worker",id:"worker",project:"game"};
  const coordinator={role:"keir",id:"keir",project:"game"};
  let key=0;
  const call=(actor,op,args={})=>store.execute(actor,op,args,String(++key));
  const origin={channel:"1".repeat(18),developer:"2".repeat(18),message:"3".repeat(18)};
  const {id}=call(coordinator,"submit",{outcome:"Release",constraints:"Original request",acceptance:"Verify",origin});
  const {claim}=call(worker,"claim");
  const {id:notice}=call(worker,"finish",{task:id,claim,summary:"Draft published",evidence:"PR"});
  const message="4".repeat(18);
  call(coordinator,"posted",{notice,message});
  const wake={task:id,notice,fingerprint:"CI failed after publication"};
  assert.throws(()=>call(worker,"reconsider",wake),/advanced/);
  assert.equal(call(coordinator,"reconsider",wake).ready,true);
  assert.equal(call(coordinator,"reconsider",wake).ready,false);
  const resumed=call(worker,"claim");
  assert.equal(resumed.reconsidered,true);
  assert.equal(resumed.result,null);
  call(worker,"finish",{task:id,claim:resumed.claim,summary:"Verified",evidence:"PR"});
  assert.equal(call(coordinator,"notices")[0].replaceMessage,message);
});

test("automatic rechecks can edit a recent status after a delivery retry",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"quiet-rechecks-"));
  const store=openStore(join(dir,"tasks.sqlite"));
  const keir={role:"keir",id:"keir",project:"game"},worker={role:"worker",id:"worker",project:"game"};
  let seq=0,failReceipt=false;
  const call=(actor,op,args,key)=>store.execute(actor,op,args,key || String(++seq));
  const origin={channel:"1".repeat(18),developer:"2".repeat(18),message:"3".repeat(18)};
  const {id}=call(keir,"submit",{origin,outcome:"Check PR",acceptance:"Verify",constraints:"Scoped"});
  const claim=call(worker,"claim").claim;
  call(worker,"checkpoint",{task:id,claim,artifact:"PR",progress:"Read",next:"Wait"});
  const {id:notice}=call(worker,"question",{task:id,claim,body:"Waiting for checks."});
  const now=Date.parse("2026-12-06T22:00:00Z");
  const changes=[],discordId=String((BigInt(now - 60_000)-1420070400000n)<<22n);
  const bridge=createBridge({file:join(dir,"bridge.sqlite"),channel:origin.channel,developers:new Set([origin.developer]),mayAct:()=>true,log:()=>{},now:()=>now,
    call:(op,args,key)=>{if(op==="posted" && failReceipt){failReceipt=false;throw Error("transient");}return call(keir,op,args,key);},
    discord:async(method,route,body)=>{changes.push({method,route,body});return {id:discordId};}});
  t.after(()=>{bridge.close();store.close();rmSync(dir,{recursive:true,force:true});});
  await bridge.tick();
  call(worker,"reconsider",{task:id,notice,fingerprint:"updated"});
  const recovered=call(worker,"claim");
  assert.equal(recovered.reconsidered,true);
  call(worker,"finish",{task:id,claim:recovered.claim,summary:"GitHub verified the merge.",evidence:"PR link"});
  failReceipt=true;
  await bridge.tick();
  await bridge.tick();
  assert.deepEqual(changes.map(c=>c.method),["POST","PATCH"]);
  assert.equal(changes[1].route,"/channels/"+origin.channel+"/messages/"+discordId);
  assert.deepEqual(changes[1].body.allowed_mentions,{parse:[],replied_user:false});
  assert.equal(call(keir,"notices").length,0);
});
