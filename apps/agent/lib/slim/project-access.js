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
  if (notice.kind !== "question") {
    const index = notice.body.lastIndexOf("\nEvidence: ");
    if (index < 0) return {content:notice.body,question:null};
    const summary = notice.body.slice(0,index);
    const evidence = notice.body.slice(index + "\nEvidence: ".length);
    const showLink = evidence.startsWith("https://") && !evidence.startsWith("https://discord.com/channels/") && !summary.includes(evidence);
    return {content:showLink ? summary + "\n[View result](<" + evidence + ">)" : summary,question:null};
  }
  if (credentialNeed(notice.body))
    return {content:"I’ll retry when my GitHub access is available.",question:null};
  if (notice.waitFor === "github" || notice.body.startsWith("Waiting for GitHub workflow "))
    return {content:"I’m checking GitHub. I’ll update this reply when the checks finish.",question:null};
  return {
    content:
      notice.body,
    question: notice.id,
  };
}
module.exports = { credentialNeed, noticeText };
