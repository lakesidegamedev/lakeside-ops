// The phone app's three shaders, moved from Metal to WebGL with the same
// numbers in both: the light behind the screen, the orb and the fire.
const common = `#version 300 es
precision highp float;
uniform vec2 R; uniform float T, E, W, D, F, S; uniform vec3 K;
out vec4 color;
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p); f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float soft(vec2 p) { return noise(p) * 0.66 + noise(p * 1.9 + 7.3) * 0.34; }
float sq(float x) { return x * x; }
`;
const close = `
void main() { color = draw(vec2(gl_FragCoord.x, R.y - gl_FragCoord.y)); }`;

export const veil = common + `vec4 draw(vec2 P) {
    float x = P.x / R.x, y = P.y / R.y, s = F;
    vec2 w = vec2(soft(vec2(x * 1.1 + s, y * 1.3 - s * 0.5)), soft(vec2(x * 1.2 - s * 0.6, y * 1.1 + s) + 5.2));
    float ridge = 0.80 - 0.20 * E - 0.26 * (w.x - 0.5) - 0.10 * sin(x * 3.0 + s * 2.0);
    float body = smoothstep(ridge - 0.34, 1.12, y);
    float seam = exp(-sq((y - ridge - 0.10 + 0.18 * (w.y - 0.5)) / 0.085)) * (0.35 + 0.65 * w.y);
    float crown = exp(-sq((y + 0.02) / 0.17)) * (0.35 + 0.65 * w.x);
    vec3 blue = K * 0.42, violet = K * 0.40 + vec3(0.06, 0.012, 0.010), ice = mix(K, vec3(0.62, 0.66, 0.64), 0.45);
    vec3 amber = vec3(0.42, 0.29, 0.21), rose = vec3(0.30, 0.20, 0.20);
    vec3 c = mix(blue, violet, smoothstep(0.34, 0.70, w.x));
    c = mix(c, mix(rose, amber, smoothstep(0.3, 0.7, w.x)), W * 0.8);
    vec3 l = mix(ice, vec3(1.0, 0.72, 0.45), W * 0.8);
    vec3 night = vec3(0.018, 0.019, 0.024) + c * body * (0.60 + 0.30 * E) + l * seam * (0.055 + 0.07 * E) + c * crown * 0.22;
    vec3 paper = vec3(0.970, 0.971, 0.975);
    vec3 tint = mix(mix(vec3(0.80) + K * 0.205, vec3(0.835, 0.82, 0.83) + K * 0.165, smoothstep(0.34, 0.70, w.x)), vec3(0.945, 0.905, 0.870), W * 0.8);
    vec3 day = mix(paper, tint, clamp(body * 0.95 + crown * 0.35, 0.0, 1.0)) + seam * 0.06;
    vec3 col = mix(day, night, D);
    col += (hash(P.xy + fract(T)) - 0.5) / 110.0;
    return vec4(col, 1.0);
}` + close;

export const orb = common + `vec4 draw(vec2 P) {
    float side = min(R.x, R.y);
    vec2 p = (P.xy * 2.0 - R) / side * 1.42;
    float a = atan(p.y, p.x), wob = 0.010 + 0.045 * E;
    // Breathes while Andy thinks and swells with his voice.
    float beat = 0.5 + 0.5 * sin(T * 3.1), pulse = E * beat;
    float edge = (0.92 + 0.07 * E + 0.045 * pulse) * (1.0 - wob * (sin(a * 3.0 + T * 1.3) + sin(a * 2.0 - T * 0.9) + 1.0) * 0.5);
    float r = length(p) / edge, px = 3.0 / side, mask = 1.0 - smoothstep(0.90 - px, 1.0 + px, r);
    float z = sqrt(max(0.0, 1.0 - r * r));
    vec3 n = vec3(p / edge, z);
    // Mist under the glass, in wide soft billows. S is the storm: high while he thinks, low while a tool runs.
    float s = F, turn = (1.0 - r * r) * (0.20 + 0.75 * S) * sin(s * 0.45) + s * 0.10 * S;
    vec2 q = mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * n.xy * (0.60 + 0.18 * (1.0 - z));
    vec2 w = vec2(soft(q * 1.15 + vec2(s * 0.8, s * 0.3)), soft(q * 1.15 + vec2(-s * 0.4, s * 0.7) + 4.0)) - 0.5;
    vec2 v = vec2(soft(q * 2.1 + w * 1.5 + vec2(-s * 0.6, s * 0.9) + 9.0), soft(q * 2.1 - w * 1.3 + vec2(s * 0.7, -s * 0.5) + 2.0)) - 0.5;
    float far = w.x * 1.25 + v.x * (0.55 + 0.75 * S), near = w.y * 1.15 + v.y * (0.60 + 0.80 * S);
    vec3 base = mix(K, vec3(0.62, 0.42, 0.28), W), deep = base * 0.13 + vec3(0.008, 0.010, 0.018), light = mix(base, vec3(0.95, 0.97, 1.0), 0.46) * 1.06;
    // One colour from shadow to light: a far bank of cloud, then a nearer veil drifting over it.
    float wisp = soft(q * 4.2 + w * 3.0 + v * 1.8 + vec2(s * 0.5, -s * 0.8)) - 0.5;
    float h = smoothstep(-0.50, 0.56, far + wisp * 0.34 + n.y * mix(0.46, 0.24, S));
    vec3 A = light, C = base, c = mix(deep, base * 1.08, h);
    c = mix(c, light, smoothstep(-0.06, 0.66, near + wisp * 0.42 + n.y * 0.16) * (0.62 + 0.16 * S));
    c += base * exp(-r * r * 2.2) * (0.10 + 0.16 * E);
    // Sheet lightning: a wide glow somewhere inside the cloud, now and then, only in a storm.
    vec2 where = vec2(noise(vec2(floor(T * 0.9), 5.0)), noise(vec2(floor(T * 0.9), 9.0))) - 0.5;
    c += light * S * exp(-dot(n.xy - where, n.xy - where) * 3.2) * pow(noise(vec2(T * 2.6, 3.0)), 3.0) * sin(fract(T * 0.9) * 3.14159) * (0.55 + 0.6 * max(0.0, far));
    // A little dust hanging in it.
    vec2 g = (q + w * 0.25 + vec2(s * 0.10, -s * 0.05)) * 10.0, id = floor(g);
    float pick = hash(id + 3.1);
    vec2 at = fract(g) - 0.5 - (vec2(hash(id), hash(id + 8.7)) - 0.5) * 0.5;
    c += light * exp(-dot(at, at) * 90.0) * step(0.62 - 0.22 * S, pick) * (0.5 + 0.5 * sin(T * (0.6 + 1.6 * pick) + pick * 40.0)) * 0.20 * z;
    c *= 0.84 + 0.20 * z;
    float fres = pow(1.0 - z, 3.0);
    vec3 film = 0.5 + 0.5 * cos(6.28318 * (vec3(0.02, 0.30, 0.54) + 0.62 + n.x * 0.20 - n.y * 0.28));
    c += mix(vec3(0.80, 0.85, 0.92), film, 0.16) * fres * 0.16;
    float key = smoothstep(0.945, 0.985, dot(n, normalize(vec3(-0.42, -0.62, 0.66))));
    float bloom = pow(max(0.0, dot(n, normalize(vec3(-0.40, -0.66, 0.62)))), 7.0);
    float under = pow(max(0.0, dot(n, normalize(vec3(0.35, 0.86, 0.30)))), 7.0);
    c += key * 0.05 + bloom * 0.14 + under * A * 0.30;
    c += (A * 0.20 + C * 0.30) * pulse * (0.25 + 0.75 * z);
    // Mild film grain, strongest in the middle tones, a new frame of it twelve times a second.
    float tone = dot(c, vec3(0.30, 0.55, 0.15));
    float grain = hash(floor(P / max(1.0, side / 320.0)) + floor(fract(T * 0.02) * 600.0) * 1.37) - 0.5;
    c = c / (1.0 + 0.22 * c * c);
    c += grain * (0.040 + 0.105 * sqrt(clamp(tone, 0.0, 1.0)) * (1.0 - 0.6 * tone));
    float ha = exp(-max(0.0, r - 1.0) * (4.2 - 1.7 * E)) * (1.0 - mask) * (1.0 - smoothstep(1.0, 1.42, length(p))) * (0.13 + 0.17 * E + 0.26 * pulse) * mix(0.55, 1.0, D);
    vec3 hc = mix(base * 1.1, light, 0.35 * E);
    return vec4(clamp(c, 0.0, 1.0) * mask + hc * ha, clamp(mask + ha, 0.0, 1.0));
}` + close;

/** Fire hugging a pill 30 points tall, in a box 100 points tall. */
export const flame = common + `vec4 draw(vec2 P) {
    float k = 100.0 / R.y, t = F, heat = clamp(E, 0.0, 1.0);
    vec2 p = vec2((P.x - R.x * 0.5) * k, (R.y - P.y) * k - 20.0);
    float wide = R.x * k * 0.5 - 28.0;
    float d = max(0.0, length(vec2(max(abs(p.x) - wide, 0.0), p.y)) - 14.0);
    float a = soft(vec2(p.x * 0.050, p.y * 0.030 - t * 1.25) + 40.0);
    float b = soft(vec2(p.x * 0.115 + a * 1.6, p.y * 0.050 - t * 2.2) + 9.0);
    float up = smoothstep(-6.0, 14.0, p.y);
    float f = a * 0.55 + b * 0.80 - 0.10 - d / mix(4.5, mix(9.0, 30.0, heat), up) * 0.86;
    float body = smoothstep(0.0, 0.26, f), core = smoothstep(0.20, 0.62, f);
    vec3 c = mix(vec3(0.84, 0.20, 0.06), vec3(1.0, 0.47, 0.11), body);
    c = mix(c, vec3(1.0, 0.82, 0.48), core * mix(0.4, 1.0, heat));
    float edge = smoothstep(-20.0, -16.0, p.y) * smoothstep(wide + 28.0, wide + 23.0, abs(p.x)) * smoothstep(52.0, 38.0, p.y);
    float lit = smoothstep(0.0, 0.35, heat);
    float alpha = body * mix(0.70, 0.95, heat) * edge * lit;
    vec3 sum = c * alpha;
    for (int i = 0; i < 10; i++) {
        float s = hash(vec2(float(i), 3.7)), q = hash(vec2(float(i), 11.3));
        float life = fract(t * (0.24 + 0.26 * s) + q * 5.0);
        vec2 at = vec2((q * 2.0 - 1.0) * (wide + 8.0) + sin(life * 6.0 + s * 9.0) * 5.0, 12.0 + life * (44.0 + 20.0 * heat));
        float size = mix(1.25, 0.35, life);
        float spark = exp(-dot(p - at, p - at) / (size * size)) * smoothstep(0.0, 0.12, life) * (1.0 - life) * smoothstep(0.45, 0.95, heat);
        sum += mix(vec3(1.0, 0.84, 0.52), vec3(1.0, 0.40, 0.12), life) * spark;
        alpha = clamp(alpha + spark, 0.0, 1.0);
    }
    return vec4(sum, alpha);
}` + close;
