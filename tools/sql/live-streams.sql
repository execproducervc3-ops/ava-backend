-- Live streams: channels AVA watches, and the streams found (live now, coming up, and past replays).
-- Run once in the Supabase SQL editor. Safe to run again.
--
-- YOUTUBE_API_KEY (optional, a free YouTube Data API v3 key) in Netlify turns on live / upcoming / finished detection.
-- Without it AVA reads each channel's public feed instead: recent videos are listed, but not marked live. Adding streams by hand always works.
create table if not exists stream_channels (
  id              uuid primary key default gen_random_uuid(),
  name            text not null,
  platform        text not null default 'youtube',
  handle          text,                                -- @VC3TV
  channel_id      text,                                -- UC... (filled in automatically from the handle)
  auto_publish    boolean not null default true,       -- true: streams found here show in AVA straight away; false: wait for approval
  active          boolean not null default true,
  last_checked_at timestamptz,
  last_status     text,
  last_error      text,
  created_at      timestamptz not null default now()
);
create unique index if not exists stream_channels_handle_idx on stream_channels (platform, lower(handle)) where handle is not null;
create unique index if not exists stream_channels_chid_idx on stream_channels (platform, channel_id) where channel_id is not null;

create table if not exists live_streams (
  id            uuid primary key default gen_random_uuid(),
  title         text not null,
  description   text,
  url           text not null unique,                  -- the link people open (a replay link after the stream ends)
  platform      text not null default 'youtube',       -- youtube | facebook | other
  channel_name  text,
  channel_ref   uuid references stream_channels(id) on delete set null,
  video_id      text,
  thumbnail     text,
  live_state    text not null default 'upcoming',      -- live | upcoming | ended
  starts_at     timestamptz,
  ends_at       timestamptz,
  status        text not null default 'published',     -- published | pending | hidden
  source        text not null default 'admin',         -- youtube-watch | admin | telegram
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists live_streams_state_idx on live_streams (status, live_state, starts_at desc);

alter table stream_channels enable row level security;
alter table live_streams enable row level security;

-- The first channels to watch (VC3TV's channel id is filled in by the first check).
insert into stream_channels (name, platform, handle, channel_id, auto_publish) values
  ('VC3TV', 'youtube', '@VC3TV', 'UC63ykv_AymNwunhYTlk3W4w', true),
  ('APISVG', 'youtube', '@APISVG', 'UCnSUlj13EVE449biHplmLlw', true)
on conflict do nothing;

-- If VC3TV was added before its channel id was known:
update stream_channels set channel_id = 'UC63ykv_AymNwunhYTlk3W4w' where lower(handle) = '@vc3tv' and channel_id is null;
