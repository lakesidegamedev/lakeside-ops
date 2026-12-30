import { h } from "./dom.js";
import { pill, sheet } from "./parts.js";
import { renameThread, thread } from "./store.js";

export function renameSheet(id) {
  sheet("Rename", (body, close) => {
    const box = h("input", { value: thread(id)?.title ?? "", maxlength: 120, autofocus: true, "aria-label": "Name" });
    const save = () => { const title = box.value.trim(); close(); if (title) renameThread(id, title); };
    box.onkeydown = (event) => { if (event.key === "Enter") save(); };
    body.append(h("div.stack", null, box, pill("Save", save, { wide: true })));
    requestAnimationFrame(() => box.select());
  }, { className: "small" });
}
