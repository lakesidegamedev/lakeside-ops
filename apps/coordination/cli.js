#!/usr/bin/env node
"use strict";

const { readFileSync } = require("node:fs");
const { createClient } = require("../agent/lib/coordination-client");

async function main() {
  const [op, file, key] = process.argv.slice(2);
  if (!op) throw new Error("Usage: node cli.js OP [INPUT_JSON_FILE|-] [IDEMPOTENCY_KEY]");
  const input = file ? JSON.parse(readFileSync(file === "-" ? 0 : file, "utf8")) : {};
  const call = createClient({ url: process.env.COORD_URL, token: process.env.COORD_TOKEN });
  const result = await call(op, input, key);
  console.log(JSON.stringify(result, null, 2));
}
main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
