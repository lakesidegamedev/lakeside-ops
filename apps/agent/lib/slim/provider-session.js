"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const runtime = require("../operator/cli-runtime");
const { redactSecrets } = require("../text");

const defaults = {
  agy: { model: "gemini-4-neon", effort: "medium" },
  opencode: { model: "opencode-go/deepseek-v4.1-flash", effort: "" },
};

function parseOutput(provider, output) {
  const events = output.split("\n").flatMap(line => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
  if (provider === "agy") {
    const final = events.findLast(event => event.event === "result")?.result;
    return {
      id: final?.conversation_id || events.find(event => event.conversation_id)?.conversation_id,
      error: final?.status && final.status !== "SUCCESS" ? final.error || final.status : null,
      result: final?.response || "",
      usage: final?.usage || null,
    };
  }
  const steps = events.filter(event => event.type === "step_finish" && event.part?.tokens);
  const sum = read => steps.reduce((total, step) => total + (Number(read(step.part.tokens)) || 0), 0);
  return {
    id: events.find(event => event.sessionID)?.sessionID,
    error: events.findLast(event => event.type === "error")?.error?.message,
    result: events.filter(event => event.type === "text").map(event => event.part?.text || "").join("\n"),
    usage: steps.length ? { input_tokens: sum(t => t.input), output_tokens: sum(t => t.output), reasoning_tokens: sum(t => t.reasoning), cache_read_input_tokens: sum(t => t.cache?.read) } : null,
  };
}

function readOpenCodeKey(host) {
  const file = host.credential(".local/share/opencode/auth.json");
  if (!fs.existsSync(file)) return "";
  return JSON.parse(fs.readFileSync(file, "utf8"))["opencode-go"]?.key;
}

function configureProfile(profile, provider, url, host, toolCatalog = []) {
  const write = (file, value) => fs.writeFileSync(path.join(profile, file), JSON.stringify(value), { mode: 0o600 });
  const dir = name => fs.mkdirSync(path.join(profile, name), { recursive: true, mode: 0o700 });
  const auth = file => {
    const local = path.join(profile, file);
    if (!fs.existsSync(local)) fs.copyFileSync(host.credential(file), local, fs.constants.COPYFILE_EXCL);
  };
  if (provider === "agy") {
    const agyDir = ".gemini/antigravity-cli";
    const mcpDir = ".gemini/config";
    const authFile = `${agyDir}/antigravity-oauth-token`;
    dir(mcpDir);
    dir(agyDir);
    auth(authFile);
    write(`${mcpDir}/mcp_config.json`, { mcpServers: { keir: { serverUrl: url } } });
    write(`${agyDir}/settings.json`, {
      agentMode: "accept-edits", toolPermission: "request-review", allowNonWorkspaceAccess: false,
      permissions: {
        // agy offloads MCP images under its conversation's brain directory and checks read permission before loading them.
        // Deny rules take precedence, so a blanket read denial would also block these images.
        allow: ["mcp(keir/*)", `read_file(/profile/${agyDir}/brain)`],
        deny: [
          `read_file(/profile/${authFile})`, `read_file(/profile/${mcpDir})`, "read_file(/profile/work)",
          "command(*)", "write_file(*)", "read_url(*)", "execute_url(*)", "download_url(*)",
        ],
      },
    });
  } else {
    dir(".config/opencode");
    const apiKey = process.env.OPENCODE_GO_API_KEY || readOpenCodeKey(host);
    if (!apiKey) throw new Error("OpenCode Go is not connected.");
    fs.writeFileSync(path.join(profile, ".opencode-go-key"), apiKey, { mode: 0o600 });
    const catalogFile = ".cache/opencode/models.json";
    const catalogPath = host.credential(catalogFile);
    if (fs.existsSync(catalogPath)) {
      dir(".cache/opencode");
      const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
      if (catalog["opencode-go"]) write(catalogFile, { "opencode-go": catalog["opencode-go"] });
    }
    const permissions = [
      { action: "*", resource: "*", effect: "deny" },
      { action: "execute", resource: "*", effect: "allow" },
      ...toolCatalog.map(({ name }) => ({ action: `keir_${name.replace(/[^a-zA-Z0-9_-]/g, "_")}`, resource: "*", effect: "allow" })),
    ];
    write(".config/opencode/opencode.json", {
      update: "disable",
      mcp: { servers: { keir: { type: "remote", url, oauth: false, codemode: true, protocol: "legacy" } } },
      default_agent: "keir",
      agents: { keir: { mode: "primary", permissions } },
      permissions,
    });
  }
}

function providerSandbox(binary, profile, provider, args) {
  const command = provider === "opencode"
    ? ["/bin/sh", "-ec", 'export OPENCODE_API_KEY="$(cat /profile/.opencode-go-key)"; exec /provider "$@"', "opencode"]
    : ["/provider"];
  return ["--die-with-parent", "--unshare-user", "--unshare-pid", "--unshare-ipc", "--unshare-uts", "--cap-drop", "ALL",
    "--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin",
    "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
    "--ro-bind", "/etc/resolv.conf", "/etc/resolv.conf", "--ro-bind", "/etc/hosts", "/etc/hosts",
    "--ro-bind", "/etc/ssl/certs", "/etc/ssl/certs", "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp",
    "--bind", profile, "/profile", "--ro-bind", fs.realpathSync(binary), "/provider",
    "--clearenv", "--setenv", "HOME", "/profile", "--setenv", "PATH", "/usr/bin:/bin",
    "--setenv", "LANG", "C.UTF-8", "--chdir", "/profile/work", ...command, ...args];
}

function createProviderSessions({ stateDir, provider, model, effort, repo, spawnImpl = spawn }) {
  const host = runtime("host");
  const { spawnBounded } = runtime("providers");
  const { untilAcceptedFinish } = runtime("completion");

  async function wake({ ticket, sessionId, instructions, prompt, url, completionUrl, toolCatalog, timeoutMs, signal = new AbortController().signal }) {
    const persistent = ticket > 0;
    const base = path.join(stateDir, "sessions", `ticket-${Number(ticket)}`, provider);
    const key = `${provider}:`;
    const resume = persistent && sessionId?.startsWith(key) ? sessionId.slice(key.length) : null;
    fs.mkdirSync(base, { recursive: true, mode: 0o700 });
    const runDir = fs.mkdtempSync(path.join(base, "wake-"));
    const profile = persistent ? path.join(base, "profile") : path.join(runDir, "profile");
    const transcript = path.join(runDir, "transcript.jsonl");
    try {
      fs.writeFileSync(path.join(runDir, "invocation.json"), JSON.stringify({ provider, model, effort }), { mode: 0o600 });
      fs.mkdirSync(path.join(profile, "work"), { recursive: true, mode: 0o700 });
      configureProfile(profile, provider, url, host, toolCatalog);
      const invocation = provider === "opencode"
        ? "Use OpenCode Code Mode to call Keir's tools through tools.keir, for example await tools.keir.tool_name(args)."
        : "Call Keir’s MCP tools with the exact argument names below.";
      const tools = toolCatalog?.length
        ? `\n\n${invocation} These are the active tools for this request.\n${JSON.stringify(toolCatalog)}`
        : "";
      const task = `${instructions}\n\nUse the Keir MCP tools for every action. Use workspace_command when it is offered to inspect the checkout or run focused checks. Use ticket_screenshot when it is offered to see images.${tools}\n\n${prompt}`;
      const binary = host.bin(provider);
      const run = (id, sig) => {
        let input = task;
        let args;
        if (provider === "agy") {
          args = ["--model", model, "--effort", effort, "--sandbox", "--disable-slash-commands",
            "--input-format", "stream-json", "--output-format", "stream-json", "-p", ""];
          if (id) args.push("--conversation", id);
          input = JSON.stringify({ event: "user", message: { role: "user", content: [{ type: "text", text: task }] } }) + "\n";
        } else {
          args = ["run", "--standalone", "--format", "json", "--model", effort ? `${model}#${effort}` : model];
          if (id) args.push("--session", id);
        }
        const runner = provider === "opencode" && host.providerRunner();
        const cmd = runner || "/usr/bin/bwrap";
        const launchArgs = runner
          ? ["opencode-keir", repo || process.cwd(), model, profile, effort, id || ""]
          : providerSandbox(binary, profile, provider, args);
        return spawnBounded(spawnImpl, cmd, launchArgs, {
          cwd: runDir,
          env: { HOME: host.home(), PATH: host.searchPath(), LANG: "C.UTF-8" },
          onStdout: chunk => fs.appendFileSync(transcript, chunk, { mode: 0o600 }),
        }, timeoutMs, sig, input);
      };
      const ended = await untilAcceptedFinish(sig => run(resume, sig), {
        completionUrl, signal, timeoutMs,
        settleCompletion: () => new Promise(resolve => setTimeout(resolve, 1500)),
      });
      const output = fs.existsSync(transcript) ? fs.readFileSync(transcript, "utf8") : "";
      const parsed = parseOutput(provider, output);
      const failed = !ended.completion && ended.process?.code !== 0;
      const error = failed && (parsed.error || `${provider} exited with status ${ended.process?.code}`);
      return {
        sessionId: parsed.id && !failed ? key + parsed.id : sessionId,
        restarted: Boolean(sessionId && !resume && parsed.id && !failed),
        completion: ended.completion || null,
        result: parsed.result,
        usage: parsed.usage,
        timedOut: Boolean(ended.process?.timedOut),
        exitCode: ended.process ? ended.process.code : 0,
        error: error ? redactSecrets(String(error)).slice(0, 400) : null,
        transcript,
      };
    } finally {
      if (provider === "opencode") fs.rmSync(path.join(profile, ".opencode-go-key"), { force: true });
      if (!persistent) fs.rmSync(profile, { recursive: true, force: true });
    }
  }

  return { wake };
}

module.exports = { createProviderSessions, defaults, parseOutput };
