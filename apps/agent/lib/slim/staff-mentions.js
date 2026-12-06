"use strict";

const { mergeCommand, reviewThenMerge, wantsReview } = require("./pr-review");

const ASK_FOR_TICKET = "Which ticket should I check? Send its link or number.";
const ASK_FOR_QUESTION = "What would you like me to check?";

/** A staff ping checks the ticket's progress in the normal ticket session. */
function createStaffReply({ developerReply, directMerge, ticketForChannel, readTicket, enqueue, answerGameplay, reviewPullRequest, rolloutAction, configHeal, moderationAction, ownerOperation, ownerIds = [] }) {
  return async (message, progress) => {
    const unsupported = require("./pr-target").unsupportedPr(message.content, message.replyContext, message.gameRepoSlug);
    if (developerReply && message.access === "engineering" && message.developmentChannel) {
      if (!unsupported && directMerge?.(message) && (mergeCommand(message) || reviewThenMerge(message))) {
        return reviewPullRequest(message, progress);
      }
      const handled = await developerReply(message);
      if (handled) return handled;
    }
    if (message.access === "engineering" && unsupported) return unsupported.trim();
    const { channelId, parentId, channelName, content, messageId, authorId, authorName, at } = message;
    if (moderationAction) {
      const modResult = await moderationAction({ ...message, developmentChannel: message.configuredDevelopmentChannel ?? message.developmentChannel });
      if (modResult) return modResult;
    }
    const knownTicket = ticketForChannel(channelId) || (parentId && ticketForChannel(parentId));
    const channelTicket = Number(/^ticket-.+-(\d+)$/.exec(channelName || "")?.[1] || 0);
    const reference = /<#(\d+)>|https:\/\/(?:canary\.|ptb\.)?discord\.com\/channels\/\d+\/(\d+)/i.exec(content);
    const referencedChannel = reference?.[1] || reference?.[2];
    const linkedTicket = referencedChannel && ticketForChannel(referencedChannel);
    const namedTicket = /\b(?:ticket|case)\s*#?(\d{3,6})\b/i.exec(content)?.[1];
    const withoutDevRefs = content.replace(/\b(?:AHDGame|pr|pull request|work (?:card|item)|kanban(?: card)?|card|issue)\s*#?\d+\b/gi, "");
    const shorthandTicket = /(?:^|\s)#(\d{3,5})\b/.exec(withoutDevRefs)?.[1];
    const developerPR = message.developmentChannel && message.access === "engineering" && /#\d+/.test(content);
    const requested = Number(namedTicket || (!developerPR && shorthandTicket) || 0);
    const explicitTicket = linkedTicket || Number(namedTicket || 0) || knownTicket || channelTicket;
    // A dependent operation must never run ahead of its requested merge.
    if (!explicitTicket && mergeCommand(message) && reviewPullRequest && message.access === "engineering") {
      return reviewPullRequest(message, progress);
    }
    if (!explicitTicket && !requested && ownerOperation) {
      const result = await ownerOperation(message);
      if (result) return result;
    }
    if (!explicitTicket && configHeal) {
      const result = await configHeal(message);
      if (result) return result;
    }
    if (!explicitTicket && rolloutAction) {
      const action = await rolloutAction(message);
      if (action) return action;
    }
    if (!explicitTicket && wantsReview(message)) {
      if (message.access !== "engineering") return "PR reviews are available to developers and admins. I can check a support ticket or answer a gameplay question here.";
      const review = await reviewPullRequest?.(message, progress);
      if (review) return review;
    }
    const ticket = explicitTicket || requested;
    if (!ticket) {
      if (message.access !== "engineering" && /\b(?:pr|pull request|work (?:card|item)|kanban(?: card)?|card|issue)\s*#?\d+\b/i.test(content)) return ASK_FOR_TICKET;
      if (!answerGameplay) return ASK_FOR_TICKET;
      const clean = content.replace(/<@!?\d+>/g, "").trim();
      const barePing = !clean;
      if (barePing && !message.developmentChannel && !message.replyContext) return ASK_FOR_QUESTION;
      if (clean && /^(?:hey|hi|hello|thanks?|thank you)[!?.]*$/i.test(clean)) return ASK_FOR_QUESTION;
      const outcome = await answerGameplay(message);
      if (outcome.text && outcome.preview) return { text: outcome.text, preview: outcome.preview };
      if (outcome.text) return outcome.chart ? { text: outcome.text, chart: outcome.chart } : outcome.text;
      if (barePing && !outcome.timedOut) return ASK_FOR_QUESTION;
      return outcome.timedOut
        ? "I ran out of time checking your request."
        : "I tried twice and still couldn’t resolve what to check from this message and its context. What result do you want me to verify?";
    }

    if (message.advisory && !message.staff) return `Please continue in ticket #${ticket}.`;
    const record = await readTicket(ticket);
    if (!record || Number(record.number) !== ticket) return `I couldn’t verify ticket #${ticket}. Send me the ticket link.`;
    const sameChannel = record.conversation?.channelId === channelId;
    if (channelTicket === ticket && !knownTicket && !sameChannel && requested !== ticket && linkedTicket !== ticket) return ASK_FOR_TICKET;

    const result = await enqueue(ticket, {
      role: ownerIds.includes(authorId) ? "owner" : "staff",
      id: `discord-staff:${messageId}`, authorId, at, name: authorName,
      ...(sameChannel ? { text: content, sourceAt: at } : {
        text: message.access === "engineering" ? content : "Staff asked for a progress check on this ticket. Read its recent history and follow through here.",
        ...(message.access === "engineering" ? { sourceChannel: channelId, sourceMessage: messageId, quotedEvidence: message.replyContext,
          instructionImages: require("./discussion-files").discussionImages([...(message.attachments || []), ...(message.replyAttachments || [])]),
          privateInstruction: true } : {}),
      }),
    }, record);
    if (result === "queued") return sameChannel ? `I’ve picked up ticket #${ticket}. I’ll follow through here.` : `I queued ticket #${ticket} and will follow through there.`;
    if (result === "paused") return `Keir’s follow-up on ticket #${ticket} is paused.`;
    if (result === "closed") return `Ticket #${ticket} is closed.`;
    return `Ticket #${ticket} is handled by staff. Check the ticket for its latest update.`;
  };
}

module.exports = { createStaffReply };
