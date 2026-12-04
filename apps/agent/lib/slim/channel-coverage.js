"use strict";

// Channels and support records are created separately. Report an unmatched
// channel only after a second census, allowing time for registration/cleanup.
const { moderationChannel, SKIP_CATEGORIES } = require("./intake");

function createChannelCoverage({ mcp, listChannels, getTicket, isStopped }) {
  let previous = new Set(), reported = new Set();
  return async function check(tickets) {
    const channels = await listChannels();
    const gaps = new Set();
    for (const channel of channels) {
      if (moderationChannel(channel.name)) continue;
      const match = /^ticket-(?!investigation-).+-(\d+)$/.exec(channel.name);
      if (!match) continue;
      const number = Number(match[1]);
      const intake = tickets[number];
      if (intake?.open && intake.channelId === channel.id) continue;
      gaps.add(channel.id);
      if (!previous.has(channel.id) || reported.has(channel.id) || isStopped()) continue;
      const record = await getTicket(number);
      if (SKIP_CATEGORIES.has(String(record?.category || "").toLowerCase())) continue;
      // A lookup outage is retried. Never attach a channel to a number on inference.
      if (!record?.status && !record?.missing) throw new Error("Could not verify ticket channel coverage.");
      const result = await mcp.call("ops-knowledge", "kanban_add", {
        product: "a-house-divided", area: "support", kind: "support", impact: "high", lane: "next",
        actor: "keir", alert_key: `keir-ticket-channel:${channel.id}`,
        title: `Reconcile visible ticket channel ${number} with support intake`,
        detail: `Channel ${channel.id} is visible but is absent from Keir's watched tickets. Support status: ${record.status || "missing"}. Read the channel, verify its number and reporter, and restore the original record or confirm closure and delivery.`,
      }, true);
      if (!result?.id) throw new Error("Could not record ticket channel mismatch.");
      reported.add(channel.id);
    }
    previous = gaps;
    reported = new Set([...reported].filter(id => gaps.has(id)));
    return [...gaps];
  };
}

module.exports = { createChannelCoverage };
