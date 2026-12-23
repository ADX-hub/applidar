-- The backfill in 20261223000001 had no effect: the track_application trigger resets status_manual unless the
-- change is marked as the server's own. Same rule again, marked. Only this flag changes; no status, field or event does.
do $$
begin
  perform set_config('jobtrail.from_email', '1', true);
  update public.applications a set status_manual = true
  where not a.status_manual and exists (
    select 1 from (
      select e.source, e.event_type, e.details from public.application_events e
      where e.application_id = a.id and e.event_type <> 'note'
      order by e.event_at desc, e.created_at desc limit 1
    ) l
    where l.source = 'manual' and l.event_type = a.status and (a.status <> 'applied' or l.details = 'Status changed manually'));
  perform set_config('jobtrail.from_email', '', true);
end $$;
