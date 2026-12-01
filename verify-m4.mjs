// Headless CPU verification for M4 (make multicellularity legible). Pure-Node:
// imports the reference engine + the render-side body annotation directly (no
// browser), like verify-m2/m3.
//
//   node verify-m4.mjs
//
// M4 is a legibility milestone, not new sim mechanics, so this asserts the data
// plumbing the renderer + HUD + dashboard read is correct and dynamics-neutral:
//   (1) metrics() exposes the body observables the HUD/checkpoints need, and the
//       singleton/multicell split is internally consistent with population;
//   (2) annotateBodies derives body size per cell and marks interior vs edge
//       cells correctly on a hand-built body (go/no-go: a viewer can tell a body
//       from loose cells), and leaves singletons neutral;
//   (3) annotation is READ-ONLY on the sim — it never mutates parts/metrics, so
//       the reference dynamics are untouched (the M4 guardrail).

import { World } from "./src/world.js";
import { annotateBodies, ROLE_R2 } from "./src/bodies.js";

let failures = 0;
const ok = (cond, msg) => {
  console.log(`${cond ? "  PASS" : "  FAIL"}  ${msg}`);
  if (!cond) failures++;
};

// --- 1. metrics() exposes the body observables, split is consistent ---------
console.log("1. metrics() carries the multicellularity observables");
{
  const w = new World({ seed: 12345, budEnabled: true });
  for (let i = 0; i < 1500; i++) w.step();
  const m = w.metrics();
  for (const k of [
    "organisms", "meanClusterSize", "maxClusterSize",
    "singletonBodies", "multicellShare", "roleDispersion",
  ]) {
    ok(typeof m[k] === "number" && !Number.isNaN(m[k]), `metrics.${k} is a number (${m[k]})`);
  }
  ok(m.organisms >= m.singletonBodies, "singleton bodies never exceed total bodies");
  ok(m.meanClusterSize >= 1, "mean body size >= 1");
  ok(m.maxClusterSize >= 1, "max body size >= 1");
  ok(m.multicellShare >= 0 && m.multicellShare <= 1, "multicell share in [0,1]");
  // The HUD derives the single/multi cell split from population * share; confirm
  // it lands in range (the exact rounding is the HUD's, not asserted here).
  const multiCells = Math.round(m.population * m.multicellShare);
  ok(multiCells >= 0 && multiCells <= m.population, "derived multicell cell count in [0,pop]");
}

// --- 2. annotateBodies: bodies read as bodies, singletons stay neutral ------
console.log("2. annotateBodies marks interior vs edge on hand-built bodies");
{
  const r = Math.sqrt(ROLE_R2); // "touching" radius, ~5 units
  const push = (parts, x, y, org) => parts.push(x, y, 50, 200, org);

  // (a) A 5-cell chain (organism 7) spaced so ONLY adjacent cells touch: ends
  // touch 1 mate (edge), interior cells touch 2 (more interior). Plus two
  // far-flung singletons (organisms 1, 2) that must stay neutral.
  const d = 4; // d <= r and 2d > r -> only immediate neighbors count as touching
  const chain = [];
  for (let i = 0; i < 5; i++) push(chain, 20 + i * d, 20, 7);
  push(chain, 100, 100, 1);
  push(chain, 5, 120, 2);
  const frame = { parts: Float32Array.from(chain) };
  const { size, role } = annotateBodies(frame);

  for (let p = 0; p < 5; p++) ok(size[p] === 5, `chain cell ${p} reports body size 5`);
  ok(size[5] === 1 && size[6] === 1, "singletons report body size 1");
  ok(role[2] > role[0] && role[2] > role[4], "chain interior more interior than its ends");
  ok(role[0] > 0 && role[0] < 1, `chain end is a partial edge cell (role ${role[0].toFixed(2)})`);
  ok(role[5] === 0 && role[6] === 0, "singletons have role 0 (edge)");
  ok(frame.bodySize === size && frame.bodyRole === role, "annotation attached to frame");

  // (b) A tight 3x3 block: the center touches many mates and saturates to a
  // fully-interior role of 1 — a body reads as a bright core.
  const block = [];
  const s2 = r * 0.5;
  for (let gy = 0; gy < 3; gy++)
    for (let gx = 0; gx < 3; gx++) push(block, 20 + gx * s2, 20 + gy * s2, 9);
  const { role: brole } = annotateBodies({ parts: Float32Array.from(block) });
  ok(brole[4] === 1, `dense block center is fully interior (role ${brole[4]})`);
}

// --- 3. annotation is read-only on the sim (dynamics untouched) -------------
console.log("3. annotateBodies does not mutate the simulation snapshot");
{
  const w = new World({ seed: 99 });
  for (let i = 0; i < 400; i++) w.step();
  // Build a stride-5 parts snapshot the way the worker does.
  const n = w.particles.length;
  const parts = new Float32Array(n * 5);
  for (let i = 0; i < n; i++) {
    const p = w.particles[i];
    parts[i * 5] = p.x; parts[i * 5 + 1] = p.y; parts[i * 5 + 2] = p.energy;
    parts[i * 5 + 3] = p.hue ?? 0; parts[i * 5 + 4] = p.organismId;
  }
  const before = Float32Array.from(parts);
  const mBefore = JSON.stringify(w.metrics());
  annotateBodies({ parts });
  let identical = parts.length === before.length;
  for (let i = 0; i < parts.length && identical; i++) if (parts[i] !== before[i]) identical = false;
  ok(identical, "parts snapshot is byte-identical after annotation");
  ok(JSON.stringify(w.metrics()) === mBefore, "world metrics unchanged after annotation");
}

console.log(failures ? `\n${failures} FAILURE(S)` : "\nALL PASS");
process.exit(failures ? 1 : 0);
