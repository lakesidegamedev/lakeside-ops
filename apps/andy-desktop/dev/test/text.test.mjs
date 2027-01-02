import assert from "node:assert/strict";
import test from "node:test";
import { answersFor, askerOf, chosenOf, closed, deskWords, stamp, doing, figure, headline, inline, openQuestion, parse, plain, Reader, replyTo, reportIn, stepParts, stepRows, yesNo } from "../../ui/js/text.js";
import { brand, counted, favourites, modelName } from "../../ui/js/models.js";

const types = (source, streaming) => parse(source, streaming).map((b) => b.type);

test("a reply becomes blocks", () => {
  assert.deepEqual(types("# Hi\n\nWords\nmore\n\n- one\n  - two\n1. three\n> said\n> more\n---\n![a](https://example.com/a.png)"), ["heading", "paragraph", "item", "item", "item", "quote", "divider", "image"]);
  assert.equal(parse("- [x] done")[0].marker, "✓");
  assert.deepEqual(types("| a | b |\n|---|:-:|\n| 1 | 2 |"), ["table"]);
  assert.deepEqual(types("![a](http://example.com/a.png)"), ["paragraph"]);
});

test("half a block never looks broken", () => {
  assert.deepEqual(types("```chart\n{\"type\":", true), ["pending"]);
  assert.deepEqual(types("| a | b |", true), ["pending"]);
  assert.deepEqual(types("```js\nlet a", true), ["code"]);
  assert.equal(closed("**Two things"), "**Two things**");
  assert.equal(closed("see [the page](https://exa"), "see the page");
  assert.equal(closed("run `npm"), "run `npm`");
  assert.equal(closed("**done**"), "**done**");
});

test("wrong data falls back to code instead of a wrong chart", () => {
  assert.deepEqual(types('```chart\n{"type":"line","x":["a","b"],"series":[{"name":"n","values":[1]}]}\n```'), ["code"]);
  assert.deepEqual(types('```chart\n{"type":"line","x":["a","b"],"series":[{"name":"n","values":[1,null]}]}\n```'), ["chart"]);
  assert.deepEqual(types('```ask\n{"question":"Which?","options":["A","A"]}\n```'), ["code"]);
});

test("marks inside words", () => {
  const shape = (s) => inline(s).map((r) => [r.text, ...Object.keys(r).filter((k) => k !== "text")]);
  assert.deepEqual(shape("a **b** *c* `d`"), [["a "], ["b", "bold"], [" "], ["c", "italic"], [" "], ["d", "code"]]);
  assert.deepEqual(shape("***both***"), [["both", "italic", "bold"]]);
  assert.deepEqual(shape("snake_case_name and 2 * 3 * 4"), [["snake_case_name and 2 * 3 * 4"]]);
  assert.deepEqual(shape("[x](https://a.b) https://c.d/e."), [["x", "link"], [" "], ["https://c.d/e", "link"], ["."]]);
  assert.deepEqual(shape("**a *b* c**"), [["a ", "bold"], ["b", "italic", "bold"], [" c", "bold"]]);
  assert.deepEqual(shape("** not bold"), [["** not bold"]]);
});

test("steps read as what happened, and stay between his words", () => {
  const steps = [
    { id: "1", label: "Thinking", state: "done" }, { id: "2", label: "Reading a file", state: "done" }, { id: "3", label: "Reading a file", state: "done" },
    { id: "4", kind: "update", label: "Found it." }, { id: "5", label: "Running the checks", state: "failed" }, { id: "6", label: "Writing it up", state: "running" }
  ];
  const parts = stepParts(stepRows(steps));
  assert.deepEqual(parts.map((p) => [p.words?.text ?? null, p.steps.map((s) => `${s.text} ${s.count}`)]), [[null, ["Read a file 2"]], ["Found it.", ["Tried running the checks 1"]]]);
  assert.equal(doing({ status: "running", progress: steps }), "Writing it up…");
  assert.equal(doing({ status: "running", progress: [] }, true), "Writing to you…");
});

test("figures, names and headlines", () => {
  assert.equal(figure(12_345, "$"), "$12.3K");
  assert.equal(figure(-8, "%"), "-8%");
  assert.equal(figure(39, "s"), "39 s");
  assert.equal(modelName("ollama-cloud/deepseek-v4.1-flash:1214"), "DeepSeek V4.1 Flash");
  assert.equal(modelName("claude-haiku-5-5"), "Claude Haiku 5.5");
  assert.equal(modelName("gpt-6-luna"), "GPT 6 Luna");
  assert.equal(brand("opencode-go/claude-haiku-5-5"), "claude");
  assert.equal(brand("something-new"), null);
  assert.deepEqual(headline({ moving: 0, waiting: 0, alerts: 0 }), ["All quiet.", "What should we do?"]);
  assert.deepEqual(headline({ moving: 2, waiting: 1, alerts: 3 }), ["Two things moving.", "One needs you."]);
  assert.equal(plain("**Hi** there\n\n```js\nx\n```\n- one"), "Hi there one");
  const use = counted(counted({}, "a/x"), "a/y");
  assert.deepEqual(favourites(use, [{ id: "a", models: ["x", "y"] }]), ["a/y", "a/x"]);
});

test("a question can say what each answer means, and several can come at once", () => {
  const ask = (value) => parse("```ask\n" + JSON.stringify(value) + "\n```")[0];
  const one = ask({ question: "Merge it?", options: ["Yes", "No"], details: ["It goes in.", "It stays."] });
  assert.deepEqual([one.options, one.details, yesNo(one.options)], [["Yes", "No"], ["It goes in.", "It stays."], true]);
  assert.deepEqual(ask({ question: "Merge it?", options: [{ label: "Yes", detail: "It goes in." }, "Later"] }).details, ["It goes in.", ""]);
  const two = ask({ title: "Two things", questions: [{ question: "First?", options: ["A", "B"] }, { question: "Second?", options: ["C", "D"] }] });
  assert.deepEqual([two.question, two.items.length], ["Two things", 2]);
  assert.equal(answersFor(two.items, [new Set(["B"]), new Set(["C"])]), "1. First?: B\n2. Second?: C");
  assert.equal(ask({ title: "Broken", questions: [{ question: "First?", options: ["A", "B"] }, { question: "Second?", options: ["C"] }] }).type, "code");
});

test("an answer lights the options it names", () => {
  const one = { options: ["Ship it", "Wait"], multi: false }, many = { options: ["A, with a comma", "B", "C"], multi: true };
  assert.deepEqual(chosenOf(one, " Ship it "), ["Ship it"]);
  assert.deepEqual(chosenOf(one, "Something else"), []);
  assert.deepEqual(chosenOf(many, "A, with a comma, C"), ["A, with a comma", "C"]);
  assert.deepEqual(chosenOf(many, "B, and more"), []);
});

test("a reply read as it arrives ends up the same as one read whole", () => {
  const text = "One.\n\n> first\n\n> second\n\n```js\na\n\nb\n```\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n- x\n\n```stats\n[{\"label\":\"a\",\"value\":\"1\"}]\n```\n\nLast words";
  const reader = new Reader();
  for (let i = 1; i <= text.length; i++) assert.deepEqual(reader.read(text.slice(0, i), true), parse(text.slice(0, i), true), `at ${i}`);
});

test("thread offers and finished threads are read, and a cut off link leaves no address", () => {
  const [offer] = parse('```thread\n{"title":"Banks","goal":"Look","effort":"odd"}\n```');
  assert.deepEqual([offer.type, offer.effort], ["thread", null]);
  const line = reportIn({ text: '```report\n{"thread":"thr_1","title":"Banks","state":"failed","line":"See [this](https://a.b/c) and [that](https://a.' + '"}\n```' });
  assert.deepEqual([line.worked, line.line], [false, "See this and that"]);
  assert.equal(reportIn({ text: '```report\n{"thread":"thr_1","title":"Banks","state":"waiting","line":"Needs you"}\n```' }).waits, true);
  assert.equal(reportIn({ text: "Words" }), null);
});

test("follow-ups can be words or a job", () => {
  const [next] = parse('```next\n["Check others",{"do":"review","label":"Review the fix","say":"Review PR 12."},{"do":"watch","label":"Watch it"},{"do":"fix"}]\n```');
  assert.deepEqual(next.steps, [{ label: "Check others", say: "Check others", do: "" }, { label: "Review the fix", say: "Review PR 12.", do: "review" }, { label: "Watch it", say: "Watch it", do: "watch" }]);
});

test("the desk is one sentence with the most pressing part first", () => {
  const at = new Date(2027, 0, 1, 20, 0), since = new Date(2027, 0, 1, 18, 10).toISOString();
  const [loud, quiet] = deskWords({ needs: 1, working: 3, finished: 2, since }, at);
  assert.equal(loud, "One thing needs you");
  assert.ok(quiet.startsWith(", three are working, two finished since "), quiet);
  assert.deepEqual(deskWords({ needs: 0, working: 1, finished: 0, since }, at), ["One is working", ""]);
  assert.deepEqual(deskWords({ needs: 0, working: 1, resting: 3, finished: 0, since }, at), ["One is working", ", three waiting on results"]);
  assert.deepEqual(deskWords({ needs: 0, working: 0, resting: 4, finished: 0, since }, at), ["Four waiting on results", ""]);
  assert.equal(deskWords({ needs: 2, working: 0, finished: 0, since }, at)[0], "Two things need you");
  assert.deepEqual(deskWords({ needs: 0, working: 0, finished: 0, since: null }, at), ["Nothing needs you", ""]);
  assert.deepEqual(deskWords({ needs: 1, working: 0, finished: 0, since: null, night: true }, at), ["One thing needs you", ", night shift on"]);
  assert.deepEqual(deskWords({ needs: 0, working: 0, finished: 0, since: null, ultra: true }, at), ["Nothing needs you", ", ultra on"]);
  assert.deepEqual(deskWords({ needs: 0, ready: 2, working: 1, finished: 0, since: null, ultra: true }, at), ["One is working", ", two ready when you want them, ultra on"]);
  const on = (...day) => stamp(new Date(...day), at).replaceAll("\u202f", " ");
  assert.deepEqual([on(2027, 0, 1, 19, 12), on(2026, 11, 31, 21, 40), on(2027, 0, 2, 1, 5), on(2026, 11, 28, 16, 5), on(2026, 10, 3, 9, 0)], ["7:12 PM", "Yesterday 9:40 PM", "Tomorrow 1:05 AM", "Mon 4:05 PM", "Nov 3, 2026, 9:00 AM"]);
});

test("a side thread says why, and whether he starts it himself", () => {
  const [card] = parse('```thread\n{"title":"Bank lending","goal":"Find out why.","why":"Loans fell by half.","start":true}\n```');
  assert.deepEqual([card.why, card.start, card.effort], ["Loans fell by half.", true, null]);
});

test("a question in the main chat knows who asked", () => {
  const report = "```report\n" + JSON.stringify({ thread: "thr_1", title: "Fix", state: "waiting", line: "Needs you" }) + "\n```", ask = '\n\n```ask\n{"question":"Ship it?","options":["Yes","No"]}\n```';
  assert.equal(askerOf({ text: report + ask }), "thr_1");
  assert.equal(askerOf({ text: report }), null);
  assert.equal(askerOf({ text: "Words" + ask }), null);
});

test("a note under a question leaves it open", () => {
  const said = (id, role, text) => ({ id, role, text }), asked = said("ask", "andy", 'Five ideas.\n\n```ask\n{"question":"Which?","options":["One","Two"]}\n```');
  const note = said("note", "andy", '```report\n{"thread":"thr_1","title":"Fix","state":"done","line":"Done."}\n```'), answered = [asked, note, said("owner", "owner", "One")];
  assert.deepEqual([openQuestion([asked, note]), replyTo([asked, note], 0)], ["ask", null]);
  assert.deepEqual([openQuestion(answered), replyTo(answered, 0)], [null, "One"]);
  assert.equal(openQuestion([asked, note, { ...asked, id: "newer" }]), "newer");
  assert.equal(openQuestion([note]), null);
});

test("cached stamp formatting stays consistent across repeated calls", () => {
  const now = new Date(2027, 0, 1, 20, 0);
  const first = stamp(new Date(2027, 0, 1, 19, 12), now).replaceAll("\u202f", " ");
  const second = stamp(new Date(2027, 0, 1, 19, 12), now).replaceAll("\u202f", " ");
  assert.equal(first, "7:12 PM");
  assert.equal(second, first);
  assert.equal(stamp(new Date(2026, 11, 31, 9, 5), now).replaceAll("\u202f", " "), "Yesterday 9:05 AM");
});
