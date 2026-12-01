// Main thread: owns the canvas, the controls, and the HUD. Two engines:
//
//   - CPU (default): the sim runs in a Web Worker (src/worker.js) and this
//     thread only renders the streamed snapshot (WebGPU renderer, Track A, with
//     a Canvas-2D fallback). This is the reference model.
//   - GPU (opt-in via ?engine=gpu or localStorage ENGINE=gpu): the sim runs on
//     the GPU in compute shaders (src/gpu/engine.js, Track B) and renders from
//     its own buffers. A documented parallel variant of the same model.
//
// The two paths are mutually exclusive (a canvas can hold only one context
// type), so we pick one up front and never touch the other.

import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";
import { createWebGPURenderer } from "./renderer-webgpu.js";
import { createGPUEngine } from "./gpu/engine.js";
import { annotateBodies } from "./bodies.js";

const canvas = document.getElementById("view");
const hud = document.getElementById("hud");
const status = document.getElementById("status");

const qp = new URLSearchParams(location.search);
const gpuMode =
  qp.get("engine") === "gpu" || localStorage.getItem("ENGINE") === "gpu";

// A stable island id per browser so a refresh restores the SAME island.
let islandId = localStorage.getItem("islandId");
if (!islandId) {
  islandId = "island-" + Math.random().toString(36).slice(2, 8);
  localStorage.setItem("islandId", islandId);
}

let persist = false;
let lastSave = "";
let renderLabel = "booting…";
let engineLabel = gpuMode ? "GPU compute" : "CPU worker";

// --- Offline champion hall of fame ----------------------------------------
// Preserve the strongest revealed champions in localStorage so they survive a
// reload/reset and can reseed a fresh dish with NO backend. The worker posts a
// full champion record (genome + observables) whenever it preserves one; we
// keep the top HOF_MAX by revealed ROI, deduped by where/when they arose.
const HOF_KEY = "championHallOfFame";
const HOF_MAX = 24;

function loadHallOfFame() {
  try {
    const raw = localStorage.getItem(HOF_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function mergeChampion(record) {
  if (!record || !record.genome) return loadHallOfFame();
  const hof = loadHallOfFame();
  const key = (r) => `${r.island_id}:${r.tick}:${r.lineage}`;
  const seen = new Set(hof.map(key));
  if (!seen.has(key(record))) hof.push(record);
  hof.sort((a, b) => (b.roi ?? 0) - (a.roi ?? 0));
  const trimmed = hof.slice(0, HOF_MAX);
  try {
    localStorage.setItem(HOF_KEY, JSON.stringify(trimmed));
  } catch {}
  return trimmed;
}

function setStatus() {
  const mode = persist ? "persistent (Supabase)" : "in-memory only";
  status.innerHTML =
    `island <b>${islandId}</b> · engine <b>${engineLabel}</b> · ${mode} · ` +
    `render <b>${renderLabel}</b>` + (lastSave ? ` · ${lastSave}` : "");
}

function updateHud(metrics) {
  hud.innerHTML =
    `tick <b>${metrics.tick}</b> &nbsp; pop <b>${metrics.population}</b> &nbsp; ` +
    `avg&nbsp;energy <b>${metrics.avgEnergy.toFixed(1)}</b> &nbsp; ` +
    `avg&nbsp;age <b>${metrics.avgAge.toFixed(0)}</b><br>` +
    `births ${metrics.births} &nbsp; deaths ${metrics.deaths} &nbsp; ` +
    `ROI <b>${(metrics.efficiency ?? 0).toFixed(2)}×</b> &nbsp; ` +
    `lineages <b>${metrics.lineages ?? 0}</b> &nbsp; ` +
    `dominant <b>${((metrics.dominantShare ?? 0) * 100).toFixed(0)}%</b><br>` +
    `mutation <b>${(metrics.avgMutation ?? 0).toFixed(3)}</b> &nbsp; ` +
    `season <b>${(metrics.season ?? 1).toFixed(2)}×</b><br>` +
    `bodies <b>${metrics.organisms ?? metrics.population}</b> &nbsp; ` +
    `mean&nbsp;size <b>${(metrics.meanClusterSize ?? 1).toFixed(2)}</b> &nbsp; ` +
    `max&nbsp;size <b>${metrics.maxClusterSize ?? 1}</b> &nbsp; ` +
    `multicell <b>${((metrics.multicellShare ?? 0) * 100).toFixed(0)}%</b> &nbsp; ` +
    `role&nbsp;disp <b>${(metrics.roleDispersion ?? 0).toFixed(3)}</b>`;
  const share = metrics.multicellShare ?? 0;
  const pop = metrics.population ?? 0;
  const multiCells = Math.round(pop * share);
  hud.innerHTML +=
    ` &nbsp; split <b>${pop - multiCells}</b>&nbsp;single / <b>${multiCells}</b>&nbsp;multi`;
  pushTrend(metrics);
  drawTrends();
}

// --- Live trends sparkline (M4 legibility) ---------------------------------
// A compact time-series under the HUD so the single-celled vs multicellular
// regimes can be watched rising and falling against the seasonal light cycle —
// the same way avgMutation visibly tracks seasons. Samples on sim-tick spacing
// (not frame rate) so the window spans a fixed ~4 seasons regardless of speed.
const trendCanvas = document.getElementById("trends");
const trendCtx = trendCanvas ? trendCanvas.getContext("2d") : null;
const TREND_MAX = trendCanvas ? trendCanvas.width : 560; // one sample per px
const TREND_EVERY = 60; // sim ticks between samples (~4.2 seasons across the width)
const trend = { body: [], multi: [], season: [] };
let trendLastTick = -1e9;

function pushTrend(m) {
  const tick = m.tick ?? 0;
  if (tick - trendLastTick < TREND_EVERY) return;
  trendLastTick = tick;
  trend.body.push(m.meanClusterSize ?? 1);
  trend.multi.push(m.multicellShare ?? 0);
  trend.season.push(m.season ?? 1);
  for (const k of ["body", "multi", "season"])
    if (trend[k].length > TREND_MAX) trend[k].shift();
}

function drawTrends() {
  if (!trendCtx) return;
  const W = trendCanvas.width, H = trendCanvas.height;
  trendCtx.clearRect(0, 0, W, H);
  trendCtx.fillStyle = "#0f131c";
  trendCtx.fillRect(0, 0, W, H);
  const n = trend.body.length;
  if (n < 2) return;
  const x = (i) => (i / (TREND_MAX - 1)) * W;

  // Season band (warm, faint): light multiplier ~[0.6,1.4] -> height fraction.
  trendCtx.beginPath();
  for (let i = 0; i < n; i++) {
    const s = Math.max(0, Math.min(1, (trend.season[i] - 0.6) / 0.8));
    const y = H - s * H;
    i ? trendCtx.lineTo(x(i), y) : trendCtx.moveTo(x(i), y);
  }
  trendCtx.lineTo(x(n - 1), H);
  trendCtx.lineTo(x(0), H);
  trendCtx.closePath();
  trendCtx.fillStyle = "rgba(242,178,76,0.08)";
  trendCtx.fill();

  // Multicell share (violet filled area, 0..1).
  trendCtx.beginPath();
  for (let i = 0; i < n; i++) {
    const y = H - Math.max(0, Math.min(1, trend.multi[i])) * H;
    i ? trendCtx.lineTo(x(i), y) : trendCtx.moveTo(x(i), y);
  }
  trendCtx.lineTo(x(n - 1), H);
  trendCtx.lineTo(x(0), H);
  trendCtx.closePath();
  trendCtx.fillStyle = "rgba(197,156,255,0.16)";
  trendCtx.fill();

  // Mean body size (cyan line), auto-scaled so a rise is always visible.
  let hi = 1.5;
  for (const v of trend.body) if (v > hi) hi = v;
  trendCtx.beginPath();
  for (let i = 0; i < n; i++) {
    const y = H - Math.max(0, Math.min(1, (trend.body[i] - 1) / (hi - 1))) * (H - 2) - 1;
    i ? trendCtx.lineTo(x(i), y) : trendCtx.moveTo(x(i), y);
  }
  trendCtx.strokeStyle = "#8fd6ff";
  trendCtx.lineWidth = 1.25;
  trendCtx.stroke();
}


// Download a normalized genome dump as JSON.
function downloadGenomes({ islandId, tick, cfg, champion, genomes }) {
  const payload = {
    island: islandId,
    tick,
    exportedAt: new Date().toISOString(),
    population: genomes.length,
    cfg,
    champion,
    genomes,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${islandId}-tick${tick}-genomes.json`;
  a.click();
  URL.revokeObjectURL(url);
  lastSave = `exported ${genomes.length} genome(s)`;
  setStatus();
}

// Wire the control bar to whichever engine is active. `driver` provides the
// behaviors; `grid()` returns the current field {W,H} for click→field mapping.
function bindControls(driver, grid) {
  document.getElementById("pause").onclick = (e) => {
    const resume = e.target.textContent === "Resume";
    driver.pause(!resume);
    e.target.textContent = resume ? "Pause" : "Resume";
  };
  document.getElementById("reset").onclick = () => driver.reset();
  document.getElementById("save").onclick = () => driver.save();
  document.getElementById("publish").onclick = () => driver.publish();
  document.getElementById("seed").onclick = () => driver.seed();
  document.getElementById("export").onclick = () => driver.export();
  document.getElementById("speed").oninput = (e) => driver.speed(+e.target.value);
  document.getElementById("mut").oninput = (e) => {
    driver.mutation(+e.target.value);
    document.getElementById("mutval").textContent = (+e.target.value).toFixed(3);
  };
  const migrate = document.getElementById("migrate");
  const migrateCount = document.getElementById("migratecount");
  if (migrate && migrateCount) {
    const sendMigration = () => {
      driver.migration(migrate.checked, +migrateCount.value);
      document.getElementById("migrateval").textContent = migrateCount.value;
    };
    migrate.onchange = sendMigration;
    migrateCount.oninput = sendMigration;
  }
  canvas.onclick = (e) => {
    const g = grid();
    if (!g) return;
    const rect = canvas.getBoundingClientRect();
    driver.splash(
      ((e.clientX - rect.left) / rect.width) * g.W,
      ((e.clientY - rect.top) / rect.height) * g.H
    );
  };
}

if (gpuMode) {
  runGpuEngine();
} else {
  runCpuEngine();
}
setStatus();

// ===========================================================================
// CPU engine (default): Worker sim + main-thread render (Track A / 2D).
// ===========================================================================
function runCpuEngine() {
  const supa = {
    url: localStorage.getItem("SUPABASE_URL") || SUPABASE_URL,
    key: localStorage.getItem("SUPABASE_ANON_KEY") || SUPABASE_ANON_KEY,
  };
  const worker = new Worker(new URL("./worker.js", import.meta.url), {
    type: "module",
  });
  // Hand the worker the offline hall of fame so a fresh dish can seed from
  // preserved champions even with no backend attached.
  const localChampions = loadHallOfFame().map((r) => r.genome);
  worker.postMessage({ type: "init", islandId, supa, localChampions });

  let frame = null;

  worker.onmessage = (e) => {
    const msg = e.data;
    if (msg.type === "frame") {
      frame = msg;
    } else if (msg.type === "ready") {
      persist = msg.persist;
      setStatus();
    } else if (msg.type === "side") {
      if (msg.saved) lastSave = "saved " + new Date(msg.at).toLocaleTimeString();
      else if (msg.error) lastSave = "save error: " + msg.error;
      setStatus();
    } else if (msg.type === "log") {
      lastSave = msg.msg;
      setStatus();
    } else if (msg.type === "champion") {
      const hof = mergeChampion(msg.record);
      const best = hof[0];
      lastSave =
        `preserved champion · hall of fame ${hof.length}` +
        (best ? ` · best ROI ${(best.roi ?? 0).toFixed(2)}×` : "");
      setStatus();
    } else if (msg.type === "genomes") {
      downloadGenomes({
        islandId: msg.islandId,
        tick: msg.tick,
        cfg: msg.cfg,
        champion: msg.champion,
        genomes: msg.genomes,
      });
    }
  };

  // Renderer: WebGPU if supported, else Canvas 2D (async adapter request).
  let drawFrame = null;
  (async () => {
    const gpu = await createWebGPURenderer(canvas);
    if (gpu) {
      drawFrame = gpu.render;
      renderLabel = gpu.label;
    } else {
      drawFrame = makeCanvas2DRenderer();
      renderLabel = "Canvas 2D";
    }
    setStatus();
  })();

  function render() {
    if (frame && drawFrame) {
      annotateBodies(frame);
      drawFrame(frame);
      updateHud(frame.metrics);
    }
    requestAnimationFrame(render);
  }
  render();

  bindControls(
    {
      pause: (v) => worker.postMessage({ type: "pause", value: !v }),
      reset: () => worker.postMessage({ type: "reset" }),
      save: () => worker.postMessage({ type: "saveNow" }),
      publish: () => worker.postMessage({ type: "publishChampion" }),
      seed: () => worker.postMessage({ type: "seedFromPool" }),
      export: () => worker.postMessage({ type: "exportGenomes" }),
      speed: (v) => worker.postMessage({ type: "speed", value: v }),
      mutation: (v) => worker.postMessage({ type: "mutation", value: v }),
      migration: (on, count) => worker.postMessage({ type: "migration", on, count }),
      splash: (x, y) => worker.postMessage({ type: "splash", x, y }),
    },
    () => (frame ? { W: frame.W, H: frame.H } : null)
  );
}

// Canvas-2D fallback renderer (same visual law as the WebGPU path).
function makeCanvas2DRenderer() {
  const ctx = canvas.getContext("2d");
  let buf, bufCtx, img;
  function ensureBuffers(W, H) {
    if (buf && buf.width === W && buf.height === H) return;
    buf = document.createElement("canvas");
    buf.width = W;
    buf.height = H;
    bufCtx = buf.getContext("2d");
    img = bufCtx.createImageData(W, H);
  }
  return function render(frame) {
    const { W, H, energy, info, parts } = frame;
    const bodySize = frame.bodySize, bodyRole = frame.bodyRole;
    ensureBuffers(W, H);
    const px = img.data;
    for (let i = 0; i < W * H; i++) {
      // Squared field: diffuse wash -> dark backdrop (noise in the background),
      // bright peaks (sources/trails) stay observable. Matches both WebGPU paths.
      let e = Math.min(1, energy[i] * 0.35); e *= e;
      let inf = Math.min(1, info[i] * 0.12); inf *= inf;
      const o = i * 4;
      px[o] = 10 + e * 170; // warm = energy
      px[o + 1] = 8 + e * 120 + inf * 50;
      px[o + 2] = 18 + inf * 160; // cool = information
      px[o + 3] = 255;
    }
    bufCtx.putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(buf, 0, 0, canvas.width, canvas.height);

    const sx = canvas.width / W;
    const sy = canvas.height / H;

    // Membrane halo (M4): a soft translucent disc under each cell that belongs
    // to a multicellular body. Neighboring halos merge into one blob, so a body
    // reads as a bounded piece of tissue (an outline) rather than loose dots.
    // Singletons get none, so solitary cells still look solitary.
    if (bodySize) {
      ctx.globalCompositeOperation = "lighter";
      for (let i = 0; i < parts.length; i += 5) {
        const pi = i / 5;
        if (bodySize[pi] < 2) continue;
        const en = parts[i + 2];
        const r = Math.max(2, Math.min(7, 2 + en * 0.03));
        const hue = parts[i + 3] | 0;
        const cx = parts[i] * sx, cy = parts[i + 1] * sy;
        const rad = r * 2.6;
        const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
        g.addColorStop(0, `hsla(${hue} 45% 55% / 0.1)`);
        g.addColorStop(1, `hsla(${hue} 45% 55% / 0)`);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(cx, cy, rad, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalCompositeOperation = "source-over";
    }

    // Intercellular tethers (M1): group cells by organismId and link members
    // that are close in the field, so a body reads as a connected cluster. Only
    // short links are drawn (a squared cutoff) so a cell that wrapped the torus
    // or detached isn't joined by a spurious line across the canvas. Clusters
    // are small in M1, so the per-cluster pairwise cost stays cheap.
    const clusters = new Map();
    for (let i = 0; i < parts.length; i += 5) {
      const org = parts[i + 4];
      let arr = clusters.get(org);
      if (!arr) { arr = []; clusters.set(org, arr); }
      arr.push(i);
    }
    ctx.lineWidth = 0.75;
    const LINK2 = 36; // (6 grid units)^2 — longer = treat as unbonded
    for (const arr of clusters.values()) {
      if (arr.length < 2) continue;
      for (let a = 0; a < arr.length; a++) {
        for (let b = a + 1; b < arr.length; b++) {
          const ia = arr[a], ib = arr[b];
          const dx = parts[ia] - parts[ib], dy = parts[ia + 1] - parts[ib + 1];
          if (dx * dx + dy * dy > LINK2) continue;
          ctx.strokeStyle = `hsla(${parts[ia + 3] | 0} 40% 62% / 0.3)`;
          ctx.beginPath();
          ctx.moveTo(parts[ia] * sx, parts[ia + 1] * sy);
          ctx.lineTo(parts[ib] * sx, parts[ib + 1] * sy);
          ctx.stroke();
        }
      }
    }

    // Cells, not neon dots: a translucent muted cytoplasm, a soft membrane rim,
    // and a faint nucleus. Lineage hue is kept (that's how lineages read) but
    // desaturated so the scene looks like cells under a scope, not a cartoon.
    for (let i = 0; i < parts.length; i += 5) {
      const pi = i / 5;
      const en = parts[i + 2];
      const r = Math.max(2, Math.min(7, 2 + en * 0.03));
      const hue = parts[i + 3] | 0;
      const cx = parts[i] * sx;
      const cy = parts[i + 1] * sy;
      // Role (M4): interior body cells read denser/brighter, edge + singleton
      // cells stay pale — so a body shows a bright core fading to a pale rim.
      const role = bodyRole ? bodyRole[pi] : 0;
      // cytoplasm
      ctx.fillStyle = `hsla(${hue} ${42 + role * 14}% ${58 + role * 8}% / 0.5)`;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
      // membrane
      ctx.lineWidth = Math.max(0.6, r * 0.18);
      ctx.strokeStyle = `hsla(${hue} 48% 44% / 0.85)`;
      ctx.stroke();
      // nucleus (larger + brighter for interior cells)
      ctx.fillStyle = `hsla(${hue} 38% ${40 + role * 22}% / ${0.55 + role * 0.3})`;
      ctx.beginPath();
      ctx.arc(cx, cy, r * (0.4 + role * 0.22), 0, Math.PI * 2);
      ctx.fill();
    }
  };
}

// ===========================================================================
// GPU engine (opt-in): whole sim + render on the GPU. Supabase save/publish/
// seed are not wired for this path yet (noted in BACKLOG); they log instead.
// ===========================================================================
async function runGpuEngine() {
  let gpuFail = "";
  const engine = await createGPUEngine(canvas, {
    onMetrics: updateHud,
    onLog: (m) => { lastSave = m; setStatus(); },
    onError: (m) => { gpuFail = m; },
  });

  if (!engine) {
    // WebGPU unavailable: fall back to the CPU engine so the page still works,
    // but show WHY so a Brave/Firefox failure is diagnosable (also in console).
    engineLabel = "CPU worker (GPU failed: " + (gpuFail || "unknown") + ")";
    renderLabel = "booting…";
    setStatus();
    runCpuEngine();
    return;
  }

  renderLabel = engine.label;
  engineLabel = "GPU compute";
  setStatus();

  bindControls(
    {
      pause: (v) => engine.pause(v),
      reset: () => engine.reset(),
      save: () => { lastSave = "save: not wired for GPU engine"; setStatus(); },
      publish: () => { lastSave = "publish: not wired for GPU engine"; setStatus(); },
      seed: () => { lastSave = "seed: not wired for GPU engine"; setStatus(); },
      migration: () => { lastSave = "migration: not wired for GPU engine"; setStatus(); },
      export: async () => {
        const dump = await engine.exportGenomes();
        downloadGenomes({
          islandId: islandId + "-gpu",
          tick: dump.tick,
          cfg: dump.cfg,
          champion: null,
          genomes: dump.genomes,
        });
      },
      speed: (v) => engine.setSpeed(v),
      mutation: (v) => engine.setMutation(v),
      splash: (x, y) => engine.splash(x, y),
    },
    () => ({ W: 128, H: 128 })
  );
}
