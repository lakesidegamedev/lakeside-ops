"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "sched-"));
process.env.CHECK_SCHEDULER_STATE = root;
const { devServers } = require("./scheduler-service");
const { makeSchedulerBody } = require("./scheduler-page");
test.after(() => fs.rmSync(root, { recursive: true }));

const now = Date.parse("2026-12-29T12:00:00Z");
const write = (checkedAt) => fs.writeFileSync(path.join(root, "dev-servers.json"), JSON.stringify({
  checked_at: checkedAt, idle_limit_seconds: 10800, server_limit: 9 * 1024 ** 3,
  servers: [{ pid: 7, command: "npx next dev", folder: "/work/<b>map</b>", memory: 1024 ** 3, clients: 2, limited: true, idle_seconds: 0 }],
  stopped: [{ folder: "/work/old", memory: 2 * 1024 ** 3, stopped_at: "2026-12-29T09:00:00Z" }],
}));

test("a current reading is shown without process details", () => {
  write("2026-12-29T11:59:30Z");
  const data = devServers(now);
  assert.deepEqual(data.running, [{ folder: "/work/<b>map</b>", memory: 1024 ** 3, clients: 2, limited: true, idleSeconds: 0 }]);
  assert.equal(data.stopped[0].folder, "/work/old");
});

test("a missing or old reading is never shown as current", () => {
  write("2026-12-29T11:50:00Z");
  assert.equal(devServers(now), null);
  fs.rmSync(path.join(root, "dev-servers.json"));
  assert.equal(devServers(now), null);
});

test("the page draws the reading, the wait reason and an empty state", async () => {
  write("2026-12-29T11:59:30Z");
  const script = makeSchedulerBody().body.split("<script>")[1].split("</script>")[0];
  const draw = async (extra) => {
    const nodes = {};
    const node = (id) => (nodes[id] ||= { innerHTML: "", textContent: "" });
    const reply = { host: { cpuCount: 4, cpuUsedPct: 1, load: [0], memory: { usedPct: 1, free: 1 }, disk: { usedPct: 1, free: 1 }, checks: { running: 0, queued: 1 } }, checks: [], worldSims: [], ...extra };
    vm.runInNewContext(script, { document: { getElementById: node }, fetch: async () => ({ ok: true, json: async () => reply }), setInterval() {}, setTimeout, FormData: class {} });
    await new Promise((done) => setImmediate(done));
    return nodes;
  };
  const full = await draw({ devServers: devServers(now), admission: "waiting for disk space" });
  assert.ok(full["dev-servers"].innerHTML.includes("1.0 GB of 9.0 GB limit"));
  assert.ok(full["dev-servers"].innerHTML.includes("in use"));
  assert.ok(!full["dev-servers"].innerHTML.includes("<b>map</b>"));
  assert.equal(full.admission.textContent, "Queued checks are waiting: waiting for disk space");
  const none = await draw({ devServers: null, admission: null });
  assert.equal(none.admission.hidden, true);
  assert.ok(none["dev-servers"].innerHTML.includes("No recent reading"));
});
