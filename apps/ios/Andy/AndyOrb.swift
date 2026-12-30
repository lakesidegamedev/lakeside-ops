import MetalKit
import SwiftUI

/// Andy's presence: a glass orb and the slow light behind the screen. Both are
/// one fragment shader each. They draw only while something is moving, at a
/// frame rate that matches how much is going on, and stop when off screen.
enum AndyShaders {
    static let source = """
    #include <metal_stdlib>
    using namespace metal;
    struct U { float2 R; float t; float energy; float warm; float dark; float flow; float storm; float red; float green; float blue; float spare; };
    vertex float4 andyVertex(uint id [[vertex_id]]) {
        float2 p = float2((id << 1) & 2, id & 2);
        return float4(p * 2.0 - 1.0, 0.0, 1.0);
    }
    static float hash(float2 p) { p = fract(p * float2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
    static float noise(float2 p) {
        float2 i = floor(p), f = fract(p); f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
        return mix(mix(hash(i), hash(i + float2(1, 0)), f.x), mix(hash(i + float2(0, 1)), hash(i + float2(1, 1)), f.x), f.y);
    }
    static float soft(float2 p) { return noise(p) * 0.66 + noise(p * 1.9 + 7.3) * 0.34; }
    static float sq(float x) { return x * x; }

    fragment float4 andyVeil(float4 pos [[position]], constant U &u [[buffer(0)]]) {
        float x = pos.x / u.R.x, y = pos.y / u.R.y, s = u.flow;
        float2 w = float2(soft(float2(x * 1.1 + s, y * 1.3 - s * 0.5)), soft(float2(x * 1.2 - s * 0.6, y * 1.1 + s) + 5.2));
        float ridge = 0.80 - 0.20 * u.energy - 0.26 * (w.x - 0.5) - 0.10 * sin(x * 3.0 + s * 2.0);
        float body = smoothstep(ridge - 0.34, 1.12, y);
        float seam = exp(-sq((y - ridge - 0.10 + 0.18 * (w.y - 0.5)) / 0.085)) * (0.35 + 0.65 * w.y);
        float crown = exp(-sq((y + 0.02) / 0.17)) * (0.35 + 0.65 * w.x);
        float3 K = float3(u.red, u.green, u.blue);
        float3 blue = K * 0.42, violet = K * 0.40 + float3(0.06, 0.012, 0.010), ice = mix(K, float3(0.62, 0.66, 0.64), 0.45);
        float3 amber = float3(0.42, 0.29, 0.21), rose = float3(0.30, 0.20, 0.20);
        float3 c = mix(blue, violet, smoothstep(0.34, 0.70, w.x));
        c = mix(c, mix(rose, amber, smoothstep(0.3, 0.7, w.x)), u.warm * 0.8);
        float3 l = mix(ice, float3(1.0, 0.72, 0.45), u.warm * 0.8);
        float3 night = float3(0.018, 0.019, 0.024) + c * body * (0.60 + 0.30 * u.energy) + l * seam * (0.055 + 0.07 * u.energy) + c * crown * 0.22;
        float3 paper = float3(0.970, 0.971, 0.975);
        float3 tint = mix(mix(float3(0.80) + K * 0.205, float3(0.835, 0.82, 0.83) + K * 0.165, smoothstep(0.34, 0.70, w.x)), float3(0.945, 0.905, 0.870), u.warm * 0.8);
        float3 day = mix(paper, tint, clamp(body * 0.95 + crown * 0.35, 0.0, 1.0)) + seam * 0.06;
        float3 col = mix(day, night, u.dark);
        col += (hash(pos.xy + fract(u.t)) - 0.5) / 110.0;
        return float4(col, 1.0);
    }

    fragment float4 andyOrb(float4 pos [[position]], constant U &u [[buffer(0)]]) {
        float3 K = float3(u.red, u.green, u.blue);
        float side = min(u.R.x, u.R.y);
        float2 p = (pos.xy * 2.0 - u.R) / side * 1.42;
        float a = atan2(p.y, p.x), wob = 0.010 + 0.045 * u.energy;
        // Breathes while Andy thinks and swells with his voice.
        float beat = 0.5 + 0.5 * sin(u.t * 3.1), pulse = u.energy * beat;
        float edge = (0.92 + 0.07 * u.energy + 0.045 * pulse) * (1.0 - wob * (sin(a * 3.0 + u.t * 1.3) + sin(a * 2.0 - u.t * 0.9) + 1.0) * 0.5);
        float r = length(p) / edge, px = 3.0 / side, mask = 1.0 - smoothstep(0.90 - px, 1.0 + px, r);
        float z = sqrt(max(0.0, 1.0 - r * r));
        float3 n = float3(p / edge, z);
        // Mist under the glass, in wide soft billows. S is the storm: high while he thinks, low while a tool runs.
        float s = u.flow, turn = (1.0 - r * r) * (0.20 + 0.75 * u.storm) * sin(s * 0.45) + s * 0.10 * u.storm;
        float2 q = float2x2(float2(cos(turn), sin(turn)), float2(-sin(turn), cos(turn))) * n.xy * (0.60 + 0.18 * (1.0 - z));
        float2 w = float2(soft(q * 1.15 + float2(s * 0.8, s * 0.3)), soft(q * 1.15 + float2(-s * 0.4, s * 0.7) + 4.0)) - 0.5;
        float2 v = float2(soft(q * 2.1 + w * 1.5 + float2(-s * 0.6, s * 0.9) + 9.0), soft(q * 2.1 - w * 1.3 + float2(s * 0.7, -s * 0.5) + 2.0)) - 0.5;
        float far = w.x * 1.25 + v.x * (0.55 + 0.75 * u.storm), near = w.y * 1.15 + v.y * (0.60 + 0.80 * u.storm);
        float3 base = mix(K, float3(0.62, 0.42, 0.28), u.warm), deep = base * 0.13 + float3(0.008, 0.010, 0.018), light = mix(base, float3(0.95, 0.97, 1.0), 0.46) * 1.06;
        // One colour from shadow to light: a far bank of cloud, then a nearer veil drifting over it.
        float wisp = soft(q * 4.2 + w * 3.0 + v * 1.8 + float2(s * 0.5, -s * 0.8)) - 0.5;
        float h = smoothstep(-0.50, 0.56, far + wisp * 0.34 + n.y * mix(0.46, 0.24, u.storm));
        float3 A = light, C = base, c = mix(deep, base * 1.08, h);
        c = mix(c, light, smoothstep(-0.06, 0.66, near + wisp * 0.42 + n.y * 0.16) * (0.62 + 0.16 * u.storm));
        c += base * exp(-r * r * 2.2) * (0.10 + 0.16 * u.energy);
        // Sheet lightning: a wide glow somewhere inside the cloud, now and then, only in a storm.
        float2 where = float2(noise(float2(floor(u.t * 0.9), 5.0)), noise(float2(floor(u.t * 0.9), 9.0))) - 0.5;
        c += light * u.storm * exp(-dot(n.xy - where, n.xy - where) * 3.2) * pow(noise(float2(u.t * 2.6, 3.0)), 3.0) * sin(fract(u.t * 0.9) * 3.14159) * (0.55 + 0.6 * max(0.0, far));
        // A little dust hanging in it.
        float2 g = (q + w * 0.25 + float2(s * 0.10, -s * 0.05)) * 10.0, id = floor(g);
        float pick = hash(id + 3.1);
        float2 at = fract(g) - 0.5 - (float2(hash(id), hash(id + 8.7)) - 0.5) * 0.5;
        c += light * exp(-dot(at, at) * 90.0) * step(0.62 - 0.22 * u.storm, pick) * (0.5 + 0.5 * sin(u.t * (0.6 + 1.6 * pick) + pick * 40.0)) * 0.20 * z;
        c *= 0.84 + 0.20 * z;
        float fres = pow(1.0 - z, 3.0);
        float3 film = 0.5 + 0.5 * cos(6.28318 * (float3(0.02, 0.30, 0.54) + 0.62 + n.x * 0.20 - n.y * 0.28));
        c += mix(float3(0.80, 0.85, 0.92), film, 0.16) * fres * 0.16;
        float key = smoothstep(0.945, 0.985, dot(n, normalize(float3(-0.42, -0.62, 0.66))));
        float bloom = pow(max(0.0, dot(n, normalize(float3(-0.40, -0.66, 0.62)))), 7.0);
        float under = pow(max(0.0, dot(n, normalize(float3(0.35, 0.86, 0.30)))), 7.0);
        c += key * 0.05 + bloom * 0.14 + under * A * 0.30;
        c += (A * 0.20 + C * 0.30) * pulse * (0.25 + 0.75 * z);
        // Mild film grain, strongest in the middle tones, a new frame of it twelve times a second.
        float tone = dot(c, float3(0.30, 0.55, 0.15));
        float grain = hash(floor(pos.xy / max(1.0, side / 320.0)) + floor(fract(u.t * 0.02) * 600.0) * 1.37) - 0.5;
        c = c / (1.0 + 0.22 * c * c);
        c += grain * (0.040 + 0.105 * sqrt(clamp(tone, 0.0, 1.0)) * (1.0 - 0.6 * tone));
        float ha = exp(-max(0.0, r - 1.0) * (4.2 - 1.7 * u.energy)) * (1.0 - mask) * (1.0 - smoothstep(1.0, 1.42, length(p))) * (0.13 + 0.17 * u.energy + 0.26 * pulse) * mix(0.55, 1.0, u.dark);
        float3 hc = mix(base * 1.1, light, 0.35 * u.energy);
        return float4(clamp(c, 0.0, 1.0) * mask + hc * ha, clamp(mask + ha, 0.0, 1.0));
    }

    // Fire hugging a pill 30 points tall whose middle sits 20 points above the
    // bottom of a view 100 points tall, with embers rising off it.
    fragment float4 andyFlame(float4 pos [[position]], constant U &u [[buffer(0)]]) {
        float k = 100.0 / u.R.y, t = u.flow, heat = clamp(u.energy, 0.0, 1.0);
        float2 p = float2((pos.x - u.R.x * 0.5) * k, (u.R.y - pos.y) * k - 20.0);
        float wide = u.R.x * k * 0.5 - 28.0;
        float d = max(0.0, length(float2(max(abs(p.x) - wide, 0.0), p.y)) - 14.0);
        float a = soft(float2(p.x * 0.050, p.y * 0.030 - t * 1.25) + 40.0);
        float b = soft(float2(p.x * 0.115 + a * 1.6, p.y * 0.050 - t * 2.2) + 9.0);
        float up = smoothstep(-6.0, 14.0, p.y);
        float f = a * 0.55 + b * 0.80 - 0.10 - d / mix(4.5, mix(9.0, 30.0, heat), up) * 0.86;
        float body = smoothstep(0.0, 0.26, f), core = smoothstep(0.20, 0.62, f);
        float3 c = mix(float3(0.84, 0.20, 0.06), float3(1.0, 0.47, 0.11), body);
        c = mix(c, float3(1.0, 0.82, 0.48), core * mix(0.4, 1.0, heat));
        float edge = smoothstep(-20.0, -16.0, p.y) * smoothstep(wide + 28.0, wide + 23.0, abs(p.x)) * smoothstep(52.0, 38.0, p.y);
        float lit = smoothstep(0.0, 0.35, heat);
        float alpha = body * mix(0.70, 0.95, heat) * edge * lit;
        float3 out = c * alpha;
        for (int i = 0; i < 10; i++) {
            float s = hash(float2(float(i), 3.7)), q = hash(float2(float(i), 11.3));
            float life = fract(t * (0.24 + 0.26 * s) + q * 5.0);
            float2 at = float2((q * 2.0 - 1.0) * (wide + 8.0) + sin(life * 6.0 + s * 9.0) * 5.0, 12.0 + life * (44.0 + 20.0 * heat));
            float size = mix(1.25, 0.35, life);
            float spark = exp(-dot(p - at, p - at) / (size * size)) * smoothstep(0.0, 0.12, life) * (1.0 - life) * smoothstep(0.45, 0.95, heat);
            out += mix(float3(1.0, 0.84, 0.52), float3(1.0, 0.40, 0.12), life) * spark;
            alpha = clamp(alpha + spark, 0.0, 1.0);
        }
        return float4(out, alpha);
    }
    """
}

@MainActor
private final class AndyGPU {
    static let shared = AndyGPU()
    let device: MTLDevice?
    let queue: MTLCommandQueue?
    private var pipelines: [String: MTLRenderPipelineState] = [:]

    private init() {
        device = MTLCreateSystemDefaultDevice()
        queue = device?.makeCommandQueue()
        guard let device, let library = try? device.makeLibrary(source: AndyShaders.source, options: nil) else { return }
        for name in ["andyVeil", "andyOrb", "andyFlame"] {
            let descriptor = MTLRenderPipelineDescriptor()
            descriptor.vertexFunction = library.makeFunction(name: "andyVertex")
            descriptor.fragmentFunction = library.makeFunction(name: name)
            descriptor.colorAttachments[0].pixelFormat = .bgra8Unorm
            pipelines[name] = try? device.makeRenderPipelineState(descriptor: descriptor)
        }
    }

    func pipeline(_ name: String) -> MTLRenderPipelineState? { pipelines[name] }
    static var ready: Bool { shared.pipeline("andyOrb") != nil && shared.pipeline("andyVeil") != nil }
}

private struct AndyUniforms {
    var size: SIMD2<Float>
    var time: Float
    var energy: Float
    var warm: Float
    var dark: Float
    var flow: Float
    var storm: Float = 0
    var red: Float = 0
    var green: Float = 0
    var blue: Float = 0
    var spare: Float = 0
}

private struct AndyShaderView: UIViewRepresentable {
    let function: String
    let scale: CGFloat
    let energy: Double
    let warm: Double
    let dark: Bool
    let framesPerSecond: Int
    var offset: Double = 0
    var storm: Double = 0
    /// Asked for here so a new colour redraws a light that is holding still.
    @AppStorage(AndyTone.key) private var tone = AndyTone.ice.rawValue
    /// Read on every frame, for values that change too fast for a view update.
    var liveEnergy: (@MainActor () -> Double)? = nil

    func makeCoordinator() -> Renderer { Renderer(function: function) }

    func makeUIView(context: Context) -> MTKView {
        let view = MTKView(frame: .zero, device: AndyGPU.shared.device)
        view.colorPixelFormat = .bgra8Unorm
        view.clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
        view.isOpaque = function == "andyVeil"
        view.backgroundColor = .clear
        view.autoResizeDrawable = false
        view.contentMode = .redraw
        view.isUserInteractionEnabled = false
        view.delegate = context.coordinator
        return view
    }

    func updateUIView(_ view: MTKView, context: Context) {
        let renderer = context.coordinator
        renderer.offset = offset
        renderer.stormGoal = Float(storm)
        renderer.tone = (AndyTone(rawValue: tone) ?? .ice).ball
        renderer.scale = scale
        renderer.liveEnergy = liveEnergy
        renderer.target = (Float(energy), Float(warm), dark ? 1 : 0)
        let still = framesPerSecond == 0
        view.enableSetNeedsDisplay = still
        view.isPaused = still
        if still {
            renderer.settle()
            view.setNeedsDisplay()
        } else {
            view.preferredFramesPerSecond = framesPerSecond
        }
    }

    @MainActor
    final class Renderer: NSObject, MTKViewDelegate {
        let function: String
        var target: (Float, Float, Float) = (0, 0, 1)
        var current: (Float, Float, Float)?
        var offset: Double = 0
        var stormGoal: Float = 0
        var tone = AndyTone.ice.ball
        private var storm: Float = 0
        var scale: CGFloat = 1
        var liveEnergy: (@MainActor () -> Double)?
        private var clock: Double = 9.4
        private var flow: Double = 1.7
        private var last: CFTimeInterval = 0

        init(function: String) { self.function = function }

        func settle() { current = target; storm = stormGoal; last = 0 }

        nonisolated func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {}

        nonisolated func draw(in view: MTKView) {
            MainActor.assumeIsolated { render(view) }
        }

        private func render(_ view: MTKView) {
            let pixels = view.contentScaleFactor * scale
            let size = CGSize(width: (view.bounds.width * pixels).rounded(), height: (view.bounds.height * pixels).rounded())
            guard size.width >= 1, size.height >= 1 else { return }
            if view.drawableSize != size { view.drawableSize = size }
            let now = CACurrentMediaTime()
            let step = last == 0 ? 0 : min(0.1, now - last)
            last = now
            clock += step
            var goal = target
            if let liveEnergy { goal.0 = max(goal.0, Float(liveEnergy())) }
            var value = current ?? goal
            let ease = Float(1 - exp(-step * 6))
            // A voice rises fast and falls slowly.
            value.0 += (goal.0 - value.0) * (liveEnergy != nil && goal.0 > value.0 ? Float(1 - exp(-step * 18)) : ease)
            value.1 += (goal.1 - value.1) * ease * 0.4
            value.2 = goal.2
            storm += (stormGoal - storm) * ease * 0.35
            current = value
            let speed = function == "andyFlame" ? 1.05 : function == "andyOrb" ? 0.18 + 0.3 * Double(value.0) + 0.55 * Double(storm) : 0.05 + 0.09 * Double(value.0)
            flow += step * speed
            guard let pipeline = AndyGPU.shared.pipeline(function),
                  let pass = view.currentRenderPassDescriptor,
                  let drawable = view.currentDrawable,
                  let buffer = AndyGPU.shared.queue?.makeCommandBuffer(),
                  let encoder = buffer.makeRenderCommandEncoder(descriptor: pass) else { return }
            var uniforms = AndyUniforms(
                size: SIMD2(Float(size.width), Float(size.height)),
                time: Float((clock + offset).truncatingRemainder(dividingBy: 4000)),
                energy: value.0,
                warm: value.1,
                dark: value.2,
                flow: Float(flow.truncatingRemainder(dividingBy: 4000)),
                storm: storm,
                red: tone.x,
                green: tone.y,
                blue: tone.z
            )
            encoder.setRenderPipelineState(pipeline)
            encoder.setFragmentBytes(&uniforms, length: MemoryLayout<AndyUniforms>.stride, index: 0)
            encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
            encoder.endEncoding()
            buffer.present(drawable)
            buffer.commit()
        }
    }
}

struct AndyOrb: View {
    var size: CGFloat = 34
    var energy: Double = 0
    var warm: Double = 0
    /// Wild while he thinks, milder while a tool runs.
    var storm: Double = 0
    /// Smaller orbs sit still unless Andy is working.
    var alive = true
    var liveEnergy: (@MainActor () -> Double)? = nil
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.andyResting) private var resting

    var body: some View {
        Group {
            if AndyGPU.ready {
                AndyShaderView(
                    function: "andyOrb",
                    scale: 1,
                    energy: energy,
                    warm: warm,
                    dark: scheme == .dark,
                    framesPerSecond: frames,
                    storm: storm,
                    liveEnergy: liveEnergy
                )
            } else {
                Circle()
                    .fill(RadialGradient(colors: [AndyTheme.accent, AndyTheme.series[0].opacity(0.5), .black], center: .init(x: 0.35, y: 0.3), startRadius: 1, endRadius: size * 0.5))
                    .padding(size * 0.15)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }

    private var frames: Int {
        if reduceMotion || resting || AndyMotion.frozen || scenePhase != .active || !alive { return 0 }
        // With nothing going on, the orb holds still.
        if liveEnergy == nil, energy < 0.1 { return 0 }
        return AndyMotion.frameRate
    }
}

/// Fire around the Effort pill. It catches from nothing and dies back down,
/// because the shader eases toward whatever heat it is given.
struct AndyFlame: View {
    static let above: CGFloat = 65
    static let below: CGFloat = 5
    static let aside: CGFloat = 13
    let heat: Double
    @State private var caught = false
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.andyResting) private var resting

    var body: some View {
        Group {
            if AndyGPU.shared.pipeline("andyFlame") != nil {
                let still = reduceMotion || resting || AndyMotion.frozen || scenePhase != .active
                AndyShaderView(
                    function: "andyFlame",
                    scale: 1,
                    energy: caught || still ? heat : 0,
                    warm: 0,
                    dark: scheme == .dark,
                    framesPerSecond: still ? 0 : AndyMotion.frameRate
                )
            }
        }
        .onAppear { caught = true }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// The light behind every screen.
struct AndyVeil: View {
    var energy: Double = 0
    var warm: Double = 0
    var moving = false
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.andyResting) private var resting

    var body: some View {
        ZStack {
            AndyTheme.background
            if AndyGPU.ready {
                // Soft light has no detail, so a third of the pixels is enough.
                AndyShaderView(
                    function: "andyVeil",
                    scale: 0.34,
                    energy: energy,
                    warm: warm,
                    dark: scheme == .dark,
                    framesPerSecond: moving && !still ? AndyMotion.frameRate : 0
                )
            }
        }
        .ignoresSafeArea()
        .accessibilityHidden(true)
    }

    private var still: Bool {
        reduceMotion || resting || AndyMotion.frozen || scenePhase != .active || AndyMotion.saving
    }
}
