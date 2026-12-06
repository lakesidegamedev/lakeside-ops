"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const host = require("../operator/cli-runtime")("host");
const run = promisify(execFile);

// The provider runs outside this sandbox to reach its API. Commands supplied
// by the model run here with a separate network and just the ticket checkout.
function workspaceCommand({ checkout, dependencyDir, installedModules, canWrite, signal, gitView }) {
  return {
    name: "workspace_command",
    description: "Run a focused shell command in this ticket's game checkout. Use it to inspect code, edit the live ticket checkout and run focused checks. No network or Git credentials. Open or merge pull requests through Keir's tools.",
    input_schema: { type: "object", properties: { command: { type: "string", maxLength: 16000 } }, required: ["command"], additionalProperties: false },
    async handler({ command }) {
      if (typeof command !== "string" || !command.trim() || command.length > 16000) throw new Error("Supply one shell command.");
      const cwd = fs.realpathSync(await checkout());
      const writable = canWrite();
      const args = ["--die-with-parent", "--unshare-all", "--new-session", "--cap-drop", "ALL", "--uid", "65534", "--gid", "65534",
        "--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin",
        "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
        "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp",
        "--ro-bind", process.execPath, "/opt/runtime/node",
        "--clearenv", "--setenv", "HOME", "/tmp", "--setenv", "PATH", "/work/node_modules/.bin:/opt/runtime:/usr/bin:/bin",
        "--setenv", "VITEST_MAX_WORKERS", "2", "--setenv", "UV_THREADPOOL_SIZE", "2",
        "--setenv", "NODE_OPTIONS", "--max-old-space-size=1536", "--setenv", "VITEST_CACHE_DIR", "/tmp/vitest",
        "--setenv", "LANG", "C.UTF-8", "--setenv", "CI", "1",
        writable ? "--bind" : "--ro-bind", cwd, "/work"];
      // Local test servers and chart renderers need loopback names and system fonts.
      args.push("--ro-bind", path.join(__dirname, "sandbox-hosts"), "/etc/hosts");
      if (fs.existsSync("/etc/fonts")) args.push("--ro-bind", "/etc/fonts", "/etc/fonts");
      if (fs.existsSync("/var/cache/fontconfig"))
        args.push("--ro-bind", "/var/cache/fontconfig", "/var/cache/fontconfig");
      const modules = path.join(cwd, "node_modules");
      if (dependencyDir && fs.existsSync(dependencyDir) && fs.existsSync(modules) &&
          fs.lstatSync(modules).isSymbolicLink() && fs.readlinkSync(modules) === dependencyDir) {
        args.push("--ro-bind", dependencyDir, dependencyDir);
      }
      const installed = installedModules?.(cwd);
      if (installed && !fs.lstatSync(modules,{throwIfNoEntry:false})?.isSymbolicLink())
        args.push("--overlay-src", installed, "--tmp-overlay", "/work/node_modules");
      const view = gitView?.();
      if (view) args.push("--ro-bind", view.meta, view.meta, "--ro-bind", view.objects, view.objects,
        "--setenv", "GIT_DIR", view.meta, "--setenv","GIT_WORK_TREE","/work",
        "--setenv","GIT_CONFIG_COUNT","2","--setenv","GIT_CONFIG_KEY_0","safe.directory",
        "--setenv","GIT_CONFIG_VALUE_0","*","--setenv","GIT_CONFIG_KEY_1","core.bare","--setenv","GIT_CONFIG_VALUE_1","false");
      const npm = host.bin("npm");
      if (path.isAbsolute(npm)) {
        const npmCli = fs.realpathSync(npm);
        if (path.basename(npmCli) === "npm-cli.js") {
          args.push("--ro-bind", path.dirname(path.dirname(npmCli)), "/opt/npm", "--symlink", "../npm/bin/npm-cli.js", "/opt/runtime/npm");
        }
      }
      const gitFile = path.join(cwd, ".git");
      if (fs.lstatSync(gitFile, { throwIfNoEntry: false })?.isFile()) {
        args.push("--ro-bind", gitFile, "/work/.git");
      }
      args.push("--chdir", "/work", "/bin/bash", "--noprofile", "--norc", "-c", "ulimit -u 256; " + command);
      try {
        const { stdout, stderr } = await run("/usr/bin/bwrap", args, { timeout: 90000, maxBuffer: 128000, signal });
        return { exitCode: 0, stdout: stdout.slice(-16000), stderr: stderr.slice(-4000) };
      } catch (e) {
        return { exitCode: typeof e.code === "number" ? e.code : null, stdout: e.stdout?.slice(-16000), stderr: e.stderr?.slice(-4000), error: typeof e.code === "number" ? null : e.code || e.signal };
      }
    },
  };
}

module.exports = { workspaceCommand };
