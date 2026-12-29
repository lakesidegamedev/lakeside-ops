"use strict";
// Reads the check queue and the health of the computer it runs on. Built-in modules only, so
// deploy/scheduler-state-sync.js can run it on the build host without installing the console.
const fs = require("fs");
const os = require("os");
const path = require("path");

const MINUTE = 60 * 1000;
let previousCpuSample = null;

function cpuUsagePct() {
  try {
    const fields = fs.readFileSync("/proc/stat", "utf8").split("\n")[0].split(" ").filter(Boolean).slice(1).map(Number);
    const idle = fields[3] + (fields[4] || 0);
    const total = fields.reduce((sum, value) => sum + value, 0);
    const previous = previousCpuSample;
    previousCpuSample = { idle, total };
    if (!previous || total <= previous.total) return null;
    return Math.max(0, Math.min(100, Math.round((1 - (idle - previous.idle) / (total - previous.total)) * 100)));
  } catch { return null; }
}

function safeJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

function listCheckJobs(queueRoot, limit = 50) {
  const jobs = [];
  for (const bucket of ["running", "queued", "finished"]) {
    const dir = path.join(queueRoot, bucket);
    let names = [];
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const job = safeJson(path.join(dir, name));
      if (job) jobs.push(job);
    }
  }
  return jobs.sort((a, b) => String(b.requested_at).localeCompare(String(a.requested_at))).slice(0, limit);
}

// Files with an old checked_at mean the writer stopped, so they are not shown as current.
function recent(file, maxAgeMs, now = Date.now()) {
  const data = safeJson(file);
  const at = data ? Date.parse(data.checked_at) : NaN;
  return Number.isFinite(at) && now - at <= maxAgeMs ? data : null;
}

function devServers(queueRoot, now = Date.now()) {
  const data = recent(path.join(queueRoot, "dev-servers.json"), 5 * MINUTE, now);
  if (!data) return null;
  return {
    checkedAt: data.checked_at,
    idleLimitSeconds: data.idle_limit_seconds,
    serverLimit: data.server_limit,
    running: (data.servers || []).map((s) => ({
      folder: s.folder, memory: s.memory, clients: s.clients, limited: s.limited, idleSeconds: s.idle_seconds,
    })),
    stopped: (data.stopped || []).slice(-10).reverse().map((s) => ({ folder: s.folder, memory: s.memory, stoppedAt: s.stopped_at })),
  };
}

function hostSnapshot(jobs) {
  const total = os.totalmem();
  const free = os.freemem();
  const disk = fs.statfsSync("/");
  const diskTotal = disk.blocks * disk.bsize;
  const diskFree = disk.bavail * disk.bsize;
  return {
    cpuCount: os.cpus().length,
    cpuUsedPct: cpuUsagePct(),
    load: os.loadavg().map((n) => Number(n.toFixed(2))),
    memory: { total, free, used: total - free, usedPct: Math.round(((total - free) / total) * 100) },
    disk: { total: diskTotal, free: diskFree, used: diskTotal - diskFree, usedPct: Math.round(((diskTotal - diskFree) / diskTotal) * 100) },
    checks: {
      running: jobs.filter((j) => j.state === "running").length,
      queued: jobs.filter((j) => j.state === "queued").length,
    },
  };
}

function localState({ queueRoot, hygieneReport }) {
  const checks = listCheckJobs(queueRoot);
  const host = hostSnapshot(checks);
  // The reason only matters while something is waiting for it.
  const admission = host.checks.queued ? recent(path.join(queueRoot, "admission.json"), 2 * MINUTE) : null;
  return {
    host,
    admission: admission && !admission.ready ? admission.reason : null,
    devServers: devServers(queueRoot),
    checks,
    hygiene: safeJson(hygieneReport),
  };
}

// The console and the check queue can be on different computers. The queue's computer sends its
// state here, and an old copy is reported rather than replaced with this computer's own numbers.
function sentState(file, now = Date.now()) {
  if (!file || !fs.existsSync(file)) return null;
  return { state: recent(file, 3 * MINUTE, now) };
}

module.exports = { devServers, listCheckJobs, localState, sentState };
