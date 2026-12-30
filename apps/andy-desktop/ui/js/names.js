// People, companies, parties and countries a reply mentions, with their picture.
import { h, style } from "./dom.js";
import { openLink, pill, sheet } from "./parts.js";
import { inline, isDigit, webLink } from "./text.js";
import { askAndy } from "./store.js";

export const isPerson = (name) => name.kind === "player" || name.kind === "politician";
const joins = (c) => c != null && (isDigit(c) || c.toLowerCase() !== c.toUpperCase());
const digits = (value) => typeof value === "string" && value.length > 0 && [...value].every(isDigit);

/** Turns every whole mention into a name. Web links stay web links. */
export function linked(runs, names) {
  let out = runs;
  // Longer names first, so "Illinois Tool Works" is not cut short.
  for (const name of [...names].sort((a, b) => b.name.length - a.name.length)) {
    const next = [];
    for (const run of out) {
      const marked = run.link?.startsWith("name:");
      if (run.name || run.code || (run.link && !marked)) { next.push(run); continue; }
      let from = 0, at = 0;
      while ((at = run.text.indexOf(name.name, at)) >= 0) {
        const end = at + name.name.length;
        // A single word is only a name where Andy says so.
        const sure = name.name.includes(" ") || name.kind === "country" || marked;
        if (sure && !joins(run.text[at - 1]) && !joins(run.text[end])) {
          if (at > from) next.push({ ...run, text: run.text.slice(from, at) });
          next.push({ ...run, text: name.name, link: undefined, name });
          from = end;
        }
        at = end;
      }
      if (from < run.text.length) next.push(from ? { ...run, text: run.text.slice(from) } : run);
    }
    out = next;
  }
  return out.map((run) => (run.link?.startsWith("name:") ? { ...run, link: undefined } : run));
}

export function flag(code) {
  const iso = { UK: "GB", UKR: "UA", BLR: "BY" }[code] ?? code;
  if (typeof iso !== "string" || iso.length !== 2) return "";
  return String.fromCodePoint(...[...iso.toUpperCase()].map((c) => 127_397 + c.codePointAt(0)));
}
function flagOf(name, size = 14) {
  const url = webLink(name.flag ?? (name.kind === "country" ? name.image : null));
  if (url) return h("img.flag", { src: url, alt: "", referrerpolicy: "no-referrer", loading: "lazy", style: { height: size + "px" } });
  return h("span", { "aria-hidden": "true" }, flag(name.country ?? (name.kind === "country" ? name.id : "")));
}

function initials(name) {
  const words = name.name.split(" ").filter((w) => w && w[0].toLowerCase() !== w[0].toUpperCase());
  if (!words.length) return "?";
  return (words[0][0] + (words.length > 1 && isPerson(name) ? words.at(-1)[0] : "")).toUpperCase();
}
function tint(name) {
  if (typeof name.color === "string" && name.color.length === 7 && CSS.supports("color", name.color)) return name.color;
  let sum = 0;
  for (const c of String(name.id)) sum = (sum * 31 + c.codePointAt(0)) % 9973;
  return `var(--series-${(sum % 3) + 1})`;
}

export function face(name, size = 38) {
  const flat = name.kind === "country";
  const node = h(`span.face${isPerson(name) ? ".person" : ""}${name.kind === "company" ? ".company" : ""}`, { "aria-hidden": "true", style: { width: (flat ? size * 1.42 : size) + "px", height: size + "px", fontSize: size * 0.42 + "px" } });
  const plain = () => { node.replaceChildren(flat ? h("span", { style: { fontSize: size * 1.1 + "px" } }, flag(name.country ?? name.id)) : initials(name)); if (!flat) style(node, { background: tint(name) }); };
  const url = webLink(name.image) ?? (flat ? webLink(name.flag) : null);
  if (!url) { plain(); return node; }
  const picture = h("img", { src: url, alt: "", referrerpolicy: "no-referrer", loading: "lazy", onerror: plain });
  node.append(picture);
  return node;
}

export const discordBadge = (discord, words = false) => h("span.discord", { title: discord.name ? "Discord: " + discord.name : "Discord linked" }, h("i.logo"), words && (discord.name ? "@" + discord.name : "Discord linked"));

/** Words with their marks, links and names. `seen` keeps each picture to its first mention. */
export function rich(source, { names = [], seen = new Set(), runs = null } = {}) {
  const out = document.createDocumentFragment();
  for (const run of linked(runs ?? inline(source), names)) {
    let node;
    if (run.name) {
      const name = run.name, first = !seen.has(name.kind + name.id);
      seen.add(name.kind + name.id);
      node = h("span.name", { role: "button", tabindex: "0", onclick: () => nameSheet(name), onkeydown: (event) => { if (event.key === "Enter" && event.target === event.currentTarget) nameSheet(name); } }, first && name.kind !== "party" && face(name, 19), run.text, first && name.discord && discordBadge(name.discord), first && name.ticker && h("span.ticker", null, name.ticker));
    } else if (run.code) node = h("code", null, run.text);
    else if (run.link && webLink(run.link)) { const url = webLink(run.link); node = h("a", { href: url, title: url, onclick: (event) => { event.preventDefault(); openLink(url); } }, run.text); }
    else node = document.createTextNode(run.text);
    if (run.strike) node = h("s", null, node);
    if (run.italic) node = h("em", null, node);
    if (run.bold) node = h("strong", null, node);
    if (run.fade != null) { node = h("span", null, node); node.style.opacity = run.fade; }
    out.append(node);
  }
  return out;
}

export function peopleCard(rows, names) {
  const known = (who) => names.find((n) => n.name === who);
  return h("div.card.people", null, rows.map((row) => {
    const found = row.who.map(known).filter(Boolean);
    return h("div.person-row", null,
      found.length > 0 && h("div.faces", null, found.map((name) => h("button", { onclick: () => nameSheet(name), tabindex: "-1", "aria-hidden": "true" }, face(name, 36)))),
      h("div.grow", null, row.who.map((who) => {
        const name = known(who);
        return name ? h("button.who", { onclick: () => nameSheet(name) }, who, name.discord && discordBadge(name.discord), name.ticker && h("span.ticker", null, name.ticker), name.kind !== "country" && name.country && flagOf(name, 11)) : h("div.who", null, who);
      }), row.detail && h("div.foot.muted", null, rich(row.detail))),
      row.value && h("div.value.number", { "data-tone": row.tone }, row.value));
  }));
}

/** Everything known about one name, and what can be done with it. */
export function nameSheet(name) {
  const facts = [
    name.banned && ["Account", "Banned"], name.kind === "politician" && ["Played by", "The game"], name.party && ["Party", name.party], name.office && ["Office", name.office],
    name.ticker && ["Ticker", name.ticker], typeof name.price === "number" && ["Share price", name.price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })], name.head && ["Run by", name.head]
  ].filter(Boolean);
  const asks = { player: [`What has ${name.name} been doing lately?`, `Check ${name.name} for linked accounts`], politician: [`What has ${name.name} been doing lately?`], country: [`How is ${name.name} doing right now?`] }[name.kind] ?? [`How is ${name.name} doing?`];
  const place = name.kind === "country" ? "" : [name.state, name.countryName].filter(Boolean).join(", ");
  sheet("", (body, close) => {
    const rows = facts.map(([label, value]) => h("div.fact", null, h("span.muted", null, label), h("span", null, value)));
    if (name.kind === "player") {
      const id = name.discord?.id;
      rows.push(h("div.fact", null, h("span.muted", null, "Discord"), digits(id) ? h("button.link", { onclick: () => openLink("https://discord.com/users/" + id) }, discordBadge(name.discord, true)) : h("span.muted", null, "Not linked")));
    }
    body.append(h("div.name-head", null, face(name, 68), h("div", null, h("h3", null, name.name), (place || name.country) && h("p.muted", null, flagOf(name), " ", place))),
      rows.length ? h("div.card.facts", null, rows) : "",
      h("div.stack", null, webLink(name.url) && pill("Open in the game", () => { close(); openLink(name.url); }, { wide: true }), asks.map((words) => pill(words, () => { close(); askAndy(words); }, { quiet: true, wide: true }))));
  }, { className: "small" });
}
