// The exact step Andy wants to take: what, why, and two buttons.
import { h } from "./dom.js";
import { icon } from "./icons.js";
import { openLink, pill, spinner } from "./parts.js";
import { askAndy, decide, openThread } from "./store.js";
import { isDigit, webLink } from "./text.js";

const KINDS = [
  [["merge", "pull request", "pr #", "promote", "release", "development -> main"], "Release", "Approve release", "Approves only this exact revision. Live rollout and verification are tracked separately."],
  [["heal", "repair", "refund", "compensation", "balance", "record", "database"], "Live repair", "Approve repair", "Applies only the exact repair and records shown here. Nothing else changes."],
  [["message", "reply", "post", "discord", "ticket"], "Message", "Approve message", "Posts only this exact message to the stated destination."],
  [["security", "access", "permission", "role", "moderation", "ban"], "Access", "Approve access", "Grants only this exact access or action. Other permissions are unchanged."],
  [["deploy", "restart", "rollback", "worker", "service"], "Deployment", "Approve deploy", "Runs only this exact deployment step. Health checks continue afterwards."]
];

/** A question with answers of its own, as opposed to one step that is allowed or not. */
export const isQuestion = (item) => item.kind === "question" || Boolean(item.choices?.length) && !item.localCall && !item.choices.some((c) => c.id === "approve");

export function presented(approval) {
  if (isQuestion(approval)) return { kind: "Question", action: "Yes", headline: (approval.title ?? "").trim(), safety: "Andy carries out the answer you pick. Anything live still asks for its own approval." };
  const title = (approval.title ?? "").trim(), all = [title, approval.summary, approval.target?.label].join(" ").toLowerCase();
  const found = approval.localCall ? null : KINDS.find(([signs]) => signs.some((s) => all.includes(s)));
  const [, kind, action, safety] = found ?? [null, approval.localCall ? (approval.own ? "On this computer" : "Studio tool") : "Approval", "Approve", approval.own ? "Runs this once, on this computer, with exactly these details." : approval.localCall ? "Runs this one tool, once, with exactly these details." : "Approves only the exact action Andy already offered. It cannot start a new action."];
  const unnamed = !title || title.toLowerCase() === "approval needed";
  return { kind, safety, action: kind === "Release" && all.includes("merge") ? "Approve merge" : action, headline: unnamed ? (kind === "Approval" ? "Confirm this action" : `Approve this ${kind.toLowerCase()}?`) : title };
}

function target(label) {
  const link = webLink(label);
  if (link) return link;
  const [repo, number, extra] = (label ?? "").split("#");
  if (!repo.includes("/") || repo.includes(" ") || !number || extra || ![...number].every(isDigit)) return null;
  return `https://github.com/${repo}/pull/${number}`;
}

export function settledApproval(approval) {
  const names = { approved: "Approved", rejected: "Rejected", expired: "Expired", withdrawn: "Withdrawn" };
  return h("div.settled.foot.muted", { "data-status": approval.status }, icon(approval.status === "approved" ? "check" : approval.status === "rejected" ? "x" : "minus", 14, 2.4), h("span", null, `${names[approval.status] ?? "Settled"}: ${presented(approval).headline}`));
}

export function approvalCard(approval) {
  const look = presented(approval), expired = approval.expiresAt && new Date(approval.expiresAt) <= new Date();
  const wrong = h("p.foot.danger"), more = h("div.details.foot", { hidden: true }), buttons = h("div.answers");
  const choices = [...(approval.choices ?? [])].sort((a, b) => (b.style === "primary") - (a.style === "primary"));
  const label = (choice) => {
    const words = (choice.label ?? "").trim(), low = words.toLowerCase();
    if (choice.style === "primary" && ["", "approve", "allow"].includes(low)) return look.action;
    if (choice.style === "destructive" && ["", "reject", "deny"].includes(low)) return "Not now";
    return words || "Continue";
  };
  let busy = false;
  const draw = (chosen) => buttons.replaceChildren(...choices.map((choice) => {
    const button = pill(chosen === choice.id ? spinner(16) : label(choice), () => answer(choice), { quiet: choice.style !== "primary", wide: true, disabled: busy });
    button.dataset.choice = choice.id;
    return button;
  }));
  async function answer(choice) {
    if (busy) return;
    busy = true;
    wrong.textContent = "";
    draw(choice.id);
    try { await decide(approval, choice.id); } catch (error) { if (error?.code !== "cancelled") wrong.textContent = error?.message || "Could not save that. Try again."; }
    busy = false;
    draw();
  }
  draw();
  if (!choices.length && isQuestion(approval)) buttons.replaceChildren(pill("Open the chat", () => openThread(approval.threadId), { wide: true }));
  buttons.classList.toggle("tall", choices.length > 2);
  const url = target(approval.target?.label);
  more.append(approval.target?.label ? (url ? h("button.link", { onclick: () => openLink(url) }, approval.target.label) : h("span", null, approval.target.label)) : "", approval.detail ? h("pre", null, approval.detail) : "", h("span.muted", null, look.safety),
    approval.expiresAt && !expired ? h("span.muted", null, "Expires " + new Date(approval.expiresAt).toLocaleTimeString([], { timeStyle: "short" })) : "");
  const details = h("button.link.foot.muted", { onclick: () => { more.hidden = !more.hidden; details.textContent = more.hidden ? "Details" : "Hide details"; } }, "Details");
  return h("div.card.approval", { "data-id": approval.id }, h("div.foot.warn.medium", null, look.kind), h("h3", null, look.headline), approval.summary && h("p.sub.muted", null, approval.summary),
    expired ? h("p.foot.danger", null, "This expired. Ask Andy to prepare it again.") : buttons, wrong, more,
    h("div.row", null, details, !approval.localCall && h("button.link.foot.muted", { onclick: () => askAndy(`About the approval "${look.headline}": `) }, isQuestion(approval) ? "Answer in your own words" : "Ask about it")));
}
