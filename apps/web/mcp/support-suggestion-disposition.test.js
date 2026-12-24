"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { saveSuggestionDisposition } = require("./support-suggestion-disposition");

const at = new Date("2026-03-05T12:00:00Z");
const updatedAt = new Date("2026-03-04T12:00:00Z");

function setup({ existing = { status: "not_reviewed", updatedAt }, status = "planned", matchedCount = 1, stage } = {}) {
  const writes = [];
  const message = "We plan to add this.";
  const args = {
    suggestions: {
      updateOne: async (filter, update) => {
        writes.push({ filter, update });
        return { matchedCount };
      },
    },
    existing,
    number: 42,
    entry: { status, at, note: "Internal reason", by: "staff", source: "mcp" },
    message,
    stage,
  };
  return { args, message, writes };
}

test("records an explicit public decision with the existing status history", async () => {
  const { args, message, writes } = setup();
  assert.deepEqual(await saveSuggestionDisposition(args), { publicUpdate: "recorded" });
  assert.deepEqual(writes, [{
    filter: { issueNumber: 42, status: "not_reviewed", updatedAt },
    update: {
      $set: { status: "planned", updatedAt: at, statusChangedAt: at },
      $push: { statusHistory: { ...args.entry, publicUpdate: message } },
    },
  }]);
});

test("keeps a testing update separate from the first decision and skips an identical retry", async () => {
  const { args, message, writes } = setup({
    existing: { status: "planned", updatedAt },
    stage: "testing",
  });
  assert.deepEqual(await saveSuggestionDisposition(args), { publicUpdate: "recorded" });
  const { $set, $push } = writes[0].update;
  assert.equal($set.statusChangedAt, undefined);
  assert.deepEqual($push.statusHistory, {
    ...args.entry, publicUpdate: message, publicUpdateStage: "testing", event: "update",
  });
  args.existing.statusHistory = [$push.statusHistory];
  assert.deepEqual(await saveSuggestionDisposition(args), { publicUpdate: "already_recorded" });
  assert.equal(writes.length, 1);
});

test("supplies the existing completion announcement with the approved public text", async () => {
  const { args, message, writes } = setup({ status: "completed" });
  await saveSuggestionDisposition(args);
  assert.equal(writes[0].update.$set.implementationNote, message);
});

test("rejects a stale decision without claiming a public update", async () => {
  const { args } = setup({ matchedCount: 0 });
  assert.equal(
    (await saveSuggestionDisposition(args)).error,
    "The suggestion changed during review. Reload it before applying this decision.",
  );
});
