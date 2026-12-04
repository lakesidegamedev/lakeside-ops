"use strict";

// Private data stays inside this short-lived browser. No game session is created.
const { chromium, devices } = require(
  process.env.KEIR_PLAYWRIGHT_MODULE || "playwright-core",
);
const origin = "https://ahousedividedgame.com";
const panels = {
  overview: "Overview",
  market: "Market & supply",
  operations: "Operations",
  build: "Overview",
};

async function capture({
  snapshot,
  panel,
  device,
  darkMode,
  reducedMotion,
  focus_text,
}) {
  const match = /^\/corporation\/([a-f\d]+)\/sector\/([a-f\d]{24})$/i.exec(
    snapshot.path,
  );
  if (!match || !Object.hasOwn(panels, panel) || snapshot.page?.isCeo !== true)
    throw new Error("Invalid sector inspection.");
  const api = `/api/corporations/${match[1]}/sectors/${match[2]}`;
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  try {
    const preset =
      device === "iphone"
        ? devices["iPhone 14"]
        : device === "android"
          ? devices["Pixel 7"]
          : { viewport: { width: 1280, height: 1100 } };
    const context = await browser.newContext({
      ...preset,
      colorScheme: darkMode ? "dark" : "light",
      reducedMotion: reducedMotion ? "reduce" : "no-preference",
      acceptDownloads: false,
      serviceWorkers: "block",
    });
    await context.addInitScript(() => {
      localStorage.setItem("ahd-cookie-consent", "rejected");
    });
    let supplied = false;
    await context.routeWebSocket(/.*/, (ws) => ws.close());
    await context.route("**/*", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin || req.method() !== "GET") return route.abort();
      if (url.pathname === api) {
        supplied = true;
        return route.fulfill({ json: snapshot.page });
      }
      if (
        url.pathname === snapshot.path ||
        url.pathname.startsWith("/_next/static/") ||
        [
          "/api/game/turn/status",
          "/api/forex/rates",
          "/api/client-nav",
          "/api/maintenance",
          "/api/world/flags",
          "/api/poll-banner",
          "/api/players/online",
        ].includes(url.pathname) ||
        (["font", "image", "stylesheet"].includes(req.resourceType()) &&
          !url.pathname.startsWith("/api/"))
      )
        return route.continue();
      if (url.pathname === "/api/auth/session")
        return route.fulfill({ json: null });
      return route.abort();
    });
    const page = await context.newPage();
    await page.goto(
      origin + snapshot.path + (panel === "build" ? "?build=1" : ""),
      { waitUntil: "domcontentloaded", timeout: 35000 },
    );
    const tab = page.getByRole("tab", { name: panels[panel], exact: true });
    const buildDialog = page.getByRole("dialog", { name: /^Expand sector\s*·/ });
    if (panel === "build") await buildDialog.waitFor({ timeout: 25000 });
    else {
      await tab.waitFor({ timeout: 25000 });
      await tab.click();
      await page.waitForFunction(
        (label) =>
          [...document.querySelectorAll("[role=tab][aria-selected=true]")].some(
            (el) => el.textContent.trim() === label,
          ),
        panels[panel],
      );
    }
    if (!supplied)
      throw new Error("The rendered page did not consume the ticket snapshot.");
    const scope = panel === "build" ? buildDialog : page.locator("body");
    if (focus_text)
      await scope
        .getByText(focus_text, { exact: true })
        .first()
        .scrollIntoViewIfNeeded({ timeout: 5000 });
    else if (panel === "operations")
      await scope
        .getByRole("heading", { name: "Pricing posture", exact: true })
        .scrollIntoViewIfNeeded({ timeout: 15000 });
    await page.evaluate(() => document.fonts.ready);
    const text = (await scope.innerText()).slice(0, 32000);
    const png = await page.screenshot({ animations: "disabled" });
    return { text, png: png.toString("base64"), title: await page.title() };
  } finally {
    await browser.close();
  }
}

(async () => {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  process.stdout.write(JSON.stringify(await capture(JSON.parse(input))));
})().catch((err) => {
  process.stderr.write(String(err.message).slice(0, 500));
  process.exitCode = 1;
});
