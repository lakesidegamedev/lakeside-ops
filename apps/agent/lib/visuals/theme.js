"use strict";

const sharp = require("sharp");

// Lakeside Games' dusk navy, water and brass, tuned for small Discord previews.
const colors = Object.freeze({
  ground: "#10192e",
  panel: "#17243e",
  raised: "#1d2c49",
  rule: "#314362",
  grid: "#2b3a56",
  muted: "#9dadcb",
  secondary: "#c3cee3",
  ink: "#f4f6fb",
  brass: "#f6a464",
  water: "#a9badf",
});
const fonts = { sans: "Geist, DejaVu Sans, sans-serif", display: "Bitstream Charter, DejaVu Serif, serif", mono: "JetBrains Mono, DejaVu Sans Mono, monospace" };
const series = ["#f6a464", "#9ab7fa", "#54cbb0", "#ea89b3", "#f0d47a", "#b4a1f2", "#68c5e0", "#f08377"];

const escape = (value) => String(value).replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;",
})[char]).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "");

function text(x, y, value, { size = 14, color = colors.ink, font = fonts.sans, weight = 400, anchor = "start", spacing = 0 } = {}) {
  return `<text x="${x}" y="${y}" fill="${color}" font-family="${font}" font-size="${size}" font-weight="${weight}" text-anchor="${anchor}" letter-spacing="${spacing}">${escape(value)}</text>`;
}

function textWidth(value, size) {
  let width = 0;
  for (const char of value) {
    if (/[\u0300-\u036f]/u.test(char)) continue;
    if (char.codePointAt(0) >= 0x2e80) width += 1.08;
    else if (/[ ilI.,:;!|’']/u.test(char)) width += 0.38;
    else if (/[MW@%]/u.test(char)) width += 0.96;
    else width += 0.70;
  }
  return width * size;
}

function wrap(value, width, size) {
  const lines = [];
  let line = "";
  for (const word of String(value).split(/\s+/u).filter(Boolean)) {
    if (line && textWidth(`${line} ${word}`, size) > width) {
      lines.push(line);
      line = "";
    }
    const candidate = line ? `${line} ${word}` : word;
    if (textWidth(candidate, size) <= width) {
      line = candidate;
      continue;
    }
    for (const char of word) {
      if (line && textWidth(line + char, size) > width) {
        lines.push(line);
        line = "";
      }
      line += char;
    }
  }
  return [...lines, line];
}

function card({ title, subtitle, source, site, width, bodyHeight, body }) {
  const pad = 32;
  const titleSize = 42;
  const titleLines = wrap(title, width - pad * 2, titleSize);
  const titleBottom = 107 + 46 * (titleLines.length - 1);
  const subtitleLines = subtitle ? wrap(subtitle, width - pad * 2, 16) : [];
  const bodyY = titleBottom + 25 + subtitleLines.length * 22;
  const footerY = bodyY + bodyHeight + 20;
  const sourceLines = source ? wrap(`Source: ${source}`, width - pad * 2 - (site ? 180 : 0), 12) : [];
  const height = footerY + 22 + Math.max(0, sourceLines.length - 1) * 17;
  const wordmark = `<path d="M${pad} 49q5-7 10 0t10 0t10 0" fill="none" stroke="${colors.brass}" stroke-width="2.5" stroke-linecap="round"/>`
    + text(pad + 43, 53, "LAKESIDE GAMES", { size: 12, weight: 700, spacing: 2.4 });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
    + `<rect width="${width}" height="${height}" fill="${colors.ground}"/><path d="M${pad} 23h48" stroke="${colors.brass}" stroke-width="2"/>`
    + wordmark
    + titleLines.map((line, i) => text(pad, 107 + i * 46, line, { size: titleSize, font: fonts.display })).join("")
    + subtitleLines.map((line, i) => text(pad, titleBottom + 27 + i * 22, line, { size: 16, color: colors.secondary })).join("")
    + `<g transform="translate(${pad} ${bodyY})">${body}</g>`
    + (source || site ? `<path d="M${pad} ${footerY - 5}H${width - pad}" stroke="${colors.rule}"/>` : "")
    + sourceLines.map((line, i) => text(pad, footerY + 13 + i * 17, line, { size: 12, color: colors.muted })).join("")
    + (site ? text(width - pad, footerY + 13, site, { size: 12, color: colors.muted, anchor: "end" }) : "")
    + "</svg>";
}

async function png(svg, options) {
  return sharp(Buffer.from(svg), { density: 144, limitInputPixels: 10_000_000 })
    .png({ compressionLevel: 9, adaptiveFiltering: true, ...options })
    .toBuffer();
}

module.exports = { colors, fonts, series, escape, text, textWidth, wrap, card, png };
