// Track B renderer. Unlike the Track A renderer (which draws a CPU snapshot
// uploaded each frame), this reads the simulation's GPU buffers DIRECTLY — the
// field storage buffer and the particle state buffer the compute passes just
// wrote. No CPU readback on the hot path: that's the whole point of running the
// sim on the GPU. Same visual law as Track A (warm = energy, cool = info;
// particles = hue-colored additive-glow sprites).

export const RENDER_WGSL = /* wgsl */ `
struct RParams {
  resolution : vec2f,
  grid : vec2f,      // field W,H
  C : u32,
  _p0 : u32, _p1 : u32, _p2 : u32,
};

struct Particle {
  pos : vec2f,
  vel : vec2f,
  energy : f32,
  age : f32,
  gained : f32,
  spent : f32,
  lineage : u32,
  alive : u32,
  rng : u32,
  hue : f32,
  mutationRate : f32,
  writeChannel : u32,
  ax : f32,
  ay : f32,
};

@group(0) @binding(0) var<uniform> U : RParams;
@group(0) @binding(1) var<storage, read> field : array<f32>;
@group(0) @binding(2) var<storage, read> state : array<Particle>;

// ---- field background -----------------------------------------------------
struct FieldVSOut { @builtin(position) pos : vec4f, @location(0) uv : vec2f };

@vertex
fn vfield(@builtin(vertex_index) vi : u32) -> FieldVSOut {
  var corners = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  let p = corners[vi];
  var o : FieldVSOut;
  o.pos = vec4f(p, 0.0, 1.0);
  o.uv = vec2f((p.x + 1.0) * 0.5, (1.0 - p.y) * 0.5);
  return o;
}

@fragment
fn ffield(i : FieldVSOut) -> @location(0) vec4f {
  let gx = u32(clamp(i.uv.x, 0.0, 0.999) * U.grid.x);
  let gy = u32(clamp(i.uv.y, 0.0, 0.999) * U.grid.y);
  let cell = gy * u32(U.grid.x) + gx;
  let b = cell * U.C;
  // Square the normalized field so the diffuse low-level wash falls back to a
  // dark backdrop (noise in the background) while concentrated peaks — the
  // sunlight sources and strong trails — stay bright and observable, no longer
  // covering the cells drawn on top. Same law as the other two render paths.
  var e = min(1.0, field[b] * 0.35); e = e * e;
  var sInfo = 0.0;
  for (var c = 1u; c < U.C; c = c + 1u) { sInfo = sInfo + field[b + c]; }
  var inf = min(1.0, sInfo * 0.12); inf = inf * inf;
  let r = (10.0 + e * 170.0) / 255.0;
  let g = (8.0 + e * 120.0 + inf * 50.0) / 255.0;
  let bl = (18.0 + inf * 160.0) / 255.0;
  return vec4f(r, g, bl, 1.0);
}

// ---- particles ------------------------------------------------------------
fn hue2(p : f32, q : f32, t0 : f32) -> f32 {
  var t = t0;
  if (t < 0.0) { t = t + 1.0; }
  if (t > 1.0) { t = t - 1.0; }
  if (t < 1.0 / 6.0) { return p + (q - p) * 6.0 * t; }
  if (t < 0.5)       { return q; }
  if (t < 2.0 / 3.0) { return p + (q - p) * (2.0 / 3.0 - t) * 6.0; }
  return p;
}
fn hsl2rgb(hDeg : f32, s : f32, l : f32) -> vec3f {
  let h = hDeg / 360.0;
  let q = select(l + s - l * s, l * (1.0 + s), l < 0.5);
  let p = 2.0 * l - q;
  return vec3f(hue2(p, q, h + 1.0 / 3.0), hue2(p, q, h), hue2(p, q, h - 1.0 / 3.0));
}

struct PartVSOut {
  @builtin(position) pos : vec4f,
  @location(0) local : vec2f,
  @location(1) color : vec3f,
};

@vertex
fn vpart(@builtin(vertex_index) vi : u32,
         @builtin(instance_index) inst : u32) -> PartVSOut {
  let p = state[inst];
  var o : PartVSOut;
  if (p.alive == 0u) {
    // collapse dead slots to a degenerate (offscreen) point.
    o.pos = vec4f(2.0, 2.0, 0.0, 1.0);
    o.local = vec2f(0.0, 0.0);
    o.color = vec3f(0.0, 0.0, 0.0);
    return o;
  }
  var corners = array<vec2f, 4>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0),
                                vec2f(-1.0, 1.0), vec2f(1.0, 1.0));
  let c = corners[vi];
  let rad = clamp(2.0 + p.energy * 0.03, 2.0, 7.0) * 1.6;
  let ndc = vec2f(p.pos.x / U.grid.x * 2.0 - 1.0, 1.0 - p.pos.y / U.grid.y * 2.0);
  let off = c * rad / U.resolution * 2.0;
  o.pos = vec4f(ndc + off, 0.0, 1.0);
  o.local = c;
  // Muted, desaturated hue so cells look organic, not neon (lineage still reads).
  o.color = hsl2rgb(p.hue, 0.42, 0.58);
  return o;
}

@fragment
fn fpart(i : PartVSOut) -> @location(0) vec4f {
  let d = length(i.local);
  // Translucent cytoplasm, soft rim, faint nucleus + brighter membrane band —
  // reads as a cell, not a glowing dot. Alpha-blended (no additive bloom).
  let edge     = 1.0 - smoothstep(0.86, 1.0, d);
  let nucleus  = smoothstep(0.42, 0.0, d);
  let membrane = smoothstep(0.6, 0.92, d) * (1.0 - smoothstep(0.92, 1.0, d));
  var col = i.color * 0.55;
  col = col + i.color * nucleus * 0.5;
  col = mix(col, i.color * 1.25, membrane * 0.6);
  let a = edge * 0.72;
  return vec4f(col, a);
}
`;
