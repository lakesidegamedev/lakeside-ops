"use strict";

const { VisualInputError } = require("./input-error");

const atlas = require("world-atlas/countries-50m.json");
const territoryAtlas = require("@rembish/iso-topojson");
const { feature } = require("topojson-client");
const iso = require("i18n-iso-countries");
const { colors, fonts, text, textWidth, card, png } = require("./theme");

const countryNames = new Intl.DisplayNames(["en"], { type: "region" });
const number = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumSignificantDigits: 3 });
const ramp = ["#4c5780", "#6a6492", "#ac758a", "#e69067", "#ffd08b"];
const missing = "#263955";
const world = feature(atlas, atlas.objects.countries);
const atlasCodes = new Map(world.features.map((country) => [
  country,
  country.properties.name === "Kosovo" ? "XK" : iso.numericToAlpha2(country.id),
]));
const atlasCountryCodes = new Set(atlasCodes.values());
const territories = new Map(feature(territoryAtlas, territoryAtlas.objects.merged).features.map((country) => [
  country.properties.iso_a2, country,
]));
const basemap = "Natural Earth";
const supplementalBasemap = "Natural Earth and @rembish/iso-topojson (CC BY 4.0)";
const finite = (value, limit) => typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= limit;

function isCoordinate(longitude, latitude) {
  return finite(longitude, 180) && finite(latitude, 90);
}

function countryValues(values) {
  if (!values || typeof values !== "object" || Array.isArray(values) || Object.keys(values).length > 250) {
    throw new VisualInputError("Provide a country-code object with up to 250 numeric values.");
  }
  const countries = new Map();
  for (const [key, value] of Object.entries(values)) {
    const code = key.trim().toUpperCase();
    if (!/^[A-Z]{2,3}$/.test(code)) throw new VisualInputError("Use ISO-2 or ISO-3 country codes.");
    const alpha2 = code === "XKX" ? "XK" : iso.alpha3ToAlpha2(code) || (iso.alpha2ToNumeric(code) ? code : null);
    if ((!atlasCountryCodes.has(alpha2) && !territories.has(alpha2)) || !finite(value, 1e15)) {
      throw new VisualInputError("Use supported ISO-2 or ISO-3 country codes and finite numeric values.");
    }
    if (countries.has(alpha2)) throw new VisualInputError("Provide only one value per country.");
    countries.set(alpha2, { code: alpha2, value });
  }
  return countries;
}

function markers(points, project, width) {
  const labels = [];
  const pins = points.map(({ longitude, latitude, name }) => {
    const [x, y] = project([longitude, latitude]);
    if (name) {
      const labelWidth = textWidth(name, 13);
      const left = x + labelWidth + 18 > width;
      const labelX = x + (left ? -11 : 11);
      const label = text(labelX, y + 4, name, { size: 13, weight: 600, anchor: left ? "end" : "start" });
      labels.push(label.replace("<text ", `<text paint-order="stroke" stroke="${colors.ground}" stroke-width="3" `));
    }
    return `<circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="4.3" fill="#87e2d7" stroke="${colors.ground}" stroke-width="1.5"/>`;
  });
  return pins.join("") + labels.join("");
}

function outlineLocal(points, polygons) {
  const width = 864;
  const height = 432;
  const positions = points.map(({ longitude, latitude }) => [longitude, latitude]).concat(polygons.flat());
  const longitude = positions.map(([lon]) => lon);
  const latitude = positions.map(([, lat]) => lat);
  const west = Math.min(...longitude), east = Math.max(...longitude);
  const south = Math.min(...latitude), north = Math.max(...latitude);
  const scale = Math.min(720 / Math.max(0.002, east - west), 326 / Math.max(0.002, north - south));
  const project = ([lon, lat]) => [width / 2 + (lon - (west + east) / 2) * scale, height / 2 - (lat - (south + north) / 2) * scale];
  const outlines = polygons.map((ring) => {
    const coords = ring.map((point) => project(point).map((value) => value.toFixed(2)).join(",")).join(" ");
    return `<polygon points="${coords}" fill="#243f58" stroke="${colors.water}" stroke-width="1.3"/>`;
  });
  const body = `<defs><pattern id="grid" width="48" height="48" patternUnits="userSpaceOnUse"><path d="M0 48V0H48" stroke="${colors.grid}" fill="none"/></pattern></defs>`
    + `<rect width="${width}" height="${height}" rx="7" fill="${colors.panel}"/><rect width="${width}" height="${height}" rx="7" fill="url(#grid)"/>`
    + outlines.join("") + markers(points, project, width);
  return { body, width, bodyHeight: height };
}

function valueText(value) {
  if (value !== 0 && Math.abs(value) < 0.01) return value.toPrecision(3);
  return Math.abs(value) >= 1e8 ? compact.format(value) : number.format(value);
}

function valueScale(values) {
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values);
  const position = (value) => high === low ? 0.5 : (value - low) / (high - low);
  const fill = (value) => {
    const phase = position(value) * (ramp.length - 1);
    const start = Math.floor(phase);
    const end = Math.min(start + 1, ramp.length - 1);
    const rgb = [1, 3, 5].map((i) => {
      const from = parseInt(ramp[start].slice(i, i + 2), 16);
      const to = parseInt(ramp[end].slice(i, i + 2), 16);
      return Math.round(from + (to - from) * (phase - start));
    });
    return `rgb(${rgb.join(",")})`;
  };
  return { low, high, position, fill };
}

function legend(scale, unit, points) {
  const x = 25, y = 455, width = 289;
  const stops = ramp.map((color, i) => `<stop offset="${i / (ramp.length - 1)}" stop-color="${color}"/>`).join("");
  const values = scale.low === scale.high ? [scale.low] : [scale.low, scale.low / 2 + scale.high / 2, scale.high];
  const ticks = values.map((value, i) => {
    const fraction = scale.position(value);
    const anchor = i === 0 && values.length > 1 ? "start" : i === 2 ? "end" : "middle";
    const label = value !== 0 && Math.abs(value) < 0.01 ? value.toPrecision(2) : compact.format(value);
    return text(x + width * fraction, y + 51, label, { size: 13, color: colors.secondary, font: fonts.mono, anchor });
  });
  const swatch = (left, color, label) => `<rect x="${left}" y="${y + 22}" width="12" height="12" rx="2" fill="${color}"/>`
    + text(left + 20, y + 33, label, { size: 13, color: colors.secondary });
  return `<defs><linearGradient id="country-ramp">${stops}</linearGradient></defs>`
    + text(x, y + 10, unit || "Value", { size: 13, weight: 600, color: colors.ink })
    + `<rect x="${x}" y="${y + 21}" width="${width}" height="10" rx="5" fill="${values.length === 1 ? scale.fill(0) : "url(#country-ramp)"}"/>`
    + ticks.join("") + swatch(354, missing, "No data") + (points.length ? swatch(457, "#87e2d7", "Point overlay") : "");
}

function ranking(countries, scale, left, height) {
  const width = 245;
  const top = [...countries.values()].sort((a, b) => b.value - a.value || a.code.localeCompare(b.code)).slice(0, 6);
  const rows = top.map(({ code, value }, i) => {
    const y = 94 + i * 65;
    const name = code === "XK" ? "Kosovo" : countryNames.of(code);
    const label = textWidth(name, 15) > 176 ? code : name;
    return `<path d="M18 ${y + 30}H${width - 18}" stroke="${colors.rule}"/><circle cx="23" cy="${y - 5}" r="4.5" fill="${scale.fill(value)}"/>`
      + text(37, y, label, { size: 15, weight: 600 })
      + text(37, y + 21, code, { size: 11, color: colors.muted, font: fonts.mono, spacing: 0.6 })
      + text(width - 18, y + 21, valueText(value), { size: 16, color: colors.brass, font: fonts.mono, anchor: "end" });
  });
  return `<g transform="translate(${left} 0)"><rect width="${width}" height="${height}" rx="7" fill="${colors.panel}" stroke="${colors.rule}"/>`
    + text(18, 30, "TOP COUNTRIES", { size: 11, color: colors.water, weight: 700, spacing: 1.8 })
    + text(18, 51, `${number.format(countries.size)} countries with data`, { size: 13, color: colors.muted })
    + rows.join("") + "</g>";
}

async function outlineWorld(countries, points, polygons, unit) {
  const { geoArea, geoEqualEarth, geoGraticule10, geoPath } = await import("d3-geo");
  const width = countries.size ? 1088 : 936;
  const panel = countries.size ? width - 263 : width;
  const bodyHeight = 524;
  const projection = geoEqualEarth().fitExtent([[19, 13], [panel - 19, countries.size ? 443 : 511]], { type: "Sphere" });
  const path = geoPath(projection).digits(2);
  const scale = valueScale([...countries.values()].map(({ value }) => value));
  const extras = [...countries.keys()].filter((code) => !atlasCountryCodes.has(code)).map((code) => territories.get(code));
  const dots = [];
  const paths = [...world.features, ...extras].map((country) => {
    const code = atlasCodes.get(country) || country.properties.iso_a2;
    const metric = countries.get(code);
    const fill = metric ? scale.fill(metric.value) : missing;
    const geometry = path(country);
    if (metric && country.properties.name !== "Ashmore and Cartier Is." && path.area(country) < 26) {
      const [x, y] = path.centroid(country);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        dots.push(`<circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="3.7" fill="${fill}" stroke="${colors.ground}" stroke-width="0.7"/>`);
      }
    }
    return `<path${code ? ` data-country="${code}"` : ""} d="${geometry || ""}" fill="${fill}" stroke="#142239" stroke-width="0.46"/>`;
  });
  const custom = polygons.map((ring) => {
    const closed = [...ring, ring[0]];
    const polygon = { type: "Polygon", coordinates: [closed] };
    if (geoArea(polygon) > 2 * Math.PI) closed.reverse();
    return `<path d="${path(polygon)}" fill="#87e2d7" fill-opacity="0.15" stroke="#87e2d7" stroke-width="1.25"/>`;
  });
  const body = `<rect width="${panel}" height="${bodyHeight}" rx="7" fill="#142139" stroke="${colors.rule}"/>`
    + `<path d="${path({ type: "Sphere" })}" fill="#1a2945" stroke="${colors.rule}" stroke-width="0.8"/>`
    + `<path d="${path(geoGraticule10())}" fill="none" stroke="#344764" stroke-width="0.45" stroke-opacity="0.65"/>`
    + paths.join("") + dots.join("") + custom.join("") + markers(points, projection, panel)
    + (countries.size ? legend(scale, unit, points) + ranking(countries, scale, panel + 18, bodyHeight) : "");
  return { body, width, bodyHeight, attribution: extras.length ? supplementalBasemap : basemap };
}

async function renderMap(input, { forceWorld = false } = {}) {
  const { title, subtitle, source, unit, values = {}, points = [], polygons = [], mode } = input;
  const countries = countryValues(values);
  if (!Array.isArray(points) || points.length > 40 || points.some((point) =>
    !point || !isCoordinate(point.longitude, point.latitude) || typeof point.name !== "string" || point.name.length > 84) ||
    !Array.isArray(polygons) || polygons.length > 12 || polygons.some((ring) =>
      !Array.isArray(ring) || ring.length < 3 || ring.length > 800 || ring.some((point) =>
        !Array.isArray(point) || point.length !== 2 || !isCoordinate(...point)))) {
    throw new VisualInputError("Use valid longitude/latitude pairs for map points and outlines.");
  }
  if (mode !== undefined && !["local", "world"].includes(mode)) throw new VisualInputError("Use local or world map mode.");
  if (mode === "local" && (forceWorld || countries.size)) throw new VisualInputError("Country values require world map mode.");
  const isWorld = forceWorld || mode === "world" || countries.size > 0;
  if (!isWorld && !points.length && !polygons.length) throw new VisualInputError("Provide country values, points, or outline polygons.");
  const { body, width, bodyHeight, attribution } = isWorld ? await outlineWorld(countries, points, polygons, unit) : outlineLocal(points, polygons);
  const svg = card({ title, subtitle, source: [source, attribution].filter(Boolean).join(" · "), width: width + 64, bodyHeight, body });
  return { png: await png(svg, { palette: true, dither: 0 }), svg, title, rows: countries.size,
    description: `${isWorld ? "World map" : "Map"}: ${title}. ${countries.size} countries with values, ${points.length} point overlays.` };
}

module.exports = { renderMap };
