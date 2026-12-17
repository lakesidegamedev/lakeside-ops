"use strict";

const fs = require("node:fs");
const { chromium } = require("/playwright");
const origin = "https://staff-preview.invalid";
const ALLOWED_LIVE_HOSTS = new Set([
  "www.ahousedividedgame.com",
  "ahousedividedgame.com",
  "staging.ahousedividedgame.com",
  "assets.ahousedividedgame.com"
]);
const policy = [
  "default-src 'none'", "script-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:", "font-src 'self' data:", "connect-src 'self'",
  "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"
].join("; ");

async function measureLayout(page, includePageText) {
  return page.evaluate(includePageText => {
    const pick = el => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        tag: el.tagName,
        id: el.id || undefined,
        cls: String(el.className || "").slice(0, 120),
        left: Math.round(r.left),
        right: Math.round(r.right),
        width: Math.round(r.width),
        scrollWidth: el.scrollWidth,
        position: getComputedStyle(el).position,
        overflowX: getComputedStyle(el).overflowX,
        text: (el.textContent || "").trim().slice(0, 40)
      };
    };
    const vw = document.documentElement.clientWidth;
    const unclipped = [];
    let totalOverflow = 0;
    for (const el of document.querySelectorAll("*")) {
      const r = el.getBoundingClientRect();
      if (!(r.right > vw + 1 && r.width > 0 && r.height > 0)) continue;
      totalOverflow++;
      let p = el.parentElement;
      let clipped = false;
      while (p && p !== document.documentElement && p !== document.body) {
        const ov = getComputedStyle(p).overflowX;
        if (ov === "auto" || ov === "scroll" || ov === "hidden" || ov === "clip") {
          clipped = true;
          break;
        }
        p = p.parentElement;
      }
      if (!clipped && unclipped.length < 15) unclipped.push(pick(el));
    }
    return {
      url: location.href,
      ...(includePageText && {
        pageTitle: document.title.slice(0, 200),
        visibleText: (document.querySelector("main") ?? document.body)?.innerText.trim().slice(0, 4000) || ""
      }),
      innerWidth: window.innerWidth,
      clientWidth: vw,
      docScrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body ? document.body.scrollWidth : 0,
      mainScrollWidth: document.getElementById("main-content")?.scrollWidth ?? null,
      horizontalOverflowPx: Math.max(0, document.documentElement.scrollWidth - vw),
      overflowingCount: totalOverflow,
      unclippedOverflowCount: unclipped.length,
      topOverflowingElements: unclipped
    };
  }, includePageText);
}

async function main() {
  const spec = JSON.parse(fs.readFileSync(0, "utf8"));
  const {
    mode = "preview", live_url = null, entry, files = {},
    width, height, dpr = 1, is_mobile = false, full_page = false, settle_ms = 0, fit_content = false
  } = spec;
  const isInspect = mode === "inspect";
  const isLive = Boolean(live_url);
  const assets = new Map(Object.entries(files));
  const destination = isLive
    ? live_url
    : origin + "/" + String(entry || "index.html").split("/").map(encodeURIComponent).join("/");
  const browser = await chromium.launch({
    executablePath: "/chromium/chrome-headless-shell",
    args: ["--disable-dev-shm-usage", "--disable-gpu", "--no-sandbox"],
    timeout: 12000
  });
  let png;
  let metrics = null;
  const pageErrors = [];
  try {
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: dpr,
      isMobile: is_mobile,
      hasTouch: is_mobile,
      serviceWorkers: "block",
      acceptDownloads: false
    });
    await context.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (isLive) {
        const method = request.method();
        if (
          url.protocol === "https:" &&
          !url.username &&
          !url.password &&
          ALLOWED_LIVE_HOSTS.has(url.hostname.toLowerCase()) &&
          (method === "GET" || method === "HEAD")
        ) {
          await route.continue();
          return;
        }
        if (url.protocol === "data:" || url.protocol === "blob:") {
          await route.continue();
          return;
        }
        await route.abort();
        return;
      }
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
    page.on("pageerror", err => pageErrors.push(String(err)));
    await page.goto(destination, {
      waitUntil: isLive ? "networkidle" : "load",
      timeout: isLive ? 18000 : 7000
    }).catch(() => {});
    if (settle_ms) await page.waitForTimeout(settle_ms);
    if (isInspect) {
      metrics = await measureLayout(page, isLive);
      metrics.pageErrors = pageErrors.slice(0, 10);
    } else {
      const hasInvalidSvg = await page.evaluate(() => {
        const attrs = ["x", "y", "width", "height", "cx", "cy", "r", "d", "points"];
        for (const el of document.querySelectorAll("svg *")) {
          for (const attr of attrs) {
            const val = el.getAttribute(attr);
            if (val !== null && (val.includes("NaN") || val.includes("Infinity"))) {
              return true;
            }
          }
        }
        return false;
      });
      if (pageErrors.length > 0 || hasInvalidSvg) {
        process.exitCode = 3;
        return;
      }
    }
    let clip;
    if (fit_content && !isInspect) {
      const contentHeight = await page.locator("main").evaluate(main => Math.ceil(main.getBoundingClientRect().bottom + 32));
      if (contentHeight > height) {
        process.exitCode = 2;
        return;
      }
      clip = { x: 0, y: 0, width, height: contentHeight };
    }
    png = await page.screenshot({ animations: "disabled", fullPage: Boolean(full_page && isInspect), timeout: 8000, clip });
    if (!isLive && page.url() !== destination) throw new Error("Preview navigated away from its entry page");
  } finally {
    await browser.close();
  }
  if (isInspect) {
    process.stdout.write(JSON.stringify({ png_base64: png.toString("base64"), metrics }));
  } else {
    process.stdout.write(png);
  }
}

main().catch(() => {
  process.stderr.write("The isolated preview could not finish rendering.\n");
  process.exitCode = 1;
});
