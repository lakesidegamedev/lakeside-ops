# Lakeside visual rendering

Andy’s `staff_visuals` stdio MCP and Keir’s gameplay tools share the Node module in `apps/agent/lib/visuals`. It returns high-DPI PNG bytes, accessible descriptions and SVG from plain data. It requires no network at render time.

## Calling the renderer

```js
const visuals = require("/opt/lakeside-visuals/current/lib/visuals");
const { png } = await visuals.renderMap({
  title: "Website traffic by country",
  subtitle: "Seven-day browser page loads",
  source: "Cloudflare Web Analytics",
  unit: "Page loads",
  values: { USA: 1721, NG: 937, IL: 600, BRA: 290 },
  points: [{ name: "Lagos", longitude: 3.38, latitude: 6.52 }],
});
```

- `render_map` defaults to the world when given `values`. Country codes can be ISO-2 or ISO-3, including mixed case. Supply one finite value per country. Missing values use the “No data” swatch. Numeric zero is a value.
- Point and outline inputs without country values use a local, fitted map. Set `mode: "world"` or call `render_world_map` to show the whole world without values. Polygon coordinates are `[longitude, latitude]`.
- `renderChart({ title, kind, labels, values, unit, subtitle, source })` is the lightweight bar/line interface. Keir’s existing chart interface retains the seven Vega chart types and CSV export.
- `renderTable({ title, columns, rows, subtitle, source })` accepts up to eight columns and 30 rows of text cells. Numeric columns are right-aligned.
- Andy’s MCP returns a `MEDIA:` path in `/var/lib/hermes-staff/cache/images`. Keir stages one attachment for its checked gameplay answer using its existing public-data gate.

The world projection uses [D3 Equal Earth](https://d3js.org/d3-geo/cylindrical) and bundled [Natural Earth / world-atlas](https://github.com/topojson/world-atlas) geography. Coverage for separately coded territories uses [ISO TopoJSON](https://github.com/rembish/iso-topojson) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The map reprojects and styles these sources and adds symbols for small places.

## Host installation and rollback

1. Stage `apps/agent/package.json`, `package-lock.json` and `lib/visuals/` under a root-owned versioned directory in `/opt/lakeside-visuals/releases/`. Run `npm ci --omit=dev --ignore-scripts` there and check that `require("sharp")` loads. The lockfile provides the geometry and all renderer dependencies.
2. Point `/opt/lakeside-visuals/current` at the staged release. Install `mcp_server.py` and `browser.cjs` in the existing `/opt/hermes-staff-tools/visuals/` directory. Preserve that directory’s Chromium bundle and both Hermes developer profile registrations. The MCP launches structured rendering inside the existing network-isolated Bubblewrap layout with the package mounted read-only.
3. Set `KEIR_VISUALS_MODULE=/opt/lakeside-visuals/current/lib/visuals` in the Keir Slim service environment. Deploy the companion Keir source through the Slim release workflow. Without that setting, a standalone install resolves the same module from its own source tree.
4. Restart each consumer to load the new code. Check MCP tool discovery, a valid cached PNG from Andy’s service sandbox, and the Keir gameplay attachment tests. To roll back, restore the previous package and Keir release pointers, restore the previously installed Andy adapter files, and restart the affected services.
