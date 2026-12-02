"use strict";

const fs = require("node:fs");
const GATEWAY = "wss://gateway.discord.gg";
const FATAL = new Set([4004, 4010, 4011, 4012, 4013, 4014]);

/** One resumable Discord event stream. Acknowledge heartbeats or reconnect. */
function startDiscordEvents({ token, stateFile, onEvent, log, messageContent, Socket = WebSocket }) {
  let session = null;
  try { session = JSON.parse(fs.readFileSync(stateFile, "utf8")); } catch { /* identify */ }
  let ws, heartbeat, initial, reconnect, stopped = false, failures = 0, ack = true;
  function save() {
    fs.writeFileSync(stateFile + ".tmp", JSON.stringify(session), { mode: 0o600 });
    fs.renameSync(stateFile + ".tmp", stateFile);
  }
  function connect() {
    if (stopped) return;
    const url = new URL(session?.url || GATEWAY);
    if (url.protocol !== "wss:" || !/^gateway(?:-[a-z0-9]+)?\.discord\.gg$/.test(url.hostname)) {
      session = null; save();
      return connect();
    }
    const socket = ws = new Socket(url.origin + "/?v=10&encoding=json");
    const send = (op, d) => { if (socket.readyState === 1) socket.send(JSON.stringify({ op, d })); };
    initial = setTimeout(() => socket.close(4000, "hello timed out"), 15000);
    function beat() {
      if (!ack) { socket.close(4000, "heartbeat timed out"); return; }
      ack = false;
      send(1, session?.seq ?? null);
    }
    socket.addEventListener("message", ({ data }) => {
      if (socket !== ws) return;
      try {
        const { op, t, s, d } = JSON.parse(data);
        if (op === 10) {
          clearTimeout(initial);
          ack = true;
          initial = setTimeout(() => {
            beat();
            heartbeat = setInterval(beat, d.heartbeat_interval);
          }, Math.random() * d.heartbeat_interval);
          if (session?.id) send(6, { token, session_id: session.id, seq: session.seq });
          else send(2, { token, intents: 1 | (1 << 9) | (messageContent ? (1 << 15) : 0), properties: { os: process.platform, browser: "keir", device: "keir" } });
        } else if (op === 11) ack = true;
        else if (op === 1) send(1, session?.seq ?? null);
        else if (op === 7) socket.close(4000, "reconnect requested");
        else if (op === 9) {
          if (!d) { session = null; save(); }
          socket.close(4000, "invalid session");
        } else if (op === 0) {
          if (t === "READY") session = { id: d.session_id, url: d.resume_gateway_url, seq: s };
          onEvent(t, d);
          if (session) session.seq = s;
          // Staff messages are accepted durably by onEvent before advancing the cursor.
          if (t === "READY" || t === "RESUMED" || t === "MESSAGE_CREATE") save();
          if (t === "READY" || t === "RESUMED") { failures = 0; log(`Discord events ${t.toLowerCase()}`); }
        }
      } catch (e) {
        log(`Discord events: ${e.message}`);
        socket.close(4000, "event handler failed");
      }
    });
    socket.addEventListener("error", () => { /* close handles reconnection */ });
    socket.addEventListener("close", ({ code }) => {
      clearInterval(heartbeat); clearTimeout(initial);
      if (stopped) return;
      if ([4007, 4009].includes(code) || (code === 4014 && messageContent)) { session = null; save(); }
      if (code === 4014 && messageContent) messageContent = false;
      else if (FATAL.has(code)) { log(`Discord events refused (${code})`); return; }
      log(`Discord events disconnected (${code})`);
      reconnect = setTimeout(connect, Math.min(60000, 2000 * 2 ** Math.min(failures++, 5)));
    });
  }
  connect();
  return { close() { stopped = true; clearTimeout(reconnect); clearTimeout(initial); clearInterval(heartbeat); ws?.close(); } };
}

module.exports = { startDiscordEvents };
