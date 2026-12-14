"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { manifestCandidates, loadProjectsManifest, registerBoxProjectsTool } = require("./box-projects");

test("manifestCandidates honors PROJECTS_MANIFEST_PATH before pinned /root fallback", () => {
  const candidates = manifestCandidates("/opt/lakeside-ops-web/releases/abc123/mcp", {
    PROJECTS_MANIFEST_PATH: "/custom/projects.manifest.json",
  });
  assert.equal(candidates[0], "/custom/projects.manifest.json");
  assert.ok(candidates.includes("/root/projects.manifest.json"));
});

test("loadProjectsManifest falls back cleanly when relative release path is absent", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "box-projects-test-"));
  const manifestPath = path.join(tmpDir, "projects.manifest.json");
  fs.writeFileSync(
    manifestPath,
    JSON.stringify({ entries: { demo: { category: "projects", path: "/root/projects/demo" } } })
  );
  const loaded = loadProjectsManifest({
    candidates: [path.join(tmpDir, "missing.manifest.json"), manifestPath],
  });
  assert.equal(loaded.entries.demo.path, "/root/projects/demo");
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("box_projects lists and looks up manifest entries", async () => {
  const tools = new Map();
  const fakeServer = {
    tool(name, _desc, _schema, handler) {
      tools.set(name, handler);
    },
  };
  registerBoxProjectsTool(fakeServer, {
    jsonResult: (data) => ({ ok: true, data }),
    errorResult: (msg) => ({ ok: false, msg }),
    loadManifest: () => ({
      entries: {
        AHDGame: { category: "projects", path: "/root/projects/AHDGame", ports: [3000] },
      },
    }),
  });
  const handler = tools.get("box_projects");
  const listRes = await handler({});
  assert.deepEqual(listRes, {
    ok: true,
    data: [{ name: "AHDGame", category: "projects", path: "/root/projects/AHDGame" }],
  });
  const oneRes = await handler({ name: "AHDGame" });
  assert.equal(oneRes.ok, true);
  assert.equal(oneRes.data.path, "/root/projects/AHDGame");
  const missRes = await handler({ name: "nope" });
  assert.equal(missRes.ok, false);
});
