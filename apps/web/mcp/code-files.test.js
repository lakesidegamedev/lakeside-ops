"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { createCodeFiles, parseTerms, declares } = require("./code-files");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "code-files-"));
const origin = path.join(root, "origin");
const git = (...args) => execFileSync("git", ["-C", origin, "-c", "user.name=t", "-c", "user.email=t@example.test", ...args], { encoding: "utf8" });
const put = (file, body) => { fs.mkdirSync(path.dirname(path.join(origin, file)), { recursive: true }); fs.writeFileSync(path.join(origin, file), body); };

fs.mkdirSync(origin);
git("init", "-q", "-b", "main");
put("src/lib/vote.ts", "import x from 'y';\n\n/**\n * Prefers the game clock so the vote and\n * the cron agree.\n */\nexport function isVotingOver(turn: number): boolean {\n  return turn > 3;\n}\n");
put("src/app/page.tsx", "import { isVotingOver } from '@/lib/vote';\nconst isVotingOverdue = 1;\nexport default () => <p>\n  The cabinet{\" \"}\n  was rejected\n</p>;\n");
put("messages/en/budget.json", '{ "partial": "Partial government shutdown" }\n');
put("scripts/tools/sync.mjs", "console.log('sync');\n");
put("src/app/[code]/route.ts", "export const a = 1;\n");
put("src/app/route.ts", "export const b = 1;\n");
git("add", "."); git("commit", "-qm", "one");
git("branch", "development");
git("checkout", "-q", "development"); put("src/only-dev.ts", "export const onlyDev = 1;\n"); git("add", "."); git("commit", "-qm", "two");

const files = createCodeFiles({ dir: path.join(root, "copy.git"), remote: `file://${origin}`, refreshMs: 0 });
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test("questions split into names, paths and phrases", () => {
  const t = (q) => parseTerms(q).map((x) => `${x.kind}:${x.text}`);
  assert.deepEqual(t("Where is `isVotingOver` defined?"), ["name:isVotingOver"]);
  assert.deepEqual(t("where is MAX_SEATS used"), ["name:MAX_SEATS"]);
  assert.deepEqual(t("scripts/tools/sync.mjs"), ["path:scripts/tools/sync.mjs"]);
  assert.deepEqual(t('"Partial government shutdown"'), ["phrase:Partial government shutdown"]);
  assert.deepEqual(t("Partial government shutdown"), ["phrase:Partial government shutdown"]);
  assert.deepEqual(t("can't vote"), ["phrase:can't vote"]);
  assert.deepEqual(t("  "), []);
});

test("a name finds its definition first and never a longer name", async () => {
  const r = await files.exact("isVotingOver");
  assert.equal(r.found, true); assert.equal(r.complete, true);
  assert.equal(r.files[0], "src/lib/vote.ts");
  assert.equal(r.terms[0].files[0].defines, true);
  assert.ok(!JSON.stringify(r.terms).includes("isVotingOverdue"));
  assert.ok(r.context.includes("export function isVotingOver"));
});

test("the wrong case still matches and says so", async () => {
  const r = await files.exact("`isvotingover`");
  assert.equal(r.found, true); assert.equal(r.terms[0].matchedCase, "different");
  assert.equal(r.files[0], "src/lib/vote.ts");
  const two = await files.exact("isVotingOver and onlyDev and NOT_THERE");
  assert.deepEqual(two.terms.map((x) => x.found), [true, true, false]);
});

test("text on screen is found in the files the index leaves out", async () => {
  const r = await files.exact('"Partial government shutdown"');
  assert.deepEqual(r.files, ["messages/en/budget.json"]);
});

test("a file path returns that file", async () => {
  const r = await files.exact("scripts/tools/sync.mjs");
  assert.deepEqual(r.files, ["scripts/tools/sync.mjs"]);
  assert.ok(r.context.includes("console.log('sync')"));
  assert.deepEqual((await files.exact("sync.mjs")).files, ["scripts/tools/sync.mjs"]);
  assert.deepEqual((await files.exact("src/app/[code]/route.ts")).files, ["src/app/[code]/route.ts"]);
});

test("a phrase broken over two lines or by JSX spacing is found", async () => {
  const a = await files.exact('"the vote and the cron agree"');
  assert.deepEqual(a.files, ["src/lib/vote.ts"]); assert.equal(a.terms[0].matched, "across a line break");
  assert.deepEqual((await files.exact('"The cabinet was rejected"')).files, ["src/app/page.tsx"]);
});

test("made up text is not found, and the answer is complete with no files", async () => {
  const r = await files.exact("zzq this text does not exist");
  assert.equal(r.found, false); assert.equal(r.complete, true); assert.deepEqual(r.files, []); assert.equal(r.context, "");
});

test("dev and prod read their own branch", async () => {
  assert.equal((await files.exact("onlyDev", { source: "dev" })).found, true);
  assert.equal((await files.exact("onlyDev", { source: "prod" })).found, false);
  assert.equal((await files.read("src/only-dev.ts", { source: "prod" })).missing, true);
});

test("a long file reads in pages without losing a line", async () => {
  const whole = fs.readFileSync(path.join(origin, "src/lib/vote.ts"), "utf8");
  let text = "", start = 1;
  for (let i = 0; i < 20; i++) { const r = await files.read("src/lib/vote.ts", { maxChars: 90, startLine: start }); text += r.context; if (!r.more) break; start = r.endLine + 1; }
  assert.equal(text, whole);
  assert.deepEqual((await files.read("route.ts")).several.sort(), ["src/app/[code]/route.ts", "src/app/route.ts"]);
});

test("option-like and hostile input stays literal", async () => {
  for (const q of ["--open-files-in-pager=touch", "`-O`", '"$(touch x)"', "../../etc/passwd.json"]) assert.equal((await files.exact(q)).found, false, q);
  assert.equal((await files.read("../../etc/passwd")).missing, true);
});

test("new commits are picked up, and an answer never mixes two revisions", async () => {
  const own = createCodeFiles({ dir: path.join(root, "moving.git"), remote: `file://${origin}`, refreshMs: 1e9 });
  const before = await own.exact("onlyDev");
  git("rm", "-q", "src/only-dev.ts"); put("src/newer.ts", "export const muchNewer = onlyDevMoved;\n"); git("add", "."); git("commit", "-qm", "three");
  const [during] = await Promise.all([own.exact("onlyDev"), own.refresh()]);
  assert.ok(during.revision === before.revision ? during.found : !during.found);
  const after = await own.exact("onlyDev and muchNewer");
  assert.notEqual(after.revision, before.revision);
  assert.deepEqual(after.terms.map((t) => t.found), [false, true]);
});

test("no copy of the files is an outage, not a miss", async () => {
  const broken = createCodeFiles({ dir: path.join(root, "none.git"), remote: `file://${root}/absent` });
  assert.equal(await broken.exact("isVotingOver"), null);
  assert.ok(broken.status().lastError);
});

test("declarations are told apart from uses", () => {
  assert.equal(declares("export const foo = 1", "foo"), true);
  assert.equal(declares("return foo(1)", "foo"), false);
  assert.equal(declares("const foot = foo", "foo"), false);
});
