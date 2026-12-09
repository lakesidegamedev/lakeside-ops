"use strict";

const http = require("node:http");
const fs = require("node:fs");
const { createHash, timingSafeEqual } = require("node:crypto");
const { openStore, RequestError } = require("./store");

const digest = value => createHash("sha256").update(value).digest();

function credentials(entries) {
  if (!Array.isArray(entries) || !entries.length) throw new Error("Configure at least one coordination credential");
  const tokens = new Set();
  const identities = new Set();
  for (const entry of entries) {
    const identity = JSON.stringify([entry?.project, entry?.id]);
    if (!entry || identities.has(identity) || !/^[\w.-]{1,80}$/.test(entry.id) || !/^[\w.-]{1,80}$/.test(entry.project) ||
        !["keir", "worker"].includes(entry.role) || typeof entry.token !== "string" ||
        !/^[A-Za-z0-9._~-]{32,128}$/.test(entry.token) || tokens.has(entry.token)) {
      throw new Error("Invalid or duplicate coordination credential");
    }
    tokens.add(entry.token);
    identities.add(identity);
  }
  return entries.map(({ token, ...entry }) => ({
    ...entry,
    hash: digest(token),
    recipients: entries.filter(candidate => candidate.project === entry.project).map(candidate => candidate.id),
    workers: entries.filter(candidate => candidate.project === entry.project && candidate.role === "worker").map(candidate => candidate.id),
  }));
}

async function bodyOf(req) {
  const sizeLimit = 32 * 1024;
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > sizeLimit) throw new RequestError(413, "Request body is too large");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new RequestError(400, "Invalid JSON");
  }
}

function createServer({ store, entries, log = console.error }) {
  const actors = credentials(entries);
  return http.createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "no-store");
    let payload;
    try {
      if (req.method !== "POST" || req.url !== "/v1") throw new RequestError(404, "Unknown route");
      const token = /^Bearer ([A-Za-z0-9._~-]{32,128})$/.exec(req.headers.authorization || "")?.[1];
      const hash = token && digest(token);
      const actor = hash && actors.find(candidate => timingSafeEqual(hash, candidate.hash));
      if (!actor) throw new RequestError(401, "Unknown credential");
      const body = await bodyOf(req);
      if (!body || typeof body.op !== "string") throw new RequestError(400, "Specify an operation");
      payload = { result: store.execute(actor, body.op, body.input, req.headers["idempotency-key"]) };
    } catch (error) {
      res.statusCode = error instanceof RequestError ? error.status : 500;
      if (res.statusCode === 500) log(error);
      payload = { error: res.statusCode === 500 ? "Internal coordination error" : error.message };
    }
    res.end(JSON.stringify(payload));
  });
}

if (require.main === module) {
  const { COORD_DB, COORD_CREDENTIALS, COORD_PORT = "9788" } = process.env;
  if (!COORD_DB || !COORD_CREDENTIALS) throw new Error("Set COORD_DB and COORD_CREDENTIALS paths");
  process.umask(0o077);
  const entries = JSON.parse(fs.readFileSync(COORD_CREDENTIALS, "utf8"));
  const store = openStore(COORD_DB);
  const server = createServer({ store, entries });
  server.listen(Number(COORD_PORT), "127.0.0.1");
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => server.close(() => store.close()));
}

module.exports = { createServer };
