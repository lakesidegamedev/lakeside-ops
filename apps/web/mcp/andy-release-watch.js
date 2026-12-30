"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { z } = require("zod");
const { createGitHubReview, createProductionStatus } = require("./github-pr-review");
const { githubCredential, readCredentials } = require("./staff-github");
const { runReleaseNudge } = require("./andy-release-nudge");
const { enqueueBatchProductionApproval, enqueueProductionApproval, isBatchProductionActive, runReleaseApprovals } = require("./andy-release-approval");
const { createProductionBatchPromoter } = require("./andy-production-batch");
const { createGitHubMerge } = require("./github-pr-merge");

const DIR = "/var/lib/hermes-staff/pr-release-watches";
const SOCKET = "/run/lakeside-ahd-pr-status.sock";
const WINDOW = 3 * 60 * 60 * 1000;
const RETRY_WINDOW = 20 * 60 * 1000;
const PR = /^https:\/\/github\.com\/lakesidegamedev\/ahdgame\/pull\/([1-9]\d{0,6})\/?$/i;
const MESSAGE = /^\d{17,22}$/;

async function enqueue(dir, url, origin, now = Date.now()) {
  const match = PR.exec(url);
  if (!match) throw new Error("Use an AHDGame pull request URL");
  const { channel, message } = origin;
  if (!MESSAGE.test(channel) || !MESSAGE.test(message)) throw new Error("Use the original Discord message ID");
  const number = Number(match[1]);
  const key = `${message}-${number}`;
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const name = path.join(dir, `${key}.json`);
  const temp = path.join(dir, `.${key}.${randomUUID()}.tmp`);
  await fs.writeFile(temp, JSON.stringify({ number, channel, message, deadline: now + WINDOW }), { mode: 0o600 });
  try {
    await fs.link(temp, name);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  } finally {
    await fs.unlink(temp);
  }
  return { status: "watching", number, maximum_wait_minutes: WINDOW / 60000 };
}

function registerReleaseWatch(server, verify, dir = DIR) {
  server.tool("watch_pull_request_release", "When a developer asks to be told when an AHD PR is live, queue a one-time reply to their original Discord message. Keeps watching across Andy restarts. Replies when both live services contain the PR or when the wait ends.", {
    url: z.string().max(250), message_id: z.string().regex(MESSAGE)
  }, async ({ url, message_id }) => {
    try {
      const { origin } = await verify(message_id);
      return { content: [{ type: "text", text: JSON.stringify(await enqueue(dir, url, origin)) }] };
    } catch (error) {
      return { isError: true, content: [{ type: "text", text: error.message }] };
    }
  });
}

async function runWatches({ dir = DIR, status, deliver, now = Date.now(), report = console.error }) {
  const names = await fs.readdir(dir).catch(error => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const pending = names.filter(name => /^\d{17,22}-[1-9]\d{0,6}\.json$/.test(name));
  await Promise.all(pending.map(async name => {
    const file = path.join(dir, name);
    try {
      const entry = JSON.parse(await fs.readFile(file, "utf8"));
      if (entry.done) {
        if (now > entry.deadline + RETRY_WINDOW) await fs.unlink(file);
        return;
      }
      let verdict;
      try {
        verdict = await status(`https://github.com/lakesidegamedev/AHDGame/pull/${entry.number}`);
      } catch {
        verdict = { status: "unavailable" };
      }
      const live = verdict.status === "live";
      const closed = verdict.status === "closed_unmerged";
      if (!live && !closed && now < entry.deadline) return;
      const link = `https://console.lakesidegames.net/github?pr=${entry.number}`;
      const content = live
        ? `AHD #${entry.number} is live on the website and turn worker. ${link}`
        : closed ? `AHD #${entry.number} closed before it merged. ${link}`
          : `The release watch for AHD #${entry.number} ended. The website and turn worker still need a confirmed live result. ${link}`;
      const nonce = createHash("sha256").update(`andy-release:${name}`).digest("hex").slice(0, 24);
      try {
        await deliver(entry.channel, { content, nonce, enforce_nonce: true,
          message_reference: { message_id: entry.message, fail_if_not_exists: false }, allowed_mentions: { parse: [], replied_user: false } });
      } catch (error) {
        report(`AHD #${entry.number} release update: ${error.message}`);
        if (now < entry.deadline + RETRY_WINDOW) return;
      }
      const temp = `${file}.done`;
      await fs.writeFile(temp, JSON.stringify({ ...entry, done: true }), { mode: 0o600 });
      await fs.rename(temp, file);
    } catch (error) {
      report(`Andy release watch ${name}: ${error.message}`);
    }
  }));
}

async function findProductionPull(token, request = fetch) {
  const response = await request("https://api.github.com/repos/lakesidegamedev/AHDGame/pulls?state=open&base=main&head=lakesidegamedev%3Adevelopment&per_page=1", {
    headers: { authorization: `Bearer ${token}`, "user-agent": "Lakeside Andy production release" },
    signal: AbortSignal.timeout(8000), redirect: "error"
  });
  if (!response.ok) throw new Error(`GitHub returned HTTP ${response.status}`);
  return (await response.json())[0]?.number;
}

async function main() {
  const credentials = readCredentials("discord.env");
  const review = createGitHubReview({ organization: "lakesidegamedev", productionStatus: createProductionStatus(SOCKET) });
  async function deliver(channel, body, card) {
    const endpoint = `https://discord.com/api/v10/channels/${channel}/messages`;
    const response = await fetch(card ? `${endpoint}/${card}` : endpoint, {
      method: card ? "PATCH" : "POST", headers: { authorization: `Bot ${credentials.DISCORD_BOT_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(8000), redirect: "error"
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Discord returned HTTP ${response.status}`);
    }
    return (await response.json()).id;
  }
  async function remove(channel, card) {
    const response = await fetch(`https://discord.com/api/v10/channels/${channel}/messages/${card}`, {
      method: "DELETE", headers: { authorization: `Bot ${credentials.DISCORD_BOT_TOKEN}` },
      signal: AbortSignal.timeout(8000), redirect: "error"
    });
    await response.body?.cancel();
    if (!response.ok && response.status !== 404) throw new Error(`Discord returned HTTP ${response.status}`);
  }
  const approvalMerge = (developer, production) => createGitHubMerge({
    organization: "lakesidegamedev", token: githubCredential,
    authorize: () => production ? `Exact production approval by Discord Developer ${developer}`
      : `Verified development merge authority from Discord Developer ${developer}`
  });
  const developerChannel = process.env.ANDY_AHD_RELEASE_NUDGE_CHANNEL;
  const batchPromoter = createProductionBatchPromoter({ token: githubCredential });
  async function checkApprovals() {
    if (developerChannel) {
      try {
        const batchActive = await isBatchProductionActive();
        if (!batchActive) {
          const number = await findProductionPull(await githubCredential());
          if (number) {
            await enqueueProductionApproval(number, developerChannel);
          } else {
            const batch = await batchPromoter.inspectBatch();
            if (batch.status === "ready") {
              await enqueueBatchProductionApproval(developerChannel);
            }
          }
        }
      } catch (error) {
        console.error(`Andy AHD production approval discovery: ${error.message}`);
      }
    }
    function mode(production) {
      return { releaseCard: !production, productionCard: production };
    }
    await runReleaseApprovals({
      inspect: (url, production) => approvalMerge()({ url }, { inspect: true, ...mode(production) }),
      merge: (input, developer, production, joinRelease) => approvalMerge(developer, production)(input, { ...mode(production), joinRelease }),
      inspectBatch: batchPromoter.inspectBatch,
      promoteBatch: batchPromoter.promoteBatch,
      status: review.release, deliver, remove
    });
  }
  await Promise.all([
    runWatches({ status: review.release, deliver }),
    checkApprovals(),
    runReleaseNudge({
      channel: developerChannel,
      stateFile: path.join(path.dirname(DIR), "ahd-release-nudge.json"), deliver
    }).catch(error => console.error(`Andy AHD release nudge: ${error.message}`))
  ]);
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { enqueue, findProductionPull, registerReleaseWatch, runWatches };
