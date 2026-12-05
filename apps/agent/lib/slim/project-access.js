"use strict";

// Recognize existing notices as well as the structured waits from new workers.
function credentialNeed(body) {
  const marker = /^GitHub service access pending \((workflow|write)\)\./i.exec(
    body || "",
  );
  if (marker) return marker[1].toLowerCase();
  if (
    !/\b(?:GitHub|PAT|personal access token)\b/i.test(body) ||
    !/\b(?:credential|token|PAT)\b/i.test(body)
  )
    return null;
  if (
    !/\b(?:refus\w*|lack\w*|missing|without|denied|blocked|unavailable|expired|insufficient)\b/i.test(
      body,
    )
  )
    return null;
  if (/\bworkflows?\b/i.test(body) && /\bscope\b|refusing to allow/i.test(body))
    return "workflow";
  if (
    /\b(?:push|repo scope|write access|repository access|write permission)\b/i.test(
      body,
    )
  )
    return "write";
  return null;
}

function noticeText(notice) {
  if (notice.kind !== "question")
    return {
      content: "**Assignment complete**\n" + notice.body,
      question: null,
    };
  if (notice.body.startsWith("Waiting for GitHub workflow ")) {
    return {content:notice.body,question:null};
  }
  if (credentialNeed(notice.body))
    return {
      content:
        "**Waiting for Keir’s GitHub access**\nI’ve kept the assignment open and will retry when my repository access is available. You don’t need to approve this or reply.",
      question: null,
    };
  return {
    content:
      "**A question before I continue**\n" +
      notice.body +
      "\nReply to this message to continue.",
    question: notice.id,
  };
}
module.exports = { credentialNeed, noticeText };
