// Pure, transport-ready genome helpers used by the worker when it checkpoints
// or publishes migrants. The actual network I/O lives in store.js.

import { paramCount } from "./genome.js";

// Compact JSON-safe representation of a genome.
export function serializeGenome(g) {
  return {
    channels: g.channels,
    hidden: g.hidden,
    writeChannel: g.writeChannel,
    hue: g.hue,
    Wxh: Array.from(g.Wxh),
    Whh: Array.from(g.Whh),
    bh: Array.from(g.bh),
    Woh: Array.from(g.Woh),
    bo: Array.from(g.bo),
    chemGain: Array.from(g.chemGain),
    mutationRate: g.mutationRate,
    params: paramCount(g),
  };
}

// Pick the K highest-energy particles as checkpoint / migration candidates.
// Purely intrinsic: energy is the only signal, no external fitness function.
export function topGenomes(world, k = 5) {
  return [...world.particles]
    .sort((a, b) => b.energy - a.energy)
    .slice(0, k)
    .map((p) => serializeGenome(p.genome));
}

// The dish's "champion" to export: the top-energy living member of the lineage
// the energy economy propagated most. This is a REVEALED winner (read off who
// intrinsic selection favored), not a hand-scored fitness — so exporting it
// across dishes doesn't smuggle an external objective back into the model.
export function championGenome(world) {
  const dom = world.dominantLineage();
  if (dom < 0) return null;
  let champ = null;
  for (const p of world.particles) {
    if (p.lineage !== dom) continue;
    if (!champ || p.energy > champ.energy) champ = p;
  }
  return champ ? serializeGenome(champ.genome) : null;
}
