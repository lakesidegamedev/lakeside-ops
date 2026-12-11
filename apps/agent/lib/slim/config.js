"use strict";
// Slim Keir (2026-11-25 design): one continuing agent session per ticket.
//
// Off by default. KEIR_SLIM_MODE selects what the host may do:
//   off     nothing runs (default; also any unknown value)
//   replay  offline: real reads, every write captured to a transcript,
//           nothing reaches players, Discord, GitHub or the owner
//   live    posts and approvals go out (stage 4, only on the owner's go)
// The shared kill switch (KEIR_KILL_SWITCH_FILE, the same file old Keir uses)
// stops every outside effect in every mode.

const path = require("node:path");
const { defaults } = require("./provider-session");

const DEFAULT_WAKE_TIMEOUT_MS = 20 * 60000;

const MODES = new Set(["off", "replay", "live"]);
const list = (s) => String(s || "").split(",").map((x) => x.trim()).filter(Boolean);

function slimConfig(env = process.env) {
  const mode = MODES.has(String(env.KEIR_SLIM_MODE || "").trim()) ? String(env.KEIR_SLIM_MODE).trim() : "off";
  const stateDir = env.KEIR_SLIM_STATE_DIR || "/var/lib/keir-slim";
  const provider = env.KEIR_SLIM_PROVIDER || "codex";
  if (provider !== "codex" && !Object.hasOwn(defaults, provider)) throw new Error(`Unknown KEIR_SLIM_PROVIDER: ${provider}`);
  const route = defaults[provider] || { model: "gpt-6.2-sol", effort: "low" };
  const ownerIds = list(env.KEIR_OWNER_ID);
  const fullOperatorIds = [...new Set([...ownerIds, ...list(env.KEIR_SLIM_FULL_OPERATOR_IDS)])];
  const operationsIds = [...new Set([...fullOperatorIds, ...list(env.KEIR_SLIM_TRUSTED_OPERATIONS_IDS)])];
  return {
    mode,
    // A player-only desk answers from its own reads. It has no staff channel to
    // ask and no #dev-bot mirror, so it must not open record requests either.
    playerOnly: String(env.KEIR_SLIM_PLAYER_ONLY || "") === "1",
    provider,
    stateDir,
    killSwitchFile: env.KEIR_KILL_SWITCH_FILE || "/var/lib/keir-operator/kill-switch",
    model: env.KEIR_SLIM_MODEL || route.model,
    effort: env.KEIR_SLIM_EFFORT ?? route.effort,
    codexBin: env.KEIR_SLIM_CODEX_BIN || "",
    autoCompactTokens: Number(env.KEIR_SLIM_COMPACT_TOKENS) || 160000,
    wakeTimeoutMs: Math.min(3600000, Number(env.KEIR_SLIM_WAKE_TIMEOUT_MS) || DEFAULT_WAKE_TIMEOUT_MS),
    // A hard ceiling per ticket: past it the ticket pauses and the coordinator is told.
    budget: {
      wakesPerDay: Number(env.KEIR_SLIM_WAKES_PER_DAY) || 40,
      minutesPerTicket: Number(env.KEIR_SLIM_MINUTES_PER_TICKET) || 300,
    },
    askDbHost: env.KEIR_SLIM_ASK_DB_HOST || "",
    askDbPath: env.KEIR_SLIM_ASK_DB_PATH || "",
    gameRepo: env.KEIR_SLIM_GAME_REPO || "",
    gameRepoSlug: env.KEIR_SLIM_GAME_REPO_SLUG || "lakesidegamedev/AHDGame",
    projectManifest: env.KEIR_SLIM_PROJECT_MANIFEST || "/root/projects.manifest.json",
    projectUpstreams: require("./project-repository").registeredUpstreams(env.KEIR_SLIM_PROJECT_MANIFEST || "/root/projects.manifest.json",(env.KEIR_SLIM_GAME_REPO_SLUG || "lakesidegamedev/AHDGame").split("/")[0]),
    projectRepositories: require("./project-repository").repositoryNames(env.KEIR_SLIM_PROJECT_MANIFEST || "/root/projects.manifest.json",(env.KEIR_SLIM_GAME_REPO_SLUG || "lakesidegamedev/AHDGame").split("/")[0]),
    githubReviewerEnvFile: env.KEIR_SLIM_GITHUB_REVIEWER_ENV_FILE || "/etc/keir-github.env",
    developmentChannel: env.KEIR_SLIM_DEV_BOT_CHANNEL || "",
    // The game's auto-promoter: development -> staging -> main on green.
    // The deployer's record of production deploys (one JSON line per deploy).
    deployReleasesFile: env.KEIR_SLIM_DEPLOY_RELEASES || "/var/lib/autodeploy/ahd-us-releases.jsonl",
    autoPromoteTimer: env.KEIR_SLIM_AUTO_PROMOTE_TIMER || "ahd-auto-promote.timer",
    autoPromoteOffFile: env.KEIR_SLIM_AUTO_PROMOTE_OFF_FILE || "/etc/lakeside-platform/ahd-auto-promote.off",
    worktreeRoot: env.KEIR_SLIM_WORKTREE_ROOT || path.join(stateDir, "worktrees"),
    ownerIds,
    operationsIds,
    fullOperatorIds,
    productionDeveloperRoleId: env.KEIR_SLIM_PRODUCTION_DEVELOPER_ROLE_ID || "",
    githubAuthorIds: Object.fromEntries(list(env.KEIR_SLIM_GITHUB_AUTHORS).map(pair => {
      if (!/^\d{17,20}:\d+$/.test(pair)) throw new Error("Invalid Discord to GitHub author mapping.");
      return pair.split(":");
    })),
    // Discord handles of the owner, used only when a message has no author id.
    ownerHandles: list(env.KEIR_SLIM_OWNER_HANDLES),
    // The owner's direct-message channel with Keir's bot: approval cards go here.
    ownerDmChannel: env.KEIR_SLIM_OWNER_DM_CHANNEL || "",
    decisionDelegateId: env.KEIR_SLIM_DECISION_DELEGATE_ID || "",
    // The moderators' channel: short neutral summaries from moderation tickets, nothing else.
    ticketViewEnvFile: env.KEIR_SLIM_TICKET_VIEW_ENV_FILE || "",
    modChannel: env.KEIR_SLIM_MOD_CHANNEL || "",
    pollMs: Math.max(5000, Number(env.KEIR_SLIM_POLL_MS) || 20000),
    // Public channels: notice "Keir" / "Keith" / @-mentions and make a conservative call (off with KEIR_SLIM_PUBLIC=off).
    publicMentions: String(env.KEIR_SLIM_PUBLIC || "on").toLowerCase() !== "off",
    guildId: env.KEIR_SLIM_GUILD_ID || "",
    fomcAccessChannel: env.KEIR_SLIM_FOMC_ACCESS_CHANNEL || "",
    fomcAccessRole: env.KEIR_SLIM_FOMC_ACCESS_ROLE || "",
    publicPollMs: Math.max(4000, Number(env.KEIR_SLIM_PUBLIC_POLL_MS) || 6000),
    // Fast pickup: how often to ask Discord whether a person wrote in an open ticket.
    fastPollMs: Math.max(2000, Number(env.KEIR_SLIM_FAST_POLL_MS) || 4000),
    maxConcurrentWakes: Math.max(1, Number(env.KEIR_SLIM_MAX_WAKES) || 3),
    // Names that refer to the owner in player copy. The owner's own name never goes in a post.
    ownerNames: list(env.KEIR_SLIM_OWNER_NAMES || "the owner"),
    ownerPrivateNames: list(env.KEIR_SLIM_OWNER_PRIVATE_NAMES),
    staffIds: list([env.KEIR_SUPPORT_DELEGATES, env.TICKET_HISTORY_STAFF_IDS].filter(Boolean).join(",")),
    mcpConfig: env.KEIR_MCP_CONFIG || path.join(process.env.HOME || "/root", ".claude.json"),
    agentEnvFile: env.KEIR_AGENT_ENV_FILE || "/etc/keir-agent.env",
  };
}

/** Whether anything may leave this box: live mode and the kill switch clear. */
function mayAct(cfg, killSwitch) {
  return cfg.mode === "live" && !killSwitch.state().engaged;
}

module.exports = { slimConfig, mayAct, MODES, DEFAULT_WAKE_TIMEOUT_MS };
