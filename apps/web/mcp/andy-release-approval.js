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

const QUIET_PHASES = new Set(["queued", "rechecking", "shipping", "live"]);
const BATCH_GRACE = 90 * 60 * 1000;
// How long a release may wait for a person before finished fixes stop waiting behind it, and how long they then have to get in.
const PATIENCE = 30 * 60 * 1000;
const JOINING = 12 * 60 * 1000;

async function enqueueProductionApproval(number, channel, dir = DIR) {
  if (!pullNumber(REPO + number) || !snowflake(channel)) throw new Error("Invalid production approval target");
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  await save(path.join(dir, `${number}.json`), {
    number, channel, production: true, deadline: Number.MAX_SAFE_INTEGER
  }, true);
}

async function enqueueBatchProductionApproval(channel, { dir = DIR } = {}) {
  if (!snowflake(channel)) throw new Error("Invalid production approval channel");
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, "0.json");
  const existing = await fs.readFile(file, "utf8").then(JSON.parse).catch(error => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (existing && !existing.done) return existing;
  if (existing?.done) {
    const names = await fs.readdir(dir).catch(() => []);
    await Promise.all(
      names.filter(name => name.startsWith("0-") && name.endsWith(".click"))
        .map(name => fs.rm(path.join(dir, name), { force: true }))
    );
    await fs.rm(file, { force: true });
  }
  const fresh = {
    number: 0,
    batch: true,
    batchId: randomUUID().slice(0, 12),
    channel,
    production: true,
    deadline: Number.MAX_SAFE_INTEGER
  };
  await save(file, fresh, true);
  return fresh;
}

async function isBatchProductionActive(dir = DIR) {
  const existing = await fs.readFile(path.join(dir, "0.json"), "utf8").then(JSON.parse).catch(error => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  return Boolean(existing && !existing.done && (existing.phase === "promoting" || existing.phase === "shipping"));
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
  if (!["ready", "approved"].includes(entry.phase) || entry.head !== head) return null;
  const click = await fs.readFile(approvalPath(dir, entry.number, head), "utf8").then(JSON.parse).catch(error => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!click || click.card !== entry.card || click.channel !== entry.channel ||
      !snowflake(click.developer) ||
      !Number.isSafeInteger(click.at) || click.at >= entry.deadline || click.at > now) return null;
  return click;
}

// An open release blocks every finished fix. One nobody has approved for half an hour takes them in together: its checks
// run again and it asks once more. Returns the number of the release that is taking fixes, or null.
async function releaseTakingFixes(dir, names, now) {
  const entries = [];
  for (const name of names) {
    if (!name.endsWith(".json") || !pullNumber(REPO + name.slice(0, -5))) continue;
    const entry = await fs.readFile(path.join(dir, name), "utf8").then(JSON.parse).catch(() => null);
    if (entry && !entry.done) entries.push(entry);
  }
  const release = entries.find(entry => entry.production && entry.phase !== "shipping");
  if (!release) return null;
  if (release.joinUntil > now) return release.number;
  if (release.phase !== "ready" || !release.readyAt || now - release.readyAt < PATIENCE) return null;
  if (!entries.some(entry => !entry.production && ["queued", "approved"].includes(entry.phase))) return null;
  const clicked = await fs.access(approvalPath(dir, release.number, release.head)).then(() => true, () => false);
  if (clicked) return null;
  await save(path.join(dir, `${release.number}.json`), { ...release, joinUntil: now + JOINING });
  return release.number;
}

async function runReleaseApprovals({ dir = DIR, inspect, merge, inspectBatch, promoteBatch, status, deliver, remove, now = Date.now(), report = console.error }) {
  const names = await fs.readdir(dir).catch(error => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const taking = await releaseTakingFixes(dir, names, now).catch(error => {
    report(`Andy AHD release approval joining: ${error.message}`);
    return null;
  });
  // Merges into the same branch at the same moment refuse each other, so fixes go in one after another.
  let last = Promise.resolve();
  const inTurn = job => (last = last.then(job, job));
  await Promise.all(names.filter(name => name.endsWith(".json") && (name === "0.json" || pullNumber(REPO + name.slice(0, -5))))
    .map(async name => {
      try {
        const file = path.join(dir, name);
        let entry = JSON.parse(await fs.readFile(file, "utf8"));
        if (entry.done) return;

        if (entry.batch === true) {
          if (!inspectBatch || !promoteBatch) return;
          const compareUrl = "https://github.com/lakesidegamedev/AHDGame/compare/main...development";
          async function updateBatch(phase, detail, { head = entry.head, url = compareUrl, button = false, done = false, extra = {} } = {}) {
            if (entry.phase === phase && entry.head === head && entry.detail === detail && !Object.keys(extra).length) return;
            const components = button ? [{ type: 1, components: [{
              type: 2, style: 3, label: "Approve production release",
              custom_id: `${BUTTON}:0:${head}`
            }] }] : [];
            const body = {
              embeds: [{ title: "AHD production release · development -> main", url, description: detail }],
              components, allowed_mentions: { parse: [], replied_user: false }
            };
            if (!entry.card) {
              body.nonce = `andy-batch-${entry.batchId || "0"}`;
              body.enforce_nonce = true;
            }
            const card = await deliver(entry.channel, body, entry.card);
            if (!snowflake(card)) throw new Error("Discord did not confirm the approval card ID");
            entry = { ...entry, ...extra, card, phase, head, detail, done };
            await save(file, entry);
          }

          async function handlePromotionResult(result) {
            if (result.status === "merged") {
              const mergedPr = result.mainPr ?? result.stagingMainPr;
              let detail = `Approved and merged (#${mergedPr}). Andy is checking the live website and turn worker.`;
              if (result.migrationsPending) {
                detail += " Run the pending migrations between turns after deploy.";
              }
              return updateBatch("shipping", detail, {
                url: REPO + mergedPr,
                extra: { shippingPr: mergedPr, deadline: now + WINDOW }
              });
            }
            if (result.status === "waiting") {
              const mainPr = result.mainPr ?? result.stagingMainPr ?? entry.mainPr ?? entry.stagingMainPr;
              return updateBatch("promoting", result.detail, {
                extra: { mainPr, stagingMainPr: mainPr }
              });
            }
            if (result.status === "head_changed") {
              return updateBatch("stale", "New commits landed on development before main merged. Re-approve the latest revision when ready.", { done: true });
            }
            return updateBatch("failed", result.detail || "Promotion could not complete. Check GitHub for details.", { done: true });
          }

          if (entry.phase === "shipping" && entry.shippingPr) {
            const released = await status(REPO + entry.shippingPr);
            if (released.status === "live") {
              return updateBatch("live", "Live on the website and turn worker.", { url: REPO + entry.shippingPr, done: true });
            }
            if (now >= entry.deadline) {
              return updateBatch("release_unconfirmed", "The website and turn worker still need a confirmed live result.", { url: REPO + entry.shippingPr, done: true });
            }
            return;
          }

          if (entry.phase === "promoting" && entry.approvedHead && entry.approvedBy) {
            const result = await promoteBatch({
              head: entry.approvedHead,
              developer: entry.approvedBy,
              mainPr: entry.mainPr ?? entry.stagingMainPr
            });
            return handlePromotionResult(result);
          }

          const batch = await inspectBatch();
          if (batch.status === "up_to_date") {
            if (entry.card) return updateBatch("live", "Already on main.", { done: true });
            return save(file, { ...entry, done: true });
          }
          if (batch.status === "ready") {
            const click = await readClick(dir, entry, batch.head, now);
            if (!click) {
              // The automatic promotion normally ships this first. Only ask a person if it has not.
              if (!entry.card) {
                const readySince = Number.isSafeInteger(entry.readySince) ? entry.readySince : now;
                if (readySince !== entry.readySince) await save(file, { ...entry, readySince });
                if (now - readySince < BATCH_GRACE) return;
              }
              const count = batch.commits;
              let detail = `${count} commit${count === 1 ? "" : "s"} ready on development (\`${batch.head.slice(0, 12)}\`). One approval promotes development -> main and tracks the live deploy.`;
              if (Array.isArray(batch.summaries) && batch.summaries.length) {
                detail += "\n" + batch.summaries.map(item => `- ${item}`).join("\n");
                if (count > batch.summaries.length) {
                  detail += `\n- ...and ${count - batch.summaries.length} more`;
                }
              }
              if (batch.migrationsPending) {
                detail += "\nIncludes manual migration registry entries; a Developer must run them between turns after deploy.";
              } else if (batch.startupMigrations) {
                detail += "\nIncludes startup migrations (run automatically on deploy).";
              } else if (batch.filesIncomplete) {
                detail += "\nLarge batch; check whether any manual migrations need to run between turns after deploy.";
              }
              return updateBatch("ready", detail, { head: batch.head, button: true });
            }
            await updateBatch(
              "promoting",
              `Approved. Promoting development -> main for \`${batch.head.slice(0, 12)}\`...`,
              { head: batch.head, button: false, extra: { approvedHead: batch.head, approvedBy: click.developer } }
            );
            const result = await promoteBatch({ head: batch.head, developer: click.developer });
            return handlePromotionResult(result);
          }
          return;
        }

        const url = REPO + entry.number;
        async function update(phase, detail, { head, title, button = false, done = false, deadline = entry.deadline } = {}) {
          if (entry.phase === phase && entry.head === head) return;
          // A routine fix that needs nobody stays quiet. A card appears when a person must decide or something went wrong.
          if (!entry.card && !entry.production && !button && QUIET_PHASES.has(phase)) {
            entry = { ...entry, phase, head, done, deadline };
            return save(file, entry);
          }
          const components = button ? [{ type: 1, components: [{
            type: 2, style: 3, label: entry.production ? "Approve production release" : "Approve merge to development",
            custom_id: `${BUTTON}:${entry.number}:${head}`
          }] }] : [];
          const body = {
            embeds: [{ title: `AHD #${entry.number}${title ? ` · ${title.slice(0, 170)}` : ""}`, url, description: detail }],
            components, allowed_mentions: { parse: [], replied_user: false }
          };
          // Editing a card posted hours ago notifies nobody. A revision that newly needs a person gets a new message at the
          // bottom, once, and the old card goes. The same revision returning from a recheck keeps its place.
          const fresh = !entry.card || (button && entry.asked !== head);
          const previous = fresh ? entry.card : null;
          if (fresh) {
            body.nonce = button ? `andy-ok-${entry.number}-${head.slice(0, 8)}` : `andy-approval-${entry.number}`;
            body.enforce_nonce = true;
            if (entry.message) body.message_reference = { message_id: entry.message, fail_if_not_exists: false };
          }
          const card = await deliver(entry.channel, body, fresh ? null : entry.card);
          if (!snowflake(card)) throw new Error("Discord did not confirm the approval card ID");
          await save(file, { ...entry, card, phase, head, done, deadline, ...(button ? { asked: head } : {}),
            ...(phase === "ready" ? { readyAt: (entry.asked === head && entry.readyAt) || now } : {}) });
          if (previous && previous !== card) await remove?.(entry.channel, previous).catch(() => {});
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
              detail = `The release batch passed its required checks. Approve revision \`${head.slice(0, 12)}\` to release it to the live website and turn worker.`;
              if (candidate.migrationsPending) {
                detail += " Includes migration registry entries; a Developer must run migrations between turns after deploy.";
              } else if (candidate.filesIncomplete) {
                detail += " Large batch; check whether any migrations need to run between turns after deploy.";
              }
            } else if (candidate.promotion) {
              detail += ` The merge waits for the [open promotion](${candidate.promotion}).`;
            }
            return update("ready", detail, { head, title, button: true });
          }
          const joining = !entry.production && taking !== null && pullNumber(candidate.promotion) === taking;
          if (candidate.promotion && !joining) {
            if (canMergePublished) {
              return update("queued", `Checks passed. Andy will merge this fix after the [open promotion](${candidate.promotion}).`, { head, title });
            }
            // Say the click counted, and take the button away, or it looks broken until the release is out.
            return update("approved", `Approved. This merges by itself once the [open release](${candidate.promotion}) is out. Nothing more to do.`, { head, title });
          }
          const result = await (entry.production ? merge({ url, head }, developer, true)
            : inTurn(() => merge({ url, head }, developer, false, joining)));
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
        if (entry.phase === "ready" || entry.phase === "queued" || (entry.phase === "approved" && entry.head !== candidate.head)) {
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

module.exports = { DIR, enqueueBatchProductionApproval, enqueueProductionApproval, enqueueReleaseApproval, followPublishedRepair, isBatchProductionActive, runReleaseApprovals };
