"use strict";

const RESPONSE_WINDOW_MS = 2 * 60 * 60 * 1000;

function saveHandoff(store, ticket, key, fields) {
  const state = store.load(ticket);
  state.staffHandoffs = { ...state.staffHandoffs, [key]: { ...state.staffHandoffs?.[key], ...fields } };
  store.save(state);
}

async function deliverStaffHandoff({ ticket, key, action, evidence, store, adapters, now = Date.now }) {
  const handoffs = store.load(ticket).staffHandoffs || {};
  if (Object.hasOwn(handoffs, key)) {
    const { messageId, channelId, at } = handoffs[key];
    return { delivered: true, alreadyDelivered: true, messageId, channelId, at };
  }
  const sent = await adapters.requestStaffAction({ ticket, key, action, evidence });
  if (sent?.closed) throw new Error("A staff action needs an open support ticket.");
  if (!sent?.messageId || !sent.channelId) throw new Error("Staff alert delivery was not confirmed.");
  const at = new Date(now()).toISOString();
  saveHandoff(store, ticket, key, { ...sent, at, action, evidence });
  return { delivered: true, ...sent, at };
}

async function escalateStaffHandoffs({ store, adaptersFor, canSend, now = Date.now, onError = () => {} }) {
  if (!canSend()) return;
  for (const ticket of store.list()) {
    const state = store.load(ticket);
    if (state.closed || state.paused) continue;
    for (const [key, request] of Object.entries(state.staffHandoffs || {})) {
      if (!request.action || request.acknowledgment || request.escalation || request.cancelled) continue;
      if (now() - Date.parse(request.at) < RESPONSE_WINDOW_MS) continue;
      try {
        const adapters = adaptersFor(ticket);
        const reply = await adapters.staffActionReply(request);
        const current = store.load(ticket);
        if (current.closed || current.paused || !canSend()) continue;
        if (reply) {
          saveHandoff(store, ticket, key, { acknowledgment: reply });
          continue;
        }
        const sent = await adapters.requestStaffAction({
          ticket, key, action: request.action, evidence: request.evidence, escalation: true,
        });
        if (sent?.closed) {
          saveHandoff(store, ticket, key, { cancelled: "ticket closed" });
        } else {
          if (!sent?.messageId || !sent.channelId) throw new Error("Staff escalation delivery was not confirmed.");
          saveHandoff(store, ticket, key, { escalation: { ...sent, at: new Date(now()).toISOString() } });
        }
      } catch (error) {
        onError(ticket, error);
      }
    }
  }
}

module.exports = { deliverStaffHandoff, escalateStaffHandoffs };
