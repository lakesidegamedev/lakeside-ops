"use strict";

const { createHash } = require("node:crypto");

// Keep the event text limited to the work item reference. Keir reads the
// actual finding as evidence and checks it against the ticket before posting.
async function checkEvidenceUpdates({ tickets, store, read, enqueue, log }) {
  const ready = [];
  for (const ticket of tickets) {
    const state = store.load(ticket);
    if (state.closed || state.paused) continue;
    const requests = new Map((state.evidenceRequests || []).filter(request => request.cardId)
      .map(request => [request.cardId, request]));
    const seen = new Set(state.staffRequests || []);
    let queued = false;
    for (const [id, request] of requests) {
      try {
        const card = await read(id);
        if (card?.id !== id || !card.tickets?.includes(ticket)) continue;
        const finding = (card.events || []).find(event => {
          const actor = event.actor?.toLowerCase().split(":")[0];
          return actor && actor !== "keir" && actor !== "system" && event.summary
            && (event.event_type === "progress" || event.event_type === "completed")
            && Date.parse(event.created_at) > Date.parse(request.at);
        });
        if (!finding) continue;
        const key = createHash("sha256").update(JSON.stringify(finding)).digest("hex").slice(0, 20);
        const eventId = `evidence-result:${id}:${key}`;
        if (seen.has(eventId)) continue;
        enqueue(ticket, {
          id: eventId, role: "system", at: finding.created_at,
          text: `Work item ${id} has a new staff finding. Check it against the current ticket.`,
        });
        queued = true;
      } catch (error) {
        log(`Evidence watch for work item ${id}: ${error.message}`);
      }
    }
    if (queued) ready.push(ticket);
  }
  return ready;
}

module.exports = { checkEvidenceUpdates };
