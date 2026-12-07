"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const preview = require("../operator/preview");
const { createSandbox } = require("../operator/sandbox");

// Each render gets an empty workspace, including when two tickets render concurrently.
function designPreviewTool(stage) {
  return {
    name: "render_preview",
    description: "Draw a proposed interface when someone asks to see a design. Supply self-contained HTML and inline CSS for 960 by 610 pixels. Use example values, fit the design in the frame, and inspect the returned image before posting. The renderer labels it as a preview. No scripts, remote assets or signed-in data.",
    input_schema: { type: "object", properties: { html: { type: "string", minLength: 10, maxLength: preview.MAX_HTML } }, required: ["html"], additionalProperties: false },
    handler: async ({ html }) => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "keir-design-"));
      try {
        const { png } = await preview.render({ sandbox: createSandbox(root), jobId: crypto.randomBytes(6).toString("hex"), html });
        const image = { data: png.toString("base64"), media_type: "image/png" };
        stage(image);
        return { staged: true, image };
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  };
}

module.exports = { designPreviewTool };
