// Bundles the window's own files into dist. `--harness` also swaps the native
// bridge for one that talks to the sample server, so the window runs in a browser.
import { build } from "esbuild";
import { cp, mkdir, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const harness = process.argv.includes("--harness");
const out = path.join(root, harness ? "dev/out" : "dist");
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await build({
  entryPoints: { main: path.join(root, "ui/js/main.js"), quick: path.join(root, "ui/js/quick.js"), app: path.join(root, "ui/css/app.css") },
  outdir: out, bundle: true, splitting: true, format: "esm", minify: !harness, target: ["chrome113", "safari17"], logLevel: "warning",
  external: ["logos/*"],
  define: { HARNESS: String(harness) },
  alias: harness ? { "#native": path.join(root, "dev/native.js") } : { "#native": path.join(root, "ui/js/native.js") }
});
await cp(path.join(root, "ui/js/ear.js"), path.join(out, "ear.js"));
for (const name of ["index.html", "quick.html", "logos"]) await cp(path.join(root, "ui", name), path.join(out, name), { recursive: true });
