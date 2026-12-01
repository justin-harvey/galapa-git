# Field Sim — Multicellularity Milestone Plan

_Created 2026-11-30. Target: evolve true multicellularity — selection that rewards
groups of cells staying together, dividing labor, and sharing resources rather
than individual greed — without imposing fitness or hardcoding roles._

Grounded in the current code: `src/world.js` (`step()`, `makeParticle`,
`metrics`), `src/genome.js` (`OUT`, `N_OUT`, `inputSize`, `forward`, `mutate`,
`deserializeGenome`), `src/worker.js` (parts packing), `src/main.js`
(`makeCanvas2DRenderer`, `updateHud`), and the opt-in GPU compute path
`src/gpu/engine.js`.

## Design constraints (do not break these)

1. **Intrinsic selection only.** Nothing scores a cell or an organism. Bodies
   must win or lose purely through the energy account (survive = energy > 0,
   reproduce = paid for a child). Every new mechanic below is a *cost or a
   capability*, never a fitness bonus. This is the project's whole identity —
   see `world.js` header comment and the BACKLOG "INTRINSIC metrics" note.
2. **Field stays the primary medium.** Cell-to-cell contact (adhesion, junction
   signaling, energy transfer) is strictly *short-range and local*. Clusters
   still sense gradients and write chemical channels exactly as today.
3. **CPU path is the reference.** `src/gpu/engine.js` runs the entire sim on the
   GPU with two documented parallel-model deltas; it is NOT bit-identical. Build
   every milestone on the CPU path first and treat GPU parity as explicit,
   deferred work (M6). Until then, multicellular runs use the CPU engine.
4. **Genomes are forward/back compatible.** `deserializeGenome` already pads
   missing *outputs* (the SPLIT precedent). New inputs/outputs must extend that
   padding so old checkpoints and migrants keep loading.

---

## M0 — Plumbing & invariants (prerequisite, the brief omits this)

Nothing in the roadmap works until cells can cheaply find their neighbors and
until genomes can grow their I/O width without breaking saved state.

- **Neighbor index.** `step()` is currently O(n) with zero neighbor queries. Add
  a uniform spatial hash (bucket by `floor(x), floor(y)` on the 128×128 grid;
  maxPop 2500 ⇒ ~0.15 cells/bucket, so a 3×3 bucket scan is cheap). Rebuild it
  once at the top of `step()` before the particle loop. This is the single
  foundation M1–M3 all depend on.
- **Genome I/O migration.** Adding neighbor inputs changes `inputSize(channels)`;
  adding ADHERE/BUD changes `N_OUT`. Extend `deserializeGenome` to also pad
  `Wxh` *columns* (input width derived from `Wxh.length / H`) with zeros, mirror
  the existing output padding, and bump `mutate`/`randomGenome` to the new sizes.
  New weights start at zero ⇒ a loaded old cell behaves exactly as before until
  mutation discovers the new wiring. Verify an old checkpoint still restores.
- **Renderer payload.** Parts travel as stride-4 `[x,y,energy,hue]` with a
  transferable buffer. Widen to stride-5 `[x,y,energy,hue,organismId]` in
  `worker.js` and both readers (`makeCanvas2DRenderer`, WebGPU instance buffer).
- **GPU decision, recorded.** Freeze `src/gpu/engine.js` for M1–M5; add a
  one-line guard so `?engine=gpu` logs "multicellularity runs on CPU engine"
  rather than silently simulating the old single-cell rules.

**Go/no-go:** sim runs identically to head `4d8e08d` with the index in place
(same population curve ± RNG), old checkpoint restores, parse clean.

---

## M1 — Minimal viable body (cohesion)  ← brief Step 1

Daughter cells can stay bound to kin instead of always dispersing.

- **Identity.** Add `organismId` to `makeParticle`. A random spawn and a budded
  propagule get a fresh `organismId`; an *adhering* newborn inherits its
  parent's. (Lineage is unchanged and orthogonal — lineage = ancestry, organism
  = current attached body.)
- **Adhesion force.** In `step()`, for same-`organismId` neighbors within the
  index, apply a soft spring toward a rest distance (~2–4 grid units) plus
  short-range repulsion below it so cells don't collapse to a point. Fold the
  spring into the existing `ax/ay` *before* the steering-inertia blend so it
  reads as one smooth motion system.
- **ADHERE output.** Add `OUT.ADHERE` (N_OUT → 7). On replication, if the
  parent's `sigmoid(out[ADHERE]) > 0.5` the child keeps `organismId` and spawns
  at rest distance; else it buds off with a new `organismId` (today's behavior).
  Nothing forces either choice — the energy account decides which wins.
- **Metrics.** Add `organisms` (connected components over active bonds, via
  union-find each `metrics()` call), `meanClusterSize`, `maxClusterSize`. Surface
  in `updateHud`. These are observables, not selectors.
- **Render.** In `makeCanvas2DRenderer`, draw faint tethers between bonded cells
  sharing `organismId` (now available in the stride-5 payload).

**Guardrail:** adhesion costs nothing yet except the shared spring dynamics —
this milestone only makes bodies *possible*, it does not yet make them pay off.
Expect clusters to form and then mostly dissolve; that's the correct baseline.

**Go/no-go:** `maxClusterSize > 1` appears and persists for non-trivial spans;
tethers render; no perf cliff at maxPop. **Verify:** extend `verify-gpu.mjs`-style
headless Playwright run to assert `meanClusterSize` rises above 1.0.

---

## M2 — Coupling & division of labor (signaling + sharing)  ← brief Step 2

Give bonded cells something to gain from each other, so staying together and
specializing can beat going solo.

- **Neighbor inputs.** Extend `inputSize` with a small fixed summary of attached
  kin: bonded-neighbor count, mean neighbor energy, and one juxtacrine signal
  channel passed between bonded cells. Feed these into the RNN after the field
  cell inputs (kept local, per constraint 2). Compute them during the same
  neighbor scan M0 added.
- **Energy sharing.** Allow a small fraction of energy to equalize/transfer
  across bonds each tick (evolvable gate, or a flat metabolic coupling — test
  both). This is what lets an edge "forager" feed an interior "storer/signaler"
  that can't harvest enough light alone. Conservation must be exact: transfer is
  zero-sum minus an optional small junction loss (a cost, never a gain).
- **Emergent specialization.** No role is hardcoded. Edge-vs-interior position
  and front-vs-back of motion already give cells different local inputs; with
  neighbor cues + shared lineage, mutation can favor differentiation on its own.

**Guardrail:** sharing is capped and lossy so a parasite that only drains kin
still pays metabolism and can't bank past `maxEnergy`. Watch for collapse into
pure cheating — if it dominates, M3's reproduction change is the fix, not a
sharing nerf.

**Go/no-go:** in bonded clusters, per-cell `chemGain`/behavior variance within an
organism exceeds within-population baseline (an emergent-differentiation signal),
and clusters survive longer than matched singletons. **Verify:** log a
role-dispersion metric; confirm it's > 0 in multi-cell organisms.

---

## M3 — Shift selection to organismal fitness  ← brief Step 3 (the crux)

Adhesion + sharing alone let cheaters win (hog energy, shed attachment). Change
the *reproduction economics* so cooperative bodies can out-reproduce greedy
singletons — still via the energy account, never an imposed score.

Test two regimes behind a config flag and compare what evolves:

- **(a) Budding / propagule release.** A cluster detaches a small sub-group (or a
  single cell with a starter energy packet) once *total cluster surplus* is high,
  paying a group-splitting overhead. Add `OUT.BUD` and gate on cluster-summed
  energy from the neighbor scan.
- **(b) Size-dependent overhead.** Make `metabolic` scale gently super-linearly
  with cluster size (per-cell cost rises slightly with body size), creating a
  real trade-off: a tough specialized body vs. nimble singletons. One tunable
  exponent; sweep it.

Keep both as `cfg` knobs (like `seasonAmp`) so runs are reproducible and
comparable; default off until a regime is chosen.

**Guardrail:** overhead and packet cost are thermodynamic losses (energy
destroyed), consistent with `replicateOverhead`. No regime may hand free energy
to large bodies — the win must come from division of labor paying for itself.

**Go/no-go:** under at least one regime, multicellular organisms' lineage share
rises and holds across a full season cycle while singletons shrink — i.e.
`meanClusterSize` trends up without being selected for directly. **Verify:**
long headless run, assert sustained `meanClusterSize > 2` and multicell lineage
dominance over ≥1 `seasonPeriod`.

---

## M4 — Make it legible (renderer + metrics polish) — DONE + PUSHED 2026-11-30 (`f10d40f`)

Shipped. Legibility only — no sim mechanics touched (guardrail held: the body
annotation is READ-ONLY on the snapshot, asserted in `verify-m4.mjs` #3).

- **Body annotation (`src/bodies.js`, new):** `annotateBodies(frame)` derives,
  per rendered frame, each cell's `bodySize` (its organism's member count) and a
  0..1 `role` (interior vs edge, from touching body-mates within ~5 units).
  Computed main-thread so the frozen stride-5 parts payload is untouched; both
  renderers read it. Pure/side-effect-free on input → unit-tested in Node.
- **Canvas-2D renderer:** membrane halo (a soft additive disc under each
  multicell cell, so neighbors merge into a body outline) + role tint (interior
  cells get a brighter, larger nucleus; edges + singletons stay pale). Singletons
  get no halo, so solitary cells still read as solitary.
- **WebGPU renderer (default path):** parity added — a second instance vertex
  buffer carries `[bodySize, role]`; the vertex shader scales radius slightly for
  multicell cells and brightens interior cells (bright core → pale rim). Verified
  on real Intel Iris Xe via `verify-gpu.mjs` (CPU-default section): renders
  "WebGPU (intel)", no WGSL/shader/pageerror, HUD shows the M4 fields. The
  bridges/outlines stay Canvas-2D per the plan; the brief only named that path.
- **HUD:** added the singleton-vs-multicell **population split** line
  (`split N single / M multi`) alongside the existing bodies / mean / max /
  multicell% / role-disp.
- **Live trends sparkline (`index.html` + `main.js`):** a compact under-HUD
  time-series of mean body size (cyan line, auto-scaled) + multicell share
  (violet area) against the seasonal light cycle (warm band), sampled on
  sim-tick spacing so the window spans ~4 seasons regardless of speed. This is
  the "watch regimes rise and fall across seasons" view the plan asked for, and
  it needs no backend (works on both engines via the shared `updateHud`).
- **Dashboard (`dashboard.html` + `dashboard.js`):** new columns (mean body,
  multicell%) + a per-island **mean-body-size trend sparkline** (inline SVG) fed
  by one bulk `checkpoints` fetch per refresh, grouped client-side. New metrics
  persisted (`worker.js` checkpoint payload) and surfaced in `island_summary`.
- **Schema (`supabase/schema.sql`):** added `mean_cluster_size`,
  `max_cluster_size`, `multicell_share` columns (idempotent `add column if not
  exists`) + the view. **DEPLOY STEP (required):** re-run `schema.sql` on the
  hosted project. Until then checkpoint saves 400 with a missing-column error —
  the sim keeps running in-memory and surfaces it in the status line (graceful,
  same ALTER-then-apply pattern M2 used); champions/migrants tables unaffected.

**Verify:** `node verify-m4.mjs` (pure-Node, ALL PASS) — metrics expose the body
observables + consistent split; `annotateBodies` marks interior vs edge on
hand-built bodies and leaves singletons neutral; annotation is byte-identical
read-only on the snapshot. M2/M3 regressions still green. `verify-gpu.mjs` green
on real GPU (renderer change compiles + runs, CPU default untouched).

**Go/no-go: MET.** A viewer sees bodies (halo blobs + tethers + bright-core
tinting) and reads the single↔multicell transition off the HUD split line and
the live sparkline without inspecting state.

---

## M5 — Seasonal stress test (the payoff experiment) — DONE 2026-12-01. Verdict: NOT SUPPORTED.

The hypothesis: do multicellular clusters buffer winter scarcity better than
solitary cells? Measurement only, no new mechanics — the go/no-go for the whole
effort. Harness = `verify-m5.mjs` (pure Node, seed 12345). **The answer is NO,**
and the honest negative result is the milestone. Two robust, lag-independent
findings drove it:

1. **No stable sub-cap equilibrium exists in this engine.** Carrying capacity is
   a cliff: the population either saturates at `maxPop` (abundance) or boom-busts
   toward extinction — it never gently floats below cap and *tracks* the light.
   A fine `sourceStrength` sweep found only a razor band (`src≈0.12`) that
   "survives," and only via violent boom-bust (pop min **6–11**, max = cap) at
   ~1% multicellularity; `src≥0.15` pegs at cap, `src≤0.13` goes extinct. So the
   "population survives winter at a reduced, selection-pressured level" regime the
   hypothesis requires simply doesn't occur. Population also **lags light by ~¼
   cycle**, so an instantaneous winter-vs-summer phase split is noise (early runs
   even showed winterPop > summerPop) — abandoned for a lag-free surplus contrast.

2. **Multicellularity tracks per-capita SURPLUS, not scarcity.** Matched dishes
   (same budding regime, same deep seasons `seasonAmp 0.8`, same `maxPop`, differ
   only in light): abundant light (`src 0.35`) sustains **27%** of cells in bodies
   (mean cluster 1.25); lean light (`src 0.12`) collapses to **0%** (mean cluster
   1.00, all singletons). Bodies are *least* present exactly when winter buffering
   would matter most. The M2 sharing buffer is too lossy/weak to make a body pay
   for itself under want — so scarcity suppresses cohesion rather than rewarding it.

**Verify:** `node verify-m5.mjs` (ALL PASS) — asserts determinism, both dishes
survive, abundant sustains bodies (>15%), lean suppresses them by a clear margin
(0% << 27%) with smaller mean body size, and a computed verdict line that can
never drift from the data. Nothing scores an organism (constraint 1 held): light
level and seasons are supply/cost in the energy account; we only observe what it
selects.

**Go/no-go: NOT MET (and that is the finding).** The current mechanic set does
not produce scarcity-buffering multicellularity. To test the hypothesis fairly a
future milestone (call it M7) would need ENGINE changes, not measurement: (a) a
**soft density regulation** (e.g. crowding-dependent metabolic or birth cost) so
a stable population can float below cap and genuinely track seasons; and (b) real
**energy storage / specialization** (a storer cell banking summer surplus to feed
kin through winter) so a body can actually out-buffer a singleton. Both are new
capabilities/costs, never fitness bonuses — same discipline as M1–M3. Until then,
M5's recorded answer stands: here, multicellularity is a phenomenon of plenty.

---

## M6 — GPU parity & persistence (deferred integration)

- Port adhesion, neighbor summaries, energy sharing, and organism reproduction
  into `src/gpu/engine.js` (neighbor lookup is the hard part on GPU — a binned
  grid in a storage buffer). Re-verify against the CPU reference on real
  hardware via the `verify-gpu.mjs` harness; document any new parallel-model
  delta the way the existing two are documented.
- Champions become *whole organisms*: extend the champion record + Supabase
  `champions` schema to store a cluster's genomes + body plan, so a multicellular
  winner can reseed as a body, not a lone cell.
- Cross-island migration of organisms (M4 continuous migration currently moves
  single genomes).

---

## Suggested execution order & stacking

M0 → M1 → M2 → M3 → (M4 ∥ M5) → M6. Each lands as its own commit/PR on `main`,
CPU-path only through M5. **Before starting M0, commit the pending working-tree
M4-migration changes (5 files) so this work stacks on a clean head** — see the
Resume block in `BACKLOG.md`.

## Open calls for Justin

- **Adhesion force home:** fold into `ax/ay` pre-inertia (recommended, one motion
  system) vs. a separate positional constraint pass. _(M1: applied to velocity
  post-controller as a spring-damper — see BACKLOG.)_
- **M3 regime:** budding (a) vs size-scaled overhead (b) vs run both and let the
  data pick (recommended). _RESOLVED 2026-11-30 → built BOTH behind `cfg` knobs
  (default off), and the data picked: **budding (a) is the regime that works.**
  Measured (`verify-m3.mjs`, seed 12345, 6500 steps past a full season): both-off
  baseline holds meanClusterSize ≈1.34 / 36% multicell; budding ON lifts it to
  ≈1.47 / **44%** and HOLDS flat across the whole season — bodies out-reproduce
  singletons via the pooled-energy gate, exactly the organismal-fitness signal.
  Size-overhead (b) at a flat `sizeOverheadK` SUPPRESSES bodies (→28%): a pure
  cost with no payoff in a steady climate. Its payoff is the seasonal sharing
  buffer, so (b) is expected to earn its keep only under M5's scarcity stress —
  kept as a knob for that experiment, not a steady-state winner. `N_OUT` 9→**10**
  (added `OUT.BUD`); GPU still loads (reads `N_OUT` dynamically, frozen at M5)._
- **Energy sharing gate:** evolvable output vs flat metabolic coupling.
  _RESOLVED 2026-11-30 → evolvable `OUT.SHARE`._ Deviation recorded: the clean
  juxtacrine design also added a dedicated `OUT.SIGNAL` output, so `N_OUT` went
  7→**9** (not the BACKLOG's anticipated 7→8, which only counted SHARE). Safe —
  `gpu/engine.js` reads `N_OUT`/`inputSize` dynamically (not hardcoded to 8), so
  the frozen single-cell GPU path still loads; the stale "over-allocates 8 slots"
  BACKLOG note was wrong. `inputSize` went channels+3 → channels+6.
