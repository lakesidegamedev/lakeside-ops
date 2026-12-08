"use strict";

const { VisualInputError } = require("./input-error");

const chart = require("./chart");
const { renderTable: drawTable } = require("./table");

const string = (maxLength) => ({ type: "string", maxLength });
const title = { ...string(100), minLength: 1 };
const common = { title, subtitle: string(180), source: string(180) };
const number = (limit) => ({ type: "number", minimum: -limit, maximum: limit });
const object = (properties, required) => ({ type: "object", properties, required, additionalProperties: false });
const array = (items, maxItems, minItems = 0) => ({ type: "array", items, maxItems, minItems });
const position = {
  type: "array", prefixItems: [number(180), number(90)], minItems: 2, maxItems: 2,
};
const mapSchema = object({
  ...common, unit: string(42), mode: { type: "string", enum: ["world", "local"] },
  values: {
    type: "object", propertyNames: { pattern: "^[A-Za-z]{2,3}$" }, maxProperties: 250,
    additionalProperties: number(1e15), description: "Country values keyed by ISO-2 or ISO-3 codes.",
  },
  points: array(object({ name: string(42), longitude: number(180), latitude: number(90) }, ["name", "longitude", "latitude"]), 40),
  polygons: array(array(position, 800, 3), 12),
}, ["title"]);
const tableSchema = object({
  ...common, columns: array(string(42), 8, 1), rows: array(array(string(160), 8, 1), 30, 1),
}, ["title", "columns", "rows"]);

function checkText(input, unitLength = 0) {
  if (!input || typeof input.title !== "string" || !input.title.trim()) throw new VisualInputError("Provide a title.");
  const limits = { title: 100, subtitle: 180, source: 180, unit: unitLength };
  for (const [field, limit] of Object.entries(limits)) {
    const value = input[field];
    if (value !== undefined && (typeof value !== "string" || [...value].length > limit)) {
      throw new VisualInputError(`Use plain text within the length limit for ${field}.`);
    }
  }
}

async function renderChart(input) {
  checkText(input, 42);
  return chart.renderSimple(input);
}

async function renderMap(input, options) {
  checkText(input, 42);
  return require("./map").renderMap(input, options);
}

async function renderTable(input) {
  checkText(input);
  return drawTable(input);
}

const layouts = {
  render_chart: renderChart,
  render_table: renderTable,
  render_map: renderMap,
  render_world_map: (input) => renderMap(input, { forceWorld: true }),
};

module.exports = { chart, renderChart, renderMap, renderTable, layouts, mapSchema, tableSchema };
