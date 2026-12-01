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
  return function render({ W, H, energy, info, parts }) {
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
      const en = parts[i + 2];
      const r = Math.max(2, Math.min(7, 2 + en * 0.03));
      const hue = parts[i + 3] | 0;
      const cx = parts[i] * sx;
      const cy = parts[i + 1] * sy;
      // cytoplasm
      ctx.fillStyle = `hsla(${hue} 42% 58% / 0.5)`;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
      // membrane
      ctx.lineWidth = Math.max(0.6, r * 0.18);
      ctx.strokeStyle = `hsla(${hue} 48% 44% / 0.85)`;
      ctx.stroke();
      // nucleus
      ctx.fillStyle = `hsla(${hue} 38% 40% / 0.55)`;
      ctx.beginPath();
      ctx.arc(cx, cy, r * 0.4, 0, Math.PI * 2);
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
