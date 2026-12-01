# Field Sim — Backlog & Handoff

_Last updated: 2026-12-01_

Galápagos-style artificial-life sim: continuous particles over a discrete
multi-channel field, per-particle heritable RNN + chemistry, energy economy,
death, replication/mutation, purely intrinsic selection. Target end-state =
distributed multi-island (Netlify + Supabase) with cross-pollination.

Location: `/home/nah/field-sim/` · static, zero-build, ES modules + Web Worker.
Git: `main` → github.com/justin-harvey/galapa-git (champion hall of fame +
on-device GPU fixes landed 2026-11-30). Not yet deployed to Netlify.

## ⏯ Resume here (next session)

- **MULTICELLULARITY TRACK STARTED.** Full milestone plan =
  `MULTICELLULARITY-PLAN.md` (M0 plumbing → M1 cohesion → M2 coupling → M3
  organismal selection → M4 legibility → M5 seasonal test → M6 GPU parity).
  Intrinsic-selection discipline preserved: every mechanic is a cost/capability,
  never an imposed fitness bonus. CPU engine is the reference; GPU (`src/gpu/`)
  is FROZEN at the single-cell model through M5 (see banner in `gpu/engine.js`).
- **M0–M5 DONE.** M0–M4 PUSHED (M4 = `f10d40f`). **M5 (seasonal stress test)
  DONE 2026-12-01 — verdict NEGATIVE, see below.** Extinction guard + `REGIMES`
  presets PUSHED (`fa425d7`); `verify-m5.mjs` + plan/backlog updates pending
  commit this session. NEXT = **either** the WebGPU-renderer parity pass
  (bridges + halo + bilinear field smoothing, bring GPU view up to the Canvas-2D
  path — ruleset-clean, payload-safe via the M4 aux-buffer pattern), **or** M6
  GPU-compute parity. NOTE: the real scientific next step (M7) is engine changes
  to retest the buffering hypothesis — soft density regulation + energy storage;
  see `MULTICELLULARITY-PLAN.md` M5.
- **M5 (seasonal stress test / payoff experiment) — DONE, go/no-go NEGATIVE.**
  `verify-m5.mjs` (seed 12345, ALL PASS). The winter-buffering hypothesis is
  **NOT SUPPORTED**: multicellularity tracks per-capita SURPLUS, not scarcity.
  Matched dishes (budding regime, deep seasons `seasonAmp 0.8`, same `maxPop`,
  differ only in light): abundant light → **27%** of cells in bodies (mean
  cluster 1.25); lean light → **0%** (all singletons). Key structural finding:
  this engine has **no stable sub-cap equilibrium** — population either pegs at
  `maxPop` or boom-busts toward extinction (survived only in a razor `src≈0.12`
  band, pop min 6–11), and it **lags light ~¼ cycle**, so a within-run
  winter/summer survivorship split is noise. The M2 sharing buffer is too
  lossy/weak to make a body pay under want. Honest result recorded, NOT forced to
  a pass. Discipline held: light/seasons are supply/cost, nothing scores an
  organism. Full writeup + the M7 path (soft density regulation + energy storage
  needed to test the hypothesis fairly) in `MULTICELLULARITY-PLAN.md` M5.
- **M5 throwaway:** `diag-scarcity.mjs` (the carrying-capacity/scarcity sweeps)
  was deleted after it did its job; its conclusions live in the M5 writeup.
- **M4 (make multicellularity legible) — DONE + PUSHED (`f10d40f`).** Pure
  legibility, no sim mechanics (guardrail held, asserted read-only). What shipped:
  - `src/bodies.js` (NEW): `annotateBodies(frame)` → per-cell `bodySize` + 0..1
    `role` (interior vs edge), main-thread so the frozen stride-5 payload is
    untouched; both renderers read it. Pure → unit-tested headless.
  - Canvas-2D: membrane-halo body outlines + interior/edge role tint.
  - WebGPU (default path): parity via a 2nd `[bodySize,role]` instance buffer +
    shader tint. **Verified on real Intel Iris Xe** (`verify-gpu.mjs` CPU section:
    no WGSL/shader error, HUD shows M4 fields). GPU compute engine untouched.
  - HUD: `split N single / M multi` line. Live under-HUD **sparkline** (mean body
    size + multicell% vs season) — the "watch it across seasons" view, no backend.
  - Dashboard: mean-body / multicell% columns + per-island body-size trend
    sparkline (one bulk checkpoint fetch); metrics now persisted + in
    `island_summary`.
  - Schema: 3 new idempotent columns. **DEPLOY STEP: re-run `supabase/schema.sql`
    on the hosted project** or checkpoint saves 400 (missing `max_cluster_size`);
    sim still runs in-memory, status line shows the error. Same ALTER pattern M2
    used; champions/migrants unaffected.
  - Verify: `node verify-m4.mjs` ALL PASS; M2/M3 regressions green. PUSHED `f10d40f`.
- **M3 (organismal fitness) — DONE + PUSHED (`c54d1de`), built BOTH regimes behind
  `cfg` knobs (default off), data picked the winner.** `OUT.BUD` added (N_OUT
  9→**10**; GPU still loads, reads N_OUT dynamically, frozen at M5). What shipped:
  - **Regime (a) budding / propagule release (`budEnabled`, default off).** New
    post-loop **step 7c**: a multicellular body releases ONE free disperser when
    its POOLED (cluster-summed) energy clears `budThreshold` (400) AND members'
    mean `OUT.BUD` vote clears 0.5. The body collectively funds it — a levy of
    `budPacket`(50)+`budOverhead`(12) drawn pro-rata by member energy; the
    daughter leaves as a fresh singleton with `budPacket`, `budOverhead` is
    DESTROYED (thermodynamic, like `replicateOverhead`). The gate reads the pool,
    so a cooperative body reproduces where an equally-rich lone cell can't — and
    M2 sharing is what builds that pool. Conserving: no free energy. Germ cell =
    highest-energy current member (deterministic). Singletons never bud.
  - **Regime (b) size-dependent overhead (`sizeOverheadK` default 0 = off,
    `sizeOverheadExp` 1.5).** In step 6 the metabolic term scales super-linearly
    with the cell's in-range body size (`kinCount+1`): a big body costs more per
    cell. Energy DESTROYED (a drain, never a transfer) → a real trade-off, no
    free ride for size.
  - **Verified** `verify-m3.mjs` (pure Node): (1) pre-M3 9-output checkpoints
    pad to N_OUT=10 with neutral BUD; (2) a budding event destroys EXACTLY
    `budOverhead` and manufactures nothing (energy-isolated step); (3)
    deterministic at seed 12345; (4) **go/no-go** — vs the both-off control
    (meanClusterSize ≈1.34 / 36% multicell held across 6500 steps): **budding ON
    lifts to ≈1.47 / 44% and HOLDS flat across a full season** = bodies
    out-reproduce singletons without being selected for directly. Size-overhead
    (b) at flat K=0.15 SUPPRESSES bodies (→28%) — a pure cost; its payoff is the
    seasonal sharing buffer (M5's experiment), so it's a knob for M5, not a
    steady-state winner. Do not claim (b) works on its own yet.
  - **M3 lesson:** the go/no-go bar is "beat the both-off control, sustained,"
    NOT an absolute meanClusterSize (this engine's baseline body size is ~1.3,
    not the ~2.0 an old M1 note implied). Budding is a MODEST but clean + stable
    +8pt lift; don't overclaim a dramatic multicellular takeover — M3 shifts the
    reproduction economics the right direction, M5 is where scarcity should
    amplify it.
  - `72e4e3e` = M4 continuous migration (opt-in) + GPU-failure surfacing.
  - `303a4d0` (M0) = spatial neighbor index, `organismId` on every particle,
    `deserializeGenome` pads `Wxh` input columns, stride-5 parts payload,
    `MULTICELLULARITY-PLAN.md`. A/B vs pre-M0 = byte-identical (dynamics-neutral).
  - **M1 (cohesion) commit** = `OUT.ADHERE` (N_OUT 6→7); spring-DAMPER adhesion
    binding same-organism kin (`world.js` step 3b) — PASSIVE + UNCHARGED (not in
    the move cost) and skipped for singletons, so solitary motion is unchanged;
    adhering daughters inherit the parent's `organismId` (buds get a fresh one);
    a cell out of range of all body-mates detaches. `_orgMembers` grouping (not a
    spatial scan) keeps it cheap. Metrics `organisms`/`meanClusterSize`/
    `maxClusterSize`/`multicellShare` + HUD line + canvas-renderer tethers.
  - **Verified:** cohesion emerges and PERSISTS — seed 12345 holds mean≈2.0 /
    max≈80 / 67% multicell across 2500 steps at pop 2500; seed 99 → mean 1.33 /
    max 158. Perf: 22.8 ms/step vs 22.4 M0 baseline (<2% overhead, NO cliff —
    the `hypot`→`sqrt` swap removed it). Old 6-output checkpoint restores into
    the N_OUT=7 world with ADHERE padded to 0 (= buds, old behavior).
- **Key design notes for M1:** adhesion is a spring-DAMPER, not a bare spring —
  without the damping term `maxSpeed`(3) snaps bonds inside one tick (that was
  the first failed attempt, mean stuck at 1.0). `adhereRange` 8 > maxSpeed so a
  bond survives a tick of motion. Deviation from plan's "fold into ax/ay": the
  spring is applied to VELOCITY post-controller (uncharged), honoring the M1
  "costs nothing" guardrail and keeping singletons identical. Tethers are
  canvas-renderer only; WebGPU tether lines are deferred to M4 (clusters are
  still visible as physically-tight groups + the HUD `meanClusterSize`).
- **Push recipe** (plain inline-token URL FAILS on GitHub's redirect; token
  used inline per-push, never persisted — see [[feedback-github-token-handling]]):
  ```
  AUTH=$(printf 'x-access-token:<PAT>' | base64 -w0)
  git -c http.extraheader="Authorization: Basic $AUTH" \
      push https://github.com/justin-harvey/galapa-git.git main
  ```
- **M2 (coupling & division of labor) commit** — what shipped:
  - `genome.js`: `OUT.SHARE`=7 + `OUT.SIGNAL`=8 (N_OUT 7→**9**); `inputSize`
    channels+3 → channels+6. Deviation from the old plan note: the juxtacrine
    signal got its OWN output (`SIGNAL`) rather than reusing one, so the count is
    7→9 not 7→8. The stale "GPU over-allocates 8 slots" worry was wrong —
    `gpu/engine.js` reads `N_OUT`/`inputSize` dynamically (`O = N_OUT`, line 77),
    so the frozen single-cell GPU path still loads at any width.
  - `world.js` step(): before the controller runs, a pre-think scan over the
    cell's `_orgMembers` body summarizes in-range (adhereRange) bonded kin →
    3 new RNN inputs `x[C+3..C+5]` = kin count (norm /kinCountNorm=8), mean kin
    energy (norm), mean kin SIGNAL from last tick. Zero for singletons, so
    solitary input is identical to pre-M2. After forward, cache
    `p._share=sigmoid(out[SHARE])` and `p.signal=tanh(out[SIGNAL])`.
  - **Energy sharing pass (step 7b)**, after the main loop, before reap: each
    bonded cell pushes `shareMax(0.1)·_share·energy` to its in-range body-mates,
    split equally, each recipient credited `×(1-shareLoss[0.1])`. EXACTLY
    zero-sum minus the junction loss — energy only moved or destroyed, never
    created (the conservation invariant). Shared-in energy is NOT booked as
    `gained` (ROI tracks environmental harvest only); over-cap recipients clamp
    next tick via the standard banking rule. Config: `shareMax`, `shareLoss`,
    `kinCountNorm` in DEFAULT_CFG. Singletons skipped.
  - `metrics()`: `roleDispersion` = RMS over multicell bodies of within-body
    stddev of `_share`. Bodies are CLONAL so genomic variance ≈0 — any spread is
    BEHAVIORAL (givers vs keepers from differing local inputs), the emergent
    division-of-labor signal. Surfaced in `main.js` HUD ("role disp").
  - **Verified** headless CPU via `verify-m2.mjs` (pure Node, imports World
    directly — no browser): old pre-M2 checkpoint restores (pads to N_OUT=9 /
    input 14, new biases 0); sharing never increases total energy; runs
    deterministic at seed 12345; and over 3000 steps at seed 12345 → pop 2500,
    ~46% multicell, max body 79, roleDispersion ~0.03–0.05 (peak 0.053), ROI ~4×.
    Perf 26.6 ms/step vs M1's 22.8 (~16% from the kin-summary + sharing scans —
    additive, NOT a cliff; bodies are small so the extra body-walks are cheap).
- **M2 go/no-go — MEASURED (`verify-m2-survivorship.mjs`, 5000 steps @ seed
  12345, two A/B runs ~4min total). The plan had TWO clauses; one MET, one NOT —
  recorded honestly, do not overclaim "division of labor."**
  - Harness recovers completed lifespans from OUTSIDE (watches particle ids
    appear/vanish across steps) so `world.js` stays the clean reference; bins each
    dead cell by whether it was bonded ≥50% of its observed life; also runs an
    A/B isolating the *sharing* mechanic (shareMax 0 vs 0.1 — both regimes still
    form bodies + sense/signal, only energy transfer differs) and a shuffled-null
    check on roleDispersion.
  - **Clause (b) "clusters outlive matched singletons" — MET.** Sharing ON:
    multicell cells mean age-at-death **626.9 vs 376.7** singleton (+66%, n=241
    multicell / 636 singleton). Sharing ON sustains MORE multicellularity than OFF
    (**46.1% vs 41.2%** steady-state) and ~doubles absolute lifespans across the
    board — so coupling causally buffers survival. _Caveat: the ≥50%-bonded
    binning carries survivorship bias (long-lived cells have more time to bond),
    so the within-run age gap over-reads; the OFF→ON multicell-share delta is the
    cleaner causal signal and it's positive + deterministic at matched seed._
  - **Clause (a) "within-body behavior variance > population baseline" — NOT MET.**
    roleDispersion OBS **< NULL** in both regimes (ON: 0.0317 vs shuffled-null
    0.1278, ratio 0.25). Cells in a body behave MORE ALIKE than chance ⇒ bodies
    currently **COORDINATE (uniform behavior)**, they do NOT yet **DIVIDE LABOR
    (differentiate)**. This is the expected pre-M3 state: with no organismal
    reproduction economics there's no pressure for a cell to specialize at its own
    expense for the body. So M2 delivered cohesion + coupling + a real survival
    benefit + behavioral coordination — NOT emergent role-splitting. Division of
    labor is squarely M3's job.
- **NEXT = M4 ∥ M5** (run in either order; both build on the M3 head).
  - **M4 — make it legible (renderer + HUD/dashboard polish).** Cluster outlines
    / membrane bridges in `makeCanvas2DRenderer`; tint or size by cluster size +
    inferred edge/interior role; HUD lines for organisms / mean+max cluster size
    / singleton-vs-multicell split / `roleDispersion` so a viewer reads the
    regime off-screen; `dashboard.html` time-series for `meanClusterSize`. The
    metrics ALREADY exist in `world.metrics()` (organisms/meanClusterSize/
    maxClusterSize/multicellShare/roleDispersion) — M4 is surfacing, not new sim.
  - **M5 — seasonal stress test (the payoff experiment).** Drive `seasonAmp` up
    and measure: do multicell clusters buffer winter scarcity better than
    singletons? This is the natural home for M3 **regime (b) size-overhead** —
    turn on `sizeOverheadK` + high `seasonAmp` and see if sharing's survival
    buffer finally makes a costed body out-survive nimble singletons across
    winter. A measurement milestone, not new mechanics; it's the whole effort's
    go/no-go. Reuse the `verify-m2-survivorship.mjs` external-lifespan pattern.
  - Then **M6** = GPU parity (port adhesion/neighbor-summaries/sharing/budding
    into `src/gpu/engine.js`; neighbor lookup on GPU is the hard part) + champions
    as whole organisms + organism-level migration.
- **GPU still fails in the user's Brave/Firefox** even after earlier fixes. The
  reason is now shown on-page: load `?engine=gpu` there and read the status line
  (`CPU worker (GPU failed: <reason>)`) / console.warn — grab that string to
  diagnose. Headless Chromium here runs the GPU path fine, so it can't reproduce.
- Also open: wire Supabase save/publish/seed into the GPU engine; Netlify deploy;
  optional M4 rate knob + pool-pruning edge function; champion leaderboard on
  `dashboard.html`.

## Status

- **Supabase hosted persistence — WIRED + VERIFIED (2026-11-30).** The app is
  pointed at a real hosted project: `src/config.js` carries the project URL
  (`https://cgttggypfzmravfjpwoo.supabase.co`) + anon key (public client key,
  RLS-governed, safe to commit). Schema was applied to the hosted DB via the
  Supabase **Management API** query endpoint (not a local paste), and the full
  path was proven end-to-end: an anon `POST /checkpoints` returns 201 and the row
  surfaces in `island_summary`. Supabase CLI (v3.1.0) scaffolded here
  (`supabase/config.toml`, `supabase/migrations/20261130165850_init_fieldsim.sql`
  = copy of schema.sql). NOTE: schema is applied but NOT yet registered in the
  migration-history table — `supabase db push` has not run (needs
  `supabase login` + `supabase link --project-ref cgttggypfzmravfjpwoo` + DB
  password). Project is owned by `deanburke10@gmail.com` — confirm that's
  intended before relying on it (the public anon key is in the public repo).
  The CPU engine persists; **the GPU engine (?engine=gpu) does NOT yet** (its
  Save/Publish/Seed log "not wired").
- **M0 — Foundations: DONE.** Single-island browser sim; field tensor
  (128×128×8), drifting Gaussian "sunlight," energy/death, tiny RNN controller
  (~533 params at defaults), chemistry trade-offs, replication+mutation, canvas
  render, HUD metrics, controls (pause/reset/speed/mutation, click=energy splash).
- **M1 — Single persistent island: DONE.** Supabase persistence via raw
  PostgREST `fetch` (no SDK, no build). Checkpoints every ~3s sim-time + "Save
  now"; restores latest checkpoint for a stable (localStorage) island id on
  load. Degrades to in-memory when no creds. `supabase/schema.sql` =
  paste-ready tables + RLS. M3/M4 migrant-pool table + store methods already
  built but not yet wired into the UI/loop.
- **M2 — Island identity & metrics: DONE.** New `dashboard.html` +
  `src/dashboard.js`: polls (5s) a per-island summary over PostgREST and renders
  a table — tick, pop, avg energy/age, births/deaths, **energy-ROI bar**,
  **lineage diversity**, **dominant-lineage share**, persistence time
  (first→last checkpoint), last-checkpoint age; highlights this browser's own
  island; links to/from the sim; client-side aggregation fallback if the view is
  absent. Schema adds idempotent `efficiency`/`lineages`/`dominant_share` columns
  (+ legacy nullable `complexity`) and an `island_summary` view with anon select.
  - **Metric = intrinsic observables, not an imposed fitness.** Per the Fraser
    framing (energy persistence IS the selector; no separate `f(i)`), the
    displayed score is **energy ROI** = cumulative energy gained ÷ spent, read
    off the energy rule itself. Plus **lineage diversity / dominant share** so
    you can see selection consolidating onto a winner. The earlier
    spatial-entropy "complexity" metric was dropped (it measured dispersion, not
    evolutionary success).
- **Anti-plateau pass (DONE).** Two intrinsic mechanisms so traits keep
  developing (no imposed "be novel/complex" reward):
  - **Environmental seasons** (`field.js`): a slow global multiplier on incoming
    light, `1 + seasonAmp·sin(2π·t/seasonPeriod)` (defaults ±40%, 4000-step
    cycle). Keeps the fitness landscape moving so a tuned strategy periodically
    starves. Pure physics; `seasonAmp 0` disables. Current factor shown in HUD.
  - **Self-adaptive (heritable) mutation rate** (`genome.js`): each genome
    carries its own `mutationRate`; on a split it drifts log-normally
    (`metaMutation`) then sets the weight-noise std. `cfg.mutationRate` (the UI
    slider) is now a live FLOOR + the seed value; `mutationCeil` guards against
    error catastrophe. A static world lets rates relax to the floor; a moving
    one rewards keeping them high — so seasons + this pair up by design. Verified:
    rates vary across the pop (183 distinct, 0.030–0.056), respect floor/ceil.
  - Telemetry: `avgMutation` + `season` in metrics/HUD; `avg_mutation` persisted
    (new schema column + view) and shown as a dashboard column.
- **Core rule: parent-chosen replication split (DONE this pass).** Added a 6th
  RNN output `OUT.SPLIT`; on replication the parent gives the child
  `energy * sigmoid(SPLIT)` of its CURRENT energy (plus a fixed `replicateOverhead`
  thermodynamic cost). Removed the hardcoded `childEnergy` constant — brood
  size/investment is now evolved, not an experimenter knob, so r/K trade-offs can
  emerge. `replicateThreshold` kept as the surplus gate. `deserializeGenome` pads
  pre-SPLIT (5-output) genomes with a zero-weight neutral output so old
  checkpoints/migrants stay forward-compatible. Verified: births vary 19→171
  energy across 412 distinct values (not a constant); ROI ~6× in a thriving dish.
- **M3 (champion loop) — mostly DONE this pass.** Dish→champion→seed loop wired:
  - **Lineage tracking** (`world.js`): every particle carries a founder
    `lineage` id (children inherit, migrants/seeds found fresh ones); cumulative
    `gained`/`spent` per particle. `lineageCounts()` / `dominantLineage()`.
  - **Champion = revealed winner, not a scored one** (`checkpoint.js
    championGenome`): top-energy living member of the most-abundant surviving
    lineage — reads off who intrinsic selection favored, so exporting across
    dishes doesn't smuggle an external objective back in.
  - **Wiring** (`worker.js`): checkpoints store the new metrics; champion
    auto-published to the `migrants` pool every ~12s (throttled); a FRESH dish
    (no checkpoint) seeds its whole starting population from the pool instead of
    random; `Publish champion` / `Seed from champions` UI buttons. Continuous
    per-tick migration (M4) remains the commented seam in `sideTasks`.

- **Champion hall of fame — genomes preserved (DONE 2026-11-30).** Champions
  are no longer anonymous blobs in the trickle pool; each is preserved as a
  durable, reproducible record with the observables selection revealed about it.
  - **Rich record** (`checkpoint.js championRecord(world, islandId)`): the full
    serialized genome PLUS `tick/lineage/energy/age/roi/lineage_size/
    dominant_share/params/hue/mutation_rate/seed/cfg`. All read off the energy
    economy — it DESCRIBES the winner, it does not re-score it, so the model
    stays intrinsic. `championGenome` kept (returns the bare genome) for
    back-compat with the migrant pool.
  - **Durable Supabase table** (`supabase/schema.sql` `champions` + anon
    RLS/grants + `champion_leaderboard` view): permanent, ranked record (the
    migrant pool stays a transient trickle). `store.saveChampion` /
    `store.topChampions` (ranked by revealed `roi` desc) — the simple,
    model-faithful version of the M4 "rank the pool" job: order by an observable,
    no edge function, no imposed fitness. **Needs the user to re-run
    `schema.sql`** to create the table.
  - **Offline hall of fame** (`main.js`): worker posts a `champion` record on
    every preserve; main thread keeps the top `HOF_MAX=24` by ROI in
    localStorage (`championHallOfFame`, deduped by island:tick:lineage) and hands
    them to the worker on init as `localChampions`. So champions survive a
    reload/reset and reseed a fresh dish **with no backend at all**.
  - **Unified seed pool** (`worker.js seedPool`): fresh-dish seeding + the
    `Seed from champions` button now pull strongest-first — ranked Supabase
    champions → migrant trickle → offline hall of fame. `preserveChampion`
    writes all three sinks best-effort (Supabase errors never throw out).
  - NOT wired for the GPU engine (same gap as checkpoint/publish; buttons log).

## Cross-browser GPU + render legibility pass (2026-11-30, later — local/unpushed)

By request (GPU didn't run in Brave/Firefox; field noise covered the cells; wanted
a shape key). All three render paths kept visually identical.

- **GPU now fits the DEFAULT storage-buffer limit (the Firefox blocker).** The
  compute bind group dropped from 9 → **8** storage buffers by moving `sources`
  from a read-only storage buffer to a **uniform** (`array<vec4f, 16>`, binding 9,
  `MAX_SOURCES=16`). Firefox's guaranteed `maxStorageBuffersPerShaderStage` is 8,
  so the old `requiredLimits:{…:9}` request + pre-check made it refuse and fall
  back to CPU. Removed both; no required-limits request now. (Supersedes GPU bug
  #2 below.)
- **Whole-`createGPUEngine` try/catch (the Brave/white-screen blocker).** Split
  into `createGPUEngine` (thin try/catch wrapper) + `buildGPUEngine` (all setup).
  ANY WebGPU failure — a shader a browser's WGSL compiler rejects, an invalid
  pipeline, an unsupported limit — now returns `null` and cleanly falls back to
  the CPU engine instead of throwing past the caller and white-screening the
  page. (Closes the "still-open robustness polish" below.)
- **GPU steering-inertia parity (closes the divergence the visual pass opened).**
  `sim.wgsl.js stepParticles` now eases applied thrust toward the command by
  `P.steerSmooth` and charges `moveCost` on the real applied `ax/ay`, exactly
  like `world.js`. `Particle.pad0/pad1` (both structs) repurposed to `ax:f32,
  ay:f32` (64-byte layout unchanged); `steerSmooth` added to Params (buffer
  128→144 B). CPU and GPU no longer silently diverge on motion.
- **Field "noise to the background" (all 3 paths).** The field color law now
  SQUARES the normalized energy/info (`e=e*e`, `inf=inf*inf`) and darkens the
  base, so the diffuse low-level wash sinks to a dark backdrop while concentrated
  peaks (sources + strong trails) stay bright and observable — cells drawn on top
  are no longer covered. Applied identically to `main.js` (Canvas 2D),
  `renderer-webgpu.js` (Track A), `gpu/render.wgsl.js` (Track B).
- **Track B particles now match the muted-cell look.** `gpu/render.wgsl.js` +
  the `engine.js` particle pipeline switched from neon additive glow (sat 0.85,
  additive blend) to translucent alpha-blended cells (sat 0.42, membrane/nucleus,
  `one-minus-src-alpha`), same as the CPU-path renderer. Additive bloom was
  itself part of what covered the field structures.
- **Shape legend** added to `index.html` (cell = organism · hue = lineage · size
  = energy; warm = energy/food; blue = stigmergy info; dark = empty field).
- **Re-VERIFIED on the Intel Iris Xe** via `verify-gpu.mjs` after all changes:
  GPU live (tick 750, pop 2500, births 2598/deaths 398, ROI 4.66×, 558-float
  genomes), export 2500 OK, zero WGSL/validation errors, CPU default untouched
  (persistent Supabase). Firefox/Brave themselves NOT testable headless here —
  but both fixes target their exact known failure modes.

## Verified

- All modules parse (`node --check`).
- Headless 2k–4k step runs stable across seeds; births AND deaths nonzero.
- Checkpoint round-trip (serialize → JSON → restore) keeps island alive.
- Store degrade-to-null + URL building tested.
- **M2/M3 metrics + champion loop**: headless-verified. Lineage tracking sane
  (300 unique founders → consolidate to ~28 lineages, one dominant ~65%, after
  2500 steps). Energy ROI bounded/meaningful (~5× in a thriving dish). Champion
  extraction returns a serializable genome from the dominant lineage. Seed round
  trip works: a fresh dish seeded from champions survives a realistic founder
  bottleneck (dips near-extinction ~t800) then re-establishes and climbs to ROI
  1.86× by t2500. All modules `node --check`.
- **Transplant shock is signal — do NOT soften.** Champions bred at carrying
  capacity can crash to near-extinction (or fully extinct) when seeded into an
  empty field. That is honest accounting, not a bug: a genome overfit to its
  home field's state was never as general as its home-field energy balance
  implied. Keeping selection drastic turns the champion loop into a *generality
  filter* — only transferable strategies re-establish. Seeding is already
  unbiased: champions and random founders start with the same `startEnergy`
  bootstrap (the one unavoidable ex-nihilo gift); giving champions MORE would be
  exactly the experimenter subsidy the energy-only model rejects. No softening.
- **Champion hall of fame**: headless-verified. `championRecord` carries full
  provenance + genome, JSON round-trips (Supabase/localStorage shape),
  `championGenome` still returns a bare genome; a fresh dish seeded from a
  preserved champion genome survives and climbs (ROI ~4× by t1500). Hall-of-fame
  merge verified: dedups by island:tick:lineage, sorts by ROI desc, trims to 24,
  ignores records without a genome. NOT browser/Supabase-verified: left for the
  user — re-run `schema.sql` (now also creates `champions` +
  `champion_leaderboard`), then watch the status line show "hall of fame N ·
  best ROI …" as champions preserve; `Seed from champions` should pull the
  ranked set.
- **Dashboard + loop NOT verified in a real browser / against live Supabase**
  (no browser + no creds in build env). Left for the user: re-run `schema.sql`
  (adds the metric columns + `island_summary` view), open the sim to let it
  checkpoint + auto-publish, then open `dashboard.html`; try Publish/Seed.
- **NOT verified in a real browser** (no browser in the build env). Left for
  the user: open the page, confirm canvas render + refresh-restore live.

## Architecture (don't break these)

- Sim runs entirely in `src/worker.js` (Web Worker). Main thread only renders.
- **Fixed-timestep** loop in the worker (`stepsPerTick` × every TICK_MS);
  decoupled from `requestAnimationFrame`. Do NOT move the particle loop into rAF.
- Lean transferable snapshot per frame (particle x/y/energy/hue + 2 field
  channels). Backend I/O only in the slow `sideTasks` loop — never the hot path.
- Worker waits for an `init` message (island id + Supabase creds) before first
  tick, so it can restore before stepping.

## Tuning notes (important — selection is knife-edge)

- Energy was unbounded at first → added `maxEnergy` cap (default 300) so surplus
  must be spent, not banked. Without it avg energy climbs forever and selection
  barely operates.
- Carrying capacity currently > `maxPop`, so population pins the cap (2500) with
  ongoing birth/death turnover. That's a healthy thriving world, not a bug.
- Starve too hard (few/weak sources + high metabolic + high decay) and the
  random seed population goes EXTINCT before any good strategy emerges. Config
  "S4" (2 sources, strength 0.3, decay 0.97) was extinction; avoid that corner.
- Current defaults (`DEFAULT_CFG` in `src/world.js`): 3 sources, strength 0.35,
  metabolic 0.3 — the liveliest stable regime found (most turnover).
- Scarcity knobs: `metabolic`, `sourceStrength`, `numSources`, `decay`, `maxPop`.

## M4 — automated / continuous migration (DONE, opt-in; 2026-11-30)

- M3 champion loop is wired (see Status). Selection stays drastic by design (no
  softening — see tuning note). Optional polish: show the champion's lineage/age
  on publish.
- **Continuous migration SHIPPED (CPU path), opt-in via a UI toggle.** The old
  commented `fetchMigrants`/`injectMigrant` seam in `worker.js sideTasks` is now
  a real block gated by `migrationOn`: each side-cycle (~3s) it pulls up to
  `migrateCount` migrants OTHER islands published and injects them. Injection is
  unchanged (`world.injectMigrant` = same startEnergy bootstrap, no subsidy — the
  cross-island generality filter, not softening). New `migration` control message
  + `index.html` checkbox + count slider (1–8, default 2); off by default. GPU
  engine driver logs "not wired" (migration is a CPU-path/Supabase feature).
- **Still open:** rate is fixed at the side-cycle cadence (no separate rate knob
  yet); topology is global-only (fetchMigrants = all other islands) — a "limited"
  neighbor topology needs an island graph that doesn't exist yet. The raw
  `migrants` pool still grows unbounded; that's cosmetic, not functional, because
  the ranked `champions` table (`topChampions`, ROI desc) is the quality seed —
  pruning the trickle pool still wants a Supabase Edge Function / cron.

## GPU failure is now visible (2026-11-30)

- `createGPUEngine` takes an `onError` callback and reports WHY it bailed
  (no `navigator.gpu`, no adapter → "browser may block WebGPU, e.g. Brave
  shields", `requestDevice` null, no canvas context, or any thrown
  shader/pipeline error message). `main.js` shows it in the status line as
  `CPU worker (GPU failed: <reason>)` and it's also `console.warn`-ed. So the
  next time `?engine=gpu` fails in Brave/Firefox, the page says why — grab that
  string to diagnose (my headless Chromium can't reproduce their failure).

## M6 (Track B) — GPU compute engine (DONE this pass, UNVERIFIED on real GPU)

- **The whole sim on the GPU**, opt-in via `?engine=gpu` (or
  `localStorage ENGINE=gpu`). New `src/gpu/` module: `sim.wgsl.js` (6 compute
  passes), `render.wgsl.js` (reads sim buffers directly — no CPU readback on the
  hot path), `engine.js` (device/buffers/pipelines/loop + CPU-side source drift
  + periodic metrics readback + genome export via buffer readback). `main.js`
  now branches CPU-vs-GPU up front; the CPU Worker path is byte-for-byte the old
  behavior and is the reference model. If WebGPU is absent, GPU mode falls back
  to the CPU engine.
- **Design.** Fixed-capacity slot pool (= `maxPop`); dead slots reclaimed via a
  free list REBUILT each tick (every `alive==0` slot is free), births pop from
  it atomically, empty list = the `maxPop` cap. Deaths free capacity next tick
  (matches CPU). Per tick: resetCounters → rebuildFree → fieldUpdate(→fieldTmp)
  → clearDelta → stepParticles(sense fieldTmp, RNN forward, act, cost, split,
  die; field writes accumulate into an atomic i32 fixed-point delta) →
  applyDelta(field = fieldTmp + delta/scale). Genome weights packed per slot in
  one `genes` f32 buffer; dynamic state in a 64-byte `Particle` struct; hidden
  state in its own buffer. Sources drift on the CPU (3 of them) and upload each
  step; seasons/splash passed in the uniform.
- **TWO DELIBERATE, DOCUMENTED model deltas vs the CPU reference (NOT softening):**
  1. **Simultaneous field update** — all particles sense the same start-of-tick
     field snapshot; drains/writes accumulate and apply together (CPU is
     sequential: A drains before B senses). A legitimate simultaneous-update
     variant of the same energy-only model.
  2. **Per-particle counter-based RNG** (PCG) instead of one shared ordered
     mulberry32 stream. Same distributions, different exact sequence ⇒ GPU runs
     are NOT bit-identical to CPU runs.
  Both are intrinsic to parallel execution and are commented in `sim.wgsl.js`.
- **VERIFIED on real GPU hardware (2026-11-30).** Ran headless against a real
  Intel Iris Xe (gen-12lp) via Playwright-driven Chromium with WebGPU/Vulkan
  enabled (harness `verify-gpu.mjs`). After the two fixes below the GPU engine
  runs correctly: population grows 300→2500, births 3401 / deaths 1201, ROI
  ~4.3×, lineages consolidate 300→21 with a ~60% dominant — the SAME qualitative
  dynamics as the CPU reference (which in the same run sat at ROI ~6×, pop 2500).
  Export downloads 2500 correctly-shaped genomes; `?engine=gpu` shows "WebGPU
  compute (intel)"; the default (no flag) still runs the untouched CPU engine.
  Zero WebGPU validation errors in the console. Two bugs were found that only
  surface on a device (see the fixed-bugs section below).
- **Known risk:** all 6 compute passes share ONE compute pass encoder and rely
  on WebGPU's automatic inter-dispatch memory barriers. If an implementation
  doesn't honor that for these storage-buffer hazards, split into separate
  `beginComputePass()` calls (or one submit per pass).
- **NOT wired for GPU engine yet:** Supabase checkpoint/restore, champion
  publish/seed (the buttons log "not wired"). Export works (buffer readback).
  Also still Track-A-level scale by default (`maxPop` 2500); the point of Track
  B is that raising `hidden`/`maxPop` now costs GPU time, not main-thread JS —
  tune upward once verified.

## GPU engine — bugs found + FIXED on-device (2026-11-30)

Two device-only bugs blocked the GPU path; both are now fixed and the engine is
verified (see M6 above). The "known risk" of sharing one `beginComputePass()`
was NOT the problem — Dawn auto-synchronizes consecutive dispatches; the field
double-buffering and atomic free-list birth logic are correct. Don't split it.

1. **WGSL reserved keyword (`sim.wgsl.js`).** `gaussR`'s parameter was named
   `std`, which is a reserved keyword in WGSL → `CreateShaderModule` failed to
   parse (`error: 'std' is a reserved keyword`), so every compute pipeline was
   invalid. Renamed `std` → `sd`. (A WGSL validator would have caught this; the
   build env had none, so it only showed on a real device.)
2. **Storage-buffer limit (`engine.js`).** The compute bind group declares 9
   storage buffers (bindings 1-8 read_write + binding 9 `sources` read-only —
   read-only storage still counts), but WebGPU's guaranteed default
   `maxStorageBuffersPerShaderStage` is **8** and `requestDevice()` passed no
   `requiredLimits`, so the layout was invalid. Fix: pre-check
   `adapter.limits.maxStorageBuffersPerShaderStage >= 9` (fall back to CPU if
   not) and request the device with `requiredLimits:
   { maxStorageBuffersPerShaderStage: 9 }`. The Intel Xe here supports 10.
   **SUPERSEDED 2026-11-30:** `sources` moved to a uniform, so the compute stage
   now uses only 8 storage buffers — fits the default limit, no requiredLimits
   request, and Firefox (default 8) can run it. See the cross-browser pass above.

**Robustness polish — DONE 2026-11-30.** All of `createGPUEngine`'s setup now
sits inside the try/catch (via the `buildGPUEngine` split), so ANY GPU setup
failure — shader-compile included — returns `null` and cleanly degrades to CPU
instead of white-screening. See the cross-browser pass above.

**Reproducing the verification:** `verify-gpu.mjs` (committed as a manual tool,
NOT a standing dep — playwright-core is installed ad hoc, never in the manifest).
`python3 -m http.server 8777` from the repo root, then
`npm i -D playwright-core` in a scratch dir with a WebGPU-capable Chromium
(`$CHROME_BIN` or a Playwright cache), then `node verify-gpu.mjs`. Linux headless
needs `--enable-unsafe-webgpu --enable-features=Vulkan --enable-unsafe-swiftshader`
(swiftshader = software fallback if no GPU is reachable).

## Visual + motion realism pass (2026-11-30)

By request: calmer, more cell-like look and motion on the CPU (default) path.

- **Steering inertia (`world.js`).** The controller's AX/AY output no longer
  snaps the thrust each tick; the applied acceleration (`p.ax`/`p.ay`, new
  per-particle state) eases toward the command by `cfg.steerSmooth` (0.2). Cells
  now turn over ~5 ticks instead of instantly, so motion reads as smooth runs,
  not per-tick jitter. `drag` bumped 0.9→0.93 for a touch more glide/momentum.
  Energy accounting unchanged in shape: `moveCost` is charged on the *applied*
  `p.ax/p.ay` (the real thrust), so the thermodynamics stay honest.
  - **This changes the CPU reference model's dynamics** (deliberately). **Parity
    restored 2026-11-30:** the GPU WGSL `stepParticles` now has the same eased-
    accel steering + `ax`/`ay` `Particle` fields + `steerSmooth` Param, so the
    two paths no longer silently diverge on motion. (See the cross-browser pass.)
- **Less cartoony particles (both renderers).** Dropped the neon additive-glow
  dots for translucent, muted cells: saturation 0.85→~0.42, standard alpha blend
  (no blow-out-to-white bloom), a soft membrane rim and a faint nucleus. Lineage
  hue is preserved (still how you read lineages) — just no longer neon. Applied
  to `src/renderer-webgpu.js` (Track A, the default on WebGPU browsers) and the
  Canvas-2D fallback in `src/main.js`. The field color law is untouched.

## M6 (Track A) — WebGPU rendering + genome export (DONE prior pass)

- **Track A WebGPU renderer (`src/renderer-webgpu.js`).** Optional GPU renderer
  of the SAME lean snapshot the worker already streams — sim is untouched, still
  CPU JS in the Worker. Field drawn as a fullscreen-triangle fragment pass
  sampling two storage buffers (energy/info) with the identical color law as the
  2D path; particles as instanced triangle-strip quads with **additive-blend
  glow**, HSL→RGB in-shader. `createWebGPURenderer(canvas)` requests
  adapter+device BEFORE touching the canvas context, so any failure returns
  `null` and `main.js` cleanly falls back to Canvas 2D (`makeCanvas2DRenderer`,
  the old path, extracted intact). Status line now shows `render <mode>`.
  - Deliberately NOT Track B: this does not move the sim to the GPU, so it does
    NOT raise the particle cap (the RNN forward pass + field diffusion in JS is
    still the gate). It's a visual upgrade + a proof of the static WebGPU
    pipeline. Track B (compute shaders for field/forward pass) remains the real
    scale unlock and its own future milestone — blockers: variable per-genome
    net topology, GPU-side birth/death compaction, counter-based RNG for
    determinism.
  - **NOT verified in a real browser / on real GPU** (no browser, no WGSL
    validator in build env). WGSL reviewed by hand only. User must open the page
    on a WebGPU-capable browser and confirm: field + glowing particles render,
    status reads `render WebGPU (...)`, and a non-WebGPU browser still shows
    `render Canvas 2D`.
- **Genome export (`Export genomes` button).** Worker `exportGenomes` serializes
  every living genome (lossless — all weight matrices, chem, write-channel, hue,
  evolved mutation rate) + the revealed champion + exact `cfg`/seed; main thread
  downloads it as `<island>-tick<N>-genomes.json`. No backend needed — answers
  "is a dish's genetic code exportable for examination" for the offline case.
  (Supabase already persists the same `serializeGenome` JSON in
  `checkpoints.elites` + `migrants.genome` when creds are set.)

## Later — M5/M6

- M5: many concurrent islands; genome serialization efficiency (current
  checkpoint ≈ 56 KB JSON for 5 genomes — consider Float16/base64 packing);
  anti-spam + auth; tighten RLS (demo policies allow anon read/append to all).
- M6: lineage tracking (DONE — founder ids + diversity/dominance metrics),
  per-island configurable params UI, experiment logging, optional WebGPU for the
  field/forward pass, docs for spinning up islands.

## Open issues / decisions

- **Model-fidelity gaps still to the pure model** (each hands a decision back to
  the genome, no softening — parent-chosen split already closed this pass):
  (1) absorption affects energy only, not velocity (chemistry should be able to
  push the particle); (2) perception is a single local cell, not an evolvable
  read range / gradients; (3) field writes go into a fixed inherited channel,
  not an aimed direction/target in field space. Deferred by user for now.
- Scale toward the paper's 10–50k-param nets: raise `hidden` and `channels` in
  `DEFAULT_CFG`; forward/mutation code unchanged. Watch browser perf; move to
  Web Worker pool or WebGPU before going big.
- Architecture evolution (mutable net topology) is NOT implemented — M0 fixes
  the arch. Open design item for later.
- `netlify.toml` COOP/COEP headers are commented out (unused; would block CDN
  imports). Re-enable with `credentialless` only if/when SharedArrayBuffer lands.
- In git (`main` → github.com/justin-harvey/galapa-git); NOT yet deployed —
  `npx netlify deploy --prod --dir .` when ready.

## Run / deploy / enable persistence

```bash
cd /home/nah/field-sim && npx serve .      # needs HTTP, not file://
```
Persistence is **already wired** — `src/config.js` carries the hosted project
URL + anon key, so just serve + open the default (CPU) page: the status line
should read "persistent (Supabase)" and refresh → "restored island-… @ tick N".
The `islands dashboard →` link shows the island within one 5s poll. (Per-browser
`localStorage SUPABASE_URL`/`SUPABASE_ANON_KEY` still override config.js if you
want to point a dish at a different project.)

GPU engine: open `?engine=gpu`. Renders + simulates on the GPU; Save/Publish/Seed
are NOT wired to Supabase yet (they log "not wired").

To register the already-applied schema as a migration (optional):
`supabase login` → `supabase link --project-ref cgttggypfzmravfjpwoo` →
`supabase db push`.
