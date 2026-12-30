// Small helpers for building the page. Text is always text: nothing here can
// turn a string into markup.
const SVG = "http://www.w3.org/2000/svg";

function put(node, child) {
  if (child == null || child === false) return;
  if (Array.isArray(child)) { for (const each of child) put(node, each); return; }
  node.append(child instanceof Node ? child : document.createTextNode(String(child)));
}

/** h("button.pill.solid", { onclick, "aria-label": "Send" }, "Send") */
export function h(name, props, ...children) {
  const [tag, ...classes] = name.split(".");
  const node = document.createElement(tag || "div");
  if (classes.length) node.className = classes.join(" ");
  if (tag === "button") node.type = "button";
  for (const key in props) {
    const value = props[key];
    if (value == null || value === false) continue;
    if (key === "style") style(node, value);
    else if (key.startsWith("on") || key === "value" || key === "disabled" || key === "textContent") node[key] = value;
    else if (key === "class") node.classList.add(...value.split(" ").filter(Boolean));
    else node.setAttribute(key, value === true ? "" : value);
  }
  put(node, children);
  return node;
}

export function style(node, values) {
  for (const key in values) {
    if (key.startsWith("--")) node.style.setProperty(key, values[key]);
    else node.style[key] = values[key];
  }
  return node;
}

export function svg(tag, props, ...children) {
  const node = document.createElementNS(SVG, tag);
  for (const key in props) if (props[key] != null) node.setAttribute(key, props[key]);
  for (const child of children.flat()) if (child) node.append(child);
  return node;
}

export const clear = (node, ...children) => { node.replaceChildren(); put(node, children); return node; };

/** Puts exactly these nodes in this order, touching only the ones that moved. */
export function arrange(parent, wanted) {
  let at = parent.firstChild;
  for (const node of wanted) {
    if (!node) continue;
    if (node === at) at = at.nextSibling;
    else parent.insertBefore(node, at);
  }
  while (at) { const next = at.nextSibling; at.remove(); at = next; }
}

/** Changes the words only when they differ, so nothing flashes. */
export function say(node, text) { if (node.textContent !== text) node.textContent = text; return node; }

export const wait = (ms) => new Promise((done) => setTimeout(done, ms));
export const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
