// Who made a model, how its name reads, and which ones get used most.
import { isDigit } from "./text.js";

const SIGNS = [
  ["deepseek", "deepseek"], ["gemini", "gemini"], ["gemma", "gemini"], ["claude", "claude"], ["gpt", "openai"], ["codex", "openai"],
  ["qwen", "qwen"], ["glm", "zhipu"], ["kimi", "moonshot"], ["minimax", "minimax"], ["mistral", "mistral"], ["devstral", "mistral"],
  ["grok", "grok"], ["muse", "meta"], ["llama", "meta"], ["nemotron", "nvidia"]
];
const SPELLED = { deepseek: "DeepSeek", gpt: "GPT", glm: "GLM", minimax: "MiniMax", oss: "OSS", codex: "Codex" };

/** Null when the maker is not known, so a wrong mark is never shown. */
export function brand(model) {
  const name = shortName(model ?? "").toLowerCase();
  return SIGNS.find(([sign]) => name.includes(sign))?.[1] ?? null;
}

const shortName = (raw) => raw.split("/").at(-1).split(":")[0];

/** "deepseek-v4.1-flash:1214" reads as "DeepSeek V4.1 Flash". */
export function modelName(raw) {
  const words = [];
  let number = false;
  for (const part of shortName(raw).split("-").flatMap((p) => p.split("_")).filter(Boolean)) {
    const digits = [...part].every((c) => isDigit(c) || c === ".");
    if (digits && number && part.length <= 2 && words.length && !words.at(-1).includes(".")) words[words.length - 1] += "." + part;
    else words.push(Object.hasOwn(SPELLED, part.toLowerCase()) ? SPELLED[part.toLowerCase()] : part[0].toUpperCase() + part.slice(1));
    number = digits;
  }
  return words.join(" ");
}

/** What a chat on this computer runs on, by the name its own service gives it. */
export const localName = (local) => local.name || modelName(local.model);

/** Older use fades, so the list follows what gets reached for now. */
export function counted(scores, model) {
  const next = {};
  for (const [name, score] of Object.entries(scores ?? {})) if (score * 0.97 > 0.05) next[name] = score * 0.97;
  next[model] = (next[model] ?? 0) + 1;
  return next;
}

export function favourites(scores, providers, most = 4) {
  const here = new Set(providers.flatMap((p) => p.models.map((m) => `${p.id}/${m}`)));
  return Object.entries(scores ?? {}).filter(([name]) => here.has(name)).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, most).map(([name]) => name);
}

export function matching(needle, providers) {
  const wanted = needle.trim().toLowerCase();
  if (!wanted) return providers;
  return providers.map((p) => p.name.toLowerCase().includes(wanted) ? p : { ...p, models: p.models.filter((m) => m.toLowerCase().includes(wanted) || (p.names?.[m] ?? modelName(m)).toLowerCase().includes(wanted)) }).filter((p) => p.models.length);
}
