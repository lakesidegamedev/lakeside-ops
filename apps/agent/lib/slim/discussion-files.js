"use strict";

const MAX_BYTES = 16 * 1024;
const CDN_HOSTS = new Set(["cdn.discordapp.com", "media.discordapp.net"]);

function textFiles(attachments) {
  return (attachments || []).filter(file => /\.(?:md|markdown|txt|diff|patch)$/i.test(file.filename || ""));
}

async function download(file, max, fetchFile) {
  const url = new URL(file.url);
  if (url.protocol !== "https:" || !CDN_HOSTS.has(url.hostname) || url.port ||
      url.username || url.password || !url.pathname.startsWith("/attachments/") ||
      !Number.isSafeInteger(file.size) || file.size < 1 || file.size > max) {
    throw new Error("Attachment is unavailable or exceeds the size limit.");
  }
  const response = await fetchFile(url, { signal: AbortSignal.timeout(7000), redirect: "error" });
  if (!response.ok || !response.body) throw new Error("Discord did not return the attachment.");
  const parts = [];
  let size = 0;
  for await (const part of response.body) {
    size += part.length;
    if (size > max) throw new Error("Attachment exceeds its size limit.");
    parts.push(part);
  }
  return Buffer.concat(parts, size);
}

async function readDiscussionFile(file, fetchFile = fetch) {
  return new TextDecoder("utf-8", { fatal: true }).decode(await download(file, MAX_BYTES, fetchFile));
}

function discussionImages(files) {
  return (files || []).filter(file => /^image\/(?:png|jpeg|webp|gif)$/.test(file.content_type || "") || /\.(?:png|jpe?g|webp|gif)$/i.test(file.filename || "")).slice(0, 6);
}
function imageTool(files, check, name = "ticket_screenshot") {
  return {
    name, description: "See an image from the original developer request or its quoted message by number (starting at 1).",
    input_schema: { type: "object", properties: { number: { type: "integer", minimum: 1, maximum: files.length } }, required: ["number"] },
    async handler({ number }) {
      await check();
      if (!Number.isInteger(number) || !files[number-1]) throw new Error("Unknown image number.");
      const bytes = await download(files[number-1], 6 * 1024 * 1024, fetch);
      const png = await require("sharp")(bytes, { limitInputPixels: 24000000 }).resize({width:1600,height:1600,fit:"inside",withoutEnlargement:true}).png().toBuffer();
      return { number, image: { media_type: "image/png", data: png.toString("base64") } };
    },
  };
}

module.exports = { textFiles, readDiscussionFile, discussionImages, imageTool };
