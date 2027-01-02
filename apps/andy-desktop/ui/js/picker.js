// Every model that can answer, grouped by who runs it.
import { call } from "#native";
import { h } from "./dom.js";
import { icon } from "./icons.js";
import { favourites, matching, modelName } from "./models.js";
import { modelMark, plainIcon, sheet, spinner } from "./parts.js";
import { chosenModel, current, loadModels, newLocal, on, setLocal, setModel, shout, store } from "./store.js";

const SHOWN = 5, CACHE_MS = 30_000;
let cachedLocal = null, cachedPlans = null, cachedAt = 0;

export function modelSheet() {
  sheet("Model", (body, close) => {
    const open = new Set(), rows = h("div.choice-rows", { role: "listbox" }), here = current()?.local;
    let needle = "", local = cachedLocal && Date.now() - cachedAt < CACHE_MS ? cachedLocal : null, plans = cachedPlans && Date.now() - cachedAt < CACHE_MS ? cachedPlans : null, active = -1;
    const search = h("input", { type: "search", placeholder: "Search models", spellcheck: "false", autofocus: true, oninput: () => { needle = search.value; active = -1; draw(); }, onkeydown: (event) => {
      const buttons = [...rows.querySelectorAll("button.choice-row")];
      if (!buttons.length) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        active = active < 0 ? (event.key === "ArrowDown" ? 0 : buttons.length - 1) : (active + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
        buttons.forEach((b, i) => { b.classList.toggle("active", i === active); if (i === active) b.scrollIntoView({ block: "nearest" }); });
      } else if (event.key === "Enter" && active >= 0 && buttons[active]) {
        event.preventDefault();
        buttons[active].click();
      }
    } });
    const row = (title, value, detail, pick, chosen) => h("button.choice-row.slim", { "aria-pressed": String(chosen), onclick: () => { pick(); close(); } },
      value ? h("span.lead", null, modelMark(value, 18)) : h("span.lead", null, icon("wand", 17)), h("span.grow.clip", null, title), detail && h("small.muted", null, detail), chosen && icon("check", 15, 2.4));
    const group = (provider, pick, chosen, detail) => {
      const all = needle.trim() || open.has(provider.id), rest = provider.models.length - SHOWN;
      rows.append(h("h4.group", null, provider.name, provider.plan ? h("small.muted", null, "Your plan") : provider.away === false && h("small.muted", null, "On this computer")));
      for (const model of all ? provider.models : provider.models.slice(0, SHOWN)) rows.append(row(provider.names?.[model] ?? modelName(model), model, detail, () => pick(model, provider.names?.[model]), chosen(model)));
      if (!all && rest > 0) rows.append(h("button.more.muted", { onclick: () => { open.add(provider.id); draw(); } }, `${rest} more`));
    };
    const fetchLocal = (force = false) => {
      if (!force && local && plans) return;
      if (force) { local = null; plans = null; draw(); }
      Promise.all([
        call("local_models").then((found) => found ?? [], () => []),
        call("plans_state").then((found) => found ?? [], () => [])
      ]).then(([l, p]) => { cachedLocal = local = l; cachedPlans = plans = p; cachedAt = Date.now(); draw(); });
    };
    function draw() {
      rows.replaceChildren();
      active = -1;
      const now = chosenModel(), bare = !needle.trim(), found = matching(needle, store.providers);
      const localFound = matching(needle, (local ?? []).filter((p) => p.models.length).map((p) => ({ id: p.id, name: p.name, away: p.models.every((m) => m.away), models: p.models.map((m) => m.id) })));
      const planFound = matching(needle, (plans ?? []).filter((p) => p.models.length).map((p) => ({ id: p.id, name: p.name, plan: true, names: Object.fromEntries(p.models.map((m) => [m.id, m.name])), models: p.models.map((m) => m.id) })));
      const pickLocal = (provider) => (model, name = null) => (here ? setLocal(store.selected, { provider, model, name }) : newLocal(provider, model, name));
      if (!here) {
        const chosen = (value) => now != null && (now === value || value.endsWith("/" + now));
        if (bare && store.can.models) {
          rows.append(row("Automatic", null, "Andy picks", () => setModel(null), !now));
          const top = favourites(store.kept.modelUse, store.providers);
          if (top.length) rows.append(h("h4.group", null, "Most used"));
          for (const value of top) rows.append(row(modelName(value), value, store.providers.find((p) => value.startsWith(p.id + "/"))?.name, () => setModel(value), chosen(value)));
        }
        for (const provider of found) group(provider, (model) => setModel(`${provider.id}/${model}`), (model) => chosen(`${provider.id}/${model}`));
      }
      for (const provider of [...planFound, ...localFound]) group(provider, pickLocal(provider.id), (model) => here?.provider === provider.id && here.model === model, here ? null : "New chat");
      if (!local || !plans) rows.append(h("div.waiting.foot.muted", null, spinner(13), "Looking for models on this computer"));
      if (local && plans && !found.length && !localFound.length && !planFound.length) rows.append(h("p.sub.muted", null, bare && store.can.models ? "Models did not load. Close this and try again." : bare ? "No models on this computer." : "No model matches that."));
      if (bare && plans?.some((p) => p.state !== "ready")) rows.append(h("button.choice-row.slim", { onclick: () => { close(); shout("local-setup"); } }, h("span.lead", null, icon("plus", 17)), h("span.grow", null, "Use your own plan"), h("small.muted", null, plans.filter((p) => p.state !== "ready").map((p) => p.name).join(", "))));
    }
    body.append(h("label.search", null, icon("search", 16), search, plainIcon("refresh", "Refresh models", () => { if (store.boot.paired) loadModels(); fetchLocal(true); }, 13), plainIcon("x", "Clear", () => { search.value = needle = ""; draw(); search.focus(); }, 13)), rows);
    draw();
    const off = on("models", draw);
    if (store.boot.paired) loadModels();
    fetchLocal(false);
    return off;
  });
}
