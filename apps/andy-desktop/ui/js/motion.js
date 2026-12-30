// The phone app's springs, for the browser's own animation engine. Only
// transform, opacity and small filters move, so the compositor does the work.
const less = matchMedia("(prefers-reduced-motion: reduce)");
export const calm = () => less.matches || document.documentElement.classList.contains("still");
const linear = CSS.supports("transition-timing-function", "linear(0, 1)");
const known = new Map();

/** Where a spring is after `t` seconds, from 0 to 1. `duration` and `bounce` mean what they do in SwiftUI. */
export function springAt(t, duration, bounce) {
  const w = (2 * Math.PI) / duration, z = 1 - bounce;
  if (z < 1) {
    const d = w * Math.sqrt(1 - z * z);
    return 1 - Math.exp(-z * w * t) * (Math.cos(d * t) + ((z * w) / d) * Math.sin(d * t));
  }
  return 1 - Math.exp(-w * t) * (1 + w * t);
}

export function spring(duration = 0.5, bounce = 0) {
  const key = `${duration}/${bounce}`;
  if (known.has(key)) return known.get(key);
  // Long enough for the last visible movement to be over.
  const settle = (duration / (2 * Math.PI * Math.max(0.12, 1 - bounce))) * 7;
  let easing = "cubic-bezier(.22,1,.36,1)";
  if (linear) {
    const points = [];
    for (let i = 0; i <= 48; i++) points.push(springAt((settle * i) / 48, duration, bounce).toFixed(4));
    points[48] = "1";
    easing = `linear(${points.join(",")})`;
  }
  const made = { duration: settle * 1000, easing };
  known.set(key, made);
  return made;
}

export const smooth = (duration) => spring(duration, 0);
export const snappy = (duration = 0.28) => spring(duration, 0.15);

/** Runs a move, or skips straight to its end for anyone who asked for less motion. */
export function animate(node, frames, timing = {}) {
  if (calm()) return { finished: Promise.resolve(), cancel() {} };
  const move = node.animate(frames, { fill: "backwards", ...timing });
  move.finished.catch(() => {});
  return move;
}

export function fadeIn(node, y = 0, timing = smooth(0.35)) {
  return animate(node, [{ opacity: 0, transform: `translateY(${y}px)` }, { opacity: 1, transform: "none" }], timing);
}

export async function leave(node, frames = [{ opacity: 1 }, { opacity: 0, transform: "scale(.94)" }]) {
  if (!node.isConnected) return;
  node.style.pointerEvents = "none";
  await animate(node, frames, { duration: 170, easing: "ease-in", fill: "forwards" }).finished.catch(() => {});
  node.remove();
}

/** A card tips up into place the first time it is seen. */
export function arrive(node, index = 0) {
  node.classList.add("arriving");
  const move = animate(node, [
    { opacity: 0, transform: "perspective(700px) translateY(34px) rotateX(-18deg) scale(.9)", filter: "blur(5px)" },
    { opacity: 1, transform: "perspective(700px) translateY(0) rotateX(0) scale(1)", filter: "blur(0)" }
  ], { ...spring(0.62, 0.24), delay: Math.min(index, 9) * 60 });
  setTimeout(() => node.classList.add("drawn"), calm() ? 0 : 140 + Math.min(index, 9) * 60);
  return move;
}

/** A message just sent leaves the box and springs up into place. */
export function launch(node) {
  node.style.transformOrigin = "bottom right";
  return animate(node, [
    { opacity: 0.2, transform: "translateY(74px) scale(1.12,.82)", filter: "blur(3px)" },
    { opacity: 1, transform: "none", filter: "blur(0)" }
  ], spring(0.52, 0.3));
}

/** Moves things that changed place from where they were. */
export function glide(nodes, change, timing = spring(0.46, 0.26)) {
  const before = new Map(nodes().map((node) => [node, node.getBoundingClientRect()]));
  change();
  if (calm()) return;
  for (const node of nodes()) {
    const was = before.get(node), now = node.getBoundingClientRect();
    if (!was) { animate(node, [{ opacity: 0, transform: "scale(.92)" }, { opacity: 1, transform: "none" }], timing); continue; }
    const x = was.left - now.left, y = was.top - now.top;
    if (Math.abs(x) > 0.5 || Math.abs(y) > 0.5) node.animate([{ transform: `translate(${x}px,${y}px)` }, { transform: "none" }], timing);
  }
}

/** Words that change place softly: the old ones blur out as the new ones come in. */
export function swap(node, text) {
  if (node.textContent === text) return;
  const first = !node.textContent;
  node.textContent = text;
  if (!first) animate(node, [{ opacity: 0, filter: "blur(4px)", transform: "scale(.97)" }, { opacity: 1, filter: "blur(0)", transform: "none" }], smooth(0.35));
}

// One clock for everything drawn by hand. It stops when nothing needs it.
const running = new Set();
let ticking = false, last = 0;
function tick(now) {
  const step = last ? Math.min(0.1, (now - last) / 1000) : 0;
  last = now;
  for (const each of [...running]) if (each(step, now / 1000) === false) running.delete(each);
  if (running.size) requestAnimationFrame(tick); else { ticking = false; last = 0; }
}
export function onFrame(each) {
  running.add(each);
  if (!ticking) { ticking = true; requestAnimationFrame(tick); }
  return () => running.delete(each);
}
