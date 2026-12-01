// Track B — GPU compute engine. Runs the ENTIRE simulation on the GPU (field
// update + RNN forward pass + energy economy + birth/death) and renders from
// the same buffers, so there is no per-frame CPU<->GPU particle roundtrip. This
// is the real scale unlock Track A could not provide.
//
// Opt-in: main.js only reaches here when the page is loaded with ?engine=gpu
// (or localStorage ENGINE=gpu) AND the device supports WebGPU. The CPU Worker
// engine is otherwise completely untouched and remains the reference model.
//
// createGPUEngine(canvas, { cfg, onMetrics, onLog }) resolves to a controller
// (start/stop/pause/setSpeed/setMutation/splash/reset/exportGenomes/dispose) or
// null if WebGPU is unavailable, in which case the caller falls back.
//
// See ./sim.wgsl.js for the two documented model deltas vs. the CPU reference
// (simultaneous field update, per-particle counter-based RNG).
//
// ⚠ FROZEN at the single-cell model for the multicellularity track (plan M1–M5).
// Adhesion, attached-kin inputs, energy sharing, and organism-level
// reproduction are built on the CPU engine first, which is the reference. Do
// NOT port those piecemeal here — a GPU neighbor index + the full parity port
// is milestone M6. Until then ?engine=gpu runs ONLY the single-cell rules, so
// multicellular runs must use the CPU engine. (M1 adds the runtime notice.)

import { DEFAULT_CFG } from "../world.js";
import { randomGenome, inputSize, N_OUT } from "../genome.js";
import { makeRng } from "../rng.js";
import { SIM_WGSL } from "./sim.wgsl.js";
import { RENDER_WGSL } from "./render.wgsl.js";

const STATE_STRIDE = 64; // bytes per Particle (must match the WGSL structs)
const SCALE = 1024.0; // fixed-point scale for atomic field deltas
const WG = 64; // workgroup size

const MAX_SOURCES = 16; // sources live in a uniform buffer (fixed capacity)

export async function createGPUEngine(canvas, opts = {}) {
  // onError surfaces WHY the GPU path failed, so the caller can show it instead
  // of falling back to CPU silently (the GPU failure is otherwise invisible,
  // which is exactly why Brave/Firefox breakage was hard to diagnose).
  const report = opts.onError || (() => {});
  if (!("gpu" in navigator) || !navigator.gpu) {
    report("navigator.gpu absent (browser has no WebGPU)");
    return null;
  }
  // Wrap the ENTIRE setup (not just adapter/device) so ANY WebGPU failure — a
  // shader one browser's WGSL compiler rejects, an invalid pipeline, an
  // unsupported limit — returns null and cleanly falls back to the CPU engine
  // instead of throwing past the caller and white-screening the page. Firefox's
  // naga and Chrome's Dawn disagree on edge cases, and Brave may block WebGPU
  // outright; before this, a shader-compile throw hard-crashed the page.
  try {
    return await buildGPUEngine(canvas, opts);
  } catch (e) {
    const msg = e?.message || String(e);
    console.warn("GPU engine setup failed; falling back to CPU:", e);
    report(msg);
    return null;
  }
}

async function buildGPUEngine(canvas, opts) {
  const adapter = await navigator.gpu.requestAdapter();
  // Throw (not return null) with a reason so createGPUEngine's catch reports it.
  if (!adapter) throw new Error("no WebGPU adapter (browser may block WebGPU, e.g. Brave shields)");
  // The compute bind group now uses only 8 storage buffers (bindings 1–8);
  // `sources` moved to a uniform (binding 9). That fits WebGPU's guaranteed
  // default maxStorageBuffersPerShaderStage of 8, so no requiredLimits request
  // is needed — which is what let Firefox (default 8) run this at all.
  const device = await adapter.requestDevice();
  if (!device) throw new Error("requestDevice returned null");

  const cfg = { ...DEFAULT_CFG, ...(opts.cfg || {}) };
  const onMetrics = opts.onMetrics || (() => {});
  const onLog = opts.onLog || (() => {});

  const W = cfg.W, H = cfg.H, C = cfg.channels;
  const I = inputSize(C), Hn = cfg.hidden, O = N_OUT;
  const cap = cfg.maxPop;
  const gStride = Hn * I + Hn * Hn + Hn + O * Hn + O + C;
  const cells = W * H;
  const fieldLen = cells * C;

  const ctx = canvas.getContext("webgpu");
  if (!ctx) throw new Error("canvas.getContext('webgpu') returned null");
  const format = navigator.gpu.getPreferredCanvasFormat();
  ctx.configure({ device, format, alphaMode: "opaque" });

  // --- buffers ---------------------------------------------------------------
  const mk = (size, usage) => device.createBuffer({ size, usage });
  const S = GPUBufferUsage.STORAGE, CD = GPUBufferUsage.COPY_DST, CS = GPUBufferUsage.COPY_SRC;
  const U = GPUBufferUsage.UNIFORM, MR = GPUBufferUsage.MAP_READ;

  const paramsBuf = mk(144, U | CD);
  const stateBuf = mk(cap * STATE_STRIDE, S | CD | CS);
  const genesBuf = mk(cap * gStride * 4, S | CD | CS);
  const hiddenBuf = mk(cap * Hn * 4, S | CD);
  const fieldBuf = mk(fieldLen * 4, S | CD);
  const fieldTmpBuf = mk(fieldLen * 4, S);
  const fdeltaBuf = mk(fieldLen * 4, S);
  const freeListBuf = mk(cap * 4, S);
  const countersBuf = mk(16, S | CD | CS);
  const sourcesBuf = mk(MAX_SOURCES * 16, U | CD); // uniform, not storage (see above)
  const renderParamsBuf = mk(32, U | CD);

  const stateReadback = mk(cap * STATE_STRIDE, MR | CD);
  const countersReadback = mk(16, MR | CD);
  let genesReadback = null; // lazily created for export

  // --- shader modules + layouts ---------------------------------------------
  const simModule = device.createShaderModule({ code: SIM_WGSL });
  const renderModule = device.createShaderModule({ code: RENDER_WGSL });

  const sB = (b) => ({ binding: b, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } });
  const computeBGL = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform" } },
      sB(1), sB(2), sB(3), sB(4), sB(5), sB(6), sB(7), sB(8),
      { binding: 9, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform" } },
    ],
  });
  const computeLayout = device.createPipelineLayout({ bindGroupLayouts: [computeBGL] });
  const computeBind = device.createBindGroup({
    layout: computeBGL,
    entries: [
      { binding: 0, resource: { buffer: paramsBuf } },
      { binding: 1, resource: { buffer: stateBuf } },
      { binding: 2, resource: { buffer: genesBuf } },
      { binding: 3, resource: { buffer: hiddenBuf } },
      { binding: 4, resource: { buffer: fieldBuf } },
      { binding: 5, resource: { buffer: fieldTmpBuf } },
      { binding: 6, resource: { buffer: fdeltaBuf } },
      { binding: 7, resource: { buffer: freeListBuf } },
      { binding: 8, resource: { buffer: countersBuf } },
      { binding: 9, resource: { buffer: sourcesBuf } },
    ],
  });

  const pipe = (entryPoint) =>
    device.createComputePipeline({ layout: computeLayout, compute: { module: simModule, entryPoint } });
  const pResetCounters = pipe("resetCounters");
  const pRebuildFree = pipe("rebuildFree");
  const pFieldUpdate = pipe("fieldUpdate");
  const pClearDelta = pipe("clearDelta");
  const pStep = pipe("stepParticles");
  const pApplyDelta = pipe("applyDelta");

  const renderBGL = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: "read-only-storage" } },
      { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } },
    ],
  });
  const renderLayout = device.createPipelineLayout({ bindGroupLayouts: [renderBGL] });
  const renderBind = device.createBindGroup({
    layout: renderBGL,
    entries: [
      { binding: 0, resource: { buffer: renderParamsBuf } },
      { binding: 1, resource: { buffer: fieldBuf } },
      { binding: 2, resource: { buffer: stateBuf } },
    ],
  });

  const fieldPipeline = device.createRenderPipeline({
    layout: renderLayout,
    vertex: { module: renderModule, entryPoint: "vfield" },
    fragment: { module: renderModule, entryPoint: "ffield", targets: [{ format }] },
    primitive: { topology: "triangle-list" },
  });
  const partPipeline = device.createRenderPipeline({
    layout: renderLayout,
    vertex: { module: renderModule, entryPoint: "vpart" },
    fragment: {
      module: renderModule,
      entryPoint: "fpart",
      targets: [{
        format,
        // Standard alpha blend (not additive): translucent cells, no blow-out-
        // to-white bloom where they overlap — the bloom is what "covered" the
        // field structures. Matches the Track A (CPU-path) renderer.
        blend: {
          color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha", operation: "add" },
          alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
        },
      }],
    },
    primitive: { topology: "triangle-strip" },
  });

  // --- CPU-side source drift (mirrors field.js; few sources, trivial) --------
  const srng = makeRng(cfg.seed ^ 0x51ed);
  const newSource = () => ({
    x: srng.next() * W, y: srng.next() * H,
    vx: srng.gauss(0, 0.3), vy: srng.gauss(0, 0.3),
    sigma: cfg.sourceSigma * (0.6 + srng.next() * 0.8),
    strength: cfg.sourceStrength * (0.6 + srng.next() * 0.8),
    life: 400 + srng.int(800),
  });
  let sources = [];
  let fieldT = 0;
  const srcArr = new Float32Array(MAX_SOURCES * 4);

  function advanceSources() {
    fieldT++;
    for (let i = 0; i < sources.length; i++) {
      const s = sources[i];
      s.x = (s.x + s.vx + W) % W;
      s.y = (s.y + s.vy + H) % H;
      s.vx = (s.vx + srng.gauss(0, 0.02)) * 0.98;
      s.vy = (s.vy + srng.gauss(0, 0.02)) * 0.98;
      if (--s.life <= 0) Object.assign(s, newSource());
      srcArr[i * 4] = s.x; srcArr[i * 4 + 1] = s.y;
      srcArr[i * 4 + 2] = s.sigma; srcArr[i * 4 + 3] = s.strength;
    }
    device.queue.writeBuffer(sourcesBuf, 0, srcArr);
  }
  const seasonFactor = () => {
    const amp = cfg.seasonAmp || 0, per = cfg.seasonPeriod || 0;
    if (amp <= 0 || per <= 0) return 1;
    return 1 + amp * Math.sin((2 * Math.PI * fieldT) / per);
  };

  // --- params packing --------------------------------------------------------
  const pbuf = new ArrayBuffer(144);
  const pf = new Float32Array(pbuf);
  const pu = new Uint32Array(pbuf);
  let mutationFloor = cfg.mutationRate;
  let pendingSplash = null; // {x,y,amt} consumed by one field step

  function writeParams(tick) {
    pf[0] = W; pf[1] = H;
    pu[2] = C; pu[3] = I; pu[4] = Hn; pu[5] = O; pu[6] = gStride; pu[7] = cap;
    pf[8] = cfg.decay; pf[9] = cfg.diffuse; pf[10] = cfg.metabolic; pf[11] = cfg.moveCost;
    pf[12] = cfg.absorbMax; pf[13] = cfg.absorbDrain; pf[14] = cfg.writeCost; pf[15] = cfg.writeScale;
    pf[16] = cfg.accelScale; pf[17] = cfg.drag; pf[18] = cfg.maxSpeed; pf[19] = cfg.replicateThreshold;
    pf[20] = cfg.replicateOverhead; pf[21] = cfg.maxEnergy; pf[22] = mutationFloor; pf[23] = cfg.metaMutation;
    pf[24] = cfg.mutationCeil; pf[25] = seasonFactor();
    pu[26] = tick; pu[27] = sources.length; pf[28] = SCALE;
    if (pendingSplash) {
      pf[29] = pendingSplash.x; pf[30] = pendingSplash.y; pf[31] = pendingSplash.amt;
    } else {
      pf[29] = 0; pf[30] = 0; pf[31] = 0;
    }
    pf[32] = cfg.steerSmooth; // steering inertia — parity with the CPU reference
    device.queue.writeBuffer(paramsBuf, 0, pbuf);
  }

  function writeRenderParams() {
    const rb = new ArrayBuffer(32);
    const rf = new Float32Array(rb);
    const ru = new Uint32Array(rb);
    rf[0] = canvas.width; rf[1] = canvas.height; rf[2] = W; rf[3] = H; ru[4] = C;
    device.queue.writeBuffer(renderParamsBuf, 0, rb);
  }

  // --- initial population (reuse the CPU genome code for fidelity) -----------
  function seedPopulation() {
    const grng = makeRng(cfg.seed);
    const stateArr = new ArrayBuffer(cap * STATE_STRIDE);
    const dv = new DataView(stateArr);
    const genesArr = new Float32Array(cap * gStride);
    const hiddenArr = new Float32Array(cap * Hn); // zeros

    let lineage = 1;
    for (let i = 0; i < cap; i++) {
      const o = i * STATE_STRIDE;
      if (i < cfg.initPop) {
        const g = randomGenome(grng, cfg);
        packGenome(genesArr, i * gStride, g);
        const x = grng.next() * W, y = grng.next() * H;
        dv.setFloat32(o + 0, x, true);
        dv.setFloat32(o + 4, y, true);
        dv.setFloat32(o + 8, 0, true);   // vel.x
        dv.setFloat32(o + 12, 0, true);  // vel.y
        dv.setFloat32(o + 16, cfg.startEnergy, true);
        dv.setFloat32(o + 20, 0, true);  // age
        dv.setFloat32(o + 24, 0, true);  // gained
        dv.setFloat32(o + 28, 0, true);  // spent
        dv.setUint32(o + 32, lineage++, true);
        dv.setUint32(o + 36, 1, true);   // alive
        dv.setUint32(o + 40, ((Math.random() * 0xffffffff) >>> 0) || 1, true); // rng seed
        dv.setFloat32(o + 44, g.hue, true);
        dv.setFloat32(o + 48, g.mutationRate, true);
        dv.setUint32(o + 52, g.writeChannel, true);
      } else {
        dv.setUint32(o + 36, 0, true); // alive = 0 (free)
      }
    }
    device.queue.writeBuffer(stateBuf, 0, stateArr);
    device.queue.writeBuffer(genesBuf, 0, genesArr);
    device.queue.writeBuffer(hiddenBuf, 0, hiddenArr);
    device.queue.writeBuffer(fieldBuf, 0, new Float32Array(fieldLen));
    device.queue.writeBuffer(countersBuf, 0, new Uint32Array([0, 0, 0, 0]));
    sources = [];
    const nSrc = Math.min(cfg.numSources, MAX_SOURCES);
    for (let i = 0; i < nSrc; i++) sources.push(newSource());
    fieldT = 0;
  }

  function packGenome(arr, off, g) {
    let o = off;
    arr.set(g.Wxh, o); o += g.Wxh.length;
    arr.set(g.Whh, o); o += g.Whh.length;
    arr.set(g.bh, o); o += g.bh.length;
    arr.set(g.Woh, o); o += g.Woh.length;
    arr.set(g.bo, o); o += g.bo.length;
    arr.set(g.chemGain, o);
  }

  // --- one simulation step (all compute passes, one submit) ------------------
  const nWG = (count) => Math.ceil(count / WG);
  let tick = 0;

  function simStep() {
    advanceSources();
    writeParams(tick);
    const enc = device.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setBindGroup(0, computeBind);
    pass.setPipeline(pResetCounters); pass.dispatchWorkgroups(1);
    pass.setPipeline(pRebuildFree); pass.dispatchWorkgroups(nWG(cap));
    pass.setPipeline(pFieldUpdate); pass.dispatchWorkgroups(nWG(cells));
    pass.setPipeline(pClearDelta); pass.dispatchWorkgroups(nWG(fieldLen));
    pass.setPipeline(pStep); pass.dispatchWorkgroups(nWG(cap));
    pass.setPipeline(pApplyDelta); pass.dispatchWorkgroups(nWG(fieldLen));
    pass.end();
    device.queue.submit([enc.finish()]);
    pendingSplash = null; // splash is a one-step impulse
    tick++;
  }

  function renderFrame() {
    writeRenderParams();
    const enc = device.createCommandEncoder();
    const pass = enc.beginRenderPass({
      colorAttachments: [{
        view: ctx.getCurrentTexture().createView(),
        clearValue: { r: 0.043, g: 0.051, b: 0.07, a: 1 },
        loadOp: "clear",
        storeOp: "store",
      }],
    });
    pass.setBindGroup(0, renderBind);
    pass.setPipeline(fieldPipeline); pass.draw(3);
    pass.setPipeline(partPipeline); pass.draw(4, cap);
    pass.end();
    device.queue.submit([enc.finish()]);
  }

  // --- metrics via periodic readback (off the hot path) ----------------------
  let metricsBusy = false;
  async function readbackMetrics() {
    if (metricsBusy) return;
    metricsBusy = true;
    try {
      const enc = device.createCommandEncoder();
      enc.copyBufferToBuffer(stateBuf, 0, stateReadback, 0, cap * STATE_STRIDE);
      enc.copyBufferToBuffer(countersBuf, 0, countersReadback, 0, 16);
      device.queue.submit([enc.finish()]);
      await stateReadback.mapAsync(GPUMapMode.READ);
      await countersReadback.mapAsync(GPUMapMode.READ);
      const dv = new DataView(stateReadback.getMappedRange().slice(0));
      const cv = new Uint32Array(countersReadback.getMappedRange().slice(0));
      stateReadback.unmap();
      countersReadback.unmap();

      let pop = 0, eSum = 0, ageSum = 0, effSum = 0, effN = 0, mutSum = 0;
      const counts = new Map();
      for (let i = 0; i < cap; i++) {
        const o = i * STATE_STRIDE;
        if (dv.getUint32(o + 36, true) === 0) continue; // dead
        pop++;
        eSum += dv.getFloat32(o + 16, true);
        ageSum += dv.getFloat32(o + 20, true);
        const gained = dv.getFloat32(o + 24, true);
        const spent = dv.getFloat32(o + 28, true);
        if (spent > 0) { effSum += gained / spent; effN++; }
        mutSum += dv.getFloat32(o + 48, true);
        const lin = dv.getUint32(o + 32, true);
        counts.set(lin, (counts.get(lin) || 0) + 1);
      }
      let dom = 0;
      for (const c of counts.values()) if (c > dom) dom = c;
      const n = pop || 1;
      onMetrics({
        tick,
        population: pop,
        avgEnergy: eSum / n,
        avgAge: ageSum / n,
        births: cv[2],
        deaths: cv[3],
        efficiency: effN ? effSum / effN : 0,
        lineages: counts.size,
        dominantShare: pop ? dom / pop : 0,
        avgMutation: mutSum / n,
        season: seasonFactor(),
      });
    } catch (e) {
      onLog(`metrics readback failed: ${e.message || e}`);
    } finally {
      metricsBusy = false;
    }
  }

  // --- drive loop ------------------------------------------------------------
  let running = true;
  let stepsPerTick = 2;
  let raf = null;
  let frameCount = 0;

  function loop() {
    if (running) {
      for (let i = 0; i < stepsPerTick; i++) simStep();
    }
    renderFrame();
    if (++frameCount % 15 === 0) readbackMetrics();
    raf = requestAnimationFrame(loop);
  }

  // --- export: read genes + state back, rebuild serializeGenome-shaped JSON --
  async function exportGenomes() {
    if (!genesReadback) genesReadback = mk(cap * gStride * 4, MR | CD);
    const enc = device.createCommandEncoder();
    enc.copyBufferToBuffer(stateBuf, 0, stateReadback, 0, cap * STATE_STRIDE);
    enc.copyBufferToBuffer(genesBuf, 0, genesReadback, 0, cap * gStride * 4);
    device.queue.submit([enc.finish()]);
    await stateReadback.mapAsync(GPUMapMode.READ);
    await genesReadback.mapAsync(GPUMapMode.READ);
    const dv = new DataView(stateReadback.getMappedRange().slice(0));
    const gf = new Float32Array(genesReadback.getMappedRange().slice(0));
    stateReadback.unmap();
    genesReadback.unmap();

    const genomes = [];
    for (let i = 0; i < cap; i++) {
      const o = i * STATE_STRIDE;
      if (dv.getUint32(o + 36, true) === 0) continue;
      const b = i * gStride;
      let p = b;
      const slice = (len) => { const a = Array.from(gf.subarray(p, p + len)); p += len; return a; };
      genomes.push({
        channels: C,
        hidden: Hn,
        writeChannel: dv.getUint32(o + 52, true),
        hue: dv.getFloat32(o + 44, true),
        Wxh: slice(Hn * I),
        Whh: slice(Hn * Hn),
        bh: slice(Hn),
        Woh: slice(O * Hn),
        bo: slice(O),
        chemGain: slice(C),
        mutationRate: dv.getFloat32(o + 48, true),
        params: Hn * I + Hn * Hn + Hn + O * Hn + O,
      });
    }
    return { tick, cfg, genomes };
  }

  // --- public controller -----------------------------------------------------
  seedPopulation();
  loop();
  onLog(`GPU engine · ${cap} slots · ${gStride}-float genomes`);

  return {
    label: `WebGPU compute (${adapter.info?.vendor || "gpu"})`,
    start() { running = true; },
    pause(v) { running = !v; },
    setSpeed(v) { stepsPerTick = v; },
    setMutation(v) { mutationFloor = v; },
    splash(x, y) { pendingSplash = { x, y, amt: 4.0 }; },
    reset() { seedPopulation(); tick = 0; },
    exportGenomes,
    dispose() { if (raf) cancelAnimationFrame(raf); device.destroy?.(); },
  };
}
