// Milestone 2 dashboard: a read-only view over the Supabase checkpoints. It
// lists every island that has ever checkpointed, its latest metrics, its
// spatial-complexity score, and how long it has persisted (first→last
// checkpoint). It polls on an interval — same no-SDK PostgREST + fetch approach
// as the worker's store, so it ships as a static page with zero build.

import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";

const url = localStorage.getItem("SUPABASE_URL") || SUPABASE_URL;
const key = localStorage.getItem("SUPABASE_ANON_KEY") || SUPABASE_ANON_KEY;
const myIsland = localStorage.getItem("islandId"); // this browser's own island

const statusEl = document.getElementById("status");
const tbody = document.getElementById("rows");
const emptyEl = document.getElementById("empty");

const POLL_MS = 5000;

if (!url || !key) {
  statusEl.textContent =
    "no Supabase credentials — set SUPABASE_URL + SUPABASE_ANON_KEY in localStorage (or src/config.js) and reload";
  statusEl.classList.add("warn");
} else {
  const base = url.replace(/\/+$/, "") + "/rest/v1";
  const headers = { apikey: key, Authorization: `Bearer ${key}` };

  // Preferred path: the island_summary view (schema.sql). Falls back to
  // aggregating raw checkpoints client-side if the view hasn't been created.
  async function fetchSummary() {
    let res = await fetch(`${base}/island_summary?order=last_seen.desc`, { headers });
    if (res.ok) return await res.json();
    if (res.status !== 404) throw new Error(`load ${res.status}`);
    res = await fetch(`${base}/checkpoints?order=created_at.desc&limit=2000`, { headers });
    if (!res.ok) throw new Error(`load ${res.status}`);
    return aggregate(await res.json());
  }

  // Collapse raw checkpoints (newest first) into one row per island.
  function aggregate(rows) {
    const by = new Map();
    for (const r of rows) {
      let e = by.get(r.island_id);
      if (!e) {
        e = {
          island_id: r.island_id,
          tick: r.tick,
          population: r.population,
          avg_energy: r.avg_energy,
          avg_age: r.avg_age,
          births: r.births,
          deaths: r.deaths,
          efficiency: r.efficiency,
          lineages: r.lineages,
          dominant_share: r.dominant_share,
          avg_mutation: r.avg_mutation,
          last_seen: r.created_at,
          first_seen: r.created_at,
          checkpoints: 0,
        };
        by.set(r.island_id, e);
      }
      e.first_seen = r.created_at; // iterating desc, so this walks earlier
      e.checkpoints++;
    }
    return [...by.values()].sort(
      (a, b) => new Date(b.last_seen) - new Date(a.last_seen)
    );
  }

  async function refresh() {
    try {
      const rows = await fetchSummary();
      render(rows);
      statusEl.textContent = `${rows.length} island${rows.length === 1 ? "" : "s"} · updated ${new Date().toLocaleTimeString()}`;
      statusEl.classList.remove("warn");
    } catch (e) {
      statusEl.textContent = "load error: " + (e.message || e);
      statusEl.classList.add("warn");
    }
  }

  refresh();
  setInterval(refresh, POLL_MS);
}

// --- Rendering -------------------------------------------------------------
function render(rows) {
  emptyEl.style.display = rows.length ? "none" : "block";
  tbody.innerHTML = rows.map(rowHtml).join("");
}

function rowHtml(r) {
  const mine = r.island_id === myIsland;
  return (
    `<tr class="${mine ? "mine" : ""}">` +
    `<td class="id">${esc(r.island_id)}${mine ? ' <span class="tag">you</span>' : ""}</td>` +
    `<td class="num">${fmt(r.tick, 0)}</td>` +
    `<td class="num">${fmt(r.population, 0)}</td>` +
    `<td class="num">${fmt(r.avg_energy, 1)}</td>` +
    `<td class="num">${fmt(r.avg_age, 0)}</td>` +
    `<td class="num">${fmt(r.births, 0)}</td>` +
    `<td class="num">${fmt(r.deaths, 0)}</td>` +
    `<td>${roiCell(r.efficiency)}</td>` +
    `<td class="num">${fmt(r.lineages, 0)}</td>` +
    `<td class="num">${pct(r.dominant_share)}</td>` +
    `<td class="num">${fmt(r.avg_mutation, 3)}</td>` +
    `<td class="num">${duration(r.first_seen, r.last_seen)}</td>` +
    `<td class="num">${ago(r.last_seen)}</td>` +
    `</tr>`
  );
}

// Energy ROI as a bar. ROI > 1 means a dish is banking more than it burns; the
// bar saturates at 2× so healthy dishes are easy to pick out at a glance.
function roiCell(v) {
  if (v == null || Number.isNaN(+v)) return '<span class="dim">—</span>';
  const roi = +v;
  const barPct = Math.max(0, Math.min(1, roi / 2)) * 100;
  const cls = roi >= 1 ? "good" : "";
  return (
    `<div class="bar ${cls}"><span style="width:${barPct.toFixed(0)}%"></span>` +
    `<em>${roi.toFixed(2)}×</em></div>`
  );
}

function pct(v) {
  return v == null || Number.isNaN(+v)
    ? '<span class="dim">—</span>'
    : `${(+v * 100).toFixed(0)}%`;
}

function fmt(v, dp) {
  return v == null || Number.isNaN(+v) ? '<span class="dim">—</span>' : (+v).toFixed(dp);
}

function duration(a, b) {
  if (!a || !b) return '<span class="dim">—</span>';
  const s = Math.max(0, (new Date(b) - new Date(a)) / 1000);
  if (s < 60) return `${s.toFixed(0)}s`;
  const m = s / 60;
  if (m < 60) return `${m.toFixed(1)}m`;
  const h = m / 60;
  if (h < 24) return `${h.toFixed(1)}h`;
  return `${(h / 24).toFixed(1)}d`;
}

function ago(t) {
  if (!t) return '<span class="dim">—</span>';
  const s = Math.max(0, (Date.now() - new Date(t)) / 1000);
  if (s < 60) return `${s.toFixed(0)}s ago`;
  if (s < 3600) return `${(s / 60).toFixed(0)}m ago`;
  if (s < 86400) return `${(s / 3600).toFixed(1)}h ago`;
  return `${(s / 86400).toFixed(1)}d ago`;
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])
  );
}
