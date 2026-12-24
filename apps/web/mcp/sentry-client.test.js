"use strict";
const test = require("node:test");
const assert = require("node:assert");
const s = require("./sentry-client");

const event = {
  eventID: "584ffe8b0000000000000000deadbeef", dateCreated: "2026-11-15T04:25:58Z", title: "Error: boom",
  tags: [{ key: "route", value: "/senate" }, { key: "error_code", value: "CLIENT_ERROR" }, { key: "browser", value: "Chrome 130" }, { key: "secret", value: "x" }],
  release: { version: "ahd@1.2.3" },
  user: { id: "u1", email: "a@b.c", ip_address: "1.2.3.4", username: "bob" },
  entries: [
    { type: "exception", data: { values: [{ type: "TypeError", value: "x is undefined", stacktrace: { frames: [
      { function: "a", filename: "node_modules/lib.js", lineNo: 1, inApp: false }, { function: "b", filename: "src/b.ts", lineNo: 9, inApp: true }, { function: "c", filename: "src/c.ts", lineNo: 3, inApp: true }] } }] } },
    { type: "breadcrumbs", data: { values: Array.from({ length: 15 }, (_, i) => ({ category: "ui", message: `m${i}` })) } },
    { type: "request", data: { url: "https://x.test/senate" } },
  ],
};

test("normaliseRef accepts player copy and full ids", () => {
  assert.strictEqual(s.normaliseRef("Ref: 584FFE8B"), "584ffe8b");
  assert.strictEqual(s.normaliseRef("584ffe8b0000000000000000deadbeef"), "584ffe8b0000000000000000deadbeef");
  assert.strictEqual(s.normaliseRef("nothing"), null);
});

test("matchEventPrefix matches client-side and ignores others", () => {
  const rows = [{ id: "584ffe8baaaa" }, { id: "999ffe8baaaa" }, { id: null }];
  assert.deepStrictEqual(s.matchEventPrefix(rows, "Ref: 584ffe8b").map(r => r.id), ["584ffe8baaaa"]);
  assert.deepStrictEqual(s.matchEventPrefix(rows, "zz"), []);
});

test("shapeEvent keeps wanted tags, in-app frames, breadcrumb tail, id-only user", () => {
  const e = s.shapeEvent(event);
  assert.strictEqual(e.ref, "584ffe8b");
  assert.deepStrictEqual(e.exception, { type: "TypeError", value: "x is undefined" });
  assert.deepStrictEqual(e.topFrames.map(f => f.function), ["c", "b"]);
  assert.strictEqual(e.tags.route, "/senate");
  assert.strictEqual(e.tags.release, "ahd@1.2.3");
  assert.strictEqual(e.tags.secret, undefined);
  assert.strictEqual(e.breadcrumbs.length, 15);
  assert.strictEqual(e.userId, "u1");
  assert.ok(!JSON.stringify(e).includes("a@b.c") && !JSON.stringify(e).includes("1.2.3.4"));
});

test("shapeIssue returns the contract fields", () => {
  const i = s.shapeIssue({ id: 5, shortId: "AHD-1", title: "t", culprit: "c", count: "12", userCount: 3, firstSeen: "a", lastSeen: "b", permalink: "p", project: { slug: "a-house-divided" } });
  assert.deepStrictEqual(Object.keys(i).slice(0, 9), ["id", "shortId", "title", "culprit", "count", "userCount", "firstSeen", "lastSeen", "permalink"]);
  assert.strictEqual(i.count, 12);
});

function fakeFetch(map) {
  return async url => {
    const hit = map(String(url));
    return { ok: hit.status === 200, status: hit.status, headers: { get: k => (hit.headers || {})[k] || null }, json: async () => hit.body };
  };
}

test("resolveIssue PUTs status resolved and returns the issue receipt", async () => {
  const calls = [];
  const c = s.createClient({ token: "write-token", fetchImpl: async (url, init) => {
    calls.push({ url: String(url), init });
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({
      id: 7893282855, shortId: "A-HOUSE-DIVIDED-8K", status: "resolved", title: "Module.eL", permalink: "https://lakeside-games.sentry.io/issues/7893282855/",
    }) };
  } });
  const out = await s.resolveIssue(c, "A-HOUSE-DIVIDED-8K");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://sentry.io/api/0/organizations/lakeside-games/issues/A-HOUSE-DIVIDED-8K/");
  assert.equal(calls[0].init.method, "PUT");
  assert.equal(calls[0].init.headers.Authorization, "Bearer write-token");
  assert.equal(calls[0].init.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(calls[0].init.body), { status: "resolved" });
  assert.deepEqual(out, {
    requested: "A-HOUSE-DIVIDED-8K", id: "7893282855", shortId: "A-HOUSE-DIVIDED-8K",
    status: "resolved", title: "Module.eL", permalink: "https://lakeside-games.sentry.io/issues/7893282855/",
  });
});

test("resolveIssues dedupes, preserves order and reports per-issue failures", async () => {
  const seen = [];
  const c = s.createClient({ token: "write-token", fetchImpl: async (url, init) => {
    seen.push(String(url));
    if (String(url).includes("BAD-ID")) return { ok: false, status: 404, headers: { get: () => null }, json: async () => ({}) };
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ id: "1", shortId: String(url).split("/").slice(-2)[0], status: "resolved", title: "t" }) };
  } });
  const out = await s.resolveIssues(c, ["A-HOUSE-DIVIDED-8K", " A-HOUSE-DIVIDED-8K ", "A-HOUSE-DIVIDED-59", "BAD-ID"], { concurrency: 2 });
  assert.equal(out.requested, 3);
  assert.equal(out.resolved, 2);
  assert.equal(out.failed, 1);
  assert.equal(seen.length, 3, "duplicate ids collapse to one request");
  assert.deepEqual(out.results.map(r => r.requested), ["A-HOUSE-DIVIDED-8K", "A-HOUSE-DIVIDED-59", "BAD-ID"]);
  assert.equal(out.results[0].ok, true);
  assert.equal(out.results[2].ok, false);
  assert.match(out.results[2].error, /404/);
  assert.equal(out.results[2].status, 404);
  await assert.rejects(() => s.resolveIssues(c, []), /at least one/);
  await assert.rejects(() => s.resolveIssues(c, Array.from({ length: 201 }, (_, i) => `ID-${i}`)), /max 200/);
});

test("client maps 401 and 429 to clear errors", async () => {
  const c401 = s.createClient({ token: "t", fetchImpl: fakeFetch(() => ({ status: 401 })) });
  await assert.rejects(() => c401.get("/x"), /401/);
  const c429 = s.createClient({ token: "t", fetchImpl: fakeFetch(() => ({ status: 429, headers: { "retry-after": "7" } })) });
  await assert.rejects(() => c429.get("/x"), /rate limit.*7s/);
});

test("lookupEvent pages until the prefix matches", async () => {
  const link = '<https://sentry.io/api/0/x/?cursor=0:100:0>; rel="next"; results="true"';
  const c = s.createClient({ token: "t", fetchImpl: fakeFetch(u => u.includes("cursor=")
    ? { status: 200, body: { data: [{ id: "584ffe8bffff", title: "T", issue: "AHD-2", project: "p", timestamp: "ts" }] } }
    : { status: 200, headers: { link }, body: { data: [{ id: "1111", title: "n" }] } }) });
  const r = await s.lookupEvent(c, "Ref: 584ffe8b");
  assert.strictEqual(r.found, true);
  assert.strictEqual(r.scanned, 2);
  assert.strictEqual(r.matches[0].issue, "AHD-2");
  const none = await s.lookupEvent(c, "ffffffff", { maxPages: 1 });
  assert.strictEqual(none.found, false);
});

test("listIssues resolves project slugs and implies is:unresolved", async () => {
  const seen = [];
  const c = s.createClient({ token: "t", fetchImpl: fakeFetch(u => { seen.push(u); return u.includes("/projects/") ? { status: 200, body: [{ id: 7, slug: "a-house-divided" }] } : { status: 200, body: [{ id: 1, shortId: "A-1", title: "t", count: "1", userCount: 1 }] }; }) });
  const rows = await s.listIssues(c, { project: "a-house-divided", query: "error_code:CLIENT_ERROR" });
  assert.strictEqual(rows.length, 1);
  assert.match(seen[1], /project=7/);
  assert.match(decodeURIComponent(seen[1].replace(/\+/g, " ")), /is:unresolved error_code:CLIENT_ERROR/);
  await assert.rejects(() => s.listIssues(c, { project: "nope" }), /Unknown project/);
});

test("describeCrumb turns request and navigation crumbs into readable steps", () => {
  const { describeCrumb } = require("./sentry-client");
  assert.equal(describeCrumb({ category: "fetch", data: { method: "POST", url: "/api/actions/execute", status_code: 409 } }), "POST /api/actions/execute -> 409");
  assert.equal(describeCrumb({ category: "navigation", data: { from: "/country/CA", to: "/actions" } }), "navigate /country/CA -> /actions");
  assert.equal(describeCrumb({ category: "ui.click", message: "button.primary" }), "click button.primary");
  assert.equal(describeCrumb({ category: "fetch", data: {} }), null);
});

test("playerQuery quotes ids and strips search syntax from the page", () => {
  const { playerQuery } = require("./sentry-client");
  assert.equal(playerQuery({ userId: "u1", page: "/actions" }), 'user.id:"u1" url:*/actions*');
  assert.equal(playerQuery({ characterId: 'c"1 OR x', page: 'a b"*' }), 'character.id:"c1 OR x" url:*ab*');
});

test("playerErrors requires an id and searches the window around a time", async () => {
  const { playerErrors, SentryError } = require("./sentry-client");
  await assert.rejects(playerErrors({}, {}), SentryError);
  const calls = [];
  const client = {
    org: "o", projectIds: async (s) => s,
    getPaged: async (path, params) => { calls.push(params); return { data: [{ id: "abcdef1234", title: "Boom", timestamp: "t", url: "/actions", project: "p" }], next: null }; },
    get: async () => ({ eventID: "abcdef1234", title: "Boom", entries: [{ type: "breadcrumbs", data: { values: [{ category: "fetch", data: { method: "GET", url: "/api/x", status_code: 200 } }] } }], tags: [{ key: "country.id", value: "CA" }], user: { id: "u1" } }),
  };
  const out = await playerErrors(client, { userId: "u1", page: "/actions", around: "2026-11-15T04:25:00Z", windowMinutes: 30 });
  assert.equal(calls[0].query, 'user.id:"u1" url:*/actions*');
  assert.equal(calls[0].start, "2026-11-15T03:55:00.000Z");
  assert.equal(out.count, 1);
  assert.equal(out.detailed[0].breadcrumbs[0].step, "GET /api/x -> 200");
  assert.equal(out.detailed[0].countryId, "CA");
});
