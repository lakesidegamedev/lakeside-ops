"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");

const JOB_ID = /^[a-f0-9]{32}$/;
const MAX_REPLY_WAIT_SECONDS = 240;

function saveStatus(directory, status) {
  const pending = path.join(directory, "status.next");
  fs.writeFileSync(pending, JSON.stringify(status), { mode: 0o600 });
  fs.renameSync(pending, path.join(directory, "status.json"));
}

function workerRunning(directory) {
  try {
    const pid = fs.readFileSync(path.join(directory, "pid"), "utf8");
    const [, program, job] = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
    return path.basename(program || "") === path.basename(__filename) && job === directory;
  } catch (error) {
    if (error.code !== "ENOENT" && error.code !== "ESRCH") throw error;
    return false;
  }
}

function jobStatus(directory) {
  const file = path.join(directory, "status.json");
  const read = () => JSON.parse(fs.readFileSync(file, "utf8"));
  let status = read();
  if (status.status === "running" && !workerRunning(directory)) {
    status = read();
    if (status.status === "running") return { ...status, status: "interrupted", exit_code: 1, interrupted: true };
  }
  return status;
}

async function workspaceJob(root, { command, jobId, waitSeconds = 15 }) {
  if (!command && !jobId) {
    if (!fs.existsSync(root)) return { jobs: [] };
    const jobs = fs.readdirSync(root).filter(id => JOB_ID.test(id))
      .filter(id => fs.existsSync(path.join(root, id, "pid")))
      .map(id => {
        const { status, exit_code } = jobStatus(path.join(root, id));
        return { job_id: id, status, exit_code };
      });
    return { jobs };
  }
  if (command && jobId) throw new Error("Provide a command to start or a job ID to check");
  const id = jobId ?? randomBytes(16).toString("hex");
  if (!JOB_ID.test(id)) throw new Error("Use a workspace job ID");
  const directory = path.join(root, id);

  if (command) {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    fs.mkdirSync(directory, { mode: 0o700 });
    fs.writeFileSync(path.join(directory, "command.json"), JSON.stringify(command), { mode: 0o600 });
    saveStatus(directory, { status: "running", stdout: "", stderr: "" });
    const worker = spawn(process.execPath, [__filename, directory], {
      detached: true,
      stdio: "ignore",
      env: { PATH: "/usr/bin:/bin" }
    });
    await once(worker, "spawn");
    fs.writeFileSync(path.join(directory, "pid"), String(worker.pid), { mode: 0o600 });
    worker.unref();
  }

  const deadline = Date.now() + Math.min(waitSeconds, MAX_REPLY_WAIT_SECONDS) * 1000;
  let status = jobStatus(directory);
  while (status.status === "running" && Date.now() < deadline) {
    await delay(150);
    status = jobStatus(directory);
  }
  return { job_id: id, ...status };
}

function runJob(directory) {
  const { executable, args } = JSON.parse(fs.readFileSync(path.join(directory, "command.json"), "utf8"));
  const state = { status: "running", stdout: "", stderr: "" };
  let updated = false;
  const output = (stream, key, size) => stream.setEncoding("utf8").on("data", chunk => {
    state[key] = (state[key] + chunk).slice(-size);
    updated = true;
  });
  const child = spawn(executable, args, { stdio: ["ignore", "pipe", "pipe"] });
  output(child.stdout, "stdout", 16000);
  output(child.stderr, "stderr", 4000);
  const checkpoint = setInterval(() => {
    if (updated) saveStatus(directory, state);
    updated = false;
  }, 1000);
  child.on("error", error => {
    state.stderr = error.message;
  });
  child.on("close", (code, signal) => {
    clearInterval(checkpoint);
    saveStatus(directory, {
      ...state, status: signal ? "interrupted" : "completed", exit_code: code < 0 || code === null ? 1 : code,
      ...(signal && { interrupted: true, signal })
    });
  });
}

if (require.main === module) runJob(process.argv[2]);

module.exports = { JOB_ID, workspaceJob };
