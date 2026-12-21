-- Street View tours (e.g. a walk through Kingstown): a tour is an ordered list of stops. Run once in the Supabase SQL editor. Safe to run again.
--
-- Also add GOOGLE_MAPS_BROWSER_KEY in Netlify: a Google Maps key restricted to your website and to the Maps JavaScript API
-- (this is a different key from the server-side Places key). Without it the tour page lists the stops with plain Street View links.
create table if not exists tours (
  id          uuid primary key default gen_random_uuid(),
  slug        text not null unique,                 -- the page is askvincy.com/tour/<slug>
  title       text not null,
  description text,
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);
create table if not exists tour_stops (
  id         uuid primary key default gen_random_uuid(),
  tour_id    uuid not null references tours(id) on delete cascade,
  position   integer not null default 0,
  name       text not null,
  lat        double precision not null,
  lng        double precision not null,
  heading    double precision,                      -- which way the camera faces on arrival (0 to 359); empty = towards the next stop
  pitch      double precision,
  story      text,
  created_at timestamptz not null default now()
);
create index if not exists tour_stops_tour_idx on tour_stops (tour_id, position);
alter table tours enable row level security;
alter table tour_stops enable row level security;

insert into tours (slug, title, description) values
  ('kingstown', 'Kingstown walking tour', 'A street-level walk through the capital, stop by stop, with the story of each place.')
on conflict (slug) do nothing;
