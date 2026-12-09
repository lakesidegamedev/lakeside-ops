"use strict";

const fs = require("node:fs");
const { chromium } = require("/playwright");
const origin = "https://staff-preview.invalid";
const policy = [
  "default-src 'none'", "script-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:", "font-src 'self' data:", "connect-src 'self'",
  "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"
].join("; ");

async function main() {
  const { entry, files, width, height, settle_ms } = JSON.parse(fs.readFileSync(0, "utf8"));
  const assets = new Map(Object.entries(files));
  const destination = origin + "/" + entry.split("/").map(encodeURIComponent).join("/");
  const browser = await chromium.launch({
    executablePath: "/chromium/chrome-headless-shell",
    args: ["--disable-dev-shm-usage", "--disable-gpu"],
    timeout: 8000
  });
  let png;
  try {
    const context = await browser.newContext({
      viewport: { width, height },
      serviceWorkers: "block",
      acceptDownloads: false
    });
    await context.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      let key;
      try {
        key = decodeURIComponent(url.pathname.slice(1));
      } catch {
        await route.abort();
        return;
      }
      const asset = assets.get(key);
      if (url.origin !== origin || request.method() !== "GET" || !asset) {
        await route.abort();
        return;
      }
      await route.fulfill({
        body: Buffer.from(asset.data, "base64"),
        contentType: asset.type,
        headers: { "content-security-policy": policy, "x-content-type-options": "nosniff" }
      });
    });
    const page = await context.newPage();
    await page.goto(destination, { waitUntil: "load", timeout: 7000 });
    if (settle_ms) await page.waitForTimeout(settle_ms);
    png = await page.screenshot({ animations: "disabled", timeout: 5000 });
    if (page.url() !== destination) throw new Error("Preview navigated away from its entry page");
  } finally {
    await browser.close();
  }
  process.stdout.write(png);
}

main().catch(() => {
  process.stderr.write("The isolated preview could not finish rendering.\n");
  process.exitCode = 1;
});
