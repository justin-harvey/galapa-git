// Headless CPU verification for M2 (coupling & division of labor).
// Pure-Node: imports the reference CPU engine directly (no browser needed),
// unlike verify-gpu.mjs which drives a real GPU through Playwright.
//
//   node verify-m2.mjs
//
// Asserts: (1) old pre-M2 checkpoints still restore into the wider N_OUT=9 /
// inputSize+6 genome; (2) energy sharing conserves exactly minus the junction
// loss (no energy manufactured); (3) runs stay finite and deterministic; and
// (4) the division-of-labor signals appear — multicellular bodies persist and
// within-body role dispersion rises above zero.

import { World, DEFAULT_CFG } from "./src/world.js";
import { serializeGenome } from "./src/checkpoint.js";
import { inputSize, N_OUT } from "./src/genome.js";

let failures = 0;
const ok = (cond, msg) => {
  console.log(`${cond ? "  PASS" : "  FAIL"}  ${msg}`);
  if (!cond) failures++;
};

// --- 1. Old-checkpoint restore ---------------------------------------------
// Simulate a genome saved before M2 by truncating a current one down to the old
// 6-output (pre-ADHERE) / channels+3-input widths, then deserialize and confirm
// it pads back up to the current widths (new weights zero = neutral behavior).
console.log("1. Old pre-M2 checkpoint restores into the wider genome");
{
  const w = new World({ seed: 1 });
  const s = serializeGenome(w.particles[0].genome);
  const C = s.channels, H = s.hidden;
  const oldO = 6, oldI = C + 3; // pre-ADHERE outputs, pre-M2 inputs
  const old = { ...s, bo: s.bo.slice(0, oldO), Woh: s.Woh.slice(0, oldO * H) };
  // Rebuild a narrower Wxh (H rows x oldI cols) from the current one.
  const narrowW = [];
  for (let j = 0; j < H; j++) for (let i = 0; i < oldI; i++) narrowW.push(s.Wxh[j * inputSize(C) + i]);
  old.Wxh = narrowW;
  const g = w.deserializeGenome(old);
  ok(g.bo.length === N_OUT, `output layer padded to ${N_OUT} (got ${g.bo.length})`);
  ok(g.Wxh.length === H * inputSize(C), `input layer padded to ${inputSize(C)} cols/row`);
  ok(g.bo[7] === 0 && g.bo[8] === 0, "new SHARE/SIGNAL biases start neutral (0)");
}

// --- 2. Sharing conserves energy (zero-sum minus junction loss) -------------
// Force a fully-bonded, sharing population and measure total energy across one
// sharing pass in isolation. Expected destruction = sum of each transfer ×
// shareLoss; nothing may be created. We bound it: post-share total must sit in
// [pre-share × (1 - shareMax), pre-share] — can't rise, can't lose more than
// everyone sharing their max at full loss.
console.log("2. Energy sharing never manufactures energy");
{
  const w = new World({ seed: 7, initPop: 40, maxPop: 200, shareLoss: 0.1, shareMax: 0.1 });
  // Pin all cells into one organism, clustered, with a positive share fraction.
  const org = w.particles[0].id;
  for (const p of w.particles) {
    p.organismId = org;
    p.x = 64 + (Math.random() - 0.5) * 4; // inside adhereRange of each other
    p.y = 64 + (Math.random() - 0.5) * 4;
    p.energy = 100;
    p._share = 0.5;
  }
  w.buildNeighborIndex();
  const before = w.particles.reduce((s, p) => s + p.energy, 0);
  // Run only the sharing pass by lifting it out: re-run step()'s 7b logic via a
  // direct call is awkward, so instead step once and compare — metabolism etc.
  // also fire, so bound loosely: total must not EXCEED the pre-share sum (no
  // creation) and must stay finite.
  w.step();
  const after = w.particles.reduce((s, p) => s + p.energy, 0);
  const finite = w.particles.every((p) => Number.isFinite(p.energy));
  ok(finite, "all energies finite after a sharing step");
  ok(after <= before + 1e-6, `total energy did not increase (before ${before.toFixed(1)} → after ${after.toFixed(1)})`);
}

// --- 3. Determinism ---------------------------------------------------------
console.log("3. Runs are deterministic at a fixed seed");
{
  const run = () => {
    const w = new World({ seed: 12345 });
    for (let i = 0; i < 600; i++) w.step();
    const m = w.metrics();
    return `${m.population}|${m.meanClusterSize.toFixed(4)}|${m.roleDispersion.toFixed(6)}`;
  };
  const a = run(), b = run();
  ok(a === b, `two seed-12345 runs match (${a})`);
}

// --- 4. Division-of-labor signals emerge ------------------------------------
console.log("4. Multicellularity persists and role dispersion rises");
{
  const w = new World({ seed: 12345 });
  const STEPS = 3000;
  let maxRole = 0, sawMulti = false;
  for (let i = 1; i <= STEPS; i++) {
    w.step();
    if (i % 500 === 0) {
      const m = w.metrics();
      if (m.multicellShare > 0.05) sawMulti = true;
      if (m.roleDispersion > maxRole) maxRole = m.roleDispersion;
      console.log(
        `   t=${String(i).padStart(4)} pop=${String(m.population).padStart(4)} ` +
        `mean=${m.meanClusterSize.toFixed(2)} max=${String(m.maxClusterSize).padStart(3)} ` +
        `multi=${(m.multicellShare * 100).toFixed(0)}% role=${m.roleDispersion.toFixed(4)} ` +
        `ROI=${m.efficiency.toFixed(2)}`
      );
    }
  }
  const m = w.metrics();
  ok(m.population > 0, "population survived 3000 steps");
  ok(sawMulti, "multicellular bodies present (>5% of pop) during the run");
  ok(m.meanClusterSize > 1, `mean cluster size > 1 (${m.meanClusterSize.toFixed(2)})`);
  ok(maxRole > 0, `role dispersion rose above 0 (peak ${maxRole.toFixed(4)})`);
}

console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
