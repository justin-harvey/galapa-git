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
export const SUPABASE_URL = "https://cgttggypfzmravfjpwoo.supabase.co";
export const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImNndHRnZ3lwZnptcmF2Zmpwd29vIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYwNTU5NzYsImV4cCI6MjExMTYzMTk3Nn0.Drui45eMZ5RURFna4c_QFe8eGelZfr7U9EUcDhwl9ys";
