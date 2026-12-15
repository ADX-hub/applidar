-- Daily scheduled sync. Not run by the local tests (pg_cron, pg_net and Vault exist only on Supabase).
create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Generated inside the database; nobody needs to see or copy it.
select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'cron_secret', 'Authenticates pg_cron to scheduled-sync');

create function public.check_cron_secret(p_secret text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from vault.decrypted_secrets where name = 'cron_secret' and decrypted_secret = p_secret)
$$;

-- One request per connected user, so each gets its own function time limit.
-- Needs the Vault entry 'project_url' (set once by `npm run setup:project`).
create function public.run_daily_sync() returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_url text := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url');
  v_secret text := (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret');
begin
  if v_url is null then raise exception 'Vault secret project_url is not set'; end if;
  perform net.http_post(
    url := v_url || '/functions/v1/scheduled-sync',
    headers := jsonb_build_object('content-type', 'application/json', 'x-cron-secret', v_secret),
    body := jsonb_build_object('user_id', user_id),
    timeout_milliseconds := 10000
  ) from public.google_connections where status = 'active';
end $$;

revoke all on function public.check_cron_secret(text), public.run_daily_sync() from public, anon, authenticated;
grant execute on function public.check_cron_secret(text) to service_role;

select cron.schedule('jobtrail-daily-sync', '30 1 * * *', 'select public.run_daily_sync()'); -- 07:00 IST
select cron.schedule('jobtrail-cleanup', '0 2 * * *', $$
  delete from public.oauth_states where expires_at < now();
  delete from public.sync_runs where started_at < now() - interval '90 days';
$$);
