// Supabase persistence via the PostgREST HTTP API — no SDK, no bundler. Runs
// in the worker. Returns null when no credentials are configured, so the
// simulation always runs whether or not a backend is attached.

export function createStore({ url, key } = {}) {
  if (!url || !key) return null; // persistence disabled -> caller no-ops

  const base = url.replace(/\/+$/, "") + "/rest/v1";
  const headers = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
  };

  return {
    // M1: append a population checkpoint (summary + elite genomes).
    async saveCheckpoint(row) {
      const res = await fetch(`${base}/checkpoints`, {
        method: "POST",
        headers: { ...headers, Prefer: "return=minimal" },
        body: JSON.stringify(row),
      });
      if (!res.ok) throw new Error(`save ${res.status}: ${await res.text()}`);
    },

    // M1: newest checkpoint for an island (used to restore on load).
    async loadLatest(islandId) {
      const q =
        `island_id=eq.${encodeURIComponent(islandId)}` +
        `&order=created_at.desc&limit=1`;
      const res = await fetch(`${base}/checkpoints?${q}`, { headers });
      if (!res.ok) throw new Error(`load ${res.status}`);
      const rows = await res.json();
      return rows[0] || null;
    },

    // M3/M4: publish elite genomes to the shared migrant pool.
    async pushMigrants(islandId, genomes) {
      if (!genomes.length) return;
      const rows = genomes.map((g) => ({ island_id: islandId, genome: g }));
      const res = await fetch(`${base}/migrants`, {
        method: "POST",
        headers: { ...headers, Prefer: "return=minimal" },
        body: JSON.stringify(rows),
      });
      if (!res.ok) throw new Error(`push migrants ${res.status}`);
    },

    // M3/M4: pull recent migrants from OTHER islands.
    async fetchMigrants(islandId, limit = 8) {
      const q =
        `island_id=neq.${encodeURIComponent(islandId)}` +
        `&order=created_at.desc&limit=${limit}`;
      const res = await fetch(`${base}/migrants?${q}`, { headers });
      if (!res.ok) return [];
      return (await res.json()).map((r) => r.genome);
    },

    // Champion hall of fame: durably preserve a revealed-champion genome with
    // its observables. Unlike the trickle migrant pool this is the permanent,
    // ranked record of the strongest genomes any dish has produced.
    async saveChampion(record) {
      const res = await fetch(`${base}/champions`, {
        method: "POST",
        headers: { ...headers, Prefer: "return=minimal" },
        body: JSON.stringify(record),
      });
      if (!res.ok) throw new Error(`save champion ${res.status}: ${await res.text()}`);
    },

    // Pull the best-preserved champions, ranked by the ROI the energy economy
    // revealed — so a fresh dish seeds from genuinely strong genomes, not just
    // whatever was published most recently. This is the simple, model-faithful
    // version of the M4 "rank the pool" job (ordering by an observable, no
    // imposed fitness, no edge function). Returns bare genomes for spawning.
    async topChampions(limit = 16) {
      const q = `order=roi.desc.nullslast&limit=${limit}`;
      const res = await fetch(`${base}/champions?${q}`, { headers });
      if (!res.ok) return [];
      return (await res.json()).map((r) => r.genome);
    },
  };
}
