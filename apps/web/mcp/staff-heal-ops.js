"use strict";

const { randomBytes } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { requestAge, REQUEST_WINDOW } = require("../../coordination/discord-intake");

const APPLY_FOR = new Map([
  ["heal_plan", "heal_apply"],
  ["heal_adhoc_plan", "heal_adhoc_apply"],
  ["heal_compensate_plan", "heal_compensate_apply"]
]);
const APPLY = new Set([...APPLY_FOR.values(), "heal_rollback"]);
const READ = new Set([
  "heal_lookup", "heal_list", "heal_status", "heal_detect", "heal_verify", "heal_history",
  "heal_query", "heal_count", "heal_collections", "heal_aggregate", "heal_scaffold"
]);
const allowed = name => READ.has(name) || APPLY_FOR.has(name) || APPLY.has(name) || name === "heal_batch_plan";
const MESSAGE = { type: "string", pattern: "^\\d{17,22}$", description: "Triggering Discord Developer message ID" };
const GRANT = { type: "string", pattern: "^[a-f0-9]{16,32}$", description: "Optional button grant ID from a #dev-bot escalation button" };
const REFERENCE = { type: "string", pattern: "^[a-f0-9]{16}$", description: "Approval reference returned by Heal Ops planning" };
const APPROVE = /^(?:yes|approve[d]?|go ahead|do it|apply(?: it)?)[.!]?$/i;
const ROLLBACK = /^approve rollback (prod|sandbox|dev) (run_[\dTZ:-]+_[a-f0-9]{8})[.!]?$/i;
const MONEY_SECOND_APPROVER_THRESHOLD = 100_000_000;
const DEFAULT_CARD_TTL_MS = Number(process.env.STAFF_HEAL_CARD_TTL_MS || 4 * 60 * 60_000);
const result = data => ({ content: [{ type: "text", text: JSON.stringify(data) }] });

function isDiscordId(value) {
  return typeof value === "string" && value.length >= 17 && value.length <= 22 &&
    [...value].every(character => character >= "0" && character <= "9");
}

function readSoloApprovers() {
  const directory = process.env.CREDENTIALS_DIRECTORY;
  if (!directory) return new Set();
  try {
    const ids = readFileSync(join(directory, "heal-solo-approvers"), "utf8")
      .split("\n").map(line => line.trim()).filter(Boolean);
    return ids.every(isDiscordId) ? new Set(ids) : new Set();
  } catch {
    // When the credential is missing or unreadable, use the standard approval rule.
    return new Set();
  }
}

function summarizeTouched(touched) {
  if (!Array.isArray(touched)) return { truncated: true };
  return {
    count: touched.length,
    ids: touched.slice(0, 10).map(record => record?._id ?? record?.id ?? String(record).slice(0, 40))
  };
}

function summarizeArgs(visibleArgs) {
  const compact = {};
  for (const [key, value] of Object.entries(visibleArgs)) {
    const serialized = JSON.stringify(value);
    if (serialized && serialized.length > 300) {
      if (Array.isArray(value)) compact[key] = { count: value.length, truncated: true };
      else if (value && typeof value === "object") compact[key] = { keys: Object.keys(value).slice(0, 12), truncated: true };
      else compact[key] = String(value).slice(0, 120) + "...";
    } else {
      compact[key] = value;
    }
  }
  return compact;
}

function containsExactBlock(content, block) {
  if (typeof content !== "string" || !block) return false;
  const idx = content.indexOf(block);
  if (idx === -1) return false;
  const beforeOk = idx === 0 || content[idx - 1] === "\n";
  const afterIdx = idx + block.length;
  const afterOk = afterIdx === content.length || content[afterIdx] === "\n";
  return beforeOk && afterOk;
}

function createStaffHealOps({
  file,
  channel,
  botId,
  verifyDeveloper,
  upstream,
  postPlanCard,
  soloApprovers = readSoloApprovers(),
  now = Date.now,
  cardTtlMs = typeof postPlanCard === "function" ? DEFAULT_CARD_TTL_MS : 0
}) {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec(`CREATE TABLE IF NOT EXISTS staff_heal_approval (
    ref TEXT PRIMARY KEY, expires INTEGER NOT NULL, channel TEXT NOT NULL, spec TEXT NOT NULL,
    message TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending', result TEXT
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS staff_heal_grant (
    grant_id TEXT PRIMARY KEY, channel TEXT NOT NULL, developer TEXT NOT NULL, expires INTEGER NOT NULL
  )`);
  const save = db.prepare("INSERT INTO staff_heal_approval (ref, expires, channel, spec, message) VALUES (?, ?, ?, ?, ?)");
  const load = db.prepare("SELECT * FROM staff_heal_approval WHERE ref = ? AND channel = ?");
  const reserve = db.prepare("UPDATE staff_heal_approval SET state = 'applying' WHERE ref = ? AND state = 'pending'");
  const finish = db.prepare("UPDATE staff_heal_approval SET state = 'done', result = ? WHERE ref = ?");
  const markPartial = db.prepare("UPDATE staff_heal_approval SET state = 'partial', result = ? WHERE ref = ?");
  const rollbackPending = db.prepare("UPDATE staff_heal_approval SET state = 'pending' WHERE ref = ? AND state = 'applying'");
  const prune = db.prepare("DELETE FROM staff_heal_approval WHERE expires < ? AND state != 'applying'");
  const loadGrant = db.prepare("SELECT developer, expires FROM staff_heal_grant WHERE grant_id = ? AND channel = ?");

  function requiresSecondApprover(amount, requester, approver) {
    if (Math.abs(Number(amount || 0)) <= MONEY_SECOND_APPROVER_THRESHOLD) return false;
    return !isDiscordId(requester) || !isDiscordId(approver) ||
      (requester === approver && !soloApprovers.has(approver));
  }

  function enforceSecondApprover(amount, requester, approver) {
    if (!requiresSecondApprover(amount, requester, approver)) return;
    const error = new Error("Repairs with money delta over $100M require approval from a second Developer");
    error.code = "second_approver_required";
    throw error;
  }


  async function developer(messageId, isRollback, grantId) {
    if (!messageId && grantId && !isRollback) {
      const grant = loadGrant.get(grantId, channel);
      if (!grant || grant.expires <= now()) {
        throw new Error("The #dev-bot button grant expired. Click the button again or send a Developer message");
      }
      return { origin: { channel, developer: grant.developer }, message: null, text: "" };
    }
    const verified = await verifyDeveloper(messageId);
    const age = requestAge(messageId, now());
    if (verified.origin.channel !== channel || age < 0 || verified.message.edited_timestamp) {
      throw new Error("Use the original, unedited Developer message in this channel");
    }
    if (isRollback && age > REQUEST_WINDOW) throw new Error("A recent Developer approval is required for a rollback");
    const text = String(verified.message.content || "").replaceAll(`<@${botId}>`, "").replaceAll(`<@!${botId}>`, "").trim();
    return { ...verified, text };
  }

  async function plan(name, args, identity) {
    const { requestedBy, ticket_number: rawTicketNumber, ...planArgs } = args;
    const ticketNum = Number(rawTicketNumber);
    const ticketNumber = Number.isInteger(ticketNum) && ticketNum > 0 ? ticketNum : null;
    const operator = `Andy for Developer ${identity.origin.developer}`;
    const upstreamResult = await upstream.callTool({ name, arguments: { ...planArgs, operator } });
    if (upstreamResult.isError) return upstreamResult;
    const prepared = JSON.parse(upstreamResult.content[0].text);
    const { token, ...preview } = prepared;
    if (!token?.id || !Number.isFinite(Date.parse(token.expiresAt))) return result(preview);

    const ref = randomBytes(8).toString("hex");
    const { operator: _operator, ...visibleArgs } = args;
    const planMoney = Math.abs(Number(prepared.plan?.moneyDelta || 0)) || 0;
    const argMoney = Math.abs(Number(args.amount || 0)) || 0;
    const moneyDelta = Math.max(planMoney, argMoney);
    const requester = identity.origin.developer;
    const secondApproverRequired = requiresSecondApprover(moneyDelta, requester, requester);
    const review = {
      operation: APPLY_FOR.get(name),
      ...visibleArgs,
      summary: prepared.plan?.summary,
      affected: prepared.plan?.affected,
      moneyDelta: prepared.plan?.moneyDelta,
      ...(secondApproverRequired && { requiresSecondApprover: true }),
      affectedRecords: prepared.plan?.touched
    };
    let approvalMessage = `Approve Heal Ops plan ${ref}?\n${JSON.stringify(review)}`;
    if (approvalMessage.length > 1500) {
      review.affectedRecords = summarizeTouched(prepared.plan?.touched);
      approvalMessage = `Approve Heal Ops plan ${ref}?\n${JSON.stringify(review)}`;
    }
    if (approvalMessage.length > 1500) {
      const compactReview = {
        operation: review.operation,
        ...summarizeArgs(visibleArgs),
        summary: review.summary,
        affected: review.affected,
        moneyDelta: review.moneyDelta,
        ...(review.requiresSecondApprover && { requiresSecondApprover: true }),
        affectedRecords: review.affectedRecords
      };
      approvalMessage = `Approve Heal Ops plan ${ref}?\n${JSON.stringify(compactReview)}`;
    }
    if (approvalMessage.length > 1800) {
      return result({ ...preview, approval_error: "The complete plan exceeds the Discord review limit. Use a smaller plan." });
    }
    const upstreamExpiresMs = Date.parse(token.expiresAt);
    const cardExpiresMs = cardTtlMs > 0 ? Math.max(upstreamExpiresMs, now() + cardTtlMs) : upstreamExpiresMs;
    const cardExpiresIso = new Date(cardExpiresMs).toISOString();
    const spec = {
      name: APPLY_FOR.get(name),
      planName: name,
      planArgs,
      upstreamExpiresAt: upstreamExpiresMs,
      expectedAffected: prepared.plan?.affected ?? null,
      expectedSummary: prepared.plan?.summary || "",
      requester,
      moneyDelta,
      ...(ticketNumber && { ticketNumber }),
      args: { ...planArgs, token: token.id, ...(requestedBy && { requestedBy }) }
    };
    prune.run(now() - Math.max(REQUEST_WINDOW, cardTtlMs));
    save.run(ref, cardExpiresMs, channel, JSON.stringify(spec), approvalMessage);
    let planCard = null;
    if (typeof postPlanCard === "function") {
      try {
        planCard = await postPlanCard({
          ref,
          operation: APPLY_FOR.get(name),
          env: args.env || "prod",
          collection: args.collection || null,
          summary: prepared.plan?.summary || "",
          affected: prepared.plan?.affected ?? null,
          moneyDelta,
          requiresSecondApprover: secondApproverRequired,
          expiresAt: cardExpiresIso,
          visibleArgs
        });
      } catch {
        planCard = null;
      }
    }
    return result({
      ...preview,
      approval_id: ref,
      expires_at: cardExpiresIso,
      ...(planCard?.id
        ? {
            plan_card_posted: true,
            plan_card_message_id: planCard.id,
            next_step: "The Apply Heal / Cancel card is already posted in Discord. Tell the dev to click Apply Heal on that card — do not ask them to reply yes and do not paste JSON."
          }
        : { approval_message: approvalMessage })
    });
  }

  function buildCardExpiry(earliestUpstreamMs) {
    const cardExpiresMs = cardTtlMs > 0 ? Math.max(earliestUpstreamMs, now() + cardTtlMs) : earliestUpstreamMs;
    return { cardExpiresMs, cardExpiresIso: new Date(cardExpiresMs).toISOString() };
  }

  function describeStageFailure(prepared) {
    if (prepared?.ok === false || prepared?.error) {
      return prepared.error || prepared.reason || prepared.message || "upstream rejected plan";
    }
    const guardNotes = Array.isArray(prepared?.guards)
      ? prepared.guards
          .filter(g => g && (g.ok === false || g.passed === false || g.status === "fail" || g.status === "block"))
          .map(g => g.reason || g.message || g.detail || g.name)
          .filter(Boolean)
      : [];
    if (guardNotes.length > 0) return guardNotes.join("; ");
    if (prepared?.plan?.affected === 0) return "matched 0 documents";
    return prepared?.reason || prepared?.message || "no confirmation token returned";
  }

  async function planBatch(args, identity) {
    if (!Array.isArray(args.steps) || args.steps.length < 1 || args.steps.length > 50) {
      throw new Error("heal_batch_plan requires between 1 and 50 steps");
    }
    const ticketNum = Number(args.ticket_number);
    const ticketNumber = Number.isInteger(ticketNum) && ticketNum > 0 ? ticketNum : null;
    const operator = `Andy for Developer ${identity.origin.developer}`;
    const validated = args.steps.map((rawEntry, i) => {
      const entry = rawEntry || {};
      if (!APPLY_FOR.has(entry.tool) || !entry.args || typeof entry.args !== "object" || Array.isArray(entry.args)) {
        throw new Error(`Batch step ${i + 1} must name an allowed plan tool and plain args object`);
      }
      const { requestedBy, ticket_number: _tn, message_id: _mid, grant_id: _gid, ...stepPlanArgs } = entry.args;
      return { entry, stepPlanArgs, requestedBy };
    });

    const firstEnv = validated[0]?.stepPlanArgs?.env || "prod";
    const stepSlots = new Array(validated.length);
    const stepErrors = new Array(validated.length);
    const workerCount = Math.min(6, validated.length);
    let cursor = 0;
    let stopNewWork = false;

    async function runWorker() {
      while (!stopNewWork) {
        const idx = cursor++;
        if (idx >= validated.length) return;
        const { entry, stepPlanArgs, requestedBy } = validated[idx];
        try {
          const upstreamResult = await upstream.callTool({
            name: entry.tool,
            arguments: { ...stepPlanArgs, operator }
          });
          if (upstreamResult.isError) {
            throw new Error(`Batch step ${idx + 1} failed: ${upstreamResult.content?.[0]?.text || "dry-run error"}`);
          }
          const prepared = JSON.parse(upstreamResult.content[0].text);
          if (prepared?.ok === false || prepared?.error) {
            throw new Error(`Batch step ${idx + 1} could not stage: ${describeStageFailure(prepared)}`);
          }
          const { token } = prepared;
          const upstreamExpiresMs = Date.parse(token?.expiresAt);
          if (!token?.id || !Number.isFinite(upstreamExpiresMs)) {
            throw new Error(`Batch step ${idx + 1} could not stage (${describeStageFailure(prepared)})`);
          }
          const planMoney = Math.abs(Number(prepared.plan?.moneyDelta || 0)) || 0;
          const argMoney = Math.abs(Number(stepPlanArgs.amount || 0)) || 0;
          const stepMoney = Math.max(planMoney, argMoney);
          const stepAffected = Number.isFinite(Number(prepared.plan?.affected)) ? Number(prepared.plan.affected) : null;
          const label = String(entry.label || prepared.plan?.summary || `${APPLY_FOR.get(entry.tool)} (${stepPlanArgs.collection || "record"})`).slice(0, 120);
          stepSlots[idx] = {
            label,
            name: APPLY_FOR.get(entry.tool),
            planName: entry.tool,
            planArgs: stepPlanArgs,
            upstreamExpiresAt: upstreamExpiresMs,
            expectedAffected: stepAffected,
            moneyDelta: stepMoney,
            args: { ...stepPlanArgs, token: token.id, ...(requestedBy && { requestedBy }) }
          };
        } catch (err) {
          stepErrors[idx] = err;
          stopNewWork = true;
        }
      }
    }

    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    const firstError = stepErrors.find(Boolean);
    if (firstError) throw firstError;

    const preparedSteps = stepSlots;
    let totalAffected = 0;
    let totalMoneyDelta = 0;
    let earliestUpstreamMs = Infinity;
    for (const step of preparedSteps) {
      if (step.expectedAffected !== null) totalAffected += step.expectedAffected;
      totalMoneyDelta += step.moneyDelta;
      earliestUpstreamMs = Math.min(earliestUpstreamMs, step.upstreamExpiresAt);
    }

    const ref = randomBytes(8).toString("hex");
    const batchSummary = String(args.summary || preparedSteps.map(s => s.label).join("; ")).slice(0, 800);
    const { cardExpiresMs, cardExpiresIso } = buildCardExpiry(earliestUpstreamMs);
    const requester = identity.origin.developer;
    const secondApproverRequired = requiresSecondApprover(totalMoneyDelta, requester, requester);
    const spec = {
      kind: "batch",
      name: "heal_batch_apply",
      requester,
      moneyDelta: totalMoneyDelta,
      ...(ticketNumber && { ticketNumber }),
      summary: batchSummary,
      steps: preparedSteps
    };
    const review = {
      operation: `heal_batch_apply (${preparedSteps.length} steps)`,
      summary: batchSummary.slice(0, 300),
      stepCount: preparedSteps.length,
      affected: totalAffected,
      moneyDelta: totalMoneyDelta,
      ...(secondApproverRequired && { requiresSecondApprover: true }),
      steps: preparedSteps.map(s => s.label).slice(0, 8)
    };
    let approvalMessage = `Approve Heal Ops batch ${ref}?\n${JSON.stringify(review)}`;
    if (approvalMessage.length > 1800) {
      approvalMessage = `Approve Heal Ops batch ${ref}?\n${JSON.stringify({
        operation: review.operation,
        stepCount: review.stepCount,
        affected: review.affected,
        moneyDelta: review.moneyDelta,
        ...(review.requiresSecondApprover && { requiresSecondApprover: true })
      })}`;
    }
    prune.run(now() - Math.max(REQUEST_WINDOW, cardTtlMs));
    save.run(ref, cardExpiresMs, channel, JSON.stringify(spec), approvalMessage);
    let planCard = null;
    if (typeof postPlanCard === "function") {
      try {
        planCard = await postPlanCard({
          ref,
          operation: `heal_batch_apply (${preparedSteps.length} steps)`,
          env: firstEnv,
          collection: preparedSteps.length === 1 ? preparedSteps[0].planArgs?.collection || null : "batch",
          summary: batchSummary,
          affected: totalAffected,
          moneyDelta: totalMoneyDelta,
          requiresSecondApprover: secondApproverRequired,
          expiresAt: cardExpiresIso,
          stepCount: preparedSteps.length,
          stepSummaries: preparedSteps.map(s => s.label)
        });
      } catch {
        planCard = null;
      }
    }
    return result({
      ok: true,
      batch: true,
      approval_id: ref,
      step_count: preparedSteps.length,
      total_affected: totalAffected,
      total_money_delta: totalMoneyDelta,
      expires_at: cardExpiresIso,
      ...(planCard?.id
        ? {
            plan_card_posted: true,
            plan_card_message_id: planCard.id,
            next_step: "The Apply All batch card is already posted in Discord. Tell the dev to click Apply All on that card — do not ask them to reply yes and do not paste JSON."
          }
        : { approval_message: approvalMessage })
    });
  }

  function inspectApplyResponse(response) {
    const text = response?.content?.[0]?.text || "";
    let parsed = null;
    if (text) {
      try { parsed = JSON.parse(text); } catch { /* non-JSON text */ }
    }
    const failed = Boolean(response?.isError) || Boolean(parsed && parsed.ok === false);
    const errText = failed ? String(parsed?.error || parsed?.message || text || "") : "";
    return { failed, errText, parsed };
  }

  async function refreshUpstreamToken(spec, developerId, requester) {
    if (!spec.planName || !spec.planArgs) {
      throw new Error("Heal Ops approval expired. Prepare a fresh plan");
    }
    const operator = `Andy for Developer ${developerId}`;
    const upstreamResult = await upstream.callTool({ name: spec.planName, arguments: { ...spec.planArgs, operator } });
    if (upstreamResult.isError) {
      throw new Error(upstreamResult.content?.[0]?.text || "Could not refresh Heal Ops confirmation token");
    }
    const fresh = JSON.parse(upstreamResult.content[0].text);
    if (!fresh?.token?.id) {
      throw new Error("Live check refused the Heal Ops repair. Click Re-stage Plan to inspect.");
    }
    const freshPlanMoney = Math.abs(Number(fresh.plan?.moneyDelta || 0)) || 0;
    const freshArgMoney = Math.abs(Number(spec.planArgs?.amount || 0)) || 0;
    const freshMoney = Math.max(freshPlanMoney, freshArgMoney);
    if (spec.expectedAffected != null && fresh.plan?.affected !== spec.expectedAffected) {
      throw new Error("Live game state changed since this card was posted (affected record count changed). Click Re-stage Plan to review.");
    }
    if (freshMoney > Math.abs(Number(spec.moneyDelta || 0))) {
      throw new Error("Live game state changed since this card was posted (money delta increased). Click Re-stage Plan to review.");
    }
    enforceSecondApprover(freshMoney, requester, developerId);
    return fresh.token.id;
  }

  async function executeSingleStep(step, developerId, requester, onPreApplyError) {
    const runUpstreamApply = tokenId => upstream.callTool({
      name: step.name,
      arguments: {
        ...step.args,
        token: tokenId,
        operator: `Andy for Developer ${developerId}`,
        confirmAdminApply: true,
        ...(step.args.env === "prod" && { confirmProd: true })
      }
    });
    let activeToken = step.args.token;
    let refreshed = false;
    if (step.planName && step.upstreamExpiresAt && now() >= step.upstreamExpiresAt - 15_000) {
      try {
        activeToken = await refreshUpstreamToken(step, developerId, requester);
        refreshed = true;
      } catch (error) {
        if (onPreApplyError) onPreApplyError();
        throw error;
      }
    }
    let response = await runUpstreamApply(activeToken);
    let status = inspectApplyResponse(response);
    if (status.failed && !refreshed && step.planName) {
      const lowered = status.errText.toLowerCase();
      if (lowered.includes("expired") || lowered.includes("turn") || lowered.includes("token")) {
        try {
          activeToken = await refreshUpstreamToken(step, developerId, requester);
        } catch (error) {
          if (onPreApplyError) onPreApplyError();
          throw error;
        }
        response = await runUpstreamApply(activeToken);
        status = inspectApplyResponse(response);
      }
    }
    return { response, ...status };
  }

  async function applyByRef(reference, developerId, expectedName) {
    if (!isDiscordId(developerId)) throw new Error("Developer identity required");
    const row = load.get(reference, channel);
    if (!row) throw new Error(`Unknown Heal Ops approval reference ${reference} for this channel`);
    const spec = JSON.parse(row.spec);
    if (expectedName && expectedName !== spec.name) {
      throw new Error("The requested action differs from the reviewed plan");
    }
    if (row.state === "partial") {
      throw new Error("This batch partially applied earlier. Check the Heal Ops receipts before retrying");
    }
    if (row.result) {
      return {
        ...JSON.parse(row.result),
        alreadyApplied: true,
        ticketNumber: spec.ticketNumber || null,
        requester: spec.requester || null
      };
    }
    if (row.state === "cancelled") throw new Error("This Heal Ops plan was cancelled");
    if (row.expires <= now()) throw new Error("Heal Ops approval expired. Prepare a fresh plan");
    enforceSecondApprover(spec.moneyDelta, spec.requester, developerId);
    if (reserve.run(reference).changes !== 1) {
      throw new Error("This repair already started. Check the Heal Ops receipt before retrying");
    }
    if (spec.kind === "batch") {
      const completed = [];
      let totalAffected = 0;
      for (let i = 0; i < spec.steps.length; i++) {
        const step = spec.steps[i];
        try {
          const outcome = await executeSingleStep(
            step,
            developerId,
            spec.requester,
            completed.length === 0 ? () => rollbackPending.run(reference) : null
          );
          if (outcome.failed) {
            if (completed.length === 0) {
              rollbackPending.run(reference);
              return {
                ...outcome.response,
                ticketNumber: spec.ticketNumber || null,
                requester: spec.requester || null
              };
            }
            const partialPayload = {
              ok: false,
              batch: true,
              appliedCount: completed.length,
              totalSteps: spec.steps.length,
              failedStep: i + 1,
              failedLabel: step.label,
              error: outcome.errText || "Step failed",
              runs: completed
            };
            markPartial.run(JSON.stringify(partialPayload), reference);
            return {
              isError: true,
              content: [{ type: "text", text: JSON.stringify(partialPayload) }],
              ticketNumber: spec.ticketNumber || null,
              requester: spec.requester || null
            };
          }
          const runId = outcome.parsed?.runId || null;
          const stepAffected = Number.isFinite(Number(outcome.parsed?.affected))
            ? Number(outcome.parsed.affected)
            : (step.expectedAffected ?? 0);
          totalAffected += stepAffected;
          completed.push({ step: i + 1, label: step.label, runId, affected: stepAffected });
        } catch (error) {
          if (completed.length === 0) throw error;
          const partialPayload = {
            ok: false,
            batch: true,
            appliedCount: completed.length,
            totalSteps: spec.steps.length,
            failedStep: i + 1,
            failedLabel: step.label,
            error: error.message || "Step error",
            runs: completed
          };
          markPartial.run(JSON.stringify(partialPayload), reference);
          return {
            isError: true,
            content: [{ type: "text", text: JSON.stringify(partialPayload) }],
            ticketNumber: spec.ticketNumber || null,
            requester: spec.requester || null
          };
        }
      }
      const batchResponse = result({
        ok: true,
        batch: true,
        appliedCount: completed.length,
        totalSteps: spec.steps.length,
        affected: totalAffected,
        moneyDelta: spec.moneyDelta,
        runIds: completed.map(r => r.runId).filter(Boolean),
        runs: completed
      });
      finish.run(JSON.stringify(batchResponse), reference);
      return {
        ...batchResponse,
        ticketNumber: spec.ticketNumber || null,
        requester: spec.requester || null
      };
    }

    const { response, failed } = await executeSingleStep(spec, developerId, spec.requester, () => rollbackPending.run(reference));
    if (!failed) {
      finish.run(JSON.stringify(response), reference);
    } else {
      rollbackPending.run(reference);
    }
    return {
      ...response,
      ticketNumber: spec.ticketNumber || null,
      requester: spec.requester || null
    };
  }

  async function apply(name, reference, identity) {
    const row = load.get(reference, channel);
    const reply = identity.message.referenced_message;
    if (!row || !APPROVE.test(identity.text) || reply?.author?.id !== botId ||
        reply.channel_id !== channel || !containsExactBlock(reply.content?.trim(), row.message)) {
      throw new Error("This repair needs a verified Developer reply to Andy's exact Heal Ops plan");
    }
    return applyByRef(reference, identity.origin.developer, name);
  }

  async function listTools() {
    const { tools } = await upstream.listTools();
    return {
      tools: tools.filter(tool => allowed(tool.name)).map(tool => {
        if (tool.name === "heal_lookup") return tool;
        const properties = tool.inputSchema.properties ?? {};
        if (tool.name === "heal_rollback") return { ...tool,
          description: "Restore the exact Heal Ops run explicitly approved by a verified Developer.",
          inputSchema: { type: "object", properties: { runId: properties.runId, env: properties.env, message_id: MESSAGE },
            required: ["runId", "env", "message_id"] } };
        if (APPLY.has(tool.name)) return { ...tool,
          description: "Apply the stored Heal Ops plan after a verified Developer approves it in reply to Andy. Use the same approval ID and the triggering approval message ID.",
          inputSchema: { type: "object", properties: { approval_id: REFERENCE, message_id: MESSAGE },
            required: ["approval_id", "message_id"] } };
        return { ...tool,
          ...(APPLY_FOR.has(tool.name) && {
            description: `${tool.description || ""} If plan_card_posted is true, an interactive Apply/Cancel card is already posted in #dev-bot (do not paste raw JSON); otherwise include approval_message verbatim. Never call apply in the same turn.`.trim()
          }),
          inputSchema: {
          ...tool.inputSchema, properties: { ...properties, message_id: MESSAGE, grant_id: GRANT,
            ...(APPLY_FOR.has(tool.name) && {
              requestedBy: { type: "string", description: "Game staff account ID required for a financial credit" },
              ticket_number: { type: "integer", description: "Optional support ticket number this repair belongs to" }
            }) },
          required: [...(tool.inputSchema.required || [])]
        } };
      }).concat([{
        name: "heal_batch_plan",
        description: "Stage multiple Heal Ops repairs (1-50 steps, e.g. multiple companies or follow-up writes) together into ONE 4-hour Apply All approval card in #dev-bot instead of separate cards.",
        inputSchema: {
          type: "object",
          properties: {
            summary: { type: "string", description: "Short plain-English summary of what the batch repairs together" },
            ticket_number: { type: "integer", description: "Optional support ticket number this batch belongs to" },
            message_id: MESSAGE,
            grant_id: GRANT,
            steps: {
              type: "array",
              minItems: 1,
              maxItems: 50,
              items: {
                type: "object",
                properties: {
                  tool: { type: "string", enum: ["heal_plan", "heal_adhoc_plan", "heal_compensate_plan"] },
                  label: { type: "string", description: "Short label for this step shown on the card" },
                  args: { type: "object", description: "Arguments for the underlying plan tool (excluding message_id/grant_id)" }
                },
                required: ["tool", "args"]
              }
            }
          },
          required: ["steps"]
        }
      }])
    };
  }

  async function callTool({ name, arguments: input = {} }) {
    if (!allowed(name)) throw new Error("Unknown Heal Ops tool");
    if (name === "heal_lookup") return upstream.callTool({ name, arguments: input });
    const { message_id, grant_id, ...args } = input;
    const isApplyOrRollback = APPLY.has(name) || name === "heal_rollback";
    const identity = await developer(message_id, name === "heal_rollback", isApplyOrRollback ? undefined : grant_id);
    if (name === "heal_rollback") {
      const match = ROLLBACK.exec(identity.text);
      if (!match || match[1].toLowerCase() !== args.env || match[2] !== args.runId) {
        throw new Error("A Developer must explicitly approve rollback of that run in that environment");
      }
      return upstream.callTool({ name, arguments: { env: args.env, runId: args.runId, confirmAdminApply: true } });
    }
    if (APPLY.has(name)) return apply(name, args.approval_id, identity);
    if (name === "heal_batch_plan") return planBatch(args, identity);
    if (APPLY_FOR.has(name)) return plan(name, args, identity);
    return upstream.callTool({ name, arguments: args });
  }

  return { listTools, callTool, applyByRef, close: () => db.close() };
}

module.exports = { createStaffHealOps };
