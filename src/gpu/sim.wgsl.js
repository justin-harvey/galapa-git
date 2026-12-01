// Track B — the simulation itself, as WGSL compute shaders. This mirrors the
// CPU reference in src/world.js + src/field.js, with two DELIBERATE, documented
// model deltas that fall out of running every particle in parallel instead of
// in a sequence:
//
//   (1) SIMULTANEOUS field update. On CPU, particle A drains/writes a cell
//       before particle B senses it (sequential). Here every particle senses
//       the SAME start-of-tick field snapshot (`fieldTmp`, the post-field.step
//       state) and all drains + stigmergy writes accumulate into an atomic
//       fixed-point delta buffer that is applied afterwards. This is a
//       simultaneous-update variant of the same energy-only model, not a
//       softening of selection.
//   (2) Per-particle counter-based RNG (PCG-style) instead of one shared
//       ordered stream, so mutation is deterministic per (slot) without a
//       sequential dependency. Same distributions, different exact sequence —
//       GPU runs are therefore not bit-identical to CPU runs.
//
// Everything else (energy economy, parent-chosen split, heritable mutation
// rate, seasons, death-frees-capacity-next-tick) matches the CPU rules.
//
// Fixed-capacity slot pool, no stream compaction: dead slots are reclaimed via
// a free list rebuilt each tick (every alive==0 slot is "free"). Births pop
// from it atomically; when it's empty, the birth simply doesn't happen — which
// is exactly the CPU `maxPop` cap. Deaths this tick free capacity next tick.

export const SIM_WGSL = /* wgsl */ `
struct Params {
  W : f32, H : f32,
  C : u32, I : u32, Hn : u32, O : u32, gStride : u32, cap : u32,
  decay : f32, diffuse : f32, metabolic : f32, moveCost : f32,
  absorbMax : f32, absorbDrain : f32, writeCost : f32, writeScale : f32,
  accelScale : f32, drag : f32, maxSpeed : f32, replicateThreshold : f32,
  replicateOverhead : f32, maxEnergy : f32, mutationFloor : f32, metaMutation : f32,
  mutationCeil : f32, season : f32,
  tick : u32, numSources : u32, scale : f32,
  splashX : f32, splashY : f32, splashAmt : f32,   // click-to-drop-energy (0 = none)
  steerSmooth : f32,                                // steering inertia (CPU parity)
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
  ax : f32,   // applied (inertia-smoothed) acceleration, carried between ticks
  ay : f32,
};

struct Counters {
  freeCount : atomic<u32>,   // slots free this tick (rebuilt each tick)
  allocCursor : atomic<u32>, // births' running claim into the free list
  births : atomic<u32>,      // cumulative
  deaths : atomic<u32>,      // cumulative
};

@group(0) @binding(0) var<uniform> P : Params;
@group(0) @binding(1) var<storage, read_write> state : array<Particle>;
@group(0) @binding(2) var<storage, read_write> genes : array<f32>;
@group(0) @binding(3) var<storage, read_write> hiddenS : array<f32>;
@group(0) @binding(4) var<storage, read_write> field : array<f32>;
@group(0) @binding(5) var<storage, read_write> fieldTmp : array<f32>;
@group(0) @binding(6) var<storage, read_write> fdelta : array<atomic<i32>>;
@group(0) @binding(7) var<storage, read_write> freeList : array<u32>;
@group(0) @binding(8) var<storage, read_write> counters : Counters;
@group(0) @binding(9) var<uniform> sources : array<vec4f, 16>; // x,y,sigma,strength

// ---- counter-based RNG ----------------------------------------------------
fn randU(s : ptr<function, u32>) -> u32 {
  let old = *s;
  *s = old * 747796405u + 2891336453u;
  let word = ((old >> ((old >> 28u) + 4u)) ^ old) * 277803737u;
  return (word >> 22u) ^ word;
}
fn randF(s : ptr<function, u32>) -> f32 {
  return f32(randU(s)) / 4294967296.0;
}
fn gaussR(s : ptr<function, u32>, mean : f32, sd : f32) -> f32 {
  var u = randF(s);
  let v = randF(s);
  if (u < 1e-7) { u = 1e-7; }
  let r = sqrt(-2.0 * log(u));
  return mean + sd * r * cos(6.28318530718 * v);
}

fn sigmoid(x : f32) -> f32 { return 1.0 / (1.0 + exp(-x)); }

fn cellBase(pos : vec2f) -> u32 {
  var x = i32(floor(pos.x)) % i32(P.W);
  var y = i32(floor(pos.y)) % i32(P.H);
  if (x < 0) { x = x + i32(P.W); }
  if (y < 0) { y = y + i32(P.H); }
  return (u32(y) * u32(P.W) + u32(x)) * P.C;
}

// ===========================================================================
// Pass 1: reset the per-tick counters (cumulative births/deaths untouched).
// ===========================================================================
@compute @workgroup_size(1)
fn resetCounters() {
  atomicStore(&counters.freeCount, 0u);
  atomicStore(&counters.allocCursor, 0u);
}

// ===========================================================================
// Pass 2: rebuild the free list = every dead slot. Births pop from it.
// ===========================================================================
@compute @workgroup_size(64)
fn rebuildFree(@builtin(global_invocation_id) gid : vec3u) {
  let i = gid.x;
  if (i >= P.cap) { return; }
  if (state[i].alive == 0u) {
    let k = atomicAdd(&counters.freeCount, 1u);
    freeList[k] = i;
  }
}

// ===========================================================================
// Pass 3: field.step() -> fieldTmp. decay all channels; diffuse channel 0;
// inject drifting Gaussian sources (positions advanced on the CPU each step).
// ===========================================================================
@compute @workgroup_size(64)
fn fieldUpdate(@builtin(global_invocation_id) gid : vec3u) {
  let cell = gid.x;
  let n = u32(P.W) * u32(P.H);
  if (cell >= n) { return; }
  let W = u32(P.W); let H = u32(P.H); let C = P.C;
  let x = cell % W;
  let y = cell / W;
  let base = cell * C;

  // channel 0: decay + 4-neighbour diffusion (toroidal). Because decay is a
  // uniform multiply, decay*(self + d*(avgNeighbours - self)) equals the CPU's
  // "decay then diffuse the decayed values".
  let l = (y * W + ((x + W - 1u) % W)) * C;
  let r = (y * W + ((x + 1u) % W)) * C;
  let u = (((y + H - 1u) % H) * W + x) * C;
  let dn = (((y + 1u) % H) * W + x) * C;
  let avg = (field[l] + field[r] + field[u] + field[dn]) * 0.25;
  var c0 = P.decay * (field[base] + P.diffuse * (avg - field[base]));

  // inject sunlight from every source (numSources is small; summing per-cell
  // avoids the CPU scatter and its write races).
  let fx = f32(x);
  let fy = f32(y);
  for (var si = 0u; si < P.numSources; si = si + 1u) {
    let s = sources[si];
    var dx = fx - s.x;
    var dy = fy - s.y;
    dx = dx - P.W * round(dx / P.W);   // toroidal nearest image
    dy = dy - P.H * round(dy / P.H);
    let inv = 1.0 / (2.0 * s.z * s.z);
    let g = exp(-(dx * dx + dy * dy) * inv);
    c0 = c0 + s.w * P.season * g;
  }

  // optional click-splash (toroidal Gaussian of energy on channel 0).
  if (P.splashAmt > 0.0) {
    var sx = fx - P.splashX;
    var sy = fy - P.splashY;
    sx = sx - P.W * round(sx / P.W);
    sy = sy - P.H * round(sy / P.H);
    c0 = c0 + P.splashAmt * exp(-(sx * sx + sy * sy) / 18.0);
  }
  fieldTmp[base] = c0;

  for (var ch = 1u; ch < C; ch = ch + 1u) {
    fieldTmp[base + ch] = P.decay * field[base + ch];
  }
}

// ===========================================================================
// Pass 4: zero the atomic field-delta accumulator.
// ===========================================================================
@compute @workgroup_size(64)
fn clearDelta(@builtin(global_invocation_id) gid : vec3u) {
  let i = gid.x;
  if (i >= u32(P.W) * u32(P.H) * P.C) { return; }
  atomicStore(&fdelta[i], 0);
}

// ===========================================================================
// Pass 5: the particle step. Sense fieldTmp, think (RNN), act (move/absorb/
// write), pay cost, replicate, die. Field mutations go into fdelta (atomic).
// ===========================================================================
@compute @workgroup_size(64)
fn stepParticles(@builtin(global_invocation_id) gid : vec3u) {
  let i = gid.x;
  if (i >= P.cap) { return; }
  if (state[i].alive == 0u) { return; }

  let I = P.I; let Hn = P.Hn; let O = P.O; let C = P.C;
  var p = state[i];
  var rng = p.rng;

  let gBase = i * P.gStride;
  let oWxh = gBase;
  let oWhh = oWxh + Hn * I;
  let obh  = oWhh + Hn * Hn;
  let oWoh = obh + Hn;
  let obo  = oWoh + O * Hn;
  let ochem = obo + O;

  let base = cellBase(p.pos);

  // --- input vector: field[0..C-1], energyNorm, vx, vy ---------------------
  var x : array<f32, 32>;   // max input width (C<=29 here); generous
  for (var c = 0u; c < C; c = c + 1u) { x[c] = fieldTmp[base + c]; }
  x[C] = p.energy / P.replicateThreshold;
  x[C + 1u] = p.vel.x;
  x[C + 2u] = p.vel.y;

  // --- forward pass (one RNN step) -----------------------------------------
  var hNew : array<f32, 64>;  // hidden <= 63
  let hBase = i * Hn;
  for (var j = 0u; j < Hn; j = j + 1u) {
    var s = genes[obh + j];
    let wx = oWxh + j * I;
    for (var ii = 0u; ii < I; ii = ii + 1u) { s = s + genes[wx + ii] * x[ii]; }
    let wh = oWhh + j * Hn;
    for (var k = 0u; k < Hn; k = k + 1u) { s = s + genes[wh + k] * hiddenS[hBase + k]; }
    hNew[j] = tanh(s);
  }
  var out : array<f32, 8>;   // N_OUT = 6
  for (var o = 0u; o < O; o = o + 1u) {
    var s = genes[obo + o];
    let wo = oWoh + o * Hn;
    for (var j = 0u; j < Hn; j = j + 1u) { s = s + genes[wo + j] * hNew[j]; }
    out[o] = s;
  }
  for (var j = 0u; j < Hn; j = j + 1u) { hiddenS[hBase + j] = hNew[j]; }

  // out indices: AX=0 AY=1 ABSORB=2 WRITE=3 REPLICATE=4 SPLIT=5
  // --- move ----------------------------------------------------------------
  // Steering inertia (CPU parity, world.js): the applied thrust eases toward
  // the controller command rather than snapping, so motion reads as smooth runs
  // and the thermodynamic cost is charged on the REAL applied thrust (ax/ay).
  let cax = tanh(out[0]) * P.accelScale;
  let cay = tanh(out[1]) * P.accelScale;
  p.ax = p.ax + (cax - p.ax) * P.steerSmooth;
  p.ay = p.ay + (cay - p.ay) * P.steerSmooth;
  let ax = p.ax;
  let ay = p.ay;
  p.vel.x = (p.vel.x + ax) * P.drag;
  p.vel.y = (p.vel.y + ay) * P.drag;
  let sp = length(p.vel);
  if (sp > P.maxSpeed) { p.vel = p.vel / sp * P.maxSpeed; }
  p.pos.x = (p.pos.x + p.vel.x + P.W) % P.W;
  p.pos.y = (p.pos.y + p.vel.y + P.H) % P.H;

  // --- absorb (drains channel 0; simultaneous accumulation via fdelta) -----
  let absorb = sigmoid(out[2]) * P.absorbMax;
  if (absorb > 0.001) {
    var gain = 0.0;
    for (var c = 0u; c < C; c = c + 1u) { gain = gain + genes[ochem + c] * fieldTmp[base + c]; }
    let inflow = absorb * gain;
    p.energy = p.energy + inflow;
    if (inflow > 0.0) { p.gained = p.gained + inflow; } else { p.spent = p.spent - inflow; }
    let removed = absorb * P.absorbDrain * fieldTmp[base]; // from the snapshot
    atomicAdd(&fdelta[base], i32(-removed * P.scale));
  }

  // --- write a signal (stigmergy) ------------------------------------------
  let write = sigmoid(out[3]);
  if (write > 0.05) {
    let amt = write * P.writeScale;
    atomicAdd(&fdelta[base + p.writeChannel], i32(amt * P.scale));
    let wc = write * P.writeCost;
    p.energy = p.energy - wc;
    p.spent = p.spent + wc;
  }

  // --- cost of living ------------------------------------------------------
  let cost = P.metabolic + P.moveCost * (ax * ax + ay * ay);
  p.energy = p.energy - cost;
  p.spent = p.spent + cost;
  if (p.energy > P.maxEnergy) { p.energy = P.maxEnergy; }
  p.age = p.age + 1.0;

  // --- replicate (parent-chosen split) -------------------------------------
  if (p.energy > P.replicateThreshold && sigmoid(out[4]) > 0.5) {
    let k = atomicAdd(&counters.allocCursor, 1u);
    if (k < atomicLoad(&counters.freeCount)) {
      let child = freeList[k];
      let give = p.energy * sigmoid(out[5]);
      p.energy = p.energy - (give + P.replicateOverhead);

      // heritable mutation rate drifts log-normally, clamped to [floor, ceil].
      var rate = p.mutationRate * exp(gaussR(&rng, 0.0, P.metaMutation));
      rate = clamp(rate, P.mutationFloor, P.mutationCeil);

      // child genome = parent genome + Gaussian(rate) on every weight/chem.
      let cBase = child * P.gStride;
      var crng = rng ^ (child * 2654435761u) ^ (P.tick * 40503u) ^ 0x9e3779b9u;
      for (var g = 0u; g < P.gStride; g = g + 1u) {
        genes[cBase + g] = genes[gBase + g] + gaussR(&crng, 0.0, rate);
      }
      for (var j = 0u; j < Hn; j = j + 1u) { hiddenS[child * Hn + j] = 0.0; }

      var wch = p.writeChannel;
      if (randF(&crng) < 0.03) { wch = 1u + u32(randF(&crng) * f32(max(1u, C - 1u))); }

      var cp : Particle;
      cp.pos = vec2f((p.pos.x + gaussR(&crng, 0.0, 2.0) + P.W) % P.W,
                     (p.pos.y + gaussR(&crng, 0.0, 2.0) + P.H) % P.H);
      cp.vel = vec2f(0.0, 0.0);
      cp.energy = give;
      cp.age = 0.0;
      cp.gained = 0.0;
      cp.spent = 0.0;
      cp.lineage = p.lineage;
      cp.alive = 1u;
      cp.rng = crng;
      cp.hue = (p.hue + gaussR(&crng, 0.0, 6.0) + 360.0) % 360.0;
      cp.mutationRate = rate;
      cp.writeChannel = wch;
      cp.ax = 0.0;
      cp.ay = 0.0;
      state[child] = cp;
      atomicAdd(&counters.births, 1u);
    }
  }

  // --- death ---------------------------------------------------------------
  if (p.energy <= 0.0) {
    p.alive = 0u;
    atomicAdd(&counters.deaths, 1u);
  }
  p.rng = rng;
  state[i] = p;
}

// ===========================================================================
// Pass 6: apply the accumulated field deltas; channel 0 clamped at 0.
// ===========================================================================
@compute @workgroup_size(64)
fn applyDelta(@builtin(global_invocation_id) gid : vec3u) {
  let i = gid.x;
  if (i >= u32(P.W) * u32(P.H) * P.C) { return; }
  var v = fieldTmp[i] + f32(atomicLoad(&fdelta[i])) / P.scale;
  if (i % P.C == 0u && v < 0.0) { v = 0.0; }
  field[i] = v;
}
`;
