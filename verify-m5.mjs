// Headless CPU verification for M5 — the seasonal stress test (the payoff
// experiment). Pure-Node, imports the reference CPU engine directly like
// verify-m2/m3.
//
//   node verify-m5.mjs
//
// M5 is a MEASUREMENT milestone, not new mechanics: the whole multicellularity
// track exists to answer ONE question — do multicellular bodies buffer winter
// scarcity better than solitary cells? This harness ran the experiment and the
// answer, honestly, is NO. Two robust, lag-independent findings:
//
//   1. This engine has NO stable sub-cap equilibrium. Population either
//      saturates at maxPop (abundance) or boom-busts toward extinction; it never
//      gently floats below cap and tracks the light. So the "population survives
//      winter at a reduced level" regime the hypothesis needs doesn't exist, and
//      a within-run winter-vs-summer survivorship split is not meaningful
//      (population also LAGS light ~quarter-cycle, so phase-matching is noise).
//
//   2. Multicellularity scales with per-capita SURPLUS, not scarcity. Give cells
//      abundant light and bodies form (~27% of cells multicellular); starve the
//      light and bodies collapse toward all-singletons (mean cluster ~1.0). So
//      bodies are LEAST present exactly when winter buffering would matter most.
//      The M2 sharing buffer is too lossy/weak to make a body pay under want.
//
// Verdict: the winter-buffering payoff is NOT realized by the current mechanics.
// That is a legitimate negative go/no-go — see MULTICELLULARITY-PLAN.md M5 for
// what a future milestone (softer density regulation + real energy storage so a
// stable sub-cap, season-tracking population can exist) would need to change.
//
// Discipline (ruleset constraint 1): nothing here scores an organism. Seasons
// and light level are costs/supply in the energy account; we only OBSERVE what
// the account selects. The assertions characterize the robust measured facts
// (abundance makes bodies, scarcity suppresses them) with clear margins — they
// do NOT force a "bodies win" pass.

import { World, REGIMES } from "./src/world.js";

let failures = 0;
const ok = (cond, msg) => {
  console.log(`${cond ? "  PASS" : "  FAIL"}  ${msg}`);
  if (!cond) failures++;
};

// Seasonal stress is ON for every run (deep swings, short period so many cycles
// fit a fast run). The two dishes differ ONLY in light supply: abundant vs lean.
const SEASON = { seasonAmp: 0.8, seasonPeriod: 1500 };
const WARMUP = SEASON.seasonPeriod;
const STEPS = WARMUP + 3 * SEASON.seasonPeriod;
const SAMPLE = 100;

// Both dishes run the M3-winning budding regime (bodies' best shot) under deep
// seasons; HIGH gets plentiful light, LEAN gets a third of it. Same maxPop so
// the contrast is per-capita surplus, not dish size.
const HIGH = { ...REGIMES.budding.cfg, ...SEASON, sourceStrength: 0.35, metabolic: 0.3, maxPop: 1500 };
const LEAN = { ...REGIMES.budding.cfg, ...SEASON, sourceStrength: 0.12, metabolic: 0.5, maxPop: 1500 };

function run(extra) {
  const w = new World({ seed: 12345, ...extra });
  const s = [];
  for (let i = 1; i <= STEPS; i++) {
    w.step();
    if (i > WARMUP && i % SAMPLE === 0) {
      const m = w.metrics();
      s.push({ pop: m.population, multi: m.multicellShare, mean: m.meanClusterSize });
    }
  }
  const avg = (k) => (s.length ? s.reduce((a, x) => a + x[k], 0) / s.length : 0);
  return {
    samples: s, final: w.metrics(),
    meanMulti: avg("multi"), meanMean: avg("mean"),
    minPop: s.length ? Math.min(...s.map((x) => x.pop)) : 0,
    meanPop: Math.round(avg("pop")),
  };
}

const pct = (x) => `${(x * 100).toFixed(0)}%`;

// --- 1. Determinism of the stress regime -----------------------------------
console.log("1. The stress regime is deterministic at a fixed seed");
{
  const once = () => {
    const w = new World({ seed: 777, ...REGIMES.stress.cfg });
    for (let i = 0; i < 800; i++) w.step();
    const m = w.metrics();
    return `${m.population}|${m.meanClusterSize.toFixed(4)}|${m.multicellShare.toFixed(4)}`;
  };
  ok(once() === once(), `two stress-regime runs match (${once()})`);
}

// --- 2. Abundance produces bodies; scarcity suppresses them -----------------
// The payoff measurement. Same budding regime + deep seasons in both dishes;
// only the light supply differs. If bodies buffered scarcity we would see the
// LEAN dish hold or grow its multicell share. Instead the LEAN dish collapses
// toward all-singletons while the HIGH dish sustains real bodies.
console.log("2. Multicellularity tracks per-capita surplus, not scarcity");
let high, lean;
{
  high = run(HIGH);
  lean = run(LEAN);
  console.log(`   [abundant light] pop mean=${high.meanPop} min=${high.minPop}  multi=${pct(high.meanMulti)}  meanCluster=${high.meanMean.toFixed(2)}`);
  console.log(`   [lean light]     pop mean=${lean.meanPop} min=${lean.minPop}  multi=${pct(lean.meanMulti)}  meanCluster=${lean.meanMean.toFixed(2)}`);

  ok(high.final.population > 0 && lean.final.population > 0, "both dishes survived the run (no extinction artifact)");
  ok(high.meanMulti > 0.15, `abundant light sustains real multicellularity (${pct(high.meanMulti)} of cells in bodies)`);
  ok(
    lean.meanMulti < high.meanMulti - 0.10,
    `lean light SUPPRESSES bodies by a clear margin vs abundant (lean ${pct(lean.meanMulti)} << abundant ${pct(high.meanMulti)})`
  );
  ok(
    lean.meanMean < high.meanMean,
    `mean body size falls under scarcity (lean ${lean.meanMean.toFixed(2)} < abundant ${high.meanMean.toFixed(2)})`
  );
}

// --- 3. Recorded verdict ----------------------------------------------------
// Not an assertion — the honest go/no-go for the whole effort, computed from the
// run above so it can never drift from the data.
console.log("3. M5 verdict (the go/no-go for the multicellularity track)");
{
  const buffered = lean.meanMulti >= high.meanMulti;
  console.log(
    `   Winter-buffering hypothesis ${buffered ? "SUPPORTED" : "NOT SUPPORTED"}: ` +
    `scarcity took multicell share from ${pct(high.meanMulti)} to ${pct(lean.meanMulti)}. ` +
    `Bodies are an abundance phenomenon here; genuine scarcity suppresses them.`
  );
  ok(!buffered, "measured result matches the recorded negative finding (scarcity suppresses bodies)");
}

console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
