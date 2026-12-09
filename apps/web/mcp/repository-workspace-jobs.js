"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const { hydrateNpm } = require("./repository-workspace-npm");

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

function readCommand(directory) {
  return JSON.parse(fs.readFileSync(path.join(directory, "command.json"), "utf8"));
}

function runCommand(executable, args, output) {
  return new Promise(resolve => {
    const child = spawn(executable, args, { stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.setEncoding("utf8").on("data", chunk => output("stdout", chunk));
    child.stderr.setEncoding("utf8").on("data", chunk => output("stderr", chunk));
    child.on("error", error => output("stderr", error.message));
    child.on("close", (code, signal) => resolve({ code, signal }));
  });
}

async function prepareNpm(directory) {
  const command = readCommand(directory).npm;
  if (fs.existsSync(command.stamp) && fs.existsSync(command.modules) &&
      fs.readFileSync(command.stamp, "utf8") === command.fingerprint) return;
  console.log("Preparing dependencies from package-lock.json");
  await hydrateNpm(command);
  const { code } = await runCommand("/usr/bin/bwrap", command.installArgs, (key, chunk) => process[key].write(chunk));
  if (code !== 0) {
    process.exitCode = code || 1;
    return;
  }
  fs.writeFileSync(command.stamp, command.fingerprint, { mode: 0o600 });
}

async function runJob(directory) {
  const { executable, args, npm } = readCommand(directory);
  const state = { status: "running", stdout: "", stderr: "" };
  let updated = false;
  const output = (key, chunk) => {
    state[key] = (state[key] + chunk).slice(key === "stdout" ? -16000 : -4000);
    updated = true;
  };
  const checkpoint = setInterval(() => {
    if (updated) saveStatus(directory, state);
    updated = false;
  }, 1000);
  let result = { code: 0, signal: null };
  if (npm) result = await runCommand("/usr/bin/flock", [
    path.join(npm.cache, "install.lock"), process.execPath, __filename, directory, "--prepare-npm"
  ], output);
  if (result.code === 0) result = await runCommand(executable, args, output);
  const { code, signal } = result;
  clearInterval(checkpoint);
  saveStatus(directory, {
    ...state, status: signal ? "interrupted" : "completed", exit_code: code < 0 || code === null ? 1 : code,
    ...(signal && { interrupted: true, signal })
  });
}

if (require.main === module) {
  const directory = process.argv[2];
  (process.argv[3] === "--prepare-npm" ? prepareNpm(directory) : runJob(directory)).catch(error => {
    console.error(error.message);
    process.exit(1);
  });
}

module.exports = { JOB_ID, workspaceJob };
