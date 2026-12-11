"use strict";

const fs = require("node:fs");
const path = require("node:path");

function approvedWork(approval, answer) {
  if (approval.kind === "compensation" && answer.status === "approved") {
    return { title: approval.summary, outcome: approval.summary, plan: approval.payload?.basis || approval.payload?.why };
  }
  if (approval.kind !== "decision" || approval.payload?.changeClass !== "data" || answer.status !== "answered") return null;
  const letter = /^([A-D])\)/.exec(answer.text || "")?.[1];
  const option = letter && approval.payload.options?.[letter.charCodeAt(0) - 65];
  if (!option?.label || /^(?:leave .+ as (?:it is|they are)|keep .+ unchanged|decline|reject|no change|do nothing)\b/i.test(option.label.trim())) return null;
  if (approval.payload.retiredCompanyRepair && letter !== "A") return null;
  return { title: approval.payload.question, outcome: option.label, plan: option.detail,
    ...(approval.payload.retiredCompanyRepair && { retiredCompanyRepair: approval.payload.retiredCompanyRepair }) };
}

function createApprovedRepairs({ file, mcp, mayAct, ticketStatus, wakeTicket, log, isOwner, executeRetiredRepair }) {
  let pending = {};
  try { pending = JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  function save() {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(pending), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  }

  function record(ticket, approval, answer, actor) {
    const work = approvedWork(approval, answer);
    if (!work || !actor || !mayAct() || pending[approval.id]) return false;
    if (work.retiredCompanyRepair && !isOwner?.(actor)) return false;
    pending[approval.id] = { ticket, actor, ...work };
    save();
    return true;
  }

  let busy = false;
  async function tick() {
    if (busy || !mayAct()) return;
    busy = true;
    try {
      for (const [id, repair] of Object.entries(pending)) {
        if (!mayAct()) break;
        const status = await ticketStatus(repair.ticket);
        if (status === "inactive") {
          delete pending[id];
          save();
          continue;
        }
        if (status !== "active" || !mayAct()) continue;
        try {
          if (repair.retiredCompanyRepair) {
            if (!repair.result) {
              const result = await executeRetiredRepair({
                ticket: repair.ticket, approvalId: id, plan: repair.retiredCompanyRepair,
                wasStarted: repair.started === true,
                starting: async () => {
                  if (await ticketStatus(repair.ticket) !== "active" || !mayAct()) throw new Error("Repair no longer active");
                  repair.started = true;
                  save();
                },
              });
              if (result.status === "waiting") {
                if (repair.started) { delete repair.started; save(); }
                continue;
              }
              repair.result = result;
              save();
            }
            const { status, reason, runId } = repair.result;
            const verified = status === "verified";
            await wakeTicket(repair.ticket, { role: "system", id: `repair-${status}:${id}`, at: new Date().toISOString(),
              text: verified
                ? `Keir verified the approved company unlink on the live game.${runId ? ` Heal receipt ${runId}.` : ""} Check the player-facing outcome and continue the other ticket work.`
                : `The approved company unlink has no verified result. ${reason} Check the live data and report the blocker accurately.` });
            delete pending[id];
            save();
            continue;
          }
          const reason = `Approved outcome for ticket ${repair.ticket} (${id}): ${repair.outcome}`.slice(0, 1200);
          if (!repair.card) {
            const result = await mcp.call("ops-knowledge", "kanban_add", {
              product: "a-house-divided", area: "support", kind: "support", start: true, impact: "high",
              ticket: repair.ticket, ticket_role: "own", alert_key: `keir-approved-repair:${id}`, actor: "keir",
              title: `Apply approved data repair for ticket ${repair.ticket}`,
              detail: `${reason}\nDiscord approval recorded from account ${repair.actor}.\n${repair.title || ""}\n${repair.plan || ""}\nKeir will follow this through and verify the outcome on the ticket.`,
            }, true);
            const number = result.id ?? result.item?.id;
            if (!Number.isSafeInteger(number)) throw new Error("Work board did not confirm the repair");
            repair.card = number;
            save();
          }
          if (!mayAct()) break;
          const card = await mcp.call("ops-knowledge", "kanban_get", { id: repair.card });
          if (card?.lane === "done") {
            await wakeTicket(repair.ticket, { role: "system", id: `repair-complete:${id}`, at: new Date().toISOString(),
              text: "Operations recorded the approved repair as complete. Read the actual player data and the ticket update before confirming the result. Verify each part of the repair. Avoid duplicating an existing player update." });
            delete pending[id];
            save();
            continue;
          }
          if (card?.lane === "blocked" && !repair.reportedBlocker) {
            await wakeTicket(repair.ticket, { role: "system", id: `repair-blocked:${id}`, at: new Date().toISOString(),
              text: "Operations recorded a blocker on the approved repair. Read the work board and keep ownership of the next step. Tell the requester the verified blocker without asking them to apply or check the repair." });
            repair.reportedBlocker = true;
            save();
          }
          if (card?.lane === "blocked") continue;
          if (!repair.notified && mayAct()) {
            const notice = await mcp.call("support", "support_notify_ops_heal", {
              kind: "ticket", number: repair.ticket, env: "prod", reason,
              plan: `${repair.plan || "Verify the approved outcome before applying any change."} Work board item ${repair.card}.`.slice(0, 1200),
            }, true);
            if (!notice?.posted && notice?.skipped !== "already requested") throw new Error("Operations has no confirmed repair notification");
            repair.notified = true;
            save();
          }
        } catch (error) { log(`Ticket ${repair.ticket} repair follow-up will retry: ${error.message}`); }
      }
    } finally { busy = false; }
  }
  return { record, tick };
}

module.exports = { createApprovedRepairs };
