-- Daily maintenance: Recently deleted is emptied after 30 days, and applications without a reply get
-- "No response" (also done after every sync). Same job name, so this replaces the round-1 cleanup job.
select cron.schedule('jobtrail-cleanup', '0 2 * * *', $$
  delete from public.oauth_states where expires_at < now();
  delete from public.sync_runs where started_at < now() - interval '90 days';
  select public.purge_deleted();
  select public.mark_no_response(null);
$$);
