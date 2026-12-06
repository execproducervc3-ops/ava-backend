-- Green Lane entries database (Supabase project "Green Lane"). Entries and batches move here from Netlify Blobs;
-- document images stay in Blobs. One row per entry; the top-level columns are what the Entries list filters,
-- sorts and searches on (the same fields the Blobs index keys carried); `data` is the whole entry as before.
create schema if not exists extensions;
create extension if not exists pg_trgm with schema extensions;

create table if not exists public.gl_entry (
  company      text not null,                 -- the company's slug ('main' for Green Lane's own owner)
  id           text not null,
  created      timestamptz not null,
  updated      timestamptz not null,
  status       text not null default 'draft',
  code         text not null default '',      -- 'query' while a Customs query is open
  lane         text,
  total        double precision,              -- exactly the engine's figure (as Blobs kept it)
  lines        integer not null default 0,
  changes      integer not null default 0,
  importer     text not null default '',
  supplier     text not null default '',
  invoice      text not null default '',
  waybill      text not null default '',
  batch_name   text not null default '',
  batch_id     text,
  invoice_keys text[] not null default '{}',  -- invoice numbers, normalised, for "already on another entry"
  search       text not null default '',      -- lower-cased text the list's search box matches
  data         json not null,                 -- json, not jsonb: kept exactly as saved, key order included
  primary key (company, id)
);
create index if not exists gl_entry_updated      on public.gl_entry (company, updated desc, id desc);
create index if not exists gl_entry_created      on public.gl_entry (company, created);
create index if not exists gl_entry_status       on public.gl_entry (company, status);
create index if not exists gl_entry_batch        on public.gl_entry (company, batch_id);
create index if not exists gl_entry_invoice_keys on public.gl_entry using gin (invoice_keys);
create index if not exists gl_entry_search       on public.gl_entry using gin (search extensions.gin_trgm_ops);

create table if not exists public.gl_batch (
  company text not null,
  id      text not null,
  created timestamptz not null,
  updated timestamptz not null,
  data    json not null,
  primary key (company, id)
);
create index if not exists gl_batch_updated on public.gl_batch (company, updated desc);

-- Only the Green Lane server (connecting as the table owner) reads or writes these. The public API keys get nothing.
alter table public.gl_entry enable row level security;
alter table public.gl_batch enable row level security;
revoke all on public.gl_entry, public.gl_batch from anon, authenticated;
