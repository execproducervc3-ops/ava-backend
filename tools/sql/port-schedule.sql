-- Port schedule: the cruise ship calls published by the Port Authority's PortCall page (svgpa.portcall.com),
-- a log of what changed between pulls, and the latest "in port" and daily movement lists.
-- Run once in the Supabase SQL editor. Safe to run again.
create table if not exists port_cruise_visits (
  reservation_id  bigint primary key,                 -- PortCall's own id for the booking: the same call keeps it when its time or berth changes
  port_call_id    bigint,
  vessel          text not null,
  arrival         timestamptz not null,
  departure       timestamptz,
  berth           text,                               -- Cruise Pier North, Bequia Cruise 1, Mayreau Cruise Anch 1 ...
  last_port       text,
  length_m        numeric,
  expected_guests integer,                            -- the ship's capacity, not the number who come ashore
  status          integer not null default 1,         -- 0 Requested, 1 Booked, 3 Conflicted (the page's own labels)
  first_seen      timestamptz not null default now(),
  last_seen       timestamptz not null default now(),
  removed_at      timestamptz                         -- set when the call disappears from the published list before it happened
);
create index if not exists port_cruise_visits_arrival_idx on port_cruise_visits (arrival);

create table if not exists port_changes (
  id              bigserial primary key,
  seen_at         timestamptz not null default now(),
  kind            text not null,                      -- new | removed | status | time | berth | guests | vessel
  reservation_id  bigint,
  vessel          text,
  arrival         timestamptz,
  berth           text,
  before          jsonb,
  after           jsonb,
  note            text
);
create index if not exists port_changes_seen_idx on port_changes (seen_at desc);

create table if not exists port_snapshots (
  key             text primary key,                   -- inport | movements:YYYY-MM-DD | last_run
  data            jsonb not null,
  fetched_at      timestamptz not null default now()
);

alter table port_cruise_visits enable row level security;
alter table port_changes enable row level security;
alter table port_snapshots enable row level security;
