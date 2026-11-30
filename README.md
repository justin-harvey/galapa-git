# Field Sim — Galápagos-style artificial life

A browser simulation of particles that live on a shared multi-channel **field**
and are governed by tiny, heritable **RNN controllers**. There is no fitness
function: particles persist only by managing energy, and replicate only when
they bank a surplus. Everything else — clustering, signalling, lineages — is
meant to emerge.

This repo covers **Milestone 0 and Milestone 1** of the phased roadmap: one
persistent single-island sim running entirely client-side, with Supabase
checkpointing so an island survives page refreshes. It is structured so the
multi-island backend (M2–M4) can bolt on without touching the core loop.

## Persistence (Milestone 1)

An island checkpoints itself to Supabase every ~3s of sim time (and on demand
via **Save now**): a population summary plus its top 5 genomes. On load it
restores the most recent checkpoint for its island id, so refreshing the tab
resumes the same lineage. With no credentials set it runs in-memory only.

**Setup:**

1. Create a Supabase project.
2. Run `supabase/schema.sql` in the SQL editor (creates tables + RLS policies).
3. Give the page your project URL + anon key, either by editing
   `src/config.js`, or from the browser console (no redeploy):
   ```js
   localStorage.setItem('SUPABASE_URL', 'https://xxxx.supabase.co');
   localStorage.setItem('SUPABASE_ANON_KEY', 'eyJhbGci...');
   location.reload();
   ```
4. The status line under the canvas shows `persistent (Supabase)` and the last
   save time. Refresh the tab: it should log `restored island-… @ tick N`.

The anon key is public by design; RLS governs access. The demo policies allow
anyone to read/append — tighten them (auth, per-island writes, rate limits) in
Milestone 5. Persistence I/O runs in the worker's slow `sideTasks` loop, so
network latency never stalls the simulation.

## Faithfulness to the spec

| Spec requirement | Where |
|---|---|
| Continuous particles over a discrete field tensor (grid × channels) | `src/field.js`, `src/world.js` |
| No direct particle interaction — field-mediated only | `src/world.js` (sense → act on the local cell only) |
| Energy economy; death at energy ≤ 0 | `src/world.js` step phases 4–8 |
| Background energy from drifting Gaussian sources | `src/field.js` `step()` |
| Per-particle unique, mutable RNN controller | `src/genome.js` (`forward`, `mutate`) |
| Chemistry params → same signal helps/harms different lineages | `src/genome.js` `chemGain` |
| Replication with mutated inheritance | `src/world.js` phase 7 |
| Purely intrinsic selection (no reward) | nothing scores particles anywhere |

Defaults are small (128×128 grid, 8 channels, ~16-unit hidden state ≈ 0.8k
params, up to 2,500 particles). To approach the paper's 10–50k-param nets, raise
`hidden` and `channels` in `src/world.js` `DEFAULT_CFG` — the forward/mutation
code is unchanged.

## Architecture (follows the client-loop recommendations)

- **Simulation runs in a Web Worker** (`src/worker.js`) so the page never
  stutters. It owns the field + population.
- **Fixed-timestep loop**, decoupled from rendering: the worker steps a fixed
  number of times per tick (`stepsPerTick`), independent of the display.
- **Main thread only renders** (`src/main.js`) the latest transferred snapshot
  on `requestAnimationFrame` — lean payload: particle `x,y,energy,hue` + two
  scaled field channels, sent as transferable `ArrayBuffer`s.
- **`sideTasks` slow loop** (every `SIDE_EVERY` ticks) is the backend seam:
  metrics → checkpoint → fetch/inject migrants. See `src/checkpoint.js`.

## Run locally

ES modules + a module worker need HTTP (not `file://`):

```bash
cd field-sim
npx serve .        # or: python3 -m http.server 8080
```

Open the printed URL. Click the canvas to drop a splash of energy.

## Deploy to Netlify

No build step. Either drag the folder onto Netlify, or:

```bash
npx netlify deploy --prod --dir .
```

`netlify.toml` sets `publish = "."` and COOP/COEP headers (harmless now, handy
if you later move the field into a `SharedArrayBuffer`).

## Next milestones (where the seams already are)

- **M1 — persistence:** DONE. `store.saveCheckpoint()` / `loadLatest()` against
  the Supabase `checkpoints` table; restore on load keyed by a stable island id.
- **M2 — island identity/metrics:** island id is stable (localStorage); the
  checkpoints table already carries per-island metrics. Next: a dashboard page
  that lists islands and recent scores.
- **M3 — manual cross-pollination:** `store.pushMigrants()` / `fetchMigrants()`
  and the `migrants` table are built; add upload/pull buttons in the UI.
- **M4 — automated migration:** a Supabase Edge Function / cron ranks elites
  (`topGenomes()`) into the pool; uncomment the `fetchMigrants` + `injectMigrant`
  block in `worker.js` `sideTasks` to have islands drain it automatically.
```

## File map

```
index.html          page + controls
supabase/schema.sql  tables + RLS policies (paste into Supabase)
src/main.js          render + control client; island id + init (main thread)
src/worker.js        fixed-timestep sim loop + sideTasks/restore (worker thread)
src/world.js         population, step phases, replication, restore/migrant spawn
src/field.js         field tensor, decay, diffusion, drifting light sources
src/genome.js        tiny RNN + chemistry; forward pass + mutation
src/rng.js           seedable PRNG + Gaussian
src/checkpoint.js    pure genome serialize + elite-selection helpers
src/store.js         Supabase PostgREST client (checkpoints + migrant pool)
src/config.js        Supabase URL + anon key (or set via localStorage)
```
