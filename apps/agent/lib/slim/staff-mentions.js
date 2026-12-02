"use strict";

const AGENTS = new Map([
  ["claude", "Claude"], ["codex", "Codex"], ["keir", "Keir"], ["muse", "Muse"],
  ["opencode", "OpenCode"], ["hermes", "Hermes"], ["cursor", "Cursor"],
]);

function activeAgent(card) {
  if (card?.lane !== "now" || card.stale) return null;
  return AGENTS.get(String(card.assigned_to || "").toLowerCase().split(/[: /]/)[0]) || null;
}

/** Route explicit staff work to its verified ticket or identify its recorded agent. */
function createStaffReply({ ticketForChannel, readTicket, readCard, findCards, readPull, enqueue, readAnswer, ownerIds = [] }) {
  return async (message) => {
    const { channelId, parentId, channelName, content, messageId, authorId, authorName, at } = message;
    const knownTicket = ticketForChannel(channelId) || (parentId && ticketForChannel(parentId));
    const channelTicket = Number(/^ticket-.+-(\d+)$/.exec(channelName || "")?.[1] || 0);
    const here = knownTicket || channelTicket;
    const pull = /https:\/\/github\.com\/lakesidegamedev\/([a-z0-9_][\w.-]*)\/pull\/(\d+)\b/i.exec(content);
    const cardId = Number(/\b(?:work (?:card|item)|kanban(?: card)?|card)\s*#?(\d{3,8})\b/i.exec(content)?.[1] ||
      /https:\/\/ops\.lakesidegames\.net\/kanban\?(?:[^\s]*&)?(?:item|id)=(\d+)\b/i.exec(content)?.[1] || 0);
    const mentionedChannel = /<#(\d+)>/.exec(content)?.[1];
    const barePull = /\bPR\s*#(\d+)\b/i.exec(content)?.[1];
    const namedTicket = /\b(?:ticket|case)\s*#?(\d{3,6})\b/i.exec(content)?.[1];
    const shorthandTicket = !barePull && /(?:^|\s)#(\d{3,5})\b/.exec(content)?.[1];
    const requested = (mentionedChannel && ticketForChannel(mentionedChannel)) || Number(namedTicket || shorthandTicket || 0);
    const card = cardId ? await readCard(cardId) : null;
    const cardTickets = (card?.tickets || []).map((t) => Number(t.number ?? t.ticket_number ?? t.ticket ?? t)).filter(Boolean);
    const ticket = here || requested || (cardTickets.length === 1 ? cardTickets[0] : 0);
    if (cardId) {
      const agent = activeAgent(card);
      if (agent) return `The work board lists ${agent} on card #${cardId}.`;
      if (!ticket) return card ? `Card #${cardId} has no active agent listed. Send me the support ticket or what you want checked.` : `I couldn’t find card #${cardId}. Send me the ticket or work card you meant.`;
    }
    if (pull && !here && !requested && !cardId) {
      const [, repo, number] = pull;
      const link = `https://github.com/lakesidegamedev/${repo}/pull/${number}`;
      const [pr, cards] = await Promise.all([readPull?.(repo, number), findCards()]);
      if (message.publicChannel && pr?.base?.repo?.private !== false) return "Send this in a staff channel so I can check the pull request there.";
      const prCard = cards.find((c) => (c.pull_requests || []).some((p) => (p.url || p) === link));
      const agent = activeAgent(prCard);
      if (agent) return `The work board lists ${agent} on PR #${number}.`;
      if (pr?.state === "open" && /^keir\/ticket-\d+$/.test(pr.head?.ref || "")) return `Keir opened PR #${number}. It’s still open.`;
      if (!pr?.state) return `I couldn’t verify PR #${number}.`;
      return `PR #${number} is ${pr.merged ? "merged" : pr.state === "open" ? "open" : "closed"}. I found no active agent listed for it.`;
    }
    if (barePull && !ticket && !pull && !cardId) return `Which repository is PR #${barePull} in? Send me its link so I can check who’s on it.`;
    if (ticket) {
      const [record, cards] = await Promise.all([readTicket(ticket), findCards()]);
      if (!record || Number(record.number) !== ticket) return `I couldn’t verify ticket #${ticket}. Send me its link so I can check the right case.`;
      const sameChannel = record.conversation?.channelId === channelId;
      if (channelTicket === ticket && !knownTicket && !sameChannel && requested !== ticket) {
        return "I’m here. Which ticket or work card should I check?";
      }
      const owners = [...new Set(cards.filter((item) =>
        (item.tickets || []).some((t) => Number(t.number ?? t.ticket_number ?? t.ticket ?? t) === ticket)
      ).map(activeAgent).filter(Boolean))];
      if (owners.some((owner) => owner !== "Keir")) return `The work board lists ${owners.join(" and ")} on ticket #${ticket}.`;
      const result = await enqueue(ticket, {
        role: ownerIds.includes(authorId) ? "owner" : "staff",
        id: `discord-staff:${messageId}`, authorId, at, name: authorName,
        ...(sameChannel ? { text: content, sourceAt: at } : { text: "Staff asked Keir to review this ticket from another channel. Read the ticket and act on the outstanding work." }),
      }, record);
      if (result === "queued") return `I queued ticket #${ticket} for review.`;
      if (result === "paused") return `I saw your ping. Keir’s work on #${ticket} is paused.`;
      if (result === "closed") return `I saw your ping. Ticket #${ticket} is closed. What needs another look?`;
      return `I saw your ping. Ticket #${ticket} is handled through the staff investigation workflow.`;
    }
    const answer = await readAnswer?.(message);
    return answer || "I’m here. Which ticket or work card should I check?";
  };
}

module.exports = { createStaffReply };
