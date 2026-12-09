"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");

const PUBLIC_NPM = "https://registry.npmjs.org";

function npmTarballs(lock) {
  const packages = new Map();
  for (const entry of Object.values(lock.packages || {})) {
    if (!entry.resolved || !entry.integrity || entry.link) continue;
    const url = URL.canParse(entry.resolved) && new URL(entry.resolved);
    if (url?.origin !== PUBLIC_NPM || url.username || url.password) continue;
    if (entry.optional && (entry.os?.includes(`!${process.platform}`) || entry.cpu?.includes(`!${process.arch}`) ||
        (entry.os?.every(value => !value.startsWith("!")) && !entry.os.includes(process.platform)) ||
        (entry.cpu?.every(value => !value.startsWith("!")) && !entry.cpu.includes(process.arch)))) continue;
    packages.set(entry.integrity, { url: url.href, integrity: entry.integrity });
  }
  return [...packages.values()];
}

function repositoryDirectory(workspace, workdir) {
  const root = fs.realpathSync(workspace);
  const dir = fs.realpathSync(path.resolve(root, workdir || "."));
  const relative = path.relative(root, dir);
  if (relative === ".." || relative.startsWith("../") || path.isAbsolute(relative) || !fs.statSync(dir).isDirectory()) {
    throw new Error("Use a directory inside the workspace");
  }
  return { root, dir, relative };
}

function npmSetup(config, { root, dir }) {
  if (config.dependencies || !config.toolchain) return null;
  for (let parent = dir; ; parent = path.dirname(parent)) {
    const lockPath = path.join(parent, "package-lock.json");
    if (fs.existsSync(lockPath)) {
      const fd = fs.openSync(lockPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      let raw;
      try {
        const actual = fs.readlinkSync(`/proc/self/fd/${fd}`);
        if (!actual.startsWith(`${root}/`)) throw new Error("Use a package lock inside the workspace");
        raw = fs.readFileSync(fd, "utf8");
      } finally {
        fs.closeSync(fd);
      }
      const lock = JSON.parse(raw);
      if (!lock.packages) return null;
      const cache = path.join(path.dirname(config.workspace), "npm-cache");
      fs.mkdirSync(cache, { recursive: true, mode: 0o700 });
      return {
        cache, relative: path.relative(root, parent), toolchain: config.toolchain, tarballs: npmTarballs(lock),
        modules: path.join(parent, "node_modules"),
        stamp: path.join(cache, "installed-" + createHash("sha256").update(parent).digest("hex")),
        fingerprint: createHash("sha256").update(raw).digest("hex")
      };
    }
    if (parent === root) return null;
  }
}

async function hydrateNpm({ cache, toolchain, tarballs }) {
  const cacache = require(path.join(toolchain, "npm", "node_modules", "cacache"));
  const store = path.join(cache, "_cacache");
  for (let index = 0; index < tarballs.length; index += 8) {
    await Promise.all(tarballs.slice(index, index + 8).map(async ({ url, integrity }) => {
      if (await cacache.get.hasContent(store, integrity)) return;
      const response = await fetch(url, { redirect: "error" });
      if (!response.ok || !response.body) throw new Error(`The npm registry returned HTTP ${response.status} for ${new URL(url).pathname}`);
      await pipeline(Readable.fromWeb(response.body), cacache.put.stream(store, url, { integrity }));
    }));
  }
}

module.exports = { npmTarballs, repositoryDirectory, npmSetup, hydrateNpm };
