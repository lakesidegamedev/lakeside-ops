// Sentry MCP: view and resolve A House Divided's client and server errors in
// Sentry.io (org lakeside-games). Replaces the retired GlitchTip MCP.
// Streamable HTTP + the shared agent bearer token, loopback only.
//   node mcp/sentry-server.js   (default 127.0.0.1:9740)
// SENTRY_AUTH_TOKEN (read) and SENTRY_WRITE_TOKEN (resolve) come from the
// unit's EnvironmentFile, never from a tool argument. Resolve also requires a
// write-scoped agent bearer token.
require("dotenv").config({ quiet: true, path: require("path").join(__dirname, "..", ".env") });
const { z } = require("zod");
const { McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js");
const { createServer } = require("../packages/mcp-server");
const store = require("../knowledge-store");
const tokens = require("../agent-tokens");
const sentry = require("./sentry-client");

const PORT = parseInt(process.env.SENTRY_MCP_PORT || "9740", 10);
const ORG = process.env.SENTRY_ORG_SLUG || "lakeside-games";

function jsonResult(o) { return { content: [{ type: "text", text: JSON.stringify(o, null, 2) }] }; }
function errorResult(e) {
  const msg = e instanceof sentry.SentryError ? e.message : `Unexpected error: ${e.message}`;
  return { isError: true, content: [{ type: "text", text: JSON.stringify({ error: msg, status: e.status || null }) }] };
}
const run = fn => async args => { try { return jsonResult(await fn(args)); } catch (e) { return errorResult(e); } };

function buildServerFor(client, { writeClient = null, canWrite = false } = {}) {
  const server = new McpServer({ name: "ops-sentry", version: "1.2.0" });
  const project = z.string().optional().describe("project slug, e.g. a-house-divided; omit for all projects");
  server.tool("sentry_issues",
    "Unresolved Sentry issues for A House Divided (client and server). Filter by project, Sentry search query, and period. Returns id, shortId, title, culprit, count, userCount, firstSeen, lastSeen, permalink.",
    { project, query: z.string().optional().describe("Sentry search syntax, e.g. 'error_code:CLIENT_ERROR' or 'release:1.2.3'; is:unresolved is implied"),
      statsPeriod: z.string().optional().default("24h").describe("e.g. 1h, 24h, 7d, 14d"),
      sort: z.enum(["date", "new", "freq", "user", "trends", "inbox"]).optional().default("date"),
      limit: z.number().int().min(1).max(100).optional().default(25) },
    run(args => sentry.listIssues(client, args).then(issues => ({ count: issues.length, issues }))));
  server.tool("sentry_issue",
    "One Sentry issue plus its latest event: exception type and value, top in-app frames, tags (route, error_code, release, browser), breadcrumb tail, request url, and the user id (id only).",
    { id: z.string().describe("issue id or short id such as AHD-1A") },
    run(({ id }) => sentry.getIssue(client, id)));
  server.tool("sentry_event_lookup",
    "Find an event by full id or by the 8 character ref players see on error pages ('Ref: 584ffe8b'). Scans recent events and matches the prefix client-side.",
    { ref: z.string().describe("event id or 8 character prefix, with or without 'Ref:'"), project,
      statsPeriod: z.string().optional().default("14d") },
    run(args => sentry.lookupEvent(client, args.ref, args)));
  server.tool("sentry_player_errors",
    "Errors one player hit, for support tickets: pass the reporter's account id (userId) or character id, optionally the page path they mention (e.g. /actions) and the time they describe (around, ISO) with a window. Returns matching events newest first, and for the latest few the exception, top frames and a readable step trail (requests with status codes and page navigation just before the error).",
    { userId: z.string().optional().describe("the player's account id (from the support ticket reporter)"),
      characterId: z.string().optional(),
      page: z.string().optional().describe("page path or fragment, e.g. /actions or stockmarket"),
      around: z.string().optional().describe("ISO time the player says it happened; omit to use statsPeriod"),
      windowMinutes: z.number().int().min(5).max(1440).optional().default(60),
      statsPeriod: z.string().optional().default("7d"),
      // Agents often send detail: true; read it as the default depth instead of rejecting the call.
      detail: z.preprocess(v => (v === true ? 3 : v === false ? 0 : v), z.number().int().min(0).max(5).optional().default(3))
        .describe("how many recent events to show in full, 0 to 5 (true means 3)"), project },
    run(args => sentry.playerErrors(client, args)));
  server.tool("sentry_new_since",
    "Unresolved issues first seen after a timestamp. For watchers: pass the last check time.",
    { since: z.string().describe("ISO timestamp"), project, limit: z.number().int().min(1).max(100).optional().default(50) },
    run(args => sentry.newSince(client, args).then(issues => ({ since: args.since, count: issues.length, issues }))));
  server.tool("sentry_resolve",
    "Resolve (archive) one or more Sentry issues. Pass an issue id or short id such as A-HOUSE-DIVIDED-8K or KEIR-17, or a batch in ids. Each issue is marked resolved individually; failures do not undo successful ones. Requires a write-scoped agent token and the server write credential.",
    { id: z.string().optional().describe("one issue id or short id, e.g. A-HOUSE-DIVIDED-8K"),
      ids: z.array(z.string()).max(200).optional().describe("multiple issue ids or short ids, max 200") },
    async ({ id, ids }) => {
      if (!canWrite) return errorResult(new sentry.SentryError("write scope required: this token is read-only", 403));
      if (!writeClient) return errorResult(new sentry.SentryError("Sentry write token is not configured on this server", 503));
      const requested = [];
      for (const raw of [id, ...(Array.isArray(ids) ? ids : [])]) {
        const clean = String(raw || "").trim();
        if (clean && !requested.includes(clean)) requested.push(clean);
      }
      if (!requested.length) return errorResult(new sentry.SentryError("Give an issue id or short id, or a non-empty ids list.", 400));
      try { return jsonResult(await sentry.resolveIssues(writeClient, requested, { concurrency: 4 })); }
      catch (e) { return errorResult(e); }
    });
  return server;
}

async function main() {
  if (!process.env.SENTRY_AUTH_TOKEN) { console.error("[sentry-mcp] SENTRY_AUTH_TOKEN is not set"); process.exit(1); }
  const writeToken = String(process.env.SENTRY_WRITE_TOKEN || "").trim();
  if (!writeToken) console.warn("[sentry-mcp] SENTRY_WRITE_TOKEN is not set; sentry_resolve is unavailable");
  const db = await store.getDb(process.env.MONGODB_URI);
  await tokens.ensureIndexes(db);
  const client = sentry.createClient({ token: process.env.SENTRY_AUTH_TOKEN, org: ORG });
  const writeClient = writeToken ? sentry.createClient({ token: writeToken, org: ORG }) : null;
  createServer({
    name: "sentry-mcp", version: "1.2.0", port: PORT, bind: "127.0.0.1",
    authorize: req => tokens.validate(db, req.headers.authorization),
    buildServer: identity => buildServerFor(client, {
      writeClient,
      canWrite: Boolean(identity === true || (identity && identity.scopes && identity.scopes.write === true)),
    }),
  });
}
if (require.main === module) main().catch(e => { console.error("[sentry-mcp] fatal:", e.message); process.exit(1); });
module.exports = { buildServerFor };
