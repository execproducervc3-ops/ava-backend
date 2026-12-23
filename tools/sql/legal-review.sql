-- Review decisions for AVA's legal guides, made in the admin "Legal" tab.
-- Run once in the Supabase SQL editor. Safe to run again.
--
-- The guides themselves ship with the code (netlify/functions/legal-data/entries.json). This table only records your decision
-- on top of them: approved (AVA may use it), held (sent for lawyer review, AVA does not use it) or suspended (taken offline).
-- Until it exists, AVA uses each guide's own "reviewed" flag in the file, so nothing breaks if this is run late.
create table if not exists legal_review (
  entry_id    text primary key,                       -- the guide's id in entries.json, e.g. g-driving-licence
  status      text not null check (status in ('approved', 'held', 'suspended')),
  note        text,
  reviewed_at timestamptz not null default now()
);

-- Only the server (service role) reads and writes this table.
alter table legal_review enable row level security;
