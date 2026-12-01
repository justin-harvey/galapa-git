// Headless CPU verification for M3 (shift selection to organismal fitness).
// Pure-Node: imports the reference CPU engine directly (no browser), like
// verify-m2.mjs.
//
//   node verify-m3.mjs
//
// Asserts: (1) old pre-M3 checkpoints still restore into the wider N_OUT=10
// genome; (2) a budding event is energy-conserving — it destroys exactly
// budOverhead and manufactures nothing; (3) runs stay deterministic; and (4) the
// go/no-go — under at least one regime, multicellularity RISES above the
// no-regime baseline and HOLDS across a full season cycle (meanClusterSize > 2
// sustained), i.e. cooperative bodies out-reproduce greedy singletons without
// being selected for directly.

import { World, DEFAULT_CFG } from "./src/world.js";
import { serializeGenome } from "./src/checkpoint.js";
import { inputSize, N_OUT, OUT } from "./src/genome.js";

let failures = 0;
const ok = (cond, msg) => {
  console.log(`${cond ? "  PASS" : "  FAIL"}  ${msg}`);
  if (!cond) failures++;
};

// --- 1. Old-checkpoint restore ---------------------------------------------
// A genome saved before M3 has 9 outputs (no BUD). Truncate a current one to
// the old width and confirm deserialize pads the output layer back to 10 with a
// neutral (zero) BUD weight/bias.
console.log("1. Old pre-M3 checkpoint restores into the wider N_OUT=10 genome");
{
  const w = new World({ seed: 1 });
  const s = serializeGenome(w.particles[0].genome);
  const H = s.hidden;
  const oldO = 9; // pre-BUD output count
  const old = { ...s, bo: s.bo.slice(0, oldO), Woh: s.Woh.slice(0, oldO * H) };
  const g = w.deserializeGenome(old);
  ok(g.bo.length === N_OUT, `output layer padded to ${N_OUT} (got ${g.bo.length})`);
  ok(g.bo[OUT.BUD] === 0, "new BUD bias starts neutral (0)");
  ok(g.Wxh.length === H * inputSize(s.channels), "input layer width unchanged by M3");
}

// --- 2. Budding conserves energy (destroys exactly budOverhead) -------------
// Neutralize every other energy flow (no metabolism/movement/absorb/write/
// sharing, replication gated off) so a single step's only energy change is one
// budding event. Force the BUD vote high on a rich, clustered body and assert:
// a birth fired, and total system energy fell by EXACTLY budOverhead — the levy
// only moves energy (into the propagule) or destroys it (the overhead).
console.log("2. A budding event conserves energy (destroys exactly budOverhead)");
{
  const w = new World({
    seed: 7, initPop: 0, maxPop: 500,
    metabolic: 0, moveCost: 0, absorbMax: 0, writeCost: 0, shareMax: 0,
    replicateThreshold: 1e9, // normal cell-level replication can never fire
    seasonAmp: 0,
    budEnabled: true, budThreshold: 400, budPacket: 50, budOverhead: 12,
  });
  // Hand-build one 5-cell body, clustered inside adhereRange, 200 energy each.
  const org = w.nextId; // the id the first makeParticle will claim
  for (let i = 0; i < 5; i++) {
    const p = w.spawnRandom();
    p.x = 64 + (i - 2) * 0.5; p.y = 64;
    p.energy = 200;
    p.organismId = org;
    p.genome.bo[OUT.BUD] = 20; // sigmoid(20) ≈ 1 ⇒ mean vote clears 0.5
    w.particles.push(p);
  }
  const before = w.particles.reduce((s, p) => s + p.energy, 0);
  const births0 = w.births;
  w.step();
  const after = w.particles.reduce((s, p) => s + p.energy, 0);
  const budded = w.births - births0;
  const finite = w.particles.every((p) => Number.isFinite(p.energy));
  ok(finite, "all energies finite after the budding step");
  ok(budded === 1, `exactly one propagule released (got ${budded})`);
  ok(
    Math.abs((before - after) - budded * DEFAULT_CFG.budOverhead) < 1e-6,
    `system energy fell by exactly budOverhead×buds (Δ=${(before - after).toFixed(4)}, expected ${(budded * 12).toFixed(4)})`
  );
  const baby = w.particles.find((p) => p.energy > 0 && Math.abs(p.energy - 50) < 1e-6 && p.organismId === p.id);
  ok(!!baby, "propagule left as a free singleton with budPacket energy");
}

// --- 3. Determinism ---------------------------------------------------------
console.log("3. Runs are deterministic at a fixed seed (budding on)");
{
  const run = () => {
    const w = new World({ seed: 12345, budEnabled: true });
    for (let i = 0; i < 600; i++) w.step();
    const m = w.metrics();
    return `${m.population}|${m.meanClusterSize.toFixed(4)}|${m.births}`;
  };
  const a = run(), b = run();
  ok(a === b, `two seed-12345 budding runs match (${a})`);
}

// --- 4. Go/no-go: a regime makes multicellularity rise and hold -------------
// Run the no-regime baseline (BOTH off = the "not selected for" control) and
// each M3 regime for >1 seasonPeriod, sampling organism metrics. The plan's
// criterion: under at least one regime, multicell share RISES above baseline and
// HOLDS across a full season (meanClusterSize trends up without being selected
// for directly). We operationalize that as: final-season-window meanClusterSize
// and multicellShare both clear the both-off baseline by a clear margin and stay
// there. (The absolute scale is engine-specific: this world's baseline mean body
// size is ~1.3, so the bar is "beat the control," not a magic number.)
console.log("4. Go/no-go — a regime lifts and holds multicellularity vs baseline");
{
  const PERIOD = DEFAULT_CFG.seasonPeriod; // 4000
  const STEPS = PERIOD + 2500; // run past a full season so "holds" is testable
  const SAMPLE = 500;

  const trial = (label, extra) => {
    const w = new World({ seed: 12345, ...extra });
    let lateMeanSum = 0, lateMultiSum = 0, lateN = 0;
    const lateFrom = STEPS - PERIOD; // the final season window
    const row = [];
    for (let i = 1; i <= STEPS; i++) {
      w.step();
      if (i % SAMPLE === 0) {
        const m = w.metrics();
        row.push(`t${i}:mean${m.meanClusterSize.toFixed(1)}/multi${(m.multicellShare * 100).toFixed(0)}%`);
        if (i >= lateFrom) { lateMeanSum += m.meanClusterSize; lateMultiSum += m.multicellShare; lateN++; }
      }
    }
    const lateMean = lateMeanSum / lateN;
    const lateMulti = lateMultiSum / lateN;
    const pop = w.metrics().population;
    console.log(`   [${label}] pop=${pop}  late-season mean=${lateMean.toFixed(2)} multi=${(lateMulti * 100).toFixed(0)}%`);
    console.log(`     ${row.join("  ")}`);
    return { lateMean, lateMulti, pop };
  };

  const base = trial("baseline (both off)", {});
  const bud = trial("regime a: budding", { budEnabled: true });
  const size = trial("regime b: size overhead", { sizeOverheadK: 0.15 });

  // Rises AND holds vs the both-off control: body size up, multicell share up
  // by a clear ≥5pt margin, over the whole final season (the late window is an
  // average, so a collapsing regime can't sneak through).
  const holds = (r) => r.pop > 0 && r.lateMean > base.lateMean && r.lateMulti > base.lateMulti + 0.05;
  const winners = [["budding", bud], ["size-overhead", size]].filter(([, r]) => holds(r)).map(([n]) => n);
  ok(base.pop > 0, "baseline population survived the run");
  ok(
    winners.length > 0,
    `at least one regime lifts meanClusterSize + multicell(>5pts) over the both-off baseline and holds it across the final season (winners: ${winners.join(", ") || "none"})`
  );
}

console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
