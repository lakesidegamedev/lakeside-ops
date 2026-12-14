"use strict";

const fs = require("fs");
const path = require("path");
const { z } = require("zod");

function manifestCandidates(baseDir = __dirname, env = process.env) {
  const candidates = [];
  if (env.PROJECTS_MANIFEST_PATH) candidates.push(env.PROJECTS_MANIFEST_PATH);
  if (env.PROJECTS_MANIFEST) candidates.push(env.PROJECTS_MANIFEST);
  try {
    const { getConfig, ROOT } = require("../src/core/config");
    const cfg = getConfig();
    if (cfg.paths && cfg.paths.projectsManifest) candidates.push(cfg.paths.projectsManifest);
    const projectsRoot = (cfg.paths && cfg.paths.projectsRoot) || env.PROJECTS_ROOT;
    if (projectsRoot) candidates.push(path.join(path.dirname(projectsRoot), "projects.manifest.json"));
    if (ROOT) {
      candidates.push(path.resolve(ROOT, "..", "..", "projects.manifest.json"));
      candidates.push(path.resolve(ROOT, "..", "projects.manifest.json"));
    }
  } catch {
    // Config helper unavailable in isolated tests; fall through to path fallbacks.
  }
  candidates.push(path.resolve(baseDir, "../../../projects.manifest.json"));
  candidates.push("/root/projects.manifest.json");
  return [...new Set(candidates.filter(Boolean))];
}

function loadProjectsManifest(options = {}) {
  const candidates = options.candidates || manifestCandidates(options.baseDir, options.env);
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        return JSON.parse(fs.readFileSync(candidate, "utf8"));
      }
    } catch {
      // Try next candidate path.
    }
  }
  throw new Error(`projects.manifest.json not found in ${candidates.join(", ")}`);
}

function registerBoxProjectsTool(server, { jsonResult, errorResult, loadManifest = loadProjectsManifest }) {
  server.tool(
    "box_projects",
    "Look up where a project lives on this box and what backs it: canonical path, category (projects/personal/misc), git remote/default branch, worktrees dir, and every systemd unit + port that depends on it. Backed by /root/projects.manifest.json — the single source of truth other tools (finder page, metroforge-mcp, grand-century-mcp) read from too. Omit `name` to list every tracked project.",
    {
      name: z.string().optional().describe('Exact project name (e.g. "a-house-divided", "metroforge"). Omit to list all.'),
    },
    async ({ name }) => {
      let manifest;
      try {
        manifest = loadManifest();
      } catch (err) {
        return errorResult(err.message);
      }
      const entries = (manifest && manifest.entries) || {};
      if (!name) {
        return jsonResult(
          Object.entries(entries).map(([n, e]) => ({ name: n, category: e.category, path: e.path }))
        );
      }
      const entry = entries[name];
      if (!entry) {
        return errorResult(`no manifest entry named "${name}" — call without \`name\` to list all tracked projects`);
      }
      return jsonResult({ name, ...entry });
    }
  );
}

module.exports = { manifestCandidates, loadProjectsManifest, registerBoxProjectsTool };
