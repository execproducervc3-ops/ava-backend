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

-- ---------- Barrel register (packages): the sender lists a package's contents before it ships, the shipper checks and
-- seals it, Customs sees the list before the ship lands. Postgres only (no Blobs copy): it is shared across companies.
-- Same rule as above: only the Green Lane server reads or writes; the public API keys get nothing.
create table if not exists public.gl_package (
  id          text primary key,                -- 6 characters from ALPH, shown as GL-XXX-XXX
  kind        text not null default 'barrel',  -- barrel, box, bag, ...
  status      text not null default 'registered', -- registered, checked, sealed, manifested, arrived, released
  sender      jsonb not null,                  -- name, phone, email, country, shipper (as the sender typed it)
  receiver    jsonb not null,                  -- name, phone, address, port (the importer on the C.20)
  marks       text not null default '',
  photo       boolean not null default false,  -- the photo itself is kept in Blobs (pkgphoto/<id>)
  shipper     text,                            -- the Green Lane company that checked it (set on its first scan)
  checked_by  text,
  checked_at  timestamptz,
  weight_lb   numeric,
  seal        text,
  sailing_id  text,
  waybill     text,                            -- house waybill, once on a sailing
  shed        text,                            -- location of goods, added by the barrel agency at degroupage
  exam        boolean not null default false,  -- flagged by Customs for examination
  receiver_key text not null default '',       -- upper-cased name, letters and digits only, for name matching
  created     timestamptz not null default now(),
  updated     timestamptz not null default now()
);
create index if not exists gl_package_waybill  on public.gl_package (waybill);
create index if not exists gl_package_receiver on public.gl_package (receiver_key);
create index if not exists gl_package_shipper  on public.gl_package (shipper, status, updated desc);
create index if not exists gl_package_sailing  on public.gl_package (sailing_id);

create table if not exists public.gl_package_item (
  package_id text not null references public.gl_package(id) on delete cascade,
  n          integer not null,                 -- line order
  item       text not null,
  qty        numeric,
  unit       text not null default 'each',
  value_usd  numeric,
  tariff     text,                             -- heading suggested from the item list; Customs confirms
  added_by   text not null default 'sender',   -- 'sender', or 'shipper' for an item the shipper found
  seen       boolean not null default false,   -- ticked by the shipper
  primary key (package_id, n)
);

create table if not exists public.gl_sailing (
  id         text primary key,
  company    text not null,                    -- the shipper company
  vessel     text not null default '',
  voyage     text not null default '',
  container  text not null default '',
  sails      date,
  load_port  text not null default '',
  disch_port text not null default '',
  created    timestamptz not null default now()
);
create index if not exists gl_sailing_company on public.gl_sailing (company, created desc);

-- who did what: registered, checked, sealed, scanned, matched, exam flags, exports. Never edited.
create table if not exists public.gl_package_event (
  id         bigint generated always as identity primary key,
  package_id text not null references public.gl_package(id) on delete cascade,
  at         timestamptz not null default now(),
  who        text not null,
  company    text,
  action     text not null,
  data       jsonb
);
create index if not exists gl_package_event_pkg on public.gl_package_event (package_id, at);

-- added: the weight check (barrel weight against its contents list), and a sailing's master bill and customs office
alter table public.gl_package add column if not exists weight_check jsonb;
alter table public.gl_sailing add column if not exists master_bol text not null default '';
alter table public.gl_sailing add column if not exists office text not null default 'VCKTN';
alter table public.gl_sailing add column if not exists updated timestamptz not null default now();

alter table public.gl_package enable row level security;
alter table public.gl_package_item enable row level security;
alter table public.gl_sailing enable row level security;
alter table public.gl_package_event enable row level security;
revoke all on public.gl_package, public.gl_package_item, public.gl_sailing, public.gl_package_event from anon, authenticated;
