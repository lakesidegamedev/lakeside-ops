"use strict";

const { isSuggestionDone } = require("./support-suggestion-announce");

const STATUSES = new Set([
  "not_reviewed", "planned", "in_progress", "completed", "implemented", "not_implementing",
]);

async function saveSuggestionDisposition({ suggestions, existing, number, entry, message, stage }) {
  const { status, at } = entry;
  if (!STATUSES.has(status)) return { error: "Select a valid suggestion status for a public update." };

  const changed = status !== existing.status;
  const last = existing.statusHistory?.at(-1);
  if (!changed && last?.publicUpdate === message && last?.publicUpdateStage === stage) {
    return { publicUpdate: "already_recorded" };
  }

  const history = {
    ...entry,
    ...(!changed && { event: "update" }),
    publicUpdate: message,
    ...(stage && { publicUpdateStage: stage }),
  };
  const set = { status, updatedAt: at };
  if (changed) set.statusChangedAt = at;
  if (isSuggestionDone(status) && !existing.completionAnnouncedAt) {
    set.implementationNote = message.slice(0, 1000);
  }

  const result = await suggestions.updateOne(
    {
      issueNumber: number,
      status: existing.status,
      updatedAt: existing.updatedAt === undefined ? { $exists: false } : existing.updatedAt,
    },
    { $set: set, $push: { statusHistory: history } },
  );
  return result.matchedCount === 1
    ? { publicUpdate: "recorded" }
    : { error: "The suggestion changed during review. Reload it before applying this decision." };
}

module.exports = { saveSuggestionDisposition };
