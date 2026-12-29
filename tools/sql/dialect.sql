-- Dialect exercise: where the people, their progress and their words are kept. Run once in the Supabase SQL editor. Safe to run again.
--
-- One small key/value table. It replaces Netlify Blobs for this feature, because Blobs can serve a copy that is a minute old, and
-- the exercise needs each message to see exactly what the last one saved. Postgres always does.
-- Keys look like person/<code>, sample/<code>/<time>-<question>, audit/<time>. Phone numbers are never stored, only the salted code.
-- Row level security is on with no policies, so only AVA's server (the service role) can read or write it, never the public.
create table if not exists dialect_kv (
  key         text primary key,
  value       jsonb not null,
  updated_at  timestamptz not null default now()
);
create index if not exists dialect_kv_prefix on dialect_kv (key text_pattern_ops);
alter table dialect_kv enable row level security;
