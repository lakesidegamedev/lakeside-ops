// Charts drawn as SVG at the size they are shown. The latest value is written
// out, the pointer reads any other, and the axes stay out of the way.
import { h, svg } from "./dom.js";
import { icon } from "./icons.js";
import { calm } from "./motion.js";
import { figure } from "./text.js";

const ink = (index, chart, tint) => (chart.series.length === 1 && tint ? tint : `var(--series-${index + 1})`);

/** A curve that never swings past its own points, like the phone's. */
function curve(points) {
  if (points.length < 3) return points.map(([x, y], i) => `${i ? "L" : "M"}${x} ${y}`).join("");
  const slopes = points.slice(1).map(([x, y], i) => (y - points[i][1]) / (x - points[i][0]));
  const bend = points.map((_, i) => {
    if (i === 0) return slopes[0];
    if (i === points.length - 1) return slopes.at(-1);
    const a = slopes[i - 1], b = slopes[i];
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  });
  let path = `M${points[0][0]} ${points[0][1]}`;
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1], [x1, y1] = points[i], third = (x1 - x0) / 3;
    path += `C${x0 + third} ${y0 + bend[i - 1] * third} ${x1 - third} ${y1 - bend[i] * third} ${x1} ${y1}`;
  }
  return path;
}

/** Round values for the lines across, about `count` of them. */
function marks(low, high, count = 3) {
  const rough = (high - low) / count;
  if (!(rough > 0)) return [low];
  const unit = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * unit).find((s) => s >= rough * 0.9);
  const out = [];
  for (let value = Math.ceil(low / step) * step; value <= high + step * 1e-6; value += step) out.push(Math.abs(value) < step * 1e-6 ? 0 : value);
  return out;
}

/** At most four names along the bottom, always with both ends. */
function ticks(chart) {
  const last = chart.x.length - 1;
  if (last <= 3) return chart.x.map((_, i) => i);
  const steps = Math.max(...chart.x.map((x) => x.length)) > 6 ? 2 : 3;
  return Array.from({ length: steps + 1 }, (_, i) => Math.round((i / steps) * last));
}

function scale(chart, bars) {
  const values = chart.series.flatMap((s) => s.values).filter((v) => v != null);
  if (chart.target != null) values.push(chart.target);
  const low = Math.min(...values), high = Math.max(...values);
  if (bars || chart.kind === "area") return [Math.min(0, low * (low < 0 ? 1.08 : 1)), Math.max(high * 1.08, 1e-9)];
  const pad = high > low ? (high - low) * 0.14 : Math.max(Math.abs(high) * 0.1, 1);
  return [low >= 0 ? Math.max(0, low - pad) : low - pad, high + pad];
}

/** Which end of the goal line has room for its name. */
function clearStart(chart) {
  if (chart.x.length < 3) return true;
  const edge = Math.max(1, Math.floor(chart.x.length / 3));
  const gap = (from, to) => Math.min(...chart.series.flatMap((s) => s.values.slice(from, to).filter((v) => v != null).map((v) => Math.abs(v - chart.target))), 1e18);
  return gap(0, edge) >= gap(chart.x.length - edge);
}

let serial = 0;
function plot(chart, width, height, { tint, axes = true, focus = null, live = false }) {
  const bars = chart.kind === "bar", [low, high] = scale(chart, bars);
  const lines = axes ? marks(low, high) : [];
  const right = axes ? Math.max(...lines.map((v) => figure(v, chart.unit).length)) * 6.4 + 10 : 6, bottom = axes ? 20 : 6, top = axes ? 8 : 10;
  const w = width - right, ht = height - bottom - top, count = chart.x.length;
  const y = (v) => top + ht - ((v - low) / (high - low || 1)) * ht;
  const x = bars ? (i) => ((i + 0.5) / count) * w : (i) => 4 + (i / Math.max(1, count - 1)) * (w - 8);
  const root = svg("svg", { width, height, viewBox: `0 0 ${width} ${height}`, class: "plot", role: "img" });
  for (const value of lines) root.append(svg("line", { x1: 0, x2: w, y1: y(value), y2: y(value), class: "grid" }), svg("text", { x: width, y: y(value) + 4, "text-anchor": "end", class: "tick" }, document.createTextNode(figure(value, chart.unit))));
  if (axes) for (const i of bars && count <= 8 ? chart.x.map((_, i) => i) : ticks(chart)) {
    const anchor = bars ? "middle" : i === 0 ? "start" : i === count - 1 ? "end" : "middle";
    root.append(svg("text", { x: bars ? x(i) : i === 0 ? 0 : i === count - 1 ? w : x(i), y: height - 4, "text-anchor": anchor, class: "tick" }, document.createTextNode(chart.x[i])));
  }
  if (bars) {
    const each = Math.min(chart.series.length > 1 ? 18 : 24, (w / count) * 0.72 / chart.series.length), group = each * chart.series.length + 2 * (chart.series.length - 1);
    chart.series.forEach((s, n) => s.values.forEach((value, i) => {
      if (value == null) return;
      const a = y(Math.max(value, 0)), b = y(Math.min(value, 0)), left = x(i) - group / 2 + n * (each + 2), r = Math.min(4, each / 2, Math.abs(b - a));
      root.append(svg("path", { d: `M${left} ${b}V${a + r}Q${left} ${a} ${left + r} ${a}H${left + each - r}Q${left + each} ${a} ${left + each} ${a + r}V${b}Z`, fill: ink(n, chart, tint), opacity: focus == null || focus === i ? 1 : 0.4 }));
      if (chart.series.length === 1 && count <= 6 && focus == null && axes) root.append(svg("text", { x: x(i), y: a - 5, "text-anchor": "middle", class: "tick strong" }, document.createTextNode(figure(value, chart.unit))));
    }));
  } else chart.series.forEach((s, n) => {
    // A missing value is a gap, never a made up point.
    const pieces = [[]];
    s.values.forEach((value, i) => { if (value == null) { if (pieces.at(-1).length) pieces.push([]); } else pieces.at(-1).push([x(i), y(value)]); });
    for (const piece of pieces.filter((p) => p.length)) {
      const path = curve(piece);
      if (chart.kind === "area" && chart.series.length === 1 && piece.length > 1) {
        const id = `fade${++serial}`;
        const fade = svg("linearGradient", { id, x1: 0, y1: 0, x2: 0, y2: 1 }, svg("stop", { offset: 0, "stop-color": ink(n, chart, tint), "stop-opacity": 0.3 }), svg("stop", { offset: 1, "stop-color": ink(n, chart, tint), "stop-opacity": 0.01 }));
        root.append(svg("defs", {}, fade), svg("path", { d: `${path}L${piece.at(-1)[0]} ${top + ht}L${piece[0][0]} ${top + ht}Z`, fill: `url(#${id})` }));
      }
      if (piece.length > 1) root.append(svg("path", { d: path, fill: "none", stroke: ink(n, chart, tint), "stroke-width": 2.2, "stroke-linecap": "round", "stroke-linejoin": "round" }));
    }
  });
  if (chart.target != null) {
    const start = clearStart(chart);
    root.append(svg("line", { x1: 0, x2: w, y1: y(chart.target), y2: y(chart.target), class: "goal" }));
    if (axes) root.append(svg("text", { x: start ? 0 : w, y: y(chart.target) - 5, "text-anchor": start ? "start" : "end", class: "tick" }, document.createTextNode("Goal " + figure(chart.target, chart.unit))));
  }
  if (!bars) {
    const at = focus ?? count - 1;
    if (focus != null) root.append(svg("line", { x1: x(at), x2: x(at), y1: top, y2: top + ht, class: "cursor" }));
    chart.series.forEach((s, n) => {
      if (s.values[at] == null) return;
      const color = ink(n, chart, tint), cx = x(at), cy = y(s.values[at]);
      if (live) root.append(svg("circle", { cx, cy, r: 4.5, fill: color, class: "ripple" }));
      root.append(svg("circle", { cx, cy, r: live ? 4 : 4.6, fill: color }));
      if (live) root.append(svg("circle", { cx, cy, r: 1.5, fill: "white", opacity: 0.85 }));
    });
  }
  root.setAttribute("aria-label", spoken(chart));
  return { root, at: (px) => Math.min(count - 1, Math.max(0, bars ? Math.floor((px / w) * count) : Math.round(((px - 4) / (w - 8)) * (count - 1)))) };
}

const spoken = (chart) => `${chart.title}. ` + chart.series.map((s) => (chart.series.length > 1 ? s.name + ": " : "") + chart.x.map((x, i) => s.values[i] != null && `${x} ${figure(s.values[i], chart.unit)}`).filter(Boolean).slice(0, 12).join(", ")).join(". ");

function donut(chart, tint, size) {
  const values = chart.series[0].values, total = values.reduce((a, b) => a + b, 0), r = 40, around = 2 * Math.PI * r;
  const shade = (i) => 1 - i * (0.76 / Math.max(1, values.length - 1));
  let from = 0;
  const rings = values.map((value, i) => {
    const part = (value / total) * around, gap = values.length > 1 ? 1.6 : 0;
    const arc = svg("circle", { cx: 50, cy: 50, r, fill: "none", stroke: ink(0, chart, tint), "stroke-width": 16, opacity: shade(i), "stroke-dasharray": `${Math.max(0, part - gap)} ${around}`, "stroke-dashoffset": -from, transform: "rotate(-90 50 50)" });
    from += part;
    return arc;
  });
  return h("div.donut", null, svg("svg", { width: size, height: size, viewBox: "0 0 100 100", role: "img", "aria-label": spoken(chart) }, rings),
    h("div.grow", null, chart.x.map((name, i) => h("div.part", null, h("i", { style: { background: ink(0, chart, tint), opacity: shade(i) } }), h("span.grow", null, name), h("b.number", null, !chart.unit || chart.unit === "%" ? Math.round((values[i] / total) * 100) + "%" : figure(values[i], chart.unit))))));
}

function rows(chart, tint) {
  const top = Math.max(...chart.series.flatMap((s) => s.values.map((v) => Math.abs(v ?? 0))), 1e-9);
  return h("div.bars", null, chart.x.map((name, i) => h("div", null,
    h("div.bar-name", null, h("span", null, name), chart.series.length === 1 && chart.series[0].values[i] != null && h("b.number", null, figure(chart.series[0].values[i], chart.unit))),
    chart.series.map((s, n) => s.values[i] != null && h("div.bar", null, h("span.track", null, h("i", { style: { background: ink(n, chart, tint), transform: `scaleX(${Math.max(0.006, Math.abs(s.values[i]) / top)})` } })), chart.series.length > 1 && h("small.number.muted", null, figure(s.values[i], chart.unit)))))));
}

const legend = (chart) => h("div.legend", null, chart.series.map((s, i) => h("span", null, h("i", { style: { background: `var(--series-${i + 1})` } }), s.name)));
const inRows = (chart) => chart.kind === "bar" && (chart.horizontal || (chart.series.length === 1 && chart.x.length > 3 && Math.max(...chart.x.map((x) => x.length)) > 7));

/** Keeps a plot as wide as the space it is given. */
function fitted(chart, height, options) {
  const holder = h("div.plot-holder", { style: { height: height + "px" } });
  let width = 0, focus = null, made = null;
  const draw = () => { if (width < 40) return; made = plot(chart, width, height, { ...options, focus }); holder.replaceChildren(made.root); };
  const observer = new ResizeObserver(([entry]) => {
    if (!holder.isConnected) { observer.disconnect(); return; }
    const next = Math.round(entry.contentRect.width);
    if (next !== width) { width = next; draw(); }
  });
  observer.observe(holder);
  holder.point = (next) => { if (next !== focus) { focus = next; draw(); } };
  holder.at = (px) => made?.at(px) ?? null;
  holder.disconnect = () => observer.disconnect();
  return holder;
}

/** Drawn inside a widget: no card of its own, one colour, nothing to touch. */
export function embedded(chart, tint, height, axes) {
  const inside = chart.kind === "donut" ? donut(chart, tint, 92) : inRows(chart) ? rows(chart, tint) : fitted(chart, height, { tint, axes, live: chart.kind !== "bar" });
  return h("div.embedded" + (calm() ? ".still" : ""), null, inside, axes && chart.kind !== "donut" && chart.series.length > 1 && legend(chart));
}

export function chartCard(chart) {
  const values = h("div.chart-now.number"), body = h("div.chart-body");
  let table = false;
  const lines = chart.kind === "line" || chart.kind === "area";
  const read = (focus) => {
    const at = focus ?? chart.x.length - 1;
    values.hidden = !lines && focus == null;
    if (values.hidden) return;
    values.replaceChildren(...chart.series.flatMap((s, i) => s.values[at] == null ? [] : [chart.series.length > 1 ? h("i", { style: { background: `var(--series-${i + 1})` } }) : "", h(chart.series.length > 1 ? "b" : "strong", null, figure(s.values[at], chart.unit))]), h("span.muted", null, chart.x[at]));
  };
  const flip = h("button.mini", { "aria-label": "Show values", title: "Show values", onclick: () => { table = !table; flip.replaceChildren(icon(table ? "chart" : "list", 14)); flip.title = table ? "Show chart" : "Show values"; flip.setAttribute("aria-label", flip.title); draw(); } }, icon("list", 14));
  const draw = () => {
    if (table) {
      body.replaceChildren(h("div.values", null, chart.series.length > 1 && h("div.values-row.head", null, h("span.grow"), chart.series.map((s) => h("span", null, s.name))), chart.x.map((x, i) => h("div.values-row", null, h("span.grow", null, x), chart.series.map((s) => h("span.number", null, s.values[i] == null ? "No data" : figure(s.values[i], chart.unit)))))));
      return;
    }
    if (chart.kind === "donut") return void body.replaceChildren(donut(chart, null, 122));
    if (inRows(chart)) return void body.replaceChildren(rows(chart), chart.series.length > 1 ? legend(chart) : "");
    const holder = fitted(chart, lines ? 168 : 178, { axes: true });
    holder.onpointermove = (event) => { const at = holder.at(event.clientX - holder.getBoundingClientRect().left); holder.point(at); read(at); };
    holder.onpointerleave = () => { holder.point(null); read(null); };
    body.replaceChildren(holder, chart.series.length > 1 ? legend(chart) : "");
  };
  read(null);
  draw();
  return h("div.card.chart", null, h("div.chart-head", null, h("div.grow", null, chart.title && h("div.sub.muted", null, chart.title), values), flip), body, chart.note && h("p.foot.muted", null, chart.note));
}

export function statsCard(stats) {
  return h("div.stats", null, stats.map((stat) => h("div.card.stat", null, h("div.foot.muted", null, stat.label), h("div.stat-line.number", null, h("strong", null, stat.value), stat.change && h("span", { "data-good": stat.good == null ? null : String(stat.good) }, stat.change)))));
}
