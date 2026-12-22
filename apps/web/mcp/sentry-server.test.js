"use strict";

const test = require("node:test");
const assert = require("node:assert");
const { buildServerFor } = require("./sentry-server");

const readClient = { org: "lakeside-games", get: async () => ({}), projectIds: async () => [] };
const call = (server, name, args) => server._registeredTools[name].handler(args, {});
const parse = r => JSON.parse(r.content[0].text);

test("sentry_resolve requires a write-scoped token and a write client", async () => {
  const reader = buildServerFor(readClient, { writeClient: {}, canWrite: false });
  const denied = await call(reader, "sentry_resolve", { id: "A-HOUSE-DIVIDED-8K" });
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /write scope required/);
  const missing = buildServerFor(readClient, { writeClient: null, canWrite: true });
  const noToken = await call(missing, "sentry_resolve", { id: "A-HOUSE-DIVIDED-8K" });
  assert.equal(noToken.isError, true);
  assert.match(noToken.content[0].text, /write token is not configured/);
});

test("sentry_resolve resolves one id or a batch and returns per-issue results", async () => {
  const calls = [];
  const writeClient = {
    org: "lakeside-games",
    put: async (path, body) => {
      calls.push({ path, body });
      const asked = decodeURIComponent(path.split("/").slice(-2)[0]);
      if (asked === "KEIR-17") {
        const error = new Error("Not found in Sentry (404).");
        error.name = "SentryError";
        error.status = 404;
        throw error;
      }
      return { id: "1", shortId: asked, status: "resolved", title: "t", permalink: "https://lakeside-games.sentry.io/issues/1/" };
    },
  };
  const server = buildServerFor(readClient, { writeClient, canWrite: true });

  const one = parse(await call(server, "sentry_resolve", { id: "A-HOUSE-DIVIDED-8K" }));
  assert.equal(one.resolved, 1);
  assert.equal(calls[0].path, "/organizations/lakeside-games/issues/A-HOUSE-DIVIDED-8K/");
  assert.deepEqual(calls[0].body, { status: "resolved" });
  assert.equal(one.results[0].shortId, "A-HOUSE-DIVIDED-8K");

  const batch = parse(await call(server, "sentry_resolve", { ids: ["A-HOUSE-DIVIDED-8K", "A-HOUSE-DIVIDED-8K", "KEIR-17"] }));
  assert.equal(batch.requested, 2);
  assert.equal(batch.resolved, 1);
  assert.equal(batch.failed, 1);
  assert.equal(calls.length, 3);
  assert.deepEqual(batch.results.map(r => r.requested), ["A-HOUSE-DIVIDED-8K", "KEIR-17"]);
  assert.equal(batch.results[1].ok, false);
  assert.equal(batch.results[1].status, 404);
});

test("sentry_resolve refuses an empty request", async () => {
  const server = buildServerFor(readClient, { writeClient: { org: "lakeside-games", put: async () => ({}) }, canWrite: true });
  const out = await call(server, "sentry_resolve", {});
  assert.equal(out.isError, true);
  assert.match(out.content[0].text, /Give an issue id/);
});
