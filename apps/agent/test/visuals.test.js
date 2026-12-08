"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const sharp = require("sharp");
const { renderMap, layouts, renderTable } = require("../lib/visuals");

test("world choropleth joins ISO-2 and ISO-3 codes, draws all country parts and projects overlays", async () => {
  const input = {
    title: "Website traffic", subtitle: "Browser page loads", unit: "Page loads", values: { USA: 1721, NG: 937, aus: 600, GF: 0 },
    points: [{ name: "Lagos & coast", longitude: 3.38, latitude: 6.52 }],
  };
  const rendered = await layouts.render_world_map(input);
  const metadata = await sharp(rendered.png).metadata();
  assert.equal(metadata.format, "png");
  assert.equal(metadata.width, 2304);
  assert.equal(metadata.density, 144);
  assert.ok(rendered.png.length < 512 * 1024);
  assert.equal(rendered.rows, 4);
  assert.match(rendered.svg, /United States.*Nigeria.*Australia.*French Guiana/s);
  assert.match(rendered.svg, /Lagos &amp; coast/);
  assert.match(rendered.svg, /data-country="GF"[^>]+fill="rgb\(/);
  const australia = [...rendered.svg.matchAll(/data-country="AU"[^>]+fill="([^"]+)"/g)];
  assert.equal(australia.length, 2);
  assert.ok(australia.every((match) => match[1] === australia[0][1] && match[1].startsWith("rgb(")));
  await assert.rejects(renderMap({ ...input, values: { US: 1, USA: 2 } }), /one value per country/);
  await assert.rejects(renderMap({ ...input, values: { ZZ: 1 } }), /supported ISO/);
});

test("point-only maps still fit local outlines, and tables escape text", async () => {
  const latitude = 51.5, longitude = -0.1;
  const map = await renderMap({ title: "Local map", points: [{ name: "London", latitude, longitude }],
    polygons: [[[-0.2, 51.4], [0.2, 51.4], [0.2, 51.6]]] });
  assert.match(map.svg, /<polygon.*London/s);
  const table = await renderTable({ title: "Counts", columns: ["Place", "Count"], rows: [["A & B", "1,023"]] });
  assert.match(table.svg, /A &amp; B/);
  assert.match(table.svg, /text-anchor="end"[^>]*>1,023/);
});
