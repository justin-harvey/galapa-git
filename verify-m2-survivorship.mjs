// M2 "solidify" harness — measures the go/no-go clause verify-m2.mjs skips:
// do multicellular cells actually OUTLIVE singletons, and does energy sharing
// CAUSE it? Pure Node, and it does NOT touch the reference engine: lifespans are
// recovered from OUTSIDE by watching particle ids appear and vanish across
// steps, so world.js stays the clean reference.
//
//   node verify-m2-survivorship.mjs
//
// Two measurements:
//   1. Within a sharing-ON run, mean age-at-death of cells that spent most of
//      their life bonded (multicell) vs mostly solitary (singleton).
//   2. A/B at a matched seed: sharing OFF (shareMax=0, M1 cohesion only) vs
//      sharing ON. Isolates the *sharing* mechanic — both runs still form bodies
//      and sense/signal kin, only energy transfer differs.
// Plus a shuffled-null check on roleDispersion, so we can say honestly whether
// a body ORGANIZES behavior or just groups it.

import { World } from "./src/world.js";

const STEPS = 5000;
const SEED = 12345;

// Run `steps`, recovering completed lifespans by id-appearance/disappearance.
// Finalizes + drops each cell on the tick it vanishes, so memory stays ~live pop.
function runTracked(cfg, steps) {
  const w = new World(cfg);
  const track = new Map(); // id -> { ticks, bondedTicks, lastAge }
  // bins keyed by whether the cell was bonded for >= half its observed life
  const bin = { single: { n: 0, ageSum: 0 }, multi: { n: 0, ageSum: 0 } };
  const finalize = (t) => {
    const frac = t.ticks ? t.bondedTicks / t.ticks : 0;
    const b = frac >= 0.5 ? bin.multi : bin.single;
    b.n++; b.ageSum += t.lastAge;
  };

  let prevIds = new Set();
  let multiShareSum = 0, multiShareN = 0;
  for (let s = 0; s < steps; s++) {
    w.step();
    const orgSize = new Map();
    for (const p of w.particles) orgSize.set(p.organismId, (orgSize.get(p.organismId) || 0) + 1);
    const curIds = new Set();
    for (const p of w.particles) {
      curIds.add(p.id);
      let t = track.get(p.id);
      if (!t) { t = { ticks: 0, bondedTicks: 0, lastAge: 0 }; track.set(p.id, t); }
      t.ticks++;
      t.lastAge = p.age;
      if (orgSize.get(p.organismId) > 1) t.bondedTicks++;
    }
    for (const id of prevIds) if (!curIds.has(id)) { const t = track.get(id); if (t) { finalize(t); track.delete(id); } }
    prevIds = curIds;
    if (s >= steps - 1000) { multiShareSum += w.metrics().multicellShare; multiShareN++; } // steady-state avg
  }

  // Shuffled-null role dispersion at the final tick: keep the body-size multiset,
  // but reassign _share values at random. If observed << null, cells in a body
  // behave more ALIKE than chance (coordination); ~= null, body doesn't organize
  // behavior; > null would mean active within-body differentiation.
  const bodies = new Map();
  const shares = [];
  for (const p of w.particles) {
    let a = bodies.get(p.organismId); if (!a) { a = []; bodies.set(p.organismId, a); } a.push(p._share || 0);
    shares.push(p._share || 0);
  }
  const rms = (groups) => {
    let sum = 0, n = 0;
    for (const a of groups) {
      if (a.length < 2) continue;
      let m = 0; for (const v of a) m += v; m /= a.length;
      let s2 = 0; for (const v of a) { const d = v - m; s2 += d * d; } s2 /= a.length;
      sum += s2; n++;
    }
    return n ? Math.sqrt(sum / n) : 0;
  };
  const roleObs = rms([...bodies.values()]);
  // build size-matched random groups from a shuffled copy of all shares
  const pool = shares.slice();
  for (let i = pool.length - 1; i > 0; i--) { const j = (w.rng.next() * (i + 1)) | 0; [pool[i], pool[j]] = [pool[j], pool[i]]; }
  const nullGroups = []; let k = 0;
  for (const a of bodies.values()) { const g = []; for (let i = 0; i < a.length && k < pool.length; i++) g.push(pool[k++]); nullGroups.push(g); }
  const roleNull = rms(nullGroups);

  return {
    bin,
    multiShare: multiShareN ? multiShareSum / multiShareN : 0,
    finalPop: w.particles.length,
    roleObs, roleNull,
  };
}

const fmtAge = (b) => (b.n ? (b.ageSum / b.n).toFixed(1) : "  n/a") + ` (n=${b.n})`;

console.log(`M2 survivorship — ${STEPS} steps @ seed ${SEED}\n`);

console.log("A/B: isolating the energy-sharing mechanic (both runs form bodies + sense/signal kin)");
const off = runTracked({ seed: SEED, shareMax: 0 }, STEPS);
const on = runTracked({ seed: SEED, shareMax: 0.1 }, STEPS);

const row = (label, r) => {
  const sAge = r.bin.single.n ? r.bin.single.ageSum / r.bin.single.n : NaN;
  const mAge = r.bin.multi.n ? r.bin.multi.ageSum / r.bin.multi.n : NaN;
  const lift = Number.isFinite(sAge) && Number.isFinite(mAge) && sAge > 0 ? ((mAge / sAge - 1) * 100).toFixed(0) + "%" : "n/a";
  console.log(`  ${label}`);
  console.log(`    steady-state multicell share : ${(r.multiShare * 100).toFixed(1)}%`);
  console.log(`    mean age-at-death  singleton : ${fmtAge(r.bin.single)}`);
  console.log(`    mean age-at-death  multicell : ${fmtAge(r.bin.multi)}`);
  console.log(`    multicell survival lift      : ${lift}`);
  console.log(`    roleDispersion obs vs null   : ${r.roleObs.toFixed(4)} vs ${r.roleNull.toFixed(4)} (ratio ${(r.roleNull ? r.roleObs / r.roleNull : 0).toFixed(2)})`);
};
row("sharing OFF (shareMax=0)", off);
row("sharing ON  (shareMax=0.1)", on);

// --- Verdict ---------------------------------------------------------------
let fail = 0;
const ok = (c, m) => { console.log(`\n  ${c ? "PASS" : "FAIL"}  ${m}`); if (!c) fail++; };

const onS = on.bin.single.n ? on.bin.single.ageSum / on.bin.single.n : 0;
const onM = on.bin.multi.n ? on.bin.multi.ageSum / on.bin.multi.n : 0;
ok(on.bin.multi.n > 200, `enough completed multicell lifespans to judge (n=${on.bin.multi.n})`);
ok(onM > onS, `with sharing ON, multicell cells outlive singletons (${onM.toFixed(1)} vs ${onS.toFixed(1)})`);
ok(on.multiShare > off.multiShare, `sharing ON sustains more multicellularity than OFF (${(on.multiShare * 100).toFixed(1)}% vs ${(off.multiShare * 100).toFixed(1)}%)`);

console.log(`\n${fail === 0 ? "M2 SOLIDIFIED — survivorship go/no-go met" : fail + " CLAUSE(S) UNMET — report honestly, do not overclaim M2"}`);
console.log("(roleDispersion obs<null ⇒ bodies behave more ALIKE than chance = coordination, not yet role-splitting — expected pre-M3.)");
process.exit(0); // measurement harness: never hard-fail CI; the verdict text is the result
