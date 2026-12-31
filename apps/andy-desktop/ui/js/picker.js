// Every model that can answer, grouped by who runs it.
import { call } from "#native";
import { h } from "./dom.js";
import { icon } from "./icons.js";
import { favourites, matching, modelName } from "./models.js";
import { modelMark, plainIcon, sheet, spinner } from "./parts.js";
import { chosenModel, current, loadModels, newLocal, on, setLocal, setModel, store } from "./store.js";

const SHOWN = 5;

export function modelSheet() {
  sheet("Model", (body, close) => {
    const open = new Set(), rows = h("div.choice-rows"), here = current()?.local;
    let needle = "", local = null;
    const search = h("input", { type: "search", placeholder: "Search models", spellcheck: "false", autofocus: true, oninput: () => { needle = search.value; draw(); } });
    const row = (title, value, detail, pick, chosen) => h("button.choice-row.slim", { "aria-pressed": String(chosen), onclick: () => { pick(); close(); } },
      value ? h("span.lead", null, modelMark(value, 18)) : h("span.lead", null, icon("wand", 17)), h("span.grow.clip", null, title), detail && h("small.muted", null, detail), chosen && icon("check", 15, 2.4));
    const group = (provider, pick, chosen, detail) => {
      const all = needle.trim() || open.has(provider.id), rest = provider.models.length - SHOWN;
      rows.append(h("h4.group", null, provider.name, provider.away === false && h("small.muted", null, "On this computer")));
      for (const model of all ? provider.models : provider.models.slice(0, SHOWN)) rows.append(row(modelName(model), model, detail, () => pick(model), chosen(model)));
      if (!all && rest > 0) rows.append(h("button.more.muted", { onclick: () => { open.add(provider.id); draw(); } }, `${rest} more`));
    };
    function draw() {
      rows.replaceChildren();
      const now = chosenModel(), bare = !needle.trim(), found = matching(needle, store.providers);
      const localFound = matching(needle, (local ?? []).filter((p) => p.models.length).map((p) => ({ id: p.id, name: p.name, away: p.models.every((m) => m.away), models: p.models.map((m) => m.id) })));
      const pickLocal = (provider) => (model) => (here ? setLocal(store.selected, { provider, model }) : newLocal(provider, model));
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
      for (const provider of localFound) group(provider, pickLocal(provider.id), (model) => here?.provider === provider.id && here.model === model, here ? null : "New chat, without Andy");
      if (!local) rows.append(h("div.waiting.foot.muted", null, spinner(13), "Looking for models on this computer"));
      if (local && !found.length && !localFound.length) rows.append(h("p.sub.muted", null, bare && store.can.models ? "Models did not load. Close this and try again." : bare ? "No models on this computer." : "No model matches that."));
    }
    body.append(h("label.search", null, icon("search", 16), search, plainIcon("x", "Clear", () => { search.value = needle = ""; draw(); search.focus(); }, 13)), rows);
    draw();
    const off = on("models", draw);
    if (store.boot.paired) loadModels();
    call("local_models").then((found) => { local = found; draw(); }, () => { local = []; draw(); });
    return off;
  });
}
