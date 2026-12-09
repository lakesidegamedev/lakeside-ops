"use strict";

const fs = require("node:fs/promises");

const repo = "lakesidegamedev/AHDGame";
const github = `https://api.github.com/repos/${repo}`;
const day = 24 * 60 * 60 * 1000;
const checkInterval = day / 4;
const cooldown = 3 * day;
const minimumNotes = 25;

function isStableTag(tag) {
  if (!tag?.startsWith("v")) return false;
  const parts = tag.slice(1).split(".");
  return parts.length === 3 && parts.every(part =>
    Number.isSafeInteger(Number(part)) && Number(part) >= 0 && String(Number(part)) === part);
}

async function loadBacklog(request = fetch, now = Date.now()) {
  async function get(url, format) {
    const response = await request(url, {
      headers: { "User-Agent": "Lakeside Andy release backlog" },
      redirect: "error", signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error(`Release backlog source returned HTTP ${response.status}`);
    return response[format]();
  }

  const releases = await get(`${github}/releases?per_page=30`, "json");
  const stable = releases.find(release => !release.draft && !release.prerelease && isStableTag(release.tag_name));
  const publishedAt = Date.parse(stable?.published_at);
  if (!stable || !Number.isFinite(publishedAt) || now - publishedAt < cooldown) return null;

  const pulls = await get(`${github}/pulls?state=open&base=development&per_page=100`, "json");
  if (pulls.some(pull => pull.head.ref.startsWith("release/")
      || pull.title.toLowerCase().split(":")[0].endsWith("(release)"))) return null;
  const manifest = await get(`${github}/contents/package.json?ref=development`, "json");
  const development = JSON.parse(Buffer.from(manifest.content, "base64").toString("utf8"));
  if (`v${development.version}` !== stable.tag_name) return null;

  // The web build is promoted only after the turn worker contains its commit.
  const login = await get("https://ahousedividedgame.com/login", "text");
  const sha = login.split("sentry-release=")[1]?.slice(0, 40);
  if (sha?.length !== 40 || [...sha].some(character => !"0123456789abcdef".includes(character))) {
    throw new Error("Cannot identify the live AHD build");
  }
  const notes = await get(`${github}/contents/content/changelog/unreleased?ref=${sha}`, "json");
  const count = notes.filter(note => note.type === "file" && note.name.endsWith(".md")).length;
  return { sha, count, stableTag: stable.tag_name };
}

async function runReleaseNudge({ channel, stateFile, deliver, now = Date.now(), backlog = loadBacklog }) {
  if (!channel) return;
  const previous = await fs.readFile(stateFile, "utf8").then(JSON.parse).catch(error => {
    if (error.code === "ENOENT") return {};
    throw error;
  });
  if (now - (previous.checkedAt ?? 0) < checkInterval
      || now - (previous.nudgedAt ?? 0) < cooldown) return;

  async function record(state) {
    const temp = stateFile + ".tmp";
    await fs.writeFile(temp, JSON.stringify(state), { mode: 0o600 });
    await fs.rename(temp, stateFile);
  }

  const state = { ...previous, checkedAt: now };
  await record(state);
  const pending = await backlog(undefined, now);
  if (!pending || pending.count < minimumNotes) return;

  await deliver(channel, {
    content: `**AHD release check** · ${pending.count} unreleased notes are on the live build. A developer can review them and cut the next stable release after ${pending.stableTag}. [Unreleased notes](https://github.com/${repo}/tree/${pending.sha}/content/changelog/unreleased)`,
    nonce: `ahd-nudge-${Math.floor(now / day)}`,
    enforce_nonce: true,
    allowed_mentions: { parse: [] }
  });
  await record({ ...state, nudgedAt: now });
}

module.exports = { loadBacklog, runReleaseNudge };
