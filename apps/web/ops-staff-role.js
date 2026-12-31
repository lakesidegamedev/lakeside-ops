"use strict";

// Dashboard authorization is separate from game privileges. Only this exact
// opsRole value grants Junior Developer access; account role stays unchanged.
function opsStaffRole(user) {
  if (!user || user.isBanned === true) return null;
  if (user.isAdmin === true) return "admin";
  if (user.opsRole === "junior_dev") return "junior_dev";
  if (user.isModerator === true) return "moderator";
  if (user.opsRole === "creator") return "creator";
  return null;
}

const JUNIOR_NAV = [{ label: "Development", items: [
  { href: "/", label: "Junior Developer", icon: "home" },
  { href: "/kanban", label: "Work board", icon: "check-square" },
  { href: "/project-guide", label: "Project guide", icon: "book-open" },
  { href: "https://docs.lakesidegames.net", label: "Technical docs", icon: "book-open", ext: true },
  { href: "/economy", label: "Economy", icon: "trending-up" },
  { href: "/reports", label: "Economy reports", icon: "newspaper" },
  { href: "/engine", label: "Engine diagnostics", icon: "activity" },
] }];

const JUNIOR_READ_PATHS = new Set([
  "/", "/apps", "/kanban", "/api/kanban", "/api/kanban/brief", "/api/keir/hub/tickets",
  "/project-guide", "/api/project-guide", "/reports", "/economy", "/economy.csv", "/commodity-report",
  "/reports/extraction-capacity", "/api/extraction-audit", "/engine",
  "/api/me", "/api/health", "/api/auth/check", "/api/auth/admin-check", "/api/auth/media-check",
  "/auth/game", "/auth/handoff", "/auth/callback",
  "/ahd-logo.png", "/lakeside-mark.svg", "/logo.svg", "/ops-mark.svg",
  "/favicon.ico", "/favicon-32.png", "/apple-touch-icon.png", "/status",
]);

function juniorDeveloperRequestAllowed(method, pathname) {
  if (method === "POST") return pathname === "/api/logout" || /^\/api\/kanban\/items\/\d+\/collaborate$/.test(pathname);
  if (method !== "GET" && method !== "HEAD") return false;
  return JUNIOR_READ_PATHS.has(pathname) || /^\/api\/kanban\/items\/\d+$/.test(pathname);
}

function canReadDeveloperView(session, pathname) {
  return session?.role === "admin" ||
    (session?.role === "junior_dev" && juniorDeveloperRequestAllowed("GET", pathname));
}

// A creator makes videos. Their sign-in opens the media site and nothing in ops itself.
const MEDIA_SITE = "https://media.lakesidegames.net/";
const CREATOR_PATHS = new Set(["/api/health", "/api/auth/check", "/api/auth/admin-check", "/api/auth/media-check",
  "/auth/game", "/auth/handoff", "/auth/callback", "/favicon.ico", "/favicon-32.png", "/apple-touch-icon.png"]);
const mediaAllowed = (session) => ["admin", "moderator", "junior_dev", "creator"].includes(session?.role);

function guardCreatorRequest(req, res, pathname, json) {
  const reading = req.method === "GET" || req.method === "HEAD";
  if ((reading && CREATOR_PATHS.has(pathname)) || (req.method === "POST" && pathname === "/api/logout")) return false;
  if (reading && pathname === "/") {
    res.writeHead(302, { Location: MEDIA_SITE, "Cache-Control": "no-store" });
    res.end();
    return true;
  }
  json(res, 403, { error: "Creator access is limited to the media site" });
  return true;
}

// Runs before all HTTP dispatch, including handlers before the general API
// gate. Unknown paths and methods are denied for this role by default.
async function guardJuniorDeveloperRequest(req, res, pathname, { resolveSession, json }) {
  const session = await resolveSession(req);
  if (session?.role === "creator") return guardCreatorRequest(req, res, pathname, json);
  if (session?.role !== "junior_dev" || juniorDeveloperRequestAllowed(req.method, pathname)) return false;
  json(res, 403, { error: "Junior Developer access is limited to development views" });
  return true;
}

function juniorDeveloperHome() {
  return `<section style="max-width:900px;margin:32px auto;padding:24px"><h1>Junior Developer</h1>
<p>Your development workspace includes the work board, project documentation, economy reports and read-only engine diagnostics.</p>
<ul>${JUNIOR_NAV[0].items.slice(1).map(item => `<li><a href="${item.href}">${item.label}</a></li>`).join("")}</ul>
<p>Claim an unassigned task on the work board before coding. Post progress and PR links on your task, or release it with a handoff note. Specifications stay in the linked GitHub issues.</p></section>`;
}

function juniorEconomyReports() {
  return `<section style="max-width:900px;margin:32px auto;padding:24px"><h1>Economy reports</h1><ul>
<li><a href="/economy">Live economy tracker</a></li>
<li><a href="/commodity-report">Commodity economy analysis</a></li>
<li><a href="/reports/extraction-capacity">Extraction capacity and bottlenecks</a></li>
<li><a href="/engine">Current economy and turn diagnostics</a></li></ul></section>`;
}

module.exports = { opsStaffRole, mediaAllowed, JUNIOR_NAV, juniorDeveloperRequestAllowed, canReadDeveloperView,
  guardJuniorDeveloperRequest, juniorDeveloperHome, juniorEconomyReports };
