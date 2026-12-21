-- Phone numbers for public bodies and essential services (police stations, clinics, ministries, Customs, utilities).
-- Run once in the Supabase SQL editor. Safe to run again.
--
-- After running it, open the admin page, go to the "Phone numbers" tab and press "Load the starter numbers"
-- (155 numbers from the Government's public service directory). Until then AVA answers from the same
-- numbers bundled with its code, so nothing breaks if this is run late.
create table if not exists public_services (
  id          text primary key,                       -- ps001... for the starter numbers; x... for ones added in the admin tab
  name        text not null,
  location    text,
  island      text not null default 'Saint Vincent',
  phone       text not null,                          -- as printed, may hold several numbers or extensions
  category    text not null,                          -- Emergency, Police, Fire, Health, Government, Customs and tax, Immigration, Airport, Port, Utility
  note        text,
  aliases     text[] not null default '{}',           -- other words people use: nemo, tax, passport, clinic ...
  status      text not null default 'active',         -- active | hidden
  checked     text not null default 'to_check',       -- to_check | verified | wrong  (wrong is never shown by AVA)
  checked_at  timestamptz,
  source      text not null default 'government directory',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists public_services_status_idx on public_services (status);

-- Only the server (service role) reads and writes this table.
alter table public_services enable row level security;
