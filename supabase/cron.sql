-- Schedule for the video sync. Adds only; changes no existing table, row or job.
create extension if not exists pg_net;

-- Random token, made and kept inside Vault. Nobody has to see or copy it.
do $$ begin
  if not exists (select 1 from vault.secrets where name = 'learnix_cron_token') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'learnix_cron_token');
  end if;
end $$;

-- The Vercel function asks this "is the token right?". Only the service key may call it.
create or replace function public.check_cron_token(given text)
returns boolean language sql stable security definer set search_path = ''
as $$ select exists (select 1 from vault.decrypted_secrets where name = 'learnix_cron_token' and decrypted_secret = given) $$;
revoke all on function public.check_cron_token(text) from public, anon, authenticated;
grant execute on function public.check_cron_token(text) to service_role;

-- pg_cron runs in UTC. IST = UTC + 5:30.
-- Every hour at :10 -> new videos
select cron.schedule('learnix-new-videos', '10 * * * *', $$
  select net.http_get(url := 'https://raftaar-sync.vercel.app/api/cron?mode=new',
    headers := jsonb_build_object('Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'learnix_cron_token')),
    timeout_milliseconds := 60000) $$);
-- 00:00 IST -> newest 100 + oldest 100 per channel, subscribers, views, likes
select cron.schedule('learnix-night-refresh', '30 18 * * *', $$
  select net.http_get(url := 'https://raftaar-sync.vercel.app/api/cron?mode=night',
    headers := jsonb_build_object('Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'learnix_cron_token')),
    timeout_milliseconds := 60000) $$);
-- 00:30-05:25 IST, every 5 minutes -> full sync of channels that are due (about once a week each)
select cron.schedule('learnix-full-sync', '*/5 19-23 * * *', $$
  select net.http_get(url := 'https://raftaar-sync.vercel.app/api/cron',
    headers := jsonb_build_object('Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'learnix_cron_token')),
    timeout_milliseconds := 60000) $$);
