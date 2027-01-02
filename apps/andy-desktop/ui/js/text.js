// Turns a reply into blocks that can be drawn. Works line by line, so a reply
// that is still arriving never flickers between shapes.
export const NATIVE = new Set(["chart", "stats", "ask", "widget", "people", "next", "message", "thread", "report"]);
const EFFORTS = new Set(["low", "medium", "medium_high", "high", "max"]);
const UNITS = new Set(["$", "€", "£", "¥"]);
export const isDigit = (c) => c >= "0" && c <= "9";
const text = (value) => (typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "");
const list = (value) => (Array.isArray(value) ? value : []);
/** One follow-up: what the button says, what is sent when it is pressed, and the kind of job behind it, if any. */
const nextStep = (value) => { const label = text(value?.label ?? value); return label ? { label, say: text(value?.say) || label, do: text(value?.do) } : null; };
const number = (value) => (typeof value === "number" && Number.isFinite(value) ? value : null);

export function webLink(value) {
  if (typeof value !== "string" || !value.toLowerCase().startsWith("https://")) return null;
  try { const url = new URL(value); return url.host ? url.href : null; } catch { return null; }
}

// Blocks with data ---------------------------------------------------------------

/** Null when the data does not add up, so a wrong chart is never drawn. */
export function chart(value, kind = value?.type) {
  if (!["line", "area", "bar", "donut"].includes(kind)) return null;
  const x = list(value.x).map(text);
  const series = list(value.series).slice(0, 3).map((item) => ({ name: text(item?.name), values: list(item?.values).map(number) }));
  if (x.length < 2 || x.length > 60 || !series.length || series.some((s) => s.values.length !== x.length) || !series.some((s) => s.values.some((v) => v != null))) return null;
  if (kind === "donut") {
    const parts = series[0].values;
    if (x.length > 6 || parts.some((v) => v == null || v < 0) || !(parts.reduce((a, b) => a + b, 0) > 0)) return null;
  }
  return { type: "chart", kind, title: text(value.title), unit: text(value.unit), x, series, note: text(value.note), horizontal: value.horizontal === true && kind === "bar", target: number(value.target) };
}

/** "$1.2K", "8%", "39 s". Currency leads, everything else follows. */
export function figure(value, unit = "") {
  const size = Math.abs(value);
  const shown = size >= 10_000 ? size.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 1 })
    : size.toLocaleString("en-US", { maximumFractionDigits: size >= 100 || size === Math.round(size) ? 0 : 2 });
  const sign = value < 0 ? "-" : "";
  if (!unit) return sign + shown;
  if (UNITS.has(unit)) return sign + unit + shown;
  return sign + shown + (unit === "%" ? "%" : " " + unit);
}

/** "[words](address)" becomes "words". One cut off halfway loses its address too. */
export function unlinked(line) {
  let out = "", rest = line;
  for (;;) {
    const open = rest.indexOf("["), close = open < 0 ? -1 : rest.indexOf("](", open);
    if (close < 0) return out + rest;
    out += rest.slice(0, open) + rest.slice(open + 1, close);
    const end = rest.indexOf(")", close + 2);
    if (end < 0) return out;
    rest = rest.slice(end + 1);
  }
}

/** A finished thread's line, when it is all the message says. */
export function reportIn(message) {
  if (!message?.text?.startsWith("```report\n")) return null;
  const blocks = parse(message.text);
  return blocks.length === 1 && blocks[0].type === "report" ? blocks[0] : null;
}

/** The side thread behind a question that stands in the main chat. */
export function askerOf(message) {
  if (!message?.text?.startsWith("```report\n")) return null;
  const blocks = parse(message.text);
  return blocks[0]?.type === "report" && blocks[0].waits && blocks.some((b) => b.type === "ask") ? blocks[0].thread : null;
}

const asks = (message) => message.role !== "owner" && message.text?.includes("```ask\n") && !message.text.includes("```report\n");

/** The question the owner can still answer. Notes that arrive under it do not take it away, only the owner's own words or a newer question do. */
export function openQuestion(messages) {
  const last = messages.findLast((m) => m.role === "owner" || asks(m));
  return last && last.role !== "owner" ? last.id : null;
}

/** What the owner said to a question, also when a note arrived in between. */
export function replyTo(messages, index) {
  if (messages[index].role === "owner") return null;
  const next = messages[index + 1];
  if (!next || next.role === "owner" || !asks(messages[index])) return next?.role === "owner" ? next.text : null;
  const found = messages.slice(index + 1).find((m) => m.role === "owner" || asks(m));
  return found?.role === "owner" ? found.text : null;
}

function native(language, body) {
  let value;
  try { value = JSON.parse(body); } catch { return null; }
  if (language === "chart") return chart(value);
  if (language === "stats") {
    const stats = list(value).slice(0, 4).filter((s) => text(s?.label) && text(s?.value)).map((s) => ({ label: text(s.label), value: text(s.value), change: text(s.change), good: typeof s.good === "boolean" ? s.good : null }));
    return stats.length ? { type: "stats", stats } : null;
  }
  if (language === "people") {
    const rows = list(value).slice(0, 8).map((item) => ({ who: (Array.isArray(item?.who) ? item.who : [item?.who]).map(text).filter(Boolean).slice(0, 4), detail: text(item?.detail), value: text(item?.value), tone: text(item?.tone) })).filter((row) => row.who.length);
    return rows.length ? { type: "people", rows } : null;
  }
  if (language === "next") {
    const steps = list(value).map(nextStep).filter(Boolean).slice(0, 4);
    return steps.length ? { type: "next", steps } : null;
  }
  if (language === "message") {
    const to = text(value?.to), words = text(value?.text);
    return to && words && words.length <= 1800 ? { type: "message", to, text: words, reason: text(value.reason) } : null;
  }
  if (language === "thread") {
    const title = text(value?.title), goal = text(value?.goal);
    return title && goal ? { type: "thread", title, goal, why: text(value.why), start: value.start === true, effort: EFFORTS.has(value.effort) ? value.effort : null } : null;
  }
  if (language === "report") {
    const id = text(value?.thread), title = text(value?.title);
    return id && title ? { type: "report", thread: id, title, line: unlinked(text(value.line)), worked: value.state !== "failed", waits: value.state === "waiting" } : null;
  }
  if (language === "widget") return text(value?.id) ? { type: "widget", id: text(value.id) } : null;
  const items = list(value?.questions).map(asked);
  if (items.length > 1) return items.length <= 6 && items.every(Boolean) ? { type: "ask", question: text(value.title) || "A few quick choices", options: [], details: [], multi: false, items } : null;
  const one = items.length ? items[0] : asked(value);
  return one && { type: "ask", ...one };
}

/** One question with two to six answers. Each answer may say in a line what it means. */
function asked(value) {
  const lines = list(value?.details), rows = list(value?.options).map((one, i) => ({ label: text(one?.label ?? one), detail: text(one?.detail) || text(lines[i]) })).filter((row) => row.label);
  const options = rows.map((row) => row.label), question = text(value?.question);
  return question && options.length >= 2 && options.length <= 6 && new Set(options).size === options.length ? { question, detail: text(value.detail), options, details: rows.map((row) => row.detail), multi: value.multi === true } : null;
}
/** Yes and no, so what is left to offer is a question back. */
export const yesNo = (options) => options.length === 2 && options[0].toLowerCase() === "yes" && options[1].toLowerCase() === "no";
/** What is sent for several questions at once, one line for each. */
export const answersFor = (items, picked) => items.map((item, i) => `${i + 1}. ${item.question}: ${item.options.filter((o) => picked[i].has(o)).join(", ")}`).join("\n");

// Lines ----------------------------------------------------------------------------

function heading(line) {
  let marks = 0;
  while (line[marks] === "#") marks++;
  return marks >= 1 && marks <= 6 && line[marks] === " " ? { type: "heading", level: marks, text: line.slice(marks + 1).trim() } : null;
}

function item(line, raw) {
  let indent = 0;
  for (const c of raw) { if (c === " ") indent++; else if (c === "\t") indent += 4; else break; }
  const depth = Math.min(2, Math.floor(indent / 2));
  if ("-*+•".includes(line[0]) && line[1] === " ") {
    const body = line.slice(2);
    if (body.startsWith("[ ] ")) return { type: "item", marker: "○", text: body.slice(4), depth };
    if (body.toLowerCase().startsWith("[x] ")) return { type: "item", marker: "✓", text: body.slice(4), depth };
    return { type: "item", marker: "•", text: body, depth };
  }
  let digits = 0;
  while (isDigit(line[digits] ?? "")) digits++;
  if (!digits || digits > 3 || !".)".includes(line[digits] ?? "x") || line[digits + 1] !== " ") return null;
  return { type: "item", marker: line.slice(0, digits) + ".", text: line.slice(digits + 2), depth };
}

function image(line) {
  const middle = line.indexOf("](");
  if (!line.startsWith("![") || !line.endsWith(")") || middle < 0) return null;
  const url = webLink(line.slice(middle + 2, -1).trim());
  return url ? { type: "image", alt: line.slice(2, middle), url } : null;
}

function divider(line) {
  if (line.length < 3 || !"-*_".includes(line[0])) return false;
  for (const c of line) if (c !== line[0]) return false;
  return true;
}

function media(line) {
  const bare = line.length >= 2 && line.startsWith("`") && line.endsWith("`") ? line.slice(1, -1).trim() : line;
  return bare.startsWith("MEDIA:");
}

const cells = (line) => line.slice(line.startsWith("|") ? 1 : 0, line.length > 1 && line.endsWith("|") ? -1 : undefined).split("|").map((c) => c.trim());

function table(lines) {
  if (lines.length < 2) return null;
  const header = cells(lines[0]), rule = cells(lines[1]);
  const ruled = rule.length === header.length && rule.every((cell) => cell.includes("-") && [...cell].every((c) => c === "-" || c === ":"));
  if (header.length < 2 || !ruled) return null;
  return { type: "table", header, rows: lines.slice(2).map((line) => { const found = cells(line); return header.map((_, i) => found[i] ?? ""); }) };
}

/** Where the part of an unfinished reply that can no longer change ends: just past the last empty line outside a code block. */
export function settledTo(source, from = 0) {
  let at = from, safe = from, fence = false;
  for (;;) {
    const end = source.indexOf("\n", at);
    if (end < 0) return safe;
    const line = source.slice(at, end).trim();
    if (line.startsWith("```")) fence = !fence;
    at = end + 1;
    if (!line && !fence) safe = at;
  }
}

/** Reads a reply that is still arriving. Only its last part is read again. */
export class Reader {
  constructor() { this.source = ""; this.blocks = []; }
  read(text, streaming) {
    if (!text.startsWith(this.source)) { this.source = ""; this.blocks = []; }
    const to = settledTo(text, this.source.length);
    if (to > this.source.length) {
      const more = parse(text.slice(this.source.length, to), streaming);
      // Lines of one quote can have an empty line between them, so a quote is never settled.
      if (more.at(-1)?.type !== "quote") { this.blocks = [...this.blocks, ...more]; this.source = text.slice(0, to); }
    }
    return [...this.blocks, ...parse(text.slice(this.source.length), streaming)];
  }
}

export function parse(source, streaming = false) {
  const out = [];
  let paragraph = [], rows = [], fence = null, language = "";
  const endParagraph = () => { if (paragraph.length) out.push({ type: "paragraph", text: paragraph.join("\n") }); paragraph = []; };
  const endTable = (final) => {
    if (!rows.length) return;
    const made = table(rows);
    out.push(made ?? (!final && rows.length < 2 ? { type: "pending", kind: "table" } : { type: "paragraph", text: rows.join("\n") }));
    rows = [];
  };
  const fenced = () => {
    const body = fence.join("\n");
    out.push((NATIVE.has(language) && native(language, body)) || { type: "code", code: body, language: NATIVE.has(language) ? "json" : language });
    fence = null;
  };
  for (const raw of source.split("\n")) {
    const line = raw.trim();
    if (fence) { if (line.startsWith("```")) fenced(); else fence.push(raw); continue; }
    if (!line.startsWith("|")) endTable(true);
    let made;
    if (line.startsWith("```")) { endParagraph(); language = line.slice(3).trim().toLowerCase(); fence = []; }
    else if (line.startsWith("|")) { endParagraph(); rows.push(line); }
    else if (!line) endParagraph();
    else if (media(line)) { endParagraph(); if (streaming) out.push({ type: "pending", kind: "image" }); }
    else if (divider(line)) { endParagraph(); out.push({ type: "divider" }); }
    else if ((made = image(line))) { endParagraph(); out.push(made); }
    else if (line === ">" || line.startsWith("> ")) {
      endParagraph();
      const quoted = line.slice(1).trim(), before = out[out.length - 1];
      if (before?.type === "quote") before.text += "\n" + quoted; else out.push({ type: "quote", text: quoted });
    } else if ((made = heading(line) ?? item(line, raw))) { endParagraph(); out.push(made); }
    else paragraph.push(line);
  }
  endParagraph();
  endTable(!streaming);
  if (fence) { if (streaming && NATIVE.has(language)) out.push({ type: "pending", kind: language }); else fenced(); }
  return out;
}

// Words inside a line -----------------------------------------------------------------

const wordy = (c) => c != null && (c.toLowerCase() !== c.toUpperCase() || isDigit(c));

/** Splits one line of words into runs: { text, bold, italic, code, strike, link }. */
export function inline(source) {
  const runs = [];
  let plain = "";
  const push = (run) => { if (plain) runs.push({ text: plain }); plain = ""; if (run) runs.push(...run); };
  const wrap = (body, mark) => inline(body).map((run) => ({ ...run, ...mark }));
  for (let i = 0; i < source.length; ) {
    const c = source[i];
    if (c === "\\" && i + 1 < source.length && "\\`*_[]()#+-.!~|>".includes(source[i + 1])) { plain += source[i + 1]; i += 2; continue; }
    if (c === "`") {
      let ticks = 1;
      while (source[i + ticks] === "`") ticks++;
      const end = source.indexOf("`".repeat(ticks), i + ticks);
      if (end > 0) { push([{ text: source.slice(i + ticks, end), code: true }]); i = end + ticks; continue; }
    }
    if (c === "[") {
      const middle = source.indexOf("](", i), end = middle < 0 ? -1 : source.indexOf(")", middle);
      if (end > 0 && !source.slice(i + 1, middle).includes("[")) {
        push(wrap(source.slice(i + 1, middle), { link: source.slice(middle + 2, end).trim() }));
        i = end + 1;
        continue;
      }
    }
    if (c === "h" && source.startsWith("https://", i) && !wordy(source[i - 1])) {
      let end = i;
      while (end < source.length && !" \n\t<>\"'`|".includes(source[end])) end++;
      while (".,;:!?)*".includes(source[end - 1])) end--;
      const url = source.slice(i, end);
      if (webLink(url)) { push([{ text: url, link: url }]); i = end; continue; }
    }
    if (c === "*" || c === "_" || c === "~") {
      const double = source[i + 1] === c, mark = double ? c + c : c;
      const after = source[i + mark.length];
      const opens = after != null && after !== " " && after !== "\n" && !(c === "_" && wordy(source[i - 1])) && (c !== "~" || double);
      if (opens) {
        let end = source.indexOf(mark, i + mark.length);
        while (end > 0 && (source[end - 1] === " " || (!double && source[end + 1] === c && source[end - 1] !== c) || (c === "_" && wordy(source[end + mark.length])))) end = source.indexOf(mark, end + (double ? 1 : 2));
        // "***both***" closes with the last pair.
        while (end > 0 && double && source[end + 2] === c) end++;
        if (end > i + mark.length - 1 && end > 0) {
          push(wrap(source.slice(i + mark.length, end), c === "~" ? { strike: true } : double ? { bold: true } : { italic: true }));
          i = end + mark.length;
          continue;
        }
      }
      plain += mark; i += mark.length; continue;
    }
    plain += c;
    i++;
  }
  push();
  return runs;
}

const count = (source, mark) => source.split(mark).length - 1;

/** Half-written marks closed or hidden, so markdown never flashes while arriving. */
export function closed(source) {
  if (count(source, "`") % 2) return source + "`";
  let body = source;
  const open = body.lastIndexOf("[");
  if (open >= 0) {
    const close = body.indexOf("]", open);
    if (close < 0) body = body.slice(0, open) + body.slice(open + 1);
    else if (body[close + 1] === "(" && !body.includes(")", close)) body = body.slice(0, open) + body.slice(open + 1, close);
  }
  if (count(body, "**") % 2) {
    if (body.endsWith("**")) return body.slice(0, -2);
    if (body.endsWith("*")) return body + "*";
    const kept = body.trimEnd();
    return kept + "**" + body.slice(kept.length);
  }
  return body.endsWith("*") && !body.endsWith("**") ? body.slice(0, -1) : body;
}

export const bare = (source) => inline(source).map((run) => run.text).join("");

/** Plain words from a reply, for previews. */
export function plain(source) {
  return parse(source).map((block) => block.type === "ask" ? block.question : ["paragraph", "heading", "item", "quote"].includes(block.type) ? bare(block.text) : "").filter(Boolean).join(" ").replaceAll("\n", " ");
}

/** What is read aloud: charts, figures, tables and code stay on screen. */
export function spoken(source, streaming = false) {
  return parse(source, streaming).map((block) => {
    if (block.type === "ask" && block.items) return [block.question, ...block.items.map((one) => one.question)].join(" ");
    if (block.type === "ask") return `${block.question} ${block.options.slice(0, -1).join(", ")} or ${block.options.at(-1)}?`;
    return ["paragraph", "heading", "item", "quote"].includes(block.type) ? bare(block.text) : "";
  }).filter(Boolean).join("\n");
}

/** How many letters to let out next: quicker the further behind. */
export const pace = (waiting) => (waiting <= 0 ? 0 : Math.max(1, Math.ceil(waiting * 0.13)));

// Steps ----------------------------------------------------------------------------------

const PAST = {
  Running: "Ran", Opening: "Opened", Reading: "Read", Checking: "Checked", Searching: "Searched", Rendering: "Made", Drawing: "Drew",
  Inspecting: "Inspected", Closing: "Closed", Updating: "Updated", Escalating: "Escalated", Capturing: "Captured", Launching: "Launched",
  Clicking: "Clicked", Typing: "Typed", Sending: "Sent", Scrolling: "Scrolled", Controlling: "Used", Working: "Worked", Finding: "Found",
  Using: "Used", Waiting: "Waited", Looking: "Looked", Asking: "Asked", Building: "Built", Cleaning: "Cleaned", Collecting: "Collected",
  Comparing: "Compared", Confirming: "Confirmed", Counting: "Counted", Fixing: "Fixed", Marking: "Marked", Restarting: "Restarted",
  Reviewing: "Reviewed", Saving: "Saved", Setting: "Set", Testing: "Tested", Writing: "Wrote"
};

/** Step names say what is happening. Once done they say what happened. */
export function finished(label, failed) {
  const first = label.split(" ")[0], done = Object.hasOwn(PAST, first) ? PAST[first] : null;
  if (!done) return label;
  return failed ? "Tried " + label[0].toLowerCase() + label.slice(1) : done + label.slice(first.length);
}

/** Steps that say nothing once they are over. */
/** How wild his ball is: full while he thinks, mild while a tool runs, calm otherwise. */
export const storm = (run) => (!run || !["queued", "running"].includes(run.status) ? 0 : (run.progress ?? []).some((s) => s.state === "running" && s.kind !== "update" && !filler(s.label)) ? 0.3 : 1);
export const filler = (label) => label === "Thinking" || label === "Working on it";

/** Finished steps as they are read: repeats in a row become one line. */
export function stepRows(steps) {
  const rows = [];
  for (const step of steps) {
    if (step.kind === "update") { rows.push({ id: step.id, text: step.label, state: "done", count: 1, said: step.names ?? [] }); continue; }
    if (step.state === "running" || step.state === "pending" || !step.state || filler(step.label)) continue;
    const words = finished(step.label, step.state === "failed"), last = rows.at(-1);
    if (last && !last.said && last.text === words && last.state === step.state) last.count++;
    else rows.push({ id: step.id, text: words, state: step.state, count: 1 });
  }
  return rows;
}

/** Something he said, then the steps he took after it. */
export function stepParts(rows) {
  const parts = [];
  for (const row of rows) {
    if (row.said) parts.push({ id: row.id, words: row, steps: [] });
    else if (!parts.length) parts.push({ id: "start", words: null, steps: [row] });
    else parts.at(-1).steps.push(row);
  }
  return parts;
}

/** What to show while he works. */
export function doing(run, writing = false) {
  if (run.status === "stopping") return "Stopping…";
  const busy = run.progress.findLast((s) => s.state === "running" && s.kind !== "update" && !filler(s.label));
  if (writing && !busy) return "Writing to you…";
  return run.note || (busy ? busy.label + "…" : "Reading your message…");
}

const DESK_TIME_FMT = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const DESK_DAY_FMT = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });
const SHORT_WEEKDAY_FMT = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const MONTH_DAY_FMT = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const MONTH_DAY_YEAR_FMT = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });

const COUNTS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"], spelled = (n) => COUNTS[n] ?? String(n);
/** The desk in one sentence. The part that matters most comes first and is the loud one. */
export function deskWords({ needs, ready = 0, working, resting = 0, finished, since, night = false, ultra = false }, now = new Date()) {
  const at = since && new Date(since), today = at && at.toDateString() === now.toDateString();
  const when = at ? " since " + (today ? DESK_TIME_FMT : DESK_DAY_FMT).format(at) : "";
  const parts = [needs && `${spelled(needs)} ${needs === 1 ? "thing needs" : "things need"} you`, working && `${spelled(working)} ${working === 1 ? "is" : "are"} working`, resting && `${spelled(resting)} waiting on results`, finished && `${spelled(finished)} finished${when}`, ready && `${spelled(ready)} ready when you want ${ready === 1 ? "it" : "them"}`].filter(Boolean);
  if (!parts.length) parts.push("nothing needs you");
  if (night || ultra) parts.push(night ? "night shift on" : "ultra on");
  return [parts[0][0].toUpperCase() + parts[0].slice(1), parts.slice(1).map((part) => ", " + part).join("")];
}

// Times and names ---------------------------------------------------------------------------

/** A moment on the reader's own clock, with its day as soon as that is not today. */
export function stamp(date, now = new Date()) {
  const at = new Date(date), current = new Date(now), noon = (day) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), 12).getTime(), days = Math.round((noon(at) - noon(current)) / 86_400_000);
  const time = DESK_TIME_FMT.format(at);
  if (!days) return time;
  if (days === -1) return "Yesterday " + time;
  if (days === 1) return "Tomorrow " + time;
  if (days < 0 && days > -7) return SHORT_WEEKDAY_FMT.format(at) + " " + time;
  return (at.getFullYear() === current.getFullYear() ? MONTH_DAY_FMT : MONTH_DAY_YEAR_FMT).format(at) + ", " + time;
}

export function minutes(seconds) {
  const total = Math.max(0, Math.floor(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

const WORDS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];
const word = (n) => WORDS[n] ?? String(n);

/** The two lines under the orb. */
export function headline({ moving, waiting, alerts }) {
  const first = moving === 0 ? (waiting ? "Nothing moving." : "All quiet.") : moving === 1 ? "One thing moving." : `${word(moving)} things moving.`;
  const second = waiting === 1 ? "One needs you." : waiting > 1 ? `${word(waiting)} need you.`
    : alerts === 1 ? "One alert to look at." : alerts > 1 ? `${word(alerts)} alerts to look at.`
    : moving ? "Nothing needs you." : "What should we do?";
  return [first, second];
}

/** The options an answer names. Empty when the owner answered in their own words. */
export function chosenOf({ options, multi }, answer) {
  let rest = answer.trim();
  if (options.includes(rest)) return [rest];
  const found = [];
  if (multi) for (const option of options) {
    if (rest === option) return [...found, option];
    if (rest.startsWith(option + ", ")) { found.push(option); rest = rest.slice(option.length + 2); }
  }
  return [];
}
