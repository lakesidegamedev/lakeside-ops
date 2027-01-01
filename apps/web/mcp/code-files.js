"use strict";

// Exact lookup and file reads for the agent code tools (code_exact, code_read),
// answered from the game's own files instead of the Ask index. The index leaves
// files out (messages/, scripts/, CSS) and its exact search returned loosely
// related chunks as "exact" when nothing matched. Git holds every file at one
// revision, so "not found" here means the text is not in the game.
//
// The server keeps a small clone of the public repository with only the two
// branch tips, each unpacked next to it (<dir>-dev, <dir>-prod), and refreshes
// them at most every few minutes. Searching unpacked files is several times
// faster than searching the packed ones, which took 8 to 30 s on a busy host.

const { execFile } = require("node:child_process");
const fs = require("node:fs");

const BRANCH = { dev: "development", prod: "main" };
const QUOTES = ['"', "`", "\u201c", "\u201d"];
const EDGE = new Set([...`.,;:?!()[]{}<>'"\`\u201c\u201d\u2019`]);
const isUpper = (c) => c >= "A" && c <= "Z";
const isLower = (c) => c >= "a" && c <= "z";
const isDigit = (c) => c >= "0" && c <= "9";
const isWord = (c) => c !== undefined && c !== "" && (isUpper(c) || isLower(c) || isDigit(c) || c === "_" || c === "$");
const collapse = (s) => s.split("\n").join(" ").split("\t").join(" ").split(" ").filter(Boolean).join(" ");

function trimEdges(word) {
  let a = 0, b = word.length;
  while (a < b && EDGE.has(word[a])) a++;
  while (b > a && EDGE.has(word[b - 1])) b--;
  // Keep a route segment such as [id] whole.
  if (word.includes("/")) { while (a > 0 && word[a - 1] === "[") a--; while (b < word.length && word[b] === "]") b++; }
  return word.slice(a, b);
}

/** foo_bar, fooBar, FOO, v2, $x: words that are names in code, not English. */
function looksLikeName(w) {
  let under = false, hump = false, digit = false, letter = false, caps = w.length >= 3;
  for (let i = 0; i < w.length; i++) {
    const c = w[i];
    if (!isWord(c)) return false;
    if (c === "_" || c === "$") under = true;
    if (isDigit(c)) digit = true; else if (c !== "_" && c !== "$") letter = true;
    if (!isUpper(c) && !isDigit(c)) caps = false;
    if (i && isUpper(c) && isLower(w[i - 1])) hump = true;
  }
  return letter && (under || hump || digit || caps);
}

function looksLikePath(w) {
  const name = w.slice(w.lastIndexOf("/") + 1), dot = name.lastIndexOf(".");
  const ext = dot >= 0 ? name.slice(dot + 1) : "";
  const fileLike = dot > 0 && ext.length >= 1 && ext.length <= 5 && [...ext].every((c) => isLower(c) || isDigit(c));
  return fileLike && (w.includes("/") || ["ts", "tsx", "js", "jsx", "mjs", "cjs", "json", "css", "md", "sh", "yml", "yaml", "sql"].includes(ext));
}

/** Splits a question into literal terms: quoted text, paths, names, or else the whole question as one phrase. */
function parseTerms(question) {
  const text = String(question || "").trim(), terms = [];
  const push = (t, kind) => { const v = collapse(t); if (v.length >= 2 && !terms.some((x) => x.text === v)) terms.push({ text: v, kind }); };
  const classify = (t) => looksLikePath(t) ? "path" : [...t].every(isWord) ? "name" : "phrase";
  let rest = "", i = 0;
  while (i < text.length) {
    if (QUOTES.includes(text[i])) {
      let j = i + 1;
      while (j < text.length && !(text[i] === "\u201c" ? text[j] === "\u201d" : text[j] === text[i])) j++;
      if (j < text.length) { const inner = text.slice(i + 1, j).trim(); push(inner, classify(inner)); rest += " "; i = j + 1; continue; }
    }
    rest += text[i++];
  }
  const words = rest.split("\n").join(" ").split(" ").map(trimEdges).filter(Boolean);
  for (const w of words) { if (looksLikePath(w)) push(w, "path"); else if (looksLikeName(w)) push(w, "name"); }
  if (!terms.length && words.length === 1) push(words[0], [...words[0]].every(isWord) ? "name" : "phrase");
  else if (!terms.length && words.length) push(text, "phrase");
  return terms.slice(0, 6);
}

const DECLARE = new Set("const let var function class interface type enum def fn struct".split(" "));
/** True when the line declares the name: "export function foo(", "const foo =", "foo: {" is not counted. */
function declares(line, name) {
  let at = line.indexOf(name);
  while (at >= 0) {
    if (!isWord(line[at - 1]) && !isWord(line[at + name.length])) {
      const before = collapse(line.slice(0, at)).split(" ");
      if (DECLARE.has(before[before.length - 1]) || DECLARE.has(before[before.length - 1].split("*").join(""))) return true;
    }
    at = line.indexOf(name, at + 1);
  }
  return false;
}

/** Whether the line holds the term; names match whole words only. */
function holds(line, term, exactCase) {
  const hay = exactCase ? line : line.toLowerCase(), needle = exactCase ? term.text : term.text.toLowerCase();
  let at = hay.indexOf(needle);
  while (at >= 0) {
    if (term.kind !== "name" || (!isWord(hay[at - 1]) && !isWord(hay[at + needle.length]))) return true;
    at = hay.indexOf(needle, at + 1);
  }
  return false;
}

/** Joins wrapped lines so a phrase broken over two lines or by JSX {" "} can be matched. Returns the line it starts on, or 0. */
function wrappedLine(body, phrase) {
  const lines = body.split("\n"), starts = [];
  let joined = "";
  lines.forEach((raw, n) => {
    let l = collapse(raw.split('{" "}').join(" "));
    for (const mark of ["* ", "// ", "# "]) if (l.startsWith(mark)) l = l.slice(mark.length);
    if (!l) return;
    starts.push([joined.length, n + 1]);
    joined += l + " ";
  });
  const at = joined.toLowerCase().indexOf(phrase.toLowerCase());
  if (at < 0) return 0;
  let line = 0;
  for (const [s, n] of starts) { if (s > at) break; line = n; }
  return line;
}

const testFile = (p) => p.includes(".test.") || p.includes(".spec.") || p.includes("__tests__/");

function createCodeFiles({
  dir = process.env.CODE_GIT_DIR || "/var/lib/lakeside-code/AHDGame.git",
  remote = process.env.CODE_GIT_REMOTE || "https://github.com/lakesidegamedev/AHDGame.git",
  refreshMs = 5 * 60 * 1000, grepMs = 20000, log = () => {}, now = Date.now,
} = {}) {
  let fetchedAt = -Infinity, fetching = null, lastError = null;
  const trees = new Map(), active = new Set();
  let swapping = null;
  const folder = (source) => `${dir}-${source === "prod" ? "prod" : "dev"}`;

  function git(args, { timeout = 15000, maxBuffer = 24 * 1024 * 1024, cwd = dir } = {}) {
    return new Promise((resolve) => {
      execFile("git", ["-C", cwd, ...args], { timeout, maxBuffer, encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" } },
        (error, stdout, stderr) => resolve({ code: error ? (typeof error.code === "number" ? error.code : -1) : 0, cut: !!error && typeof error.code !== "number", stdout: stdout || "", stderr: stderr || "" }));
    });
  }

  async function refresh() {
    if (fetching) return fetching;
    fetching = (async () => {
      try {
        fs.mkdirSync(dir, { recursive: true });
        if (!fs.existsSync(`${dir}/HEAD`)) { const made = await git(["init", "-q", "--bare"]); if (made.code) throw new Error(made.stderr.trim()); }
        const got = await git(["fetch", "-q", "--depth", "1", remote, ...Object.values(BRANCH).map((b) => `+refs/heads/${b}:refs/heads/${b}`)], { timeout: 120000 });
        if (got.code) throw new Error(got.stderr.trim().slice(0, 200) || "fetch failed");
        for (const source of Object.keys(BRANCH)) await unpack(source);
        lastError = null;
      } catch (e) { lastError = e.message; log(`[code-files] ${e.message}`); }
      fetchedAt = now(); fetching = null;
    })();
    return fetching;
  }

  const head = async (at, ref) => { const r = await git(["rev-parse", "--verify", "-q", `${ref}^{commit}`], { cwd: at }); return r.code ? null : r.stdout.trim(); };

  /** Moves one unpacked copy to its branch tip. Lookups in progress finish first, and new ones wait, so an answer never mixes two revisions. */
  async function unpack(source) {
    const to = folder(source), ready = fs.existsSync(`${to}/.git`), want = await head(dir, `refs/heads/${BRANCH[source]}`);
    if (ready && await head(to, "HEAD") === want) return;
    if (!ready) {
      await git(["worktree", "prune"]);
      const made = await git(["worktree", "add", "-q", "--force", "--detach", to, want], { timeout: 120000 });
      if (made.code) { fs.rmSync(to, { recursive: true, force: true }); throw new Error(made.stderr.trim().slice(0, 200)); }
      return;
    }
    const waiting = [...active];
    swapping = (async () => { await Promise.allSettled(waiting); return git(["checkout", "-q", "--force", "--detach", want], { cwd: to, timeout: 120000 }); })();
    const moved = await swapping;
    swapping = null;
    if (moved.code) { fs.rmSync(to, { recursive: true, force: true }); throw new Error(moved.stderr.trim().slice(0, 200)); }
  }

  /** Runs a lookup while the unpacked copies stay still. */
  async function steady(work) {
    while (swapping) await swapping;
    const job = work();
    active.add(job);
    try { return await job; } finally { active.delete(job); }
  }

  /** The commit to answer from, or null when there is no copy yet. Refreshes in the background, and waits only when it must. */
  async function revision(source) {
    const at = folder(source), read = async () => fs.existsSync(`${at}/.git`) ? head(at, "HEAD") : null;
    let rev = await read();
    if (now() - fetchedAt > refreshMs) { const work = refresh(); if (!rev) { await work; rev = await read(); } }
    else if (!rev && fetching) { await fetching; rev = await read(); }
    return rev;
  }

  async function paths(rev) {
    if (trees.has(rev)) return trees.get(rev);
    const out = await git(["ls-tree", "-r", "-z", "--name-only", rev]);
    if (out.code) return [];
    const list = out.stdout.split("\0").filter(Boolean);
    if (trees.size > 3) trees.clear();
    trees.set(rev, list);
    return list;
  }

  async function show(rev, file) {
    const out = await git(["show", `${rev}:${file}`]);
    return out.code || out.stdout.includes("\0") ? null : out.stdout;
  }

  /** One grep per term, ignoring case; exact case wins when it exists. */
  async function grep(at, term) {
    const out = await git(["grep", "-n", "-I", "-i", "-F", "-z", "-e", term.text, "--"], { timeout: grepMs, cwd: at });
    if (out.code > 1) return { failed: out.stderr.trim().slice(0, 200) || "search failed" };
    const rows = [];
    for (const row of out.stdout.split("\n")) {
      const a = row.indexOf("\0"), b = row.indexOf("\0", a + 1);
      if (a < 0 || b < 0) continue;
      rows.push({ path: row.slice(0, a), line: Number(row.slice(a + 1, b)), text: row.slice(b + 1).trim().slice(0, 240), raw: row.slice(b + 1) });
    }
    const exact = rows.filter((r) => holds(r.raw, term, true));
    return { rows: exact.length ? exact : rows.filter((r) => holds(r.raw, term, false)), exactCase: exact.length > 0, cut: out.cut };
  }

  async function wrapped(at, rev, term) {
    const words = [...new Set(term.text.split(" ").map(trimEdges).filter((w) => w.length > 2))].sort((a, b) => b.length - a.length).slice(0, 4);
    if (words.length < 2) return { rows: [], cut: false };
    const out = await git(["grep", "-l", "-I", "-i", "-F", "-z", "--all-match", ...words.flatMap((w) => ["-e", w]), "--"], { timeout: grepMs, cwd: at });
    const files = out.stdout.split("\0").filter(Boolean), rows = [];
    for (const f of files.slice(0, 60)) { const body = await show(rev, f), line = body ? wrappedLine(body, term.text) : 0; if (line) rows.push({ path: f, line, text: body.split("\n")[line - 1].trim().slice(0, 240), wrapped: true }); }
    return { rows, cut: out.cut || files.length > 60 };
  }

  function findPaths(list, wanted) {
    const w = wanted.startsWith("./") ? wanted.slice(2) : wanted, low = w.toLowerCase();
    if (list.includes(w)) return [w];
    const tail = list.filter((p) => p.endsWith("/" + w));
    return tail.length ? tail : list.filter((p) => p.toLowerCase() === low || p.toLowerCase().endsWith("/" + low));
  }

  async function exact(question, options = {}) {
    if (!await revision(options.source)) return null;
    return steady(() => lookup(question, options));
  }

  async function lookup(question, { source = "dev", limit = 3, maxChars = 10000 }) {
    const at = folder(source), rev = await head(at, "HEAD");
    if (!rev) return null;
    const terms = parseTerms(question), results = [], files = [];
    let complete = terms.length > 0;
    const greps = [];
    for (let i = 0; i < terms.length; i += 2) greps.push(...await Promise.all(terms.slice(i, i + 2).map((t) => grep(at, t))));
    for (const [i, term] of terms.entries()) {
      const r = { term: term.text, kind: term.kind, found: false };
      if (term.kind === "path") {
        const hits = findPaths(await paths(rev), term.text);
        if (hits.length) Object.assign(r, { found: true, paths: hits.slice(0, 20), totalFiles: hits.length });
      }
      const g = greps[i];
      if (g.failed) { complete = false; r.problem = g.failed; }
      let rows = g.rows || [], cut = g.cut;
      if (!rows.length && !r.found && term.kind === "phrase" && !g.failed) { const w = await wrapped(at, rev, term); rows = w.rows; cut = cut || w.cut; }
      if (cut) { complete = false; r.truncated = true; }
      if (rows.length) {
        const by = new Map();
        for (const row of rows) { if (!by.has(row.path)) by.set(row.path, { path: row.path, defines: false, lines: [] }); const f = by.get(row.path); const d = term.kind === "name" && declares(g.exactCase ? row.text : row.text.toLowerCase(), g.exactCase ? term.text : term.text.toLowerCase()); f.defines = f.defines || d; f.lines.push({ line: row.line, text: row.text, d }); }
        const ranked = [...by.values()].sort((a, b) => b.defines - a.defines || testFile(a.path) - testFile(b.path) || b.lines.length - a.lines.length || (a.path < b.path ? -1 : 1));
        r.found = true;
        if (!g.exactCase && !rows[0].wrapped) r.matchedCase = "different";
        if (rows[0].wrapped) r.matched = "across a line break";
        r.totalFiles = r.paths ? r.totalFiles : ranked.length;
        r.files = ranked.slice(0, limit).map((f) => ({ path: f.path, ...(f.defines ? { defines: true } : {}), lines: f.lines.sort((a, b) => b.d - a.d || a.line - b.line).slice(0, 5).map((l) => `${l.line}: ${l.text}`) }));
        if (ranked.length > limit) r.moreFiles = ranked.slice(limit, limit + 12).map((f) => f.path);
      }
      for (const p of [...(r.paths || []).slice(0, limit), ...(r.files || []).map((f) => f.path)]) if (!files.includes(p)) files.push(p);
      results.push(r);
    }
    // Show real source: whole files for paths, the lines around the best match for everything else.
    let context = "";
    for (const r of results) {
      const target = r.paths ? { path: r.paths[0], line: 1 } : r.files ? { path: r.files[0].path, line: Number(r.files[0].lines[0].split(":")[0]) } : null;
      if (!target) continue;
      const body = await show(rev, target.path);
      if (!body) continue;
      const lines = body.split("\n"), from = Math.max(0, target.line - 9), head = `--- ${target.path} from line ${from + 1} ---\n`;
      const room = Math.floor((maxChars * 0.8) / results.length) - head.length;
      let piece = "";
      for (const l of lines.slice(from, from + 120)) { if (piece.length + l.length + 1 > room) break; piece += l + "\n"; }
      if (piece) context += head + piece + "\n";
    }
    const found = results.some((r) => r.found);
    return { revision: rev, found, complete, count: files.length, files, terms: results, context,
      note: !terms.length ? "Nothing to look up: give a name, a quoted phrase or a file path."
        : results.every((r) => r.found) ? undefined
        : complete ? "Every text file of the game at this revision was searched. A term marked found:false is not in it."
        : "The search was cut short, so found:false does not prove the text is missing." };
  }

  async function read(file, { source = "dev", maxChars = 16000, startLine = 1 } = {}) {
    const rev = await revision(source);
    if (!rev) return null;
    const hits = findPaths(await paths(rev), String(file || "").trim());
    if (!hits.length) return { revision: rev, missing: true };
    if (hits.length > 1) return { revision: rev, several: hits.slice(0, 20) };
    const body = await show(rev, hits[0]);
    if (body === null) return { revision: rev, missing: true, binary: true };
    const lines = body.split("\n"), total = body.endsWith("\n") ? lines.length - 1 : lines.length;
    let context = "", n = Math.max(1, startLine) - 1;
    for (; n < total; n++) { const l = lines[n] + "\n"; if (context.length + l.length > maxChars) { if (!context) context = l.slice(0, maxChars); break; } context += l; }
    return { revision: rev, path: hits[0], lines: total, startLine: Math.max(1, startLine), endLine: Math.max(n, 1), ...(n < total ? { more: `lines ${n + 1} to ${total} not shown; read again with startLine ${n + 1}` } : {}), context };
  }

  return { exact, read, refresh, revision, status: () => ({ dir, lastError }) };
}

module.exports = { createCodeFiles, parseTerms, wrappedLine, declares };
