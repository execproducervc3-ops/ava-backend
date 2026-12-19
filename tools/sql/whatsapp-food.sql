-- AVA on WhatsApp: "I'm hungry" flow. Run once in the Supabase SQL editor. Safe to run again.
--
-- 1. Opening hours for restaurants, set by the owner with "/menu hours Mon-Sat 8am-10pm, Sun closed".
--    Stored as { "mon": [[480,1320]], ..., "sun": [] } (minutes after midnight; a close past 1440 runs into the next day).
--    Until a place has hours, AVA lists it last as "hours not confirmed" and never as Featured.
alter table directory_listings add column if not exists opening_hours jsonb;

-- 2. The paid, labelled Featured spot. listing_id is text so this works whatever type directory_listings.id is.
create table if not exists featured_food_slots (
  id          uuid primary key default gen_random_uuid(),
  listing_id  text not null,
  active      boolean not null default true,
  starts_on   date,
  ends_on     date,
  note        text,
  created_at  timestamptz not null default now()
);

-- 3. How often each slot was shown and picked, per day.
create table if not exists featured_food_impressions (
  slot_id  uuid not null references featured_food_slots(id) on delete cascade,
  day      date not null,
  shown    integer not null default 0,
  picked   integer not null default 0,
  primary key (slot_id, day)
);

-- Only the server (service role) touches these. No public access.
alter table featured_food_slots enable row level security;
alter table featured_food_impressions enable row level security;

create or replace function bump_featured_food(p_slot uuid, p_day date, p_shown integer, p_picked integer)
returns void language sql security definer set search_path = public as $$
  insert into featured_food_impressions (slot_id, day, shown, picked) values (p_slot, p_day, p_shown, p_picked)
  on conflict (slot_id, day) do update
    set shown = featured_food_impressions.shown + excluded.shown,
        picked = featured_food_impressions.picked + excluded.picked;
$$;
revoke all on function bump_featured_food(uuid, date, integer, integer) from public, anon, authenticated;
grant execute on function bump_featured_food(uuid, date, integer, integer) to service_role;
