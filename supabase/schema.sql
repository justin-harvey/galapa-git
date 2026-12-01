-- Field Sim — Supabase schema (Milestone 1 persistence; M3/M4 migrant pool).
-- Paste into the Supabase SQL editor and run. Safe to re-run (idempotent).
--
-- Security model: the anon key is public. Access is controlled by the RLS
-- policies below. For this demo they allow anyone to read and append; tighten
-- them (auth, per-island write, rate limits) for Milestone 5.

-- ---------------------------------------------------------------------------
-- Checkpoints: one row per island per save, with a population summary and the
-- top genomes needed to restore the island.
-- ---------------------------------------------------------------------------
create table if not exists public.checkpoints (
  id         bigint generated always as identity primary key,
  island_id  text        not null,
  tick       integer     not null,
  population  integer     not null,
  avg_energy real        not null,
  avg_age    real        not null,
  births     integer     not null,
  deaths     integer     not null,
  complexity real,                  -- M2: spatial-complexity score in [0,1] (legacy)
  efficiency real,                  -- M2: mean energy ROI (gained / spent)
  lineages   integer,               -- M2: surviving lineage diversity
  dominant_share real,              -- M2: living share of the dominant lineage
  avg_mutation real,                -- M2: mean evolved (heritable) mutation rate
  mean_cluster_size real,           -- M4: mean body size (particles / bodies)
  max_cluster_size integer,         -- M4: largest body
  multicell_share real,             -- M4: living share in multicellular bodies
  seed       bigint,
  cfg        jsonb,                 -- world config, so a restore reproduces it
  elites     jsonb       not null,  -- array of serialized genomes
  created_at timestamptz not null default now()
);

-- M2: add metric columns to pre-existing checkpoints tables (idempotent).
alter table public.checkpoints add column if not exists complexity     real;
alter table public.checkpoints add column if not exists efficiency     real;
alter table public.checkpoints add column if not exists lineages       integer;
alter table public.checkpoints add column if not exists dominant_share real;
alter table public.checkpoints add column if not exists avg_mutation   real;
-- M4: multicellularity observables (idempotent).
alter table public.checkpoints add column if not exists mean_cluster_size real;
alter table public.checkpoints add column if not exists max_cluster_size  integer;
alter table public.checkpoints add column if not exists multicell_share   real;

create index if not exists checkpoints_island_time
  on public.checkpoints (island_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Migrant pool (Milestone 3/4): elite genomes an island publishes for others.
-- ---------------------------------------------------------------------------
create table if not exists public.migrants (
  id         bigint generated always as identity primary key,
  island_id  text        not null, -- the SOURCE island
  genome     jsonb       not null,
  created_at timestamptz not null default now()
);

create index if not exists migrants_time on public.migrants (created_at desc);

-- ---------------------------------------------------------------------------
-- Champion hall of fame: the DURABLE, ranked record of revealed-champion
-- genomes (one row per published champion), with the observables selection
-- revealed about each (ROI, energy, age, lineage dominance). The migrant pool
-- above is a transient trickle for cross-pollination; this table is the
-- permanent preservation + leaderboard. `genome` is the full serialized net so
-- a champion is reproducible on its own; `cfg`/`seed` reproduce its home world.
-- ---------------------------------------------------------------------------
create table if not exists public.champions (
  id             bigint generated always as identity primary key,
  island_id      text        not null,
  tick           integer     not null,
  lineage        bigint,
  energy         real,
  age            real,
  roi            real,                 -- revealed lifetime energy ROI (ranking key)
  lineage_size   integer,
  dominant_share real,
  params         integer,
  hue            real,
  mutation_rate  real,
  seed           bigint,
  cfg            jsonb,
  genome         jsonb       not null,
  created_at     timestamptz not null default now()
);

create index if not exists champions_roi  on public.champions (roi desc nulls last);
create index if not exists champions_time on public.champions (created_at desc);

-- Leaderboard view the dashboard can read directly: strongest preserved
-- genomes first (highest revealed ROI), carrying enough provenance to tell
-- which dish and tick produced each.
create or replace view public.champion_leaderboard as
select island_id, tick, lineage, energy, age, roi, lineage_size,
       dominant_share, params, hue, mutation_rate, seed, created_at
from public.champions
order by roi desc nulls last, energy desc nulls last;

-- ---------------------------------------------------------------------------
-- Island summary view (Milestone 2 dashboard): one row per island carrying its
-- LATEST metrics joined to its lifespan (first/last checkpoint + count). The
-- dashboard reads this directly; it also has a client-side fallback that
-- aggregates raw checkpoints if this view is absent.
-- ---------------------------------------------------------------------------
create or replace view public.island_summary as
with latest as (
  select distinct on (island_id)
    island_id, tick, population, avg_energy, avg_age,
    births, deaths, efficiency, lineages, dominant_share, avg_mutation,
    mean_cluster_size, max_cluster_size, multicell_share,
    seed, created_at
  from public.checkpoints
  order by island_id, created_at desc
),
span as (
  select island_id,
         min(created_at) as first_seen,
         max(created_at) as last_seen,
         count(*)        as checkpoints
  from public.checkpoints
  group by island_id
)
select
  l.island_id, l.tick, l.population, l.avg_energy, l.avg_age,
  l.births, l.deaths, l.efficiency, l.lineages, l.dominant_share,
  l.avg_mutation, l.mean_cluster_size, l.max_cluster_size, l.multicell_share,
  l.seed,
  s.first_seen, s.last_seen, s.checkpoints
from latest l
join span s using (island_id);

-- ---------------------------------------------------------------------------
-- Grants + Row Level Security
-- ---------------------------------------------------------------------------
grant usage on schema public to anon;
grant select, insert on public.checkpoints to anon;
grant select, insert on public.migrants to anon;
grant select, insert on public.champions to anon;
grant select on public.island_summary to anon;
grant select on public.champion_leaderboard to anon;

alter table public.checkpoints enable row level security;
alter table public.migrants enable row level security;
alter table public.champions enable row level security;

drop policy if exists "anon read checkpoints"   on public.checkpoints;
drop policy if exists "anon insert checkpoints" on public.checkpoints;
drop policy if exists "anon read migrants"      on public.migrants;
drop policy if exists "anon insert migrants"    on public.migrants;
drop policy if exists "anon read champions"     on public.champions;
drop policy if exists "anon insert champions"   on public.champions;

create policy "anon read checkpoints"   on public.checkpoints for select to anon using (true);
create policy "anon insert checkpoints" on public.checkpoints for insert to anon with check (true);
create policy "anon read migrants"      on public.migrants    for select to anon using (true);
create policy "anon insert migrants"    on public.migrants    for insert to anon with check (true);
create policy "anon read champions"     on public.champions   for select to anon using (true);
create policy "anon insert champions"   on public.champions   for insert to anon with check (true);
