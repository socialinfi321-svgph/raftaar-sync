-- Adds only one empty column. Empty = all videos of the channel, as before.
alter table public.sync_channels add column if not exists min_published_at timestamptz;
