// The colour of Andy: his ball, the light behind the screen and the highlights.
const TONES = {
  ice: { name: "Ice", ball: [0.30, 0.40, 0.61], dark: "#c3d0e0", light: "#3d4e6c" },
  violet: { name: "Violet", ball: [0.44, 0.32, 0.68], dark: "#d3c8ee", light: "#57437f" },
  teal: { name: "Teal", ball: [0.16, 0.46, 0.50], dark: "#b5dcdc", light: "#1f5c61" },
  rose: { name: "Rose", ball: [0.62, 0.30, 0.44], dark: "#ecc6d3", light: "#85405a" },
  moss: { name: "Moss", ball: [0.25, 0.47, 0.32], dark: "#c3ddc8", light: "#35603f" },
  graphite: { name: "Graphite", ball: [0.42, 0.44, 0.49], dark: "#d2d5da", light: "#4a4e57" },
};
export const TONE_LIST = Object.entries(TONES).map(([id, t]) => ({ id, name: t.name, swatch: `rgb(${t.ball.map((v) => Math.round(Math.min(1, v * 1.35) * 255)).join(" ")})` }));
let now = TONES.ice;
export const tone = () => now.ball;
/** Called at the start, when the colour changes, and when light and dark swap. */
export function applyTone(id) {
  now = TONES[id] ?? now;
  const root = document.documentElement;
  root.style.setProperty("--accent", root.classList.contains("light") ? now.light : now.dark);
}
