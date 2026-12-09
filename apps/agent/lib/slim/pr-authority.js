"use strict";

const reviewPermission = /\b(?:approv(?:e|al)|self[- ]?review)\b/i;

async function authorApprovalStatus({ message, linkedId, repository, adapters, number, pr }) {
  if (!linkedId || !number || !reviewPermission.test(message.content) || !/\b(?:I|my|self[- ]approval|can.t select|cannot select)\b/i.test(message.content)) return null;
  pr ||= await adapters.githubGet(`repos/${repository}/pulls/${number}`);
  if (String(pr.user?.id) !== linkedId || pr.state !== "open") return null;
  const [permission, comments] = await Promise.all([
    adapters.githubGet(`repos/${repository}/collaborators/${encodeURIComponent(pr.user.login)}/permission`),
    adapters.githubPages(`repos/${repository}/issues/${number}/comments?per_page=100`),
  ]);
  if (String(permission.user?.id) !== linkedId || permission.role_name !== "admin") return null;
  const head = pr.head.sha;
  const comment = comments.findLast(c => {
    const sha = /^\s*\/approve\s+([a-f0-9]{7,40})\b/i.exec(c.body || "")?.[1];
    return String(c.user?.id) === linkedId && sha && head.startsWith(sha.toLowerCase());
  });
  const result = [`GitHub disables Approve on your own PR, including for repository admins. You have Admin access. You can merge PR #${number} when the required checks pass.`];
  if (comment) result.push(`I found your /approve comment for ${head.slice(0, 10)}. A comment from the author does not count as an independent review.`);
  if (pr.mergeable === false || pr.mergeable_state === "dirty") result.push(`GitHub reports merge conflicts with ${pr.base.ref}. Ask me to merge PR #${number} and I can queue the conflict resolution.`);
  return { summary: result.join(" "), evidence: pr.html_url };
}
module.exports = { authorApprovalStatus };
