"use strict";

const { VisualInputError } = require("./input-error");

const { colors, series: COLORS, card, png } = require("./theme");
const SURFACE = { plot: colors.panel };
const INK = { primary: colors.ink, secondary: colors.secondary };
const AXIS = { grid: colors.grid, baseline: colors.rule };
const FONT = { sans: "Geist", mono: "JetBrains Mono" };

const TYPES = ["line", "bar", "area", "scatter", "pie", "histogram", "heatmap"];
const KEYS = new Set(["type", "title", "subtitle", "source", "x", "y", "value", "series", "xLabel", "yLabel", "xType", "orientation", "stacked", "illustrative", "data"]);
function label(value, name, max = 180, required = false, redact = (text) => text) {
  if (value === undefined && !required) return undefined;
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\x00-\x1f]/.test(value)) throw new Error(`${name} must be plain text, at most ${max} characters`);
  if (redact(value) !== value) throw new Error(`${name} contains a secret`);
  return value.trim();
}
function validate(input, redact) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("a chart object is required");
  for (const k of Object.keys(input)) if (!KEYS.has(k)) throw new Error(`unsupported chart option: ${k}`);
  if (!TYPES.includes(input.type)) throw new Error(`type must be ${TYPES.join(", ")}`);
  const s = { ...input, title: label(input.title, "title", 100, true, redact), source: label(input.source, "source", 180, true, redact) };
  for (const k of ["subtitle", "xLabel", "yLabel"]) s[k] = label(input[k], k, 100, false, redact);
  for (const k of ["stacked", "illustrative"]) if (input[k] !== undefined && typeof input[k] !== "boolean") throw new Error(`${k} must be boolean`);
  if (input.orientation && !["horizontal", "vertical"].includes(input.orientation)) throw new Error("invalid orientation");
  if (input.xType && !["quantitative", "temporal", "ordinal"].includes(input.xType)) throw new Error("invalid xType");
  if (!Array.isArray(s.data) || !s.data.length || s.data.length > 1500) throw new Error("provide 1 to 1500 data rows; aggregate larger results first");
  const fields = [...new Set(s.data.flatMap((r) => r && typeof r === "object" && !Array.isArray(r) ? Object.keys(r) : []))];
  if (!fields.length || fields.length > 8 || fields.some((k) => !/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(k))) throw new Error("use at most eight simple column names");
  for (const row of s.data) {
    if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error("each data row must be an object");
    for (const v of Object.values(row)) {
      if (v !== null && typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") throw new Error("data cells must be primitive values or null");
      if (typeof v === "number" && (!Number.isFinite(v) || Math.abs(v) > 1e16)) throw new Error("data numbers must be finite and bounded");
      if (typeof v === "string") label(v, "data text", 100, true, redact);
    }
  }
  for (const k of ["x", "y", "value", "series"]) {
    if (s[k] !== undefined && (typeof s[k] !== "string" || !fields.includes(s[k]))) throw new Error(`${k} must name a data column`);
  }
  if (!s.x || (s.type !== "histogram" && !s.y) || (s.type === "heatmap" && !s.value)) throw new Error("x and y columns are required (histogram needs x; heatmap also needs value)");
  const numeric = [s.type === "histogram" || s.type === "scatter" ? s.x : null, s.type !== "heatmap" && s.type !== "histogram" ? s.y : null, s.value].filter(Boolean);
  for (const f of numeric) {
    if (!s.data.some((r) => typeof r[f] === "number")) throw new Error(`${f} needs numeric observations`);
    if (s.data.some((r) => r[f] != null && typeof r[f] !== "number")) throw new Error(`${f} must contain numbers or null`);
  }
  const groups = [...new Set(s.data.map((r) => r[s.type === "pie" ? s.x : s.series || s.x]).filter((v) => v != null))];
  if ((s.series || s.type === "pie") && groups.length > 8) throw new Error("use at most eight series or pie categories");
  if (s.series && s.data.some((r) => r[s.series] == null)) throw new Error("each row needs its series label");
  if (s.type === "pie" && (s.data.some((r) => r[s.y] < 0) || s.data.reduce((sum, r) => sum + (r[s.y] || 0), 0) <= 0)) throw new Error("pie values must be nonnegative with a positive total");
  if (s.xType === "temporal" && s.data.some((r) => r[s.x] != null && (typeof r[s.x] !== "string" || !/^\d{4}-\d\d-\d\d(?:T|$)/.test(r[s.x]) || !Number.isFinite(Date.parse(r[s.x]))))) throw new Error("temporal x values must be ISO dates");
  return s;
}


function spec(s) {
  const xt = s.xType || (["bar", "pie", "heatmap"].includes(s.type) ? "ordinal" : typeof s.data.find((r) => r[s.x] != null)?.[s.x] === "number" ? "quantitative" : "ordinal");
  const x = { field: s.x, type: xt, title: s.xLabel || s.x, axis: { labelLimit: 110, labelOverlap: true }, scale: { zero: false } };
  if (xt === "quantitative" && s.data.every((r) => r[s.x] == null || Number.isInteger(r[s.x]))) x.axis.tickMinStep = 1;
  const y = { field: s.y, type: "quantitative", title: s.yLabel || s.y, scale: { zero: ["bar", "area"].includes(s.type) }, stack: s.stacked ? "zero" : null };
  const encoding = { x, y };
  let mark = { type: s.type === "scatter" ? "point" : s.type, color: COLORS[0] };
  if (s.series) encoding.color = { field: s.series, type: "nominal", scale: { range: COLORS }, legend: { title: null, orient: "bottom", columns: 3, labelLimit: 160 } };
  if (s.type === "line") mark = { ...mark, point: true, strokeWidth: 2.5, invalid: "break-paths-show-domains" };
  if (s.type === "area") mark = { ...mark, opacity: 0.65, line: true, invalid: "break-paths-show-domains" };
  if (s.type === "scatter") mark = { ...mark, filled: true, opacity: 0.8, size: 65 };
  if (s.type === "bar") {
    delete x.scale;
    if (s.orientation === "horizontal") { encoding.x = { ...y, axis: { labelOverlap: true } }; encoding.y = { ...x }; }
    if (s.series && !s.stacked) encoding[s.orientation === "horizontal" ? "yOffset" : "xOffset"] = { field: s.series };
  }
  if (s.type === "pie") {
    delete encoding.x; delete encoding.y;
    encoding.theta = { field: s.y, type: "quantitative", stack: true };
    encoding.color = { field: s.x, type: "nominal", scale: { range: COLORS }, legend: { title: null, orient: "bottom", columns: 3 } };
    mark = { type: "arc", innerRadius: 60, stroke: colors.panel, strokeWidth: 2 };
  }
  if (s.type === "histogram") {
    mark = { type: "bar", color: COLORS[0] };
    encoding.x = { ...x, type: "quantitative", bin: { maxbins: 20 }, scale: { zero: false } };
    encoding.y = { aggregate: "count", type: "quantitative", title: s.yLabel || "Count" };
  }
  if (s.type === "heatmap") {
    mark = { type: "rect" };
    encoding.x = { ...x, type: "ordinal" }; delete encoding.x.scale;
    encoding.y = { field: s.y, type: "ordinal", title: s.yLabel || s.y };
    encoding.color = { field: s.value, type: "quantitative", scale: { range: ["#344675", "#f6a464"] }, legend: { title: s.value } };
  }
  return {
    width: 760, height: 344, padding: { left: 6, right: 12, top: 10, bottom: 6 }, background: SURFACE.plot,
    data: { values: s.data }, mark, encoding,
    // Only histogram null observations are omitted. Line gaps stay gaps.
    ...(s.type === "histogram" ? { transform: [{ filter: { field: s.x, valid: true } }] } : {}),
    config: chartConfig,
  };
}

const chartConfig = {
  font: FONT.sans, view: { fill: SURFACE.plot, stroke: null },
  axis: { labelColor: INK.secondary, labelFont: FONT.mono, titleColor: INK.secondary, titleFont: FONT.sans, titleFontWeight: 500,
    gridColor: AXIS.grid, domainColor: AXIS.baseline, tickColor: AXIS.baseline, labelFontSize: 11, titleFontSize: 11.5, titlePadding: 10 },
  axisX: { grid: false }, axisY: { domain: false, ticks: false, tickCount: 7 },
  legend: { labelColor: INK.primary, labelFont: FONT.sans, titleColor: INK.secondary, labelFontSize: 11.5, symbolType: "circle" },
  range: { category: COLORS },
};

async function draw(chartSpec, details, site) {
  const [vl, vega] = await Promise.all([import("vega-lite"), import("vega")]);
  const view = new vega.View(vega.parse(vl.compile(chartSpec).spec), { renderer: "none" });
  try {
    const plot = await view.toSVG();
    const plotWidth = Number(plot.match(/<svg[^>]*width="([\d.]+)"/)[1]);
    const plotHeight = Number(plot.match(/<svg[^>]*height="([\d.]+)"/)[1]);
    const subtitle = [details.subtitle, details.illustrative ? "Illustrative example, not live game data" : null].filter(Boolean).join(" · ");
    const svg = card({
      ...details, subtitle, site, width: Math.ceil(plotWidth) + 64, bodyHeight: Math.ceil(plotHeight),
      body: `<rect width="${plotWidth}" height="${plotHeight}" rx="7" fill="${colors.panel}"/>${plot}`,
    });
    const image = await png(svg);
    if (image.length > 8 * 1024 * 1024) throw new VisualInputError("The chart image is too large.");
    return { png: image, svg, title: details.title, rows: details.data.length,
      description: `${details.type} chart: ${details.title}. ${details.data.length} observations.`
        + (details.source ? ` Source: ${details.source}` : "") + (details.illustrative ? ". Illustrative example." : "") };
  } finally {
    view.finalize();
  }
}

async function render(checked, { site } = {}) {
  return draw(spec(checked), checked, site);
}

async function renderSimple(input) {
  const { title, subtitle, source, kind, labels, values, unit } = input;
  if (!["bar", "line"].includes(kind) || !Array.isArray(labels) || !Array.isArray(values) ||
      labels.length < 1 || labels.length > 24 || labels.length !== values.length ||
      labels.some((value) => typeof value !== "string" || value.length > 84) ||
      values.some((value) => typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > 1e15)) {
    throw new VisualInputError("Provide 1 to 24 labels and matching finite values for a bar or line chart.");
  }
  const clipped = labels.map((value) => [...value].length > 30 ? [...value].slice(0, 29).join("") + "…" : value);
  const rotate = clipped.some((value) => value.length * 7 > 710 / labels.length);
  const metric = unit || "Value";
  const data = values.map((value, i) => ({ index: i, value, metric }));
  const chartSpec = spec({ type: kind, x: "index", y: "value", data, yLabel: metric, xType: "ordinal" });
  chartSpec.encoding.x.axis = {
    title: null, labelLimit: 160, labelOverlap: false, labelAngle: rotate ? -45 : 0,
    labelExpr: `${JSON.stringify(clipped)}[datum.value]`,
  };
  chartSpec.encoding.color = {
    field: "metric", type: "nominal", scale: { range: [COLORS[0]] }, legend: { title: null, orient: "bottom", direction: "horizontal" },
  };
  return draw(chartSpec, { title, subtitle, source, type: kind, data });
}

module.exports = { TYPES, validate, spec, render, renderSimple };
