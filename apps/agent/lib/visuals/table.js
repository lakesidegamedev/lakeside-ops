"use strict";

const { VisualInputError } = require("./input-error");

const { colors, fonts, text, wrap, card, png } = require("./theme");

const inkNumber = /^[-+−]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?$/u;

async function renderTable(input) {
  const { title, subtitle, source, columns, rows } = input;
  if (!Array.isArray(columns) || columns.length < 1 || columns.length > 8 ||
      columns.some((value) => typeof value !== "string" || value.length > 84) ||
      !Array.isArray(rows) || rows.length < 1 || rows.length > 30 ||
      rows.some((row) => !Array.isArray(row) || row.length !== columns.length ||
        row.some((value) => typeof value !== "string" || value.length > 320))) {
    throw new VisualInputError("Provide up to eight columns and 30 rows, with one text value per column.");
  }

  const width = Math.max(896, Math.min(1152, 64 + columns.length * 174));
  const bodyWidth = width - 64;
  const columnWidth = bodyWidth / columns.length;
  const alignRight = columns.map((_, i) => {
    const cells = rows.map((row) => row[i].trim()).filter(Boolean);
    return cells.length > 0 && cells.every((value) => inkNumber.test(value));
  });
  const output = [];
  let y = 0;
  [columns, ...rows].forEach((row, i) => {
    const header = i === 0;
    const size = header ? 13 : 15;
    const lines = row.map((value) => wrap(value, columnWidth - 34, size));
    const height = Math.max(header ? 42 : 40, 20 * Math.max(...lines.map((cell) => cell.length)) + 18);
    const fill = header ? colors.raised : i % 2 ? colors.panel : colors.ground;
    output.push(`<rect y="${y}" width="${bodyWidth}" height="${height}" fill="${fill}"/>`);
    output.push(`<path d="M0 ${y + height}H${bodyWidth}" stroke="${header ? colors.brass : colors.rule}" stroke-opacity="${header ? 0.75 : 0.65}"/>`);
    lines.forEach((cell, j) => {
      const right = alignRight[j];
      const x = right ? Math.round((j + 1) * columnWidth - 17) : Math.round(j * columnWidth + 17);
      const style = {
        size, anchor: right ? "end" : "start", font: right && !header ? fonts.mono : fonts.sans,
        color: header ? colors.water : j === 0 ? colors.ink : colors.secondary, weight: header ? 700 : 400,
      };
      output.push(...cell.map((value, line) => text(x, y + 25 + line * 20, value, style)));
    });
    y += height;
  });
  if (y > 1770) throw new VisualInputError("The table is too tall. Shorten cells or split it into smaller parts.");
  const svg = card({ title, subtitle, source, width, bodyHeight: y, body: output.join("") });
  return { png: await png(svg), svg, title, rows: rows.length, description: `Table: ${title}. ${rows.length} rows.` };
}

module.exports = { renderTable };
