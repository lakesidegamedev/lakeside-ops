"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const DIR = "/var/lib/hermes-staff/ahd-release-approvals";
const WINDOW = 24 * 60 * 60 * 1000;
const REPO = "https://github.com/lakesidegamedev/AHDGame/pull/";
const BUTTON = "andy_release";

function pullNumber(value) {
  const raw = String(value).toLowerCase();
  if (!raw.startsWith(REPO.toLowerCase())) return null;
  const last = raw.slice(REPO.length);
  const number = Number(last);
  return Number.isSafeInteger(number) && number > 0 && String(number) === last ? number : null;
}

function snowflake(value) {
  return typeof value === "string" && value.length >= 17 && value.length <= 22 &&
    [...value].every(character => character >= "0" && character <= "9");
}

function revision(value) {
  return typeof value === "string" && value.length === 40 &&
    [...value].every(character => "0123456789abcdef".includes(character));
}

async function save(file, value, create = false) {
  const temp = `${file}.${randomUUID()}.tmp`;
  await fs.writeFile(temp, JSON.stringify(value), { mode: 0o600, flag: "wx" });
  try {
    if (create) await fs.link(temp, file);
    else await fs.rename(temp, file);
  } catch (error) {
    if (!create || error.code !== "EEXIST") throw error;
  } finally {
    await fs.rm(temp, { force: true });
  }
}

async function enqueueReleaseApproval(url, origin, { dir = DIR, now = Date.now(), publishedHead } = {}) {
  const number = pullNumber(url);
  if (number === null || !snowflake(origin.channel) || !snowflake(origin.developer) ||
      (origin.message && !snowflake(origin.message))) throw new Error("Use an AHD PR and its verified developer origin");
  if (publishedHead && !revision(publishedHead)) {
    throw new Error("Use the exact published PR revision");
  }
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${number}.json`);
  await save(file, {
    number, channel: origin.channel, requester: origin.developer, message: origin.thread ? undefined : origin.message,
    deadline: now + WINDOW, publishedHead
  }, true);
  const entry = JSON.parse(await fs.readFile(file, "utf8"));
  return { status: publishedHead && entry.publishedHead === publishedHead ? "watching_for_merge" : "watching_for_approval", number };
}

async function enqueueProductionApproval(number, channel, dir = DIR) {
  if (!pullNumber(REPO + number) || !snowflake(channel)) throw new Error("Invalid production approval target");
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  await save(path.join(dir, `${number}.json`), {
    number, channel, production: true, deadline: Number.MAX_SAFE_INTEGER
  }, true);
}

function revisionReceipt(dir, number, head) {
  return path.join(dir, `${number}-${head}.published`);
}

async function published(dir, entry, head) {
  if (!revision(head)) return false;
  if (entry.publishedHead === head) return true;
  return fs.readFile(revisionReceipt(dir, entry.number, head), "utf8")
    .then(raw => {
      const receipt = JSON.parse(raw);
      return receipt.head === head && receipt.originalHead === entry.publishedHead;
    }).catch(error => {
      if (error.code === "ENOENT") return false;
      throw error;
    });
}

async function followPublishedRepair(url, { previousHead, head, dir = DIR, now = Date.now() }) {
  const number = pullNumber(url);
  if (!number || !revision(previousHead) || !revision(head)) throw new Error("Use an AHD PR and its exact revisions");
  const entry = await fs.readFile(path.join(dir, `${number}.json`), "utf8").then(JSON.parse).catch(error => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!entry || entry.done || now >= entry.deadline) return { status: "not_registered", number };
  if (!(await published(dir, entry, previousHead))) return { status: "watching_for_approval", number, head };
  // Keep the publication receipt separate from the watch state Discord edits.
  await save(revisionReceipt(dir, number, head), { head, originalHead: entry.publishedHead }, true);
  return { status: "watching_for_merge", number, head };
}

function approvalPath(dir, number, head) {
  return path.join(dir, `${number}-${head}.click`);
}

async function readClick(dir, entry, head, now) {
  if (entry.phase !== "ready" || entry.head !== head) return null;
  const click = await fs.readFile(approvalPath(dir, entry.number, head), "utf8").then(JSON.parse).catch(error => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!click || click.card !== entry.card || click.channel !== entry.channel ||
      !snowflake(click.developer) ||
      !Number.isSafeInteger(click.at) || click.at >= entry.deadline || click.at > now) return null;
  return click;
}

async function runReleaseApprovals({ dir = DIR, inspect, merge, status, deliver, now = Date.now(), report = console.error }) {
  const names = await fs.readdir(dir).catch(error => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  await Promise.all(names.filter(name => name.endsWith(".json") && pullNumber(REPO + name.slice(0, -5)))
    .map(async name => {
      try {
        const file = path.join(dir, name);
        const entry = JSON.parse(await fs.readFile(file, "utf8"));
        if (entry.done) return;
        const url = REPO + entry.number;
        async function update(phase, detail, { head, title, button = false, done = false, deadline = entry.deadline } = {}) {
          if (entry.phase === phase && entry.head === head) return;
          const components = button ? [{ type: 1, components: [{
            type: 2, style: 3, label: entry.production ? "Approve production release" : "Approve merge to development",
            custom_id: `${BUTTON}:${entry.number}:${head}`
          }] }] : [];
          const body = {
            embeds: [{ title: `AHD #${entry.number}${title ? ` · ${title.slice(0, 170)}` : ""}`, url, description: detail }],
            components, allowed_mentions: { parse: [], replied_user: false }
          };
          if (!entry.card) {
            body.nonce = `andy-approval-${entry.number}`;
            body.enforce_nonce = true;
            if (entry.message) body.message_reference = { message_id: entry.message, fail_if_not_exists: false };
          }
          const card = await deliver(entry.channel, body, entry.card);
          if (!snowflake(card)) throw new Error("Discord did not confirm the approval card ID");
          await save(file, { ...entry, card, phase, head, done, deadline });
        }

        const candidate = await inspect(url, entry.production === true).catch(async error => {
          if (now >= entry.deadline) {
            await update("unavailable", "Andy could not confirm the release status before the watch ended.", { done: true });
            return null;
          }
          throw error;
        });
        if (!candidate) return;
        if (candidate.status === "already_merged") {
          const released = await status(url);
          if (released.status === "live") {
            return update("live", "Live on the website and turn worker.", { done: true });
          }
          if (entry.phase !== "shipping") {
            if (!entry.card) return save(file, { ...entry, phase: "shipping", deadline: now + WINDOW });
            const detail = entry.production ? "Approved and merged. Andy is checking the live website and turn worker."
              : "Merged to development. Production ships after a Developer approves the release batch.";
            return update("shipping", detail, { deadline: now + WINDOW });
          }
          if (now >= entry.deadline) {
            return update("release_unconfirmed", "The website and turn worker still need a confirmed live result.", { done: true });
          }
          return;
        }
        if (candidate.status === "closed") {
          if (entry.card) return update("closed", "This pull request closed before it merged.", { done: true });
          return save(file, { ...entry, done: true });
        }
        if (candidate.status === "outside_release_card_scope") {
          return update("manual", "This change needs review and approval on GitHub.", { done: true });
        }
        if (candidate.status === "manual_production_release") {
          return update("manual_production", "This batch needs a Developer to check its files and plan any migration before releasing it. Andy is holding it here.", { head: candidate.head, title: candidate.title });
        }
        if (now >= entry.deadline) {
          return update("expired", "Approval watch ended. Check the pull request for its current status.", { done: true });
        }
        if (candidate.status === "ready") {
          const { head, title } = candidate;
          const canMergePublished = !entry.production && await published(dir, entry, head);
          const developer = canMergePublished ? entry.requester : (await readClick(dir, entry, head, now))?.developer;
          if (!developer) {
            let detail = "Required checks passed. Any Developer can approve merging this change to development.";
            if (entry.production) {
              detail = `The staging batch passed its required checks. Approve revision \`${head.slice(0, 12)}\` to release it to the live website and turn worker.`;
              if (candidate.migrationsPending) {
                detail += " Includes migration registry entries; a Developer must run migrations between turns after deploy.";
              } else if (candidate.filesIncomplete) {
                detail += " Large batch; check whether any migrations need to run between turns after deploy.";
              }
            } else if (candidate.promotion) {
              detail += ` The merge waits for the [open staging promotion](${candidate.promotion}).`;
            }
            return update("ready", detail, { head, title, button: true });
          }
          if (candidate.promotion) {
            if (canMergePublished) {
              return update("queued", `Checks passed. Andy will merge this fix after the [open promotion](${candidate.promotion}).`, { head, title });
            }
            return;
          }
          const result = await merge({ url, head }, developer, entry.production === true);
          if (["merged", "already_merged"].includes(result.status)) {
            let detail = entry.production ? "Approved and merged. Andy is checking the live website and turn worker."
              : "Merged to development. Production ships after a Developer approves the release batch.";
            if (entry.production && result.migrations_pending) {
              detail += " Run the pending migrations between turns after deploy.";
            }
            return update("shipping", detail, {
              title, deadline: now + WINDOW
            });
          }
          return;
        }
        if (entry.phase === "ready" || entry.phase === "queued") {
          const detail = entry.head !== candidate.head
            ? "The pull request changed. Andy is waiting for checks on the new revision."
            : "Andy is waiting until this pull request can merge.";
          return update("rechecking", detail, { head: candidate.head });
        }
      } catch (error) {
        report(`Andy AHD release approval ${name}: ${error.message}`);
      }
    }));
}

module.exports = { DIR, enqueueProductionApproval, enqueueReleaseApproval, followPublishedRepair, runReleaseApprovals };
