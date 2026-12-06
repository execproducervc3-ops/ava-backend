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

-- Running tally per company, month (created, UTC) and lane: what the Entries list's month picker, its totals and the
-- stats read, so they cost a few dozen rows however many entries pile up. Kept exact by a trigger on every write.
create table if not exists public.gl_tally (
  company text not null,
  month   text not null,
  lane    text not null default '',
  n       integer not null default 0,
  lines   bigint not null default 0,
  changes bigint not null default 0,
  primary key (company, month, lane)
);
alter table public.gl_tally enable row level security;
revoke all on public.gl_tally from anon, authenticated;

create or replace function public.gl_tally_bump() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op in ('UPDATE', 'DELETE') then
    if tg_op = 'UPDATE' and new.company = old.company and new.created = old.created and coalesce(new.lane, '') = coalesce(old.lane, '')
       and new.lines = old.lines and new.changes = old.changes then return new; end if;
    update public.gl_tally set n = n - 1, lines = lines - old.lines, changes = changes - old.changes
      where company = old.company and month = to_char(old.created at time zone 'UTC', 'YYYY-MM') and lane = coalesce(old.lane, '');
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    insert into public.gl_tally (company, month, lane, n, lines, changes)
      values (new.company, to_char(new.created at time zone 'UTC', 'YYYY-MM'), coalesce(new.lane, ''), 1, new.lines, new.changes)
      on conflict (company, month, lane) do update set n = public.gl_tally.n + 1, lines = public.gl_tally.lines + excluded.lines, changes = public.gl_tally.changes + excluded.changes;
  end if;
  return coalesce(new, old);
end $$;
drop trigger if exists gl_entry_tally on public.gl_entry;
create trigger gl_entry_tally after insert or update or delete on public.gl_entry for each row execute function public.gl_tally_bump();

-- Rebuilds the tally from the entries (run after every full copy, as a safety net; it should never have drifted).
create or replace function public.gl_tally_rebuild() returns integer language plpgsql set search_path = '' as $$
declare k integer;
begin
  lock table public.gl_entry in share row exclusive mode;   -- no writes while it's rebuilt
  delete from public.gl_tally;
  insert into public.gl_tally (company, month, lane, n, lines, changes)
    select company, to_char(created at time zone 'UTC', 'YYYY-MM'), coalesce(lane, ''), count(*), sum(lines), sum(changes) from public.gl_entry group by 1, 2, 3;
  get diagnostics k = row_count; return k;
end $$;
revoke all on function public.gl_tally_rebuild() from anon, authenticated, public;
revoke all on function public.gl_tally_bump() from anon, authenticated, public;
