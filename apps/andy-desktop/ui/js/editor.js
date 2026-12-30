// The code editor. It loads only when a file is opened, and lives in its own
// shadow so its styles never meet the page's.
import { basicSetup } from "codemirror";
import { indentWithTab } from "@codemirror/commands";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { rust } from "@codemirror/lang-rust";
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from "@codemirror/language";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { toml } from "@codemirror/legacy-modes/mode/toml";
import { yaml } from "@codemirror/legacy-modes/mode/yaml";
import { EditorState, Prec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";

const LANGUAGES = {
  js: () => javascript(), mjs: () => javascript(), cjs: () => javascript(), jsx: () => javascript({ jsx: true }), ts: () => javascript({ typescript: true }), tsx: () => javascript({ jsx: true, typescript: true }),
  css: () => css(), html: () => html(), svg: () => html(), json: () => json(), md: () => markdown(), py: () => python(), rs: () => rust(),
  sh: () => StreamLanguage.define(shell), toml: () => StreamLanguage.define(toml), yml: () => StreamLanguage.define(yaml), yaml: () => StreamLanguage.define(yaml)
};
// The colours follow the window, dark or light, through its own variables.
const paint = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.operatorKeyword], color: "var(--code-key)" }, { tag: [t.string, t.special(t.string)], color: "var(--code-text)" }, { tag: [t.number, t.bool, t.null, t.atom], color: "var(--code-number)" },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.definition(t.function(t.variableName))], color: "var(--code-call)" }, { tag: [t.typeName, t.className, t.tagName], color: "var(--code-type)" },
  { tag: [t.comment, t.meta], color: "var(--muted)", fontStyle: "italic" }, { tag: [t.heading, t.strong], fontWeight: "650" }, { tag: t.link, textDecoration: "underline" }, { tag: t.invalid, color: "var(--danger)" }
]);
const look = EditorView.theme({
  "&": { height: "100%", color: "var(--text)", backgroundColor: "transparent", fontSize: "13px" }, "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "ui-monospace, 'SF Mono', Menlo, 'Cascadia Code', Consolas, monospace", lineHeight: "1.6" }, ".cm-content": { padding: "10px 0", caretColor: "var(--text)" },
  ".cm-gutters": { backgroundColor: "transparent", color: "color-mix(in srgb, var(--muted) 62%, transparent)", border: "none", paddingLeft: "6px" }, ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "var(--surface)" }, ".cm-activeLineGutter": { color: "var(--text)" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground": { background: "color-mix(in srgb, var(--series-1) 34%, transparent)" }, ".cm-cursor": { borderLeftColor: "var(--text)", borderLeftWidth: "1.6px" },
  ".cm-panels": { backgroundColor: "var(--solid)", color: "var(--text)", borderColor: "var(--hairline)" }, ".cm-textfield, .cm-button": { background: "var(--raised)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: "8px", backgroundImage: "none" },
  ".cm-searchMatch": { backgroundColor: "color-mix(in srgb, var(--warning) 32%, transparent)" }, ".cm-matchingBracket": { backgroundColor: "var(--raised) !important", outline: "1px solid var(--border)" }, ".cm-foldPlaceholder": { background: "var(--raised)", border: "none", color: "var(--muted)" },
  ".cm-tooltip": { backgroundColor: "var(--solid)", border: "1px solid var(--border)", borderRadius: "10px", overflow: "hidden" }
});

export class Editor {
  constructor({ changed, moved, save, ask }) {
    this.node = document.createElement("div");
    this.node.className = "editor-holder";
    const root = this.node.attachShadow({ mode: "open" }), sheet = new CSSStyleSheet();
    sheet.replaceSync(":host{display:block;height:100%}.in{height:100%}");
    root.adoptedStyleSheets = [sheet];
    const inside = document.createElement("div");
    inside.className = "in";
    root.append(inside);
    this.extras = [
      basicSetup, look, syntaxHighlighting(paint), EditorState.tabSize.of(2),
      Prec.highest(keymap.of([{ key: "Mod-s", run: () => { save(); return true; } }, { key: "Mod-Shift-a", run: () => { ask(); return true; } }])), keymap.of([indentWithTab]),
      EditorView.updateListener.of((update) => { if (update.docChanged) changed(); else if (update.selectionSet) moved(); })
    ];
    this.view = new EditorView({ parent: inside, root });
    this.file = null;
  }
  show(file) {
    if (this.file === file) return;
    if (this.file) { this.file.state = this.view.state; this.file.top = this.view.scrollDOM.scrollTop; }
    this.file = file;
    const kind = LANGUAGES[file.path.split(".").at(-1).toLowerCase()];
    this.view.setState(file.state ?? EditorState.create({ doc: file.text, extensions: [this.extras, kind ? kind() : []] }));
    requestAnimationFrame(() => { this.view.scrollDOM.scrollTop = file.top ?? 0; });
    this.view.focus();
  }
  text() { return this.view.state.sliceDoc(); }
  where() { const { state } = this.view, head = state.selection.main.head, line = state.doc.lineAt(head); return `Line ${line.number}, column ${head - line.from + 1}`; }
  chosen() {
    const { state } = this.view, { from, to, empty } = state.selection.main, short = state.doc.lines <= 60;
    const first = state.doc.lineAt(from).number, start = empty ? (short ? 1 : Math.max(1, first - 12)) : first, end = empty ? (short ? state.doc.lines : Math.min(state.doc.lines, first + 12)) : state.doc.lineAt(to).number;
    return { from: start, to: end, text: state.sliceDoc(state.doc.line(start).from, state.doc.line(end).to) };
  }
}
