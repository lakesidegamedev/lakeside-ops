"use strict";

const { VisualInputError } = require("./input-error");

const { readFileSync } = require("node:fs");
const { layouts } = require("./index");

async function main() {
  const { tool, input } = JSON.parse(readFileSync(0, "utf8"));
  if (!Object.hasOwn(layouts, tool)) throw new VisualInputError("Unknown render tool.");
  const { png } = await layouts[tool](input);
  process.stdout.write(png);
}

main().catch((error) => {
  // Only validation messages authored by the renderer cross the sandbox.
  if (error instanceof VisualInputError) {
    process.stderr.write(error.message);
    process.exitCode = 2;
  } else {
    process.exitCode = 1;
  }
});
