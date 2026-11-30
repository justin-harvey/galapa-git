// Simulation worker. The entire particle loop lives here so the main thread
// stays free for rendering and UI. The loop is fixed-timestep (step count is
// decoupled from the display refresh), and only a lean snapshot is transferred
// back to the page each frame.
//
// Startup waits for an `init` message carrying the island id + optional
// Supabase credentials, so it can restore a checkpointed population before the
// first tick. Persistence runs in the slow `sideTasks` loop, off the hot path.

import { World, DEFAULT_CFG } from "./world.js";
import { topGenomes, championGenome, serializeGenome } from "./checkpoint.js";
import { createStore } from "./store.js";

let world = new World();
let running = true;
let stepsPerTick = 2; // simulation steps per fixed tick (the "speed" control)

let store = null;
let islandId = "island-local";
let started = false;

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

  const parts = new Float32Array(n * 4); // x, y, energy, hue per particle
  for (let i = 0; i < n; i++) {
    const p = world.particles[i];
    const o = i * 4;
    parts[o] = p.x;
    parts[o + 1] = p.y;
    parts[o + 2] = p.energy;
    parts[o + 3] = p.genome.hue;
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
      seed: world.cfg.seed,
      cfg: world.cfg,
      elites: topGenomes(world, 5),
    });
    // Export this dish's revealed champion to the shared pool, throttled so the
    // migrants table isn't flooded. Other dishes seed from it.
    if (sideCounter % PUBLISH_EVERY === 0) {
      const champ = championGenome(world);
      if (champ) await store.pushMigrants(islandId, [champ]);
    }
    // M4 seam (continuous migration, left off by default): pull + inject.
    // const migrants = await store.fetchMigrants(islandId);
    // for (const g of migrants) world.injectMigrant(g);
    sideCounter++;
    self.postMessage({ type: "side", islandId, persist: true, saved: true, at: Date.now(), metrics: m });
  } catch (e) {
    self.postMessage({ type: "side", islandId, persist: true, error: String(e.message || e), metrics: m });
  }
}

// --- Manual cross-pollination (UI buttons) --------------------------------
async function publishChampion() {
  if (!store) return;
  const champ = championGenome(world);
  if (!champ) return;
  try {
    await store.pushMigrants(islandId, [champ]);
    self.postMessage({ type: "log", msg: "published champion to the pool" });
  } catch (e) {
    self.postMessage({ type: "log", msg: `publish failed: ${e.message || e}` });
  }
}

async function seedFromPool() {
  if (!store) return;
  try {
    const champs = await store.fetchMigrants(islandId, 8);
    for (const g of champs) world.injectMigrant(g);
    self.postMessage({
      type: "log",
      msg: champs.length ? `injected ${champs.length} champion(s)` : "pool empty",
    });
  } catch (e) {
    self.postMessage({ type: "log", msg: `seed failed: ${e.message || e}` });
  }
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

  if (store) {
    try {
      const ck = await store.loadLatest(islandId);
      if (ck) {
        world = restoreWorld(ck);
        self.postMessage({
          type: "log",
          msg: `restored ${islandId} @ tick ${ck.tick} · ${(ck.elites || []).length} elites`,
        });
      } else {
        // Fresh dish: seed its whole starting population from champions other
        // dishes have exported, instead of random noise. Falls back to the
        // random population already created if the pool is empty.
        const champs = await store.fetchMigrants(islandId, 16);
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
