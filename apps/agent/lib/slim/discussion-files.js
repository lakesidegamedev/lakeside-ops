"use strict";

const MAX_BYTES = 16 * 1024;
const CDN_HOSTS = new Set(["cdn.discordapp.com", "media.discordapp.net"]);

function textFiles(attachments) {
  return (attachments || []).filter(file => /\.(?:md|markdown|txt|diff|patch)$/i.test(file.filename || ""));
}

async function readDiscussionFile(file, fetchFile = fetch) {
  const url = new URL(file.url);
  if (url.protocol !== "https:" || !CDN_HOSTS.has(url.hostname) || url.port ||
      url.username || url.password || !url.pathname.startsWith("/attachments/") ||
      !Number.isSafeInteger(file.size) || file.size < 1 || file.size > MAX_BYTES) {
    throw new Error("Attachment is unavailable or exceeds 16 KiB.");
  }
  const response = await fetchFile(url, { signal: AbortSignal.timeout(7000), redirect: "error" });
  if (!response.ok || !response.body) throw new Error("Discord did not return the attachment.");
  const parts = [];
  let size = 0;
  for await (const part of response.body) {
    size += part.length;
    if (size > MAX_BYTES) throw new Error("Attachment exceeds 16 KiB.");
    parts.push(part);
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts, size));
}

module.exports = { textFiles, readDiscussionFile };
