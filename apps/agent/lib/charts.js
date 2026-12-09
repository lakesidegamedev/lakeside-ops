"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { redactSecrets } = require("./text");
const { chart } = require("./visuals-runtime");

const { TYPES, spec } = chart;
const validate = (input) => chart.validate(input, redactSecrets);

function csv(s) {
  const fields = [...new Set(s.data.flatMap(Object.keys))];
  const cell = (v) => {
    let t = v == null ? "" : String(v);
    // Prevent spreadsheet formula execution in exported text, preserving numbers.
    if (typeof v === "string" && /^[\s]*[=+@-]/.test(t)) t = "'" + t;
    return `"${t.replace(/"/g, '""')}"`;
  };
  return [fields.map(cell).join(","), ...s.data.map((r) => fields.map((f) => cell(r[f])).join(","))].join("\r\n") + "\r\n";
}

let rendering = false;
async function render(input) {
  const s = validate(input);
  if (rendering) throw Object.assign(new Error("another chart is rendering; try again shortly"), { status: 429 });
  rendering = true;
  try {
    const image = await chart.render(s, { site: "ahousedividedgame.com" });
    return { ...image, csv: csv(s), source: s.source };
  } finally {
    rendering = false;
  }
}

function save(session, chart) {
  const id = crypto.randomBytes(8).toString("hex");
  const dir = path.join(session.dir, "charts");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const name = `keir-${id}`;
  for (const [ext, data] of [["png", chart.png], ["svg", chart.svg], ["csv", chart.csv]]) fs.writeFileSync(path.join(dir, `${name}.${ext}`), data, { mode: 0o600 });
  return { id, fileName: `${name}.png`, path: path.join(dir, `${name}.png`), title: chart.title, source: chart.source, description: chart.description, rows: chart.rows };
}

module.exports = { validate, csv, spec, render, save, TYPES };
