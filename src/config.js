// Supabase credentials for persistence (Milestone 1+).
//
// The anon key is a PUBLIC client key — it is safe to ship in a static site;
// access is governed by Row Level Security policies in Supabase, not by hiding
// the key. See supabase/schema.sql.
//
// Two ways to set these, checked in this order by main.js:
//   1. localStorage (handy for testing without editing files):
//        localStorage.setItem('SUPABASE_URL', 'https://xxxx.supabase.co')
//        localStorage.setItem('SUPABASE_ANON_KEY', 'eyJhbGci...')
//   2. The constants below.
//
// Leave both empty to run with persistence disabled (the sim still works).
export const SUPABASE_URL = "";
export const SUPABASE_ANON_KEY = "";
