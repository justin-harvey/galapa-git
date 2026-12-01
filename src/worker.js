// Simulation worker. The entire particle loop lives here so the main thread
// stays free for rendering and UI. The loop is fixed-timestep (step count is
// decoupled from the display refresh), and only a lean snapshot is transferred
// back to the page each frame.
//
// Startup waits for an `init` message carrying the island id + optional
// Supabase credentials, so it can restore a checkpointed population before the
// first tick. Persistence runs in the slow `sideTasks` loop, off the hot path.

import { World, DEFAULT_CFG } from "./world.js";
import {
  topGenomes,
  championGenome,
  championRecord,
  serializeGenome,
} from "./checkpoint.js";
import { createStore } from "./store.js";

let world = new World();
let running = true;
let stepsPerTick = 2; // simulation steps per fixed tick (the "speed" control)
let migrationOn = false; // M4: continuous migration toggle (off by default)
let migrateCount = 2; // migrants pulled + injected per side-cycle when on

let store = null;
let islandId = "island-local";
let started = false;
// Genomes handed in at init from the page's offline hall of fame — the final
// fallback seed pool so a fresh dish starts from preserved champions even with
// no backend attached.
let localChampions = [];

const TICK_MS = 1000 / 60; // fixed timestep
const FRAME_EVERY = 1; // post a render snapshot every N ticks
const SIDE_EVERY = 180; // metrics/checkpoint cadence (~3s of sim ticks)
const PUBLISH_EVERY = 4; // export the champion every Nth checkpoint (~12s)
let tickCounter = 0;
let sideCounter = 0;

// --- Lean render snapshot (transferable) ----------------------------------
function postFrame() {
  const { W, H, channels: C } = world.cfg;
  const n = world.particles.length;

  // Stride 5: x, y, energy, hue, organismId. organismId lets the renderer draw
  // intercellular tethers / cluster outlines for bonded cells sharing a body
  // (M1+); in M0 every cell is its own singleton so it just equals the cell id.
  const parts = new Float32Array(n * 5);
  for (let i = 0; i < n; i++) {
    const p = world.particles[i];
    const o = i * 5;
    parts[o] = p.x;
    parts[o + 1] = p.y;
    parts[o + 2] = p.energy;
    parts[o + 3] = p.genome.hue;
    parts[o + 4] = p.organismId;
  }

  const energy = new Float32Array(W * H);
  const info = new Float32Array(W * H);
  const d = world.field.data;
  for (let i = 0; i < W * H; i++) {
    const b = i * C;
    energy[i] = d[b];
    let s = 0;
    for (let c = 1; c < C; c++) s += d[b + c];
    info[i] = s;
  }

  self.postMessage(
    { type: "frame", metrics: world.metrics(), parts, energy, info, W, H },
    [parts.buffer, energy.buffer, info.buffer]
  );
}

// --- Slow side loop: metrics + checkpoint (M1); migration hooks (M3/M4) ----
async function sideTasks() {
  const m = world.metrics();
  if (!store) {
    self.postMessage({ type: "side", islandId, persist: false, metrics: m });
    return;
  }
  try {
    await store.saveCheckpoint({
      island_id: islandId,
      tick: m.tick,
      population: m.population,
      avg_energy: m.avgEnergy,
      avg_age: m.avgAge,
      births: m.births,
      deaths: m.deaths,
      efficiency: m.efficiency,
      lineages: m.lineages,
      dominant_share: m.dominantShare,
      avg_mutation: m.avgMutation,
      mean_cluster_size: m.meanClusterSize, // M4: avg body size (multicellularity)
      max_cluster_size: m.maxClusterSize,
      multicell_share: m.multicellShare,
      seed: world.cfg.seed,
      cfg: world.cfg,
      elites: topGenomes(world, 5),
    });
    // Preserve + export this dish's revealed champion, throttled so the tables
    // aren't flooded. Durable hall-of-fame row + trickle migrant + a copy to the
    // page for its offline hall of fame.
    if (sideCounter % PUBLISH_EVERY === 0) {
      await preserveChampion();
    }
    // M4 continuous migration (opt-in): each side-cycle (~3s), trickle in
    // migrants OTHER islands have published. Injection stays DRASTIC — a migrant
    // gets only the same startEnergy bootstrap as any founder (no subsidy, see
    // injectMigrant), so only genuinely transferable strategies establish; this
    // is the cross-island generality filter, not a softening. Gated by the UI
    // toggle; the ranked `champions` table (topChampions) remains the quality
    // seed, so the raw migrant pool growing unbounded is cosmetic, not a bug —
    // pruning it still wants a Supabase edge function / cron (see BACKLOG M4).
    if (migrationOn) {
      try {
        const migrants = await store.fetchMigrants(islandId, migrateCount);
        let n = 0;
        for (const g of migrants) { world.injectMigrant(g); n++; }
        if (n) self.postMessage({ type: "log", msg: `migrated ${n} in` });
      } catch (e) {
        self.postMessage({ type: "log", msg: `migration failed: ${e.message || e}` });
      }
    }
    sideCounter++;
    self.postMessage({ type: "side", islandId, persist: true, saved: true, at: Date.now(), metrics: m });
  } catch (e) {
    self.postMessage({ type: "side", islandId, persist: true, error: String(e.message || e), metrics: m });
  }
}

// --- Champion preservation ------------------------------------------------
// Compute the revealed champion once and preserve it in every store we have:
// the durable Supabase hall of fame (ranked, permanent), the trickle migrant
// pool (back-compat cross-pollination), and the page's offline hall of fame
// (so it survives with no backend). Returns the record, or null if the dish is
// empty. Supabase errors never throw out — preservation is best-effort.
async function preserveChampion() {
  const record = championRecord(world, islandId);
  if (!record) return null;
  // Always hand the page a copy for its offline hall of fame.
  self.postMessage({ type: "champion", record });
  if (store) {
    try {
      await store.saveChampion(record);
      await store.pushMigrants(islandId, [record.genome]);
    } catch (e) {
      self.postMessage({ type: "log", msg: `preserve failed: ${e.message || e}` });
    }
  }
  return record;
}

// Seed pool, strongest first: preserved champions ranked by revealed ROI, then
// the recent migrant trickle, then the page's offline hall of fame. Returns an
// array of bare serialized genomes (possibly empty).
async function seedPool(limit = 16) {
  if (store) {
    try {
      const champs = await store.topChampions(limit);
      if (champs.length) return champs;
    } catch {}
    try {
      const migs = await store.fetchMigrants(islandId, limit);
      if (migs.length) return migs;
    } catch {}
  }
  return localChampions.slice(0, limit);
}

// --- Manual cross-pollination (UI buttons) --------------------------------
async function publishChampion() {
  const record = await preserveChampion();
  self.postMessage({
    type: "log",
    msg: record
      ? `preserved champion (ROI ${record.roi.toFixed(2)}×, lineage ${record.lineage})`
      : "no champion yet (empty dish)",
  });
}

async function seedFromPool() {
  const champs = await seedPool(8);
  for (const g of champs) world.injectMigrant(g);
  self.postMessage({
    type: "log",
    msg: champs.length ? `injected ${champs.length} champion(s)` : "no champions preserved yet",
  });
}

// --- Fixed-timestep driver -------------------------------------------------
function tick() {
  if (running) {
    for (let i = 0; i < stepsPerTick; i++) world.step();
  }
  if (tickCounter % FRAME_EVERY === 0) postFrame();
  if (tickCounter % SIDE_EVERY === 0) sideTasks();
  tickCounter++;
}

// --- Restore a population from a saved checkpoint --------------------------
function restoreWorld(ck) {
  const w = new World({ ...(ck.cfg || {}), seed: ck.seed ?? DEFAULT_CFG.seed });
  const elites = ck.elites || [];
  if (elites.length) {
    w.particles = [];
    for (let i = 0; i < w.cfg.initPop; i++) {
      w.particles.push(w.spawnGenome(elites[i % elites.length]));
    }
  }
  w.tick = ck.tick | 0;
  w.births = ck.births | 0;
  w.deaths = ck.deaths | 0;
  return w;
}

// --- Init (from the page): configure persistence, restore, then run --------
async function init(msg) {
  islandId = msg.islandId || islandId;
  store = createStore(msg.supa || {});
  localChampions = Array.isArray(msg.localChampions) ? msg.localChampions : [];

  try {
    const ck = store ? await store.loadLatest(islandId) : null;
    if (ck) {
      world = restoreWorld(ck);
      self.postMessage({
        type: "log",
        msg: `restored ${islandId} @ tick ${ck.tick} · ${(ck.elites || []).length} elites`,
      });
    } else {
      // Fresh dish: seed its whole starting population from preserved champions
      // (ranked hall of fame → migrant trickle → offline hall of fame) instead
      // of random noise. Falls back to the random population already created if
      // nothing is preserved anywhere.
      const champs = await seedPool(16);
      if (champs.length) {
        world.particles = [];
        for (let i = 0; i < world.cfg.initPop; i++) {
          world.particles.push(world.spawnGenome(champs[i % champs.length]));
        }
        self.postMessage({
          type: "log",
          msg: `seeded ${islandId} from ${champs.length} champion(s)`,
        });
      }
    }
  } catch (e) {
    self.postMessage({ type: "log", msg: `restore/seed failed: ${e.message || e}` });
  }

  self.postMessage({ type: "ready", islandId, persist: !!store });
  if (!started) {
    started = true;
    setInterval(tick, TICK_MS);
  }
}

// --- Control channel from the page ----------------------------------------
self.onmessage = (e) => {
  const msg = e.data;
  switch (msg.type) {
    case "init":
      init(msg);
      break;
    case "pause":
      running = msg.value;
      break;
    case "speed":
      stepsPerTick = msg.value;
      break;
    case "mutation":
      world.cfg.mutationRate = msg.value;
      break;
    case "saveNow":
      sideTasks();
      break;
    case "publishChampion":
      publishChampion();
      break;
    case "seedFromPool":
      seedFromPool();
      break;
    case "migration":
      migrationOn = !!msg.on;
      if (typeof msg.count === "number") migrateCount = Math.max(1, msg.count | 0);
      break;
    case "exportGenomes":
      // Dump the dish's full genetic code for offline examination. Lossless:
      // every living genome serialized, plus the revealed champion and the
      // exact cfg/seed needed to reproduce the run. No backend required.
      self.postMessage({
        type: "genomes",
        islandId,
        tick: world.tick,
        cfg: world.cfg,
        champion: championGenome(world),
        genomes: world.particles.map((p) => serializeGenome(p.genome)),
      });
      break;
    case "reset":
      world = new World({
        ...DEFAULT_CFG,
        seed: (Math.random() * 1e9) | 0,
        ...(msg.cfg || {}),
      });
      tickCounter = 0;
      break;
    case "splash": {
      const f = world.field;
      const cx = Math.round(msg.x);
      const cy = Math.round(msg.y);
      for (let dy = -6; dy <= 6; dy++)
        for (let dx = -6; dx <= 6; dx++) {
          const xx = ((cx + dx) % f.W + f.W) % f.W;
          const yy = ((cy + dy) % f.H + f.H) % f.H;
          f.data[(yy * f.W + xx) * f.C] += 4 * Math.exp(-(dx * dx + dy * dy) / 18);
        }
      break;
    }
  }
};
