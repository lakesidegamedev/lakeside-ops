"use strict";

// Keep the repository attached to its PR number. Unqualified game PRs retain
// the configured default, but an explicit repository always wins.
function prTargets(text, defaultRepo) {
  const pattern =
    /(?:https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\b|\b([\w.-]+\/[\w.-]+)(?:\s+(?:PR|pull request)\s*#?\s*|#)(\d+)\b|\b(?:AHDGame(?:\s+PR)?|PR|pull request|review)\s*#?\s*(\d+)\b)/gi;
  const targets = new Map();
  for (const match of String(text || "").matchAll(pattern)) {
    const repo = match[1] || match[3] || defaultRepo;
    const number = Number(match[2] || match[4] || match[5]);
    if (number > 0 && Number.isSafeInteger(number))
      targets.set(repo.toLowerCase() + "#" + number, { repo, number });
  }
  if (!targets.size && !/\b(?:ticket|case|issue|card)\s*#?\d+/i.test(text))
    for (const match of String(text || "").matchAll(/(?:^|\s)#(\d{1,8})\b/g))
      targets.set(defaultRepo + "#" + match[1], {
        repo: defaultRepo,
        number: Number(match[1]),
      });
  return [...targets.values()];
}
function unsupportedPr(content, quote, repo = "lakesidegamedev/AHDGame") {
  const direct = prTargets(content, repo);
  const quoted = prTargets(quote, repo);
  const candidates = direct.length
    ? [
        ...direct,
        ...quoted.filter(
          (q) =>
            direct.some((d) => d.number === q.number) &&
            !String(content).toLowerCase().includes(repo.toLowerCase()),
        ),
      ]
    : quoted;
  const foreign = candidates.find(
    (target) => target.repo.toLowerCase() !== repo.toLowerCase(),
  );
  if (foreign)
    return `You asked for ${foreign.repo}#${foreign.number}. My GitHub integration here is configured for ${repo}. `;
  return null;
}
module.exports = { prTargets, unsupportedPr };
