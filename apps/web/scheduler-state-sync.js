#!/usr/bin/env node
"use strict";
// Runs on the computer that owns the check queue and sends its state to the console's computer.
// Installed next to scheduler-state.js and started by lakeside-eu-deploy-state-sync.service.
const { spawn } = require("child_process");
const { localState } = require("./scheduler-state");

const TARGET = process.env.SCHEDULER_SYNC_SSH || "lakeside-us";
const REMOTE = "/var/lib/lakeside-platform/eu-deploy-state/scheduler.json";
const JOB_FIELDS = ["id", "label", "state", "workdir", "command", "requested_at"];

function payload(state) {
  return {
    checked_at: new Date().toISOString(),
    ...state,
    checks: state.checks.map((job) => Object.fromEntries(JOB_FIELDS.map((key) => [key, job[key]]))),
    hygiene: state.hygiene ? { counts: state.hygiene.counts } : null,
  };
}

function send(body) {
  const remote = `sudo -n tee ${REMOTE}.tmp >/dev/null && sudo -n chmod 0644 ${REMOTE}.tmp && sudo -n mv -f ${REMOTE}.tmp ${REMOTE}`;
  return new Promise((resolve, reject) => {
    const child = spawn("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "ControlMaster=auto",
      "-o", "ControlPath=/run/eu-deploy-state-sync-ssh-%C", "-o", "ControlPersist=5m", TARGET, "--", remote],
    { stdio: ["pipe", "ignore", "inherit"], timeout: 15000 });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ssh exited ${code}`))));
    child.stdin.on("error", () => {});
    child.stdin.end(body);
  });
}

async function main() {
  const paths = {
    queueRoot: process.env.CHECK_SCHEDULER_STATE || "/var/lib/lakeside-check-scheduler",
    hygieneReport: process.env.HYGIENE_REPORT || "/var/lib/lakeside-hygiene/latest.json",
  };
  localState(paths); // The first CPU reading only sets the starting point.
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const body = JSON.stringify(payload(localState(paths)));
  if (process.argv.includes("--stdout")) process.stdout.write(`${body}\n`);
  else await send(body);
}

if (require.main === module) main().catch((error) => { console.error(`scheduler-state-sync: ${error.message}`); process.exit(1); });

module.exports = { payload };
