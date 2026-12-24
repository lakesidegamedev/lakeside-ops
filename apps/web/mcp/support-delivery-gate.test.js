"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { andyDeliveryReceipt, channelGone, deliveryRefusal, keepsPriorReceipt } = require("./support-delivery-gate");

test("records a receipt only for Andy's exact message in the ticket channel", async () => {
  const channel = "1460000000000000001";
  const id = "1460000000000000002";
  const text = "I checked the fix and your settings remain in place.";
  const message = { id, channel_id: channel, content: text, timestamp: "2026-12-17T01:00:00Z",
    author: { id: "1579255494751686809", bot: true } };
  const read = replacement => ({ token: "fixture", request: async () => Response.json({ ...message, ...replacement }) });
  const receipt = await andyDeliveryReceipt(channel, id, text, read({}));
  assert.equal(receipt.status, "posted");
  assert.equal(receipt.messageId, id);
  for (const mismatch of [{ channel_id: id }, { id: channel }, { content: "other" },
    { author: { id: channel, bot: true } }, { webhook_id: id }]) {
    assert.equal(await andyDeliveryReceipt(channel, id, text, read(mismatch)), null);
  }
});

test("a merged ticket points the update at its target (ticket 1743)", () => {
  assert.match(deliveryRefusal({ status: "closed", mergedInto: 1745 }, 1743), /merged into #1745/);
});

test("a closed ticket or deleted channel refuses delivery", () => {
  assert.match(deliveryRefusal({ status: "closed" }, 1), /is closed/);
  const t = { status: "resolved", discordChannelId: "42", messages: ["hi", "Ticket channel 42 was deleted outside the bot. The conversation is unavailable"] };
  assert.equal(channelGone(t), true);
  assert.match(deliveryRefusal(t, 2), /channel was deleted/);
});

test("an open ticket with a live channel delivers", () => {
  assert.equal(deliveryRefusal({ status: "open", discordChannelId: "42", messages: [{ content: "Ticket channel 41 was deleted" }] }, 3), null);
});

test("closing a resolved ticket keeps its receipt; corrections still supersede (ticket 1736)", () => {
  const prior = { receiptId: "r1" };
  assert.equal(keepsPriorReceipt({ status: "resolved" }, prior, "closed"), true);
  assert.equal(keepsPriorReceipt({ status: "resolved" }, prior, "resolved"), false);
  assert.equal(keepsPriorReceipt({ status: "open" }, null, "closed"), false);
});
