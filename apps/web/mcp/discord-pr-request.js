"use strict";

const PR_URL = /https:\/\/github\.com\/[a-z0-9-]+\/[a-z0-9_.-]+\/pull\/[1-9]\d{0,8}\b/gi;
const WORK = /\b(?:review|fix|address|repair|resolve|patch|implement|update|finish|resume|continue)\b/i;
function isFinishMerge(text) {
  const action = text.replace(PR_URL, "").replace(/^\s*[<>:\u2013\u2014-]+\s*/, "")
    .replace(/\s*[<>:\u2013\u2014-]+\s*$/, "").trim();
  return /^(?:please\s+)?(?:finish|resume|continue)(?:\s+(?:this|that|it|(?:pr\s+)?#?[1-9]\d{0,8}))?(?:\s+and\s+merge)(?:\s+(?:it|please|pls))?[.!?]?$/i
    .test(action);
}

function requestText(message, botId) {
  return String(message.content || "").replaceAll(`<@${botId}>`, "").replaceAll(`<@!${botId}>`, "").trim();
}

function pullTargets(text, primaryRepo) {
  const links = Array.from(text.matchAll(PR_URL), ([link]) => link);
  if (!primaryRepo) return links;
  for (const [, number] of text.matchAll(/(?:^|\s)#([1-9]\d{0,8})\b/g)) {
    links.push(`https://github.com/${primaryRepo}/pull/${number}`);
  }
  const bare = /^(?:pr\s+)?([1-9]\d{0,8})$/i.exec(text) ||
    /^(?:please\s+)?(?:finish|resume|continue)\s+(?:pr\s+)?([1-9]\d{0,8})\b/i.exec(text);
  if (bare) links.push(`https://github.com/${primaryRepo}/pull/${bare[1]}`);
  return links;
}

async function workTarget(message, { botId, primaryRepo, discord }) {
  const text = requestText(message, botId);
  if (!WORK.test(text)) return null;
  const targets = pullTargets(text, primaryRepo);
  if (!targets.length && message.referenced_message?.author?.id === botId &&
      message.referenced_message.channel_id === message.channel_id) {
    targets.push(...pullTargets(message.referenced_message.content || "", primaryRepo));
  }
  if (!targets.length && /^(?:please\s+)?(?:finish|resume|continue)\b/i.test(text)) {
    const [previous] = await discord(`/channels/${message.channel_id}/messages?before=${message.id}&limit=1`);
    if (previous?.author?.id === message.author.id && previous.channel_id === message.channel_id &&
        !previous.edited_timestamp && !previous.webhook_id && !previous.author.bot) {
      const previousText = requestText(previous, botId);
      if (/^(?:pr\s+)?#?[1-9]\d{0,8}$/i.test(previousText) ||
          /^(?:<)?https:\/\/github\.com\/[a-z0-9-]+\/[a-z0-9_.-]+\/pull\/[1-9]\d{0,8}\/?(?:>)?$/i.test(previousText)) {
        targets.push(...pullTargets(previousText, primaryRepo));
      }
    }
  }
  const unique = [...new Set(targets.map(target => target.toLowerCase()))];
  return unique.length === 1 ? unique[0] : null;
}

module.exports = { requestText, workTarget, isFinishMerge, pullTargets };
