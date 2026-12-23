-- "Add anyway": the user says a new application is separate from the ones it resembles. Records "keep both"
-- for each pair, so they are neither merged automatically nor listed under Possible duplicates.
-- Security definer because clients can't insert pairs; only the caller's own applications are accepted.
create function public.keep_both(p_app uuid, p_others uuid[]) returns void
language plpgsql security definer set search_path = '' as $$
declare v_user uuid := (select auth.uid());
begin
  if not exists (select 1 from public.applications where id = p_app and user_id = v_user) then
    raise exception 'Application not found';
  end if;
  insert into public.duplicate_pairs (user_id, app_a, app_b, status)
  select v_user, least(p_app, a.id), greatest(p_app, a.id), 'kept_both'
  from public.applications a
  where a.user_id = v_user and a.id = any (p_others) and a.id <> p_app
  on conflict (user_id, app_a, app_b) do update set status = 'kept_both';
end $$;
revoke all on function public.keep_both(uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.keep_both(uuid, uuid[]) to authenticated;
