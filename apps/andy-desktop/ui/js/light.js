// Draws the shaders. A canvas is painted only while something in it is moving:
// never when the window is hidden, and not once the desk has gone quiet.
import { calm, onFrame } from "./motion.js";
import * as shaders from "./shaders.js";
import { tone } from "./tones.js";

const WHOLE = new Float32Array([-1, -1, 3, -1, -1, 3]);
const lights = new Set();
const REST = 20_000;
let quietAt = performance.now() + REST;
let resting = false;

const away = () => document.hidden || resting;
function stir() {
  quietAt = performance.now() + REST;
  if (resting) { resting = false; for (const light of lights) light.wake(); }
}
for (const name of ["pointermove", "pointerdown", "keydown", "wheel", "focus"]) addEventListener(name, stir, { passive: true, capture: true });
document.addEventListener("visibilitychange", () => { if (!document.hidden) stir(); for (const light of lights) light.wake(); });
// Behind another window only his work keeps moving.
addEventListener("blur", () => { resting = true; });
setInterval(() => { if (!resting && performance.now() > quietAt) resting = true; }, 5000);

export class Light {
  /** `scale` is how many pixels to draw for each one shown. Soft light needs few. */
  constructor(name, { scale = 1, fps = 30, className = "" } = {}) {
    this.name = name;
    this.scale = scale;
    this.gap = fps ? 1 / fps : 0;
    this.canvas = document.createElement("canvas");
    this.canvas.className = "light " + className;
    this.canvas.setAttribute("aria-hidden", "true");
    this.goal = { energy: 0, warm: 0, storm: 0 };
    this.now = null;
    this.alive = false;
    this.working = false;
    this.clock = 9.4;
    this.aim = [0.5, 0.5];
    this.flow = 1.7;
    this.waited = 0;
    this.sizer = new ResizeObserver(() => { this.measure(); this.wake(); });
    this.sizer.observe(this.canvas);
    lights.add(this);
  }

  prepare() {
    if (this.gl !== undefined) return this.gl;
    const gl = this.canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, powerPreference: "low-power" });
    this.gl = gl || null;
    if (!gl) { this.canvas.classList.add("plain"); return null; }
    this.canvas.addEventListener("webglcontextlost", (event) => { event.preventDefault(); this.gl = null; });
    this.canvas.addEventListener("webglcontextrestored", () => { this.gl = undefined; this.wake(); });
    const program = gl.createProgram();
    for (const [kind, text] of [[gl.VERTEX_SHADER, "#version 300 es\nin vec2 at; void main() { gl_Position = vec4(at, 0.0, 1.0); }"], [gl.FRAGMENT_SHADER, shaders[this.name]]]) {
      const shader = gl.createShader(kind);
      gl.shaderSource(shader, text);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      if (HARNESS) for (const shader of gl.getAttachedShaders(program)) console.error(gl.getShaderInfoLog(shader));
      this.gl = null;
      this.canvas.classList.add("plain");
      return null;
    }
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, WHOLE, gl.STATIC_DRAW);
    const at = gl.getAttribLocation(program, "at");
    gl.enableVertexAttribArray(at);
    gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
    this.spots = Object.fromEntries(["R", "T", "E", "W", "D", "F", "S", "K", "C"].map((name) => [name, gl.getUniformLocation(program, name)]));
    return gl;
  }

  measure() {
    const box = this.canvas.getBoundingClientRect();
    const pixels = Math.min(2, devicePixelRatio || 1) * this.scale;
    this.size = [Math.round(this.canvas.offsetWidth * pixels), Math.round(this.canvas.offsetHeight * pixels)];
    return box;
  }

  /** energy: how hard Andy works. storm: he is thinking, not running a tool. warm: he waits on the owner. alive: whether to move at all. */
  set({ energy = this.goal.energy, warm = this.goal.warm, storm = this.goal.storm, alive = this.alive, working = this.working }) {
    this.goal = { energy, warm, storm };
    this.alive = alive;
    this.working = working;
    this.wake();
  }

  wake() {
    if (this.stop || !this.canvas.isConnected) return;
    this.stop = onFrame((step) => {
      if (!this.canvas.isConnected) { this.stop = null; return false; }
      const still = (this.size && (this.size[0] < 1 || this.size[1] < 1)) || calm() || !this.alive || document.hidden || (away() && !this.working);
      this.waited += step;
      if (!still && this.waited < this.gap * 0.92) return;
      const passed = this.waited;
      this.waited = 0;
      this.paint(still && calm() ? 0 : passed, calm());
      // A still light eases to where it is going, then stops costing anything.
      if (still && this.settled()) { this.stop = null; return false; }
    });
  }

  settled() { return !this.now || Math.abs(this.now.energy - this.goal.energy) < 0.004 && Math.abs(this.now.warm - this.goal.warm) < 0.004 && Math.abs(this.now.storm - this.goal.storm) < 0.004; }

  paint(step, jump) {
    const gl = this.prepare();
    this.now ??= { ...this.goal };
    if (jump || !gl) this.now = { ...this.goal };
    if (!gl) return;
    if (!this.size) this.measure();
    const [width, height] = this.size;
    if (width < 1 || height < 1) return;
    if (this.canvas.width !== width || this.canvas.height !== height) { this.canvas.width = width; this.canvas.height = height; }
    this.clock += step;
    const ease = 1 - Math.exp(-step * 6);
    this.now.energy += (this.goal.energy - this.now.energy) * ease;
    this.now.warm += (this.goal.warm - this.now.warm) * ease * 0.4;
    this.now.storm += (this.goal.storm - this.now.storm) * ease * 0.35;
    this.flow += step * (this.name === "orb" ? 0.18 + 0.3 * this.now.energy + 0.55 * this.now.storm : 0.05 + 0.09 * this.now.energy);
    gl.viewport(0, 0, width, height);
    gl.uniform2f(this.spots.R, width, height);
    gl.uniform1f(this.spots.T, this.clock % 4000);
    gl.uniform1f(this.spots.E, this.now.energy);
    gl.uniform1f(this.spots.W, this.now.warm);
    gl.uniform1f(this.spots.D, document.documentElement.classList.contains("light") ? 0 : 1);
    gl.uniform1f(this.spots.S, this.now.storm);
    gl.uniform3fv(this.spots.K, tone());
    gl.uniform2fv(this.spots.C, this.aim);
    gl.uniform1f(this.spots.F, this.flow % 4000);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  end() {
    this.stop?.();
    this.stop = null;
    this.sizer.disconnect();
    lights.delete(this);
    this.gl?.getExtension("WEBGL_lose_context")?.loseContext();
    this.canvas.remove();
  }
}

export const repaint = () => { for (const light of lights) light.wake(); };
