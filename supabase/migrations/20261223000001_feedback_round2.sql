-- Feedback round 2: duplicate detection and merging, a "Why?" reason on automatic status changes,
-- a no-response status, stars, per-user platforms, and Recently deleted (soft delete, restorable for 30 days).

-- ---------- Statuses and ledger results ----------
alter table public.applications drop constraint applications_status_check;
alter table public.applications add constraint applications_status_check check (status in
  ('applied', 'shortlisted', 'assessment', 'interview', 'offer', 'rejected', 'position_closed', 'withdrawn', 'no_response'));
alter table public.application_events drop constraint application_events_event_type_check;
alter table public.application_events add constraint application_events_event_type_check check (event_type in
  ('applied', 'acknowledged', 'shortlisted', 'assessment', 'interview', 'offer', 'rejected', 'position_closed', 'withdrawn',
   'no_response', 'note'));
alter table public.processed_messages drop constraint processed_messages_result_check;
alter table public.processed_messages add constraint processed_messages_result_check check (result in
  ('pending', 'pending_ai', 'job_related', 'ignored', 'needs_review', 'failed', 'deleted_by_user'));

-- ---------- New columns ----------
alter table public.applications
  add column starred boolean not null default false,
  add column status_manual boolean not null default false,  -- the user set the current status; only the server writes it
  add column deleted_at timestamptz;                         -- in Recently deleted since then
create index on public.applications (user_id) where deleted_at is not null;

-- Which rule or AI decision set the status, with the few words that triggered it. Never the email body.
alter table public.application_events add column reason text check (length(reason) <= 200);

alter table public.profiles
  add column auto_merge boolean not null default true,
  add column no_response_days int not null default 30 check (no_response_days between 7 and 365);
grant update (auto_merge, no_response_days) on public.profiles to authenticated;

-- ---------- Platforms ("Applied through"), per user ----------
create table public.platforms (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (length(name) between 1 and 50 and name = btrim(name)),
  aliases text[] not null default '{}',   -- earlier or merged names, lowercase: emails detected under them map here
  hidden boolean not null default false,
  is_new boolean not null default false,  -- found by the parser and not yet confirmed by the user
  created_at timestamptz not null default now()
);
create unique index platforms_user_name on public.platforms (user_id, lower(name));
alter table public.platforms enable row level security;
grant select, insert (name, hidden), update (hidden, is_new) on public.platforms to authenticated;
grant select, insert, update, delete on public.platforms to service_role;
create policy own_all on public.platforms for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- ---------- Possible duplicates ----------
create table public.duplicate_pairs (
  user_id uuid not null references auth.users (id) on delete cascade,
  app_a uuid not null,
  app_b uuid not null,
  status text not null default 'open' check (status in ('open', 'kept_both')),
  reason text check (length(reason) <= 200),
  created_at timestamptz not null default now(),
  primary key (user_id, app_a, app_b),
  check (app_a < app_b),
  foreign key (app_a, user_id) references public.applications (id, user_id) on delete cascade,
  foreign key (app_b, user_id) references public.applications (id, user_id) on delete cascade
);
alter table public.duplicate_pairs enable row level security;
grant select, update (status) on public.duplicate_pairs to authenticated;
grant select, insert, update, delete on public.duplicate_pairs to service_role;
create policy own_all on public.duplicate_pairs for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- ---------- Default platforms ----------
create function public.seed_platforms(p_user uuid) returns void
language sql set search_path = '' as $$
  insert into public.platforms (user_id, name)
  select p_user, n from unnest(array['LinkedIn', 'Naukri', 'Indeed', 'HiRist', 'Wellfound', 'Instahyre', 'Foundit',
    'Company website', 'TavoLingo', 'Referral', 'Other']) n
  on conflict do nothing
$$;

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (user_id) values (new.id);
  perform public.seed_platforms(new.id);
  return new;
end $$;

-- The platform name to store for one the parser detected: the user's own name for it, else the name itself,
-- added to the user's list as "new".
create function public.map_platform(p_user uuid, p_name text) returns text
language plpgsql set search_path = '' as $$
declare
  v_in text := left(nullif(btrim(p_name), ''), 50);
  v text;
begin
  if v_in is null then return null; end if;
  select name into v from public.platforms
  where user_id = p_user and (lower(name) = lower(v_in) or lower(v_in) = any (aliases))
  order by lower(name) = lower(v_in) desc limit 1;
  if v is null then
    v := v_in;
    insert into public.platforms (user_id, name, is_new) values (p_user, v, true) on conflict do nothing;
  end if;
  return v;
end $$;

-- ---------- Manual edits: status and platform ----------
create or replace function public.mark_manual_insert() returns trigger
language plpgsql set search_path = '' as $$
begin
  if coalesce(current_setting('jobtrail.from_email', true), '') <> '1' then
    new.user_edited := array(select f from unnest(public.tracked_fields()) f where to_jsonb(new) ->> f is not null);
    new.status_manual := new.status <> 'applied';
  else
    new.status_manual := false;
  end if;
  return new;
end $$;

create or replace function public.track_application() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_old jsonb := to_jsonb(old);
  v_new jsonb := to_jsonb(new);
  f text;
begin
  new.updated_at := now();
  if coalesce(current_setting('jobtrail.from_email', true), '') <> '1' then
    -- Only the server adds to these; a client can't clear them.
    new.user_edited := old.user_edited;
    new.status_manual := old.status_manual;
    foreach f in array public.tracked_fields() loop
      if v_new -> f is distinct from v_old -> f and not f = any (new.user_edited) then
        new.user_edited := new.user_edited || f;
      end if;
    end loop;
    if new.status is distinct from old.status then
      new.status_at := now();
      new.status_manual := true;
      insert into public.application_events (user_id, application_id, event_type, details)
      values (new.user_id, new.id, new.status, 'Status changed manually');
    end if;
    if new.platform is distinct from old.platform then
      insert into public.application_events (user_id, application_id, event_type, details)
      values (new.user_id, new.id, 'note', format('Platform changed from %s to %s', old.platform, new.platform));
    end if;
  end if;
  return new;
end $$;

-- Existing applications whose current status the user set by hand.
update public.applications a set status_manual = true
where exists (
  select 1 from (
    select e.source, e.event_type, e.details from public.application_events e
    where e.application_id = a.id and e.event_type <> 'note'
    order by e.event_at desc, e.created_at desc limit 1
  ) l
  where l.source = 'manual' and l.event_type = a.status and (a.status <> 'applied' or l.details = 'Status changed manually'));

-- ---------- Recently deleted ----------
-- Deleting (or moving to Recently deleted) marks the application's emails "deleted by user", so neither a
-- sync nor a re-scan imports them again. An email that also backs another live application is left alone.
-- Restoring puts them back.
create function public.on_application_removed() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid;
  v_id uuid;
begin
  if tg_op = 'DELETE' then v_user := old.user_id; v_id := old.id;
  else v_user := new.user_id; v_id := new.id;
  end if;
  if tg_op = 'DELETE' or new.deleted_at is not null then
    update public.processed_messages m set result = 'deleted_by_user', rescan = false
    where m.user_id = v_user
      and m.gmail_message_id in (select e.gmail_message_id from public.application_events e
                                 where e.application_id = v_id and e.gmail_message_id is not null)
      and not exists (select 1 from public.application_events e2 join public.applications a2 on a2.id = e2.application_id
                      where e2.user_id = v_user and e2.gmail_message_id = m.gmail_message_id
                        and a2.id <> v_id and a2.deleted_at is null);
    delete from public.duplicate_pairs where user_id = v_user and status = 'open' and v_id in (app_a, app_b);
  else
    update public.processed_messages m set result = 'job_related'
    where m.user_id = v_user and m.result = 'deleted_by_user'
      and m.gmail_message_id in (select e.gmail_message_id from public.application_events e
                                 where e.application_id = v_id and e.gmail_message_id is not null);
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
create trigger application_removed before delete on public.applications
  for each row execute function public.on_application_removed();
create trigger application_trashed after update of deleted_at on public.applications
  for each row when (old.deleted_at is distinct from new.deleted_at) execute function public.on_application_removed();

-- Run daily: Recently deleted keeps applications for 30 days.
create function public.purge_deleted() returns int
language sql set search_path = '' as $$
  with gone as (delete from public.applications where deleted_at < now() - interval '30 days' returning 1)
  select count(*)::int from gone
$$;

-- ---------- Duplicate detection ----------
-- Lowercase, accents and punctuation gone, & = and. "Data Engineer - Search Tools" = "Data Engineer-Search Tools".
-- Kept identical to base() in supabase/functions/_shared/match.ts.
create function public.norm_text(p text) returns text
language sql immutable set search_path = '' as $$
  select btrim(regexp_replace(replace(lower(normalize(coalesce(p, ''), NFKD)), '&', ' and '), '[^[:alnum:]]+', ' ', 'g'))
$$;

-- Company names without legal and generic suffixes. Kept identical to normCompany() in match.ts.
create function public.norm_company(p text) returns text
language sql immutable set search_path = '' as $$
  select coalesce(nullif(btrim(regexp_replace(regexp_replace(public.norm_text(p),
    '\m(inc|llc|llp|ltd|limited|pvt|private|pte|gmbh|corp|corporation|co|company|plc|technologies|technology|solutions|india)\M',
    '', 'g'), '\s+', ' ', 'g')), ''), public.norm_text(p))
$$;

-- "Copperleaf" and "Copperleaf Consulting Services": one name starts the other, word by word.
create function public.same_company(x text, y text) returns boolean
language sql immutable set search_path = '' as $$
  select x = y or (length(x) >= 3 and y like x || ' %') or (length(y) >= 3 and x like y || ' %')
$$;

-- "Business Analyst" and "Business Analyst Data": every word of the shorter title (at least two) is in the other.
create function public.similar_titles(x text, y text) returns boolean
language sql immutable set search_path = '' as $$
  select x <> '' and y <> '' and (
    (string_to_array(y, ' ') @> string_to_array(x, ' ') and cardinality(string_to_array(x, ' ')) >= 2) or
    (string_to_array(x, ' ') @> string_to_array(y, ' ') and cardinality(string_to_array(y, ' ')) >= 2))
$$;

-- Which status survives a merge: 1 = the first, 2 = the second. Kept identical to mergedStatus() in src/lib/merge.ts.
-- A status the user set wins unless the other one is newer. A closed status (rejected, closed, withdrawn) or
-- equal progress: the newest wins. Otherwise the further step wins, so a late duplicate confirmation never
-- moves an interview back to applied.
create function public.merge_status(a_status text, a_at timestamptz, a_manual boolean,
                                    b_status text, b_at timestamptz, b_manual boolean) returns int
language plpgsql immutable set search_path = '' as $$
declare
  ranks constant jsonb := '{"applied":1,"no_response":1,"shortlisted":2,"assessment":3,"interview":4,"offer":5}';
begin
  if a_manual and a_at >= b_at then return 1; end if;
  if b_manual and b_at >= a_at then return 2; end if;
  if not (ranks ? a_status and ranks ? b_status) or (ranks ->> a_status) = (ranks ->> b_status) then
    return case when a_at >= b_at then 1 else 2 end;
  end if;
  return case when (ranks ->> a_status)::int > (ranks ->> b_status)::int then 1 else 2 end;
end $$;

-- Pairs of live applications that may be one. keep_id is the earlier one. auto = merge without asking (rule 2/3).
create function public.duplicate_candidates(p_user uuid)
returns table (keep_id uuid, drop_id uuid, auto boolean, reason text)
language sql stable set search_path = '' as $$
  with a as (
    select id, applied_at, platform, lower(platform) lp, requisition_id, job_url, coalesce(length(notes), 0) nl,
           public.norm_company(company) c, public.norm_text(job_title) t
    from public.applications where user_id = p_user and deleted_at is null
  ), p as (
    select x.id x_id, y.id y_id, x.platform xp, y.platform yp, x.t xt, y.t yt,
           (x.lp = y.lp or x.lp = 'other' or y.lp = 'other') same_platform, x.nl + y.nl <= 9998 notes_fit,
           y.applied_at - x.applied_at <= interval '180 days' near,
           (x.requisition_id is not null and x.requisition_id = y.requisition_id)
             or (x.job_url is not null and x.job_url = y.job_url) same_id
    from a x join a y on (x.applied_at, x.id) < (y.applied_at, y.id) and public.same_company(x.c, y.c)
    where not exists (select 1 from public.duplicate_pairs d
                      where d.user_id = p_user and d.status = 'kept_both'
                        and d.app_a = least(x.id, y.id) and d.app_b = greatest(x.id, y.id))
  )
  select x_id, y_id,
    notes_fit and case when same_id then xt = '' or yt = '' or xt = yt or public.similar_titles(xt, yt)
                       else xt = yt and same_platform and near end,
    case when same_id then 'Same company and requisition ID or job link'
         when xt = yt and same_platform and near then 'Same company, job title and platform'
         when xt = yt and same_platform then 'Same company, job title and platform, but applied more than 180 days apart'
         when xt = yt then left(format('Same company and job title, applied through %s and %s', xp, yp), 200)
         else 'Same company, similar job title' end
  from p
  where same_id or (xt <> '' and (xt = yt or public.similar_titles(xt, yt)))
$$;

-- One field of a merge: a value the user typed beats one read from an email, then the kept row beats the other.
create function public.merge_pick(p_field text, k_edited text[], d_edited text[], k_value text, d_value text) returns text
language sql immutable set search_path = '' as $$
  select case when p_field = any (d_edited) and not p_field = any (k_edited) then coalesce(d_value, k_value)
              else coalesce(k_value, d_value) end
$$;

-- Combines two applications into p_keep. All events of both are kept. With p_reason (automatic merge) the fields
-- are combined by the rules only; without it (the user merged) p_fields holds what the user chose, and those
-- count as the user's edits.
create function public.merge_core(p_user uuid, p_keep uuid, p_drop uuid, p_fields jsonb, p_reason text) returns void
language plpgsql set search_path = '' as $$
declare
  k public.applications;
  d public.applications;
  w public.applications;  -- whose status survives
  m public.applications;  -- the result
  v_lost text;            -- values the user typed on d that the result doesn't show
begin
  if p_keep = p_drop then raise exception 'Cannot merge an application with itself'; end if;
  select * into strict k from public.applications where id = p_keep and user_id = p_user and deleted_at is null for update;
  select * into strict d from public.applications where id = p_drop and user_id = p_user and deleted_at is null for update;
  if length(k.notes) + length(d.notes) + 2 > 10000 then
    raise exception 'The notes of both applications are too long to combine';
  end if;
  w := case when public.merge_status(k.status, k.status_at, k.status_manual, d.status, d.status_at, d.status_manual) = 1
            then k else d end;

  perform set_config('jobtrail.from_email', '1', true);
  update public.application_events set application_id = k.id where user_id = p_user and application_id = d.id;
  update public.applications set
    company = public.merge_pick('company', k.user_edited, d.user_edited, k.company, d.company),
    job_title = public.merge_pick('job_title', k.user_edited, d.user_edited, k.job_title, d.job_title),
    platform = case when lower(k.platform) = 'other' then d.platform when lower(d.platform) = 'other' then k.platform
                    else public.merge_pick('platform', k.user_edited, d.user_edited, k.platform, d.platform) end,
    ats = coalesce(k.ats, d.ats),
    location = public.merge_pick('location', k.user_edited, d.user_edited, k.location, d.location),
    work_mode = public.merge_pick('work_mode', k.user_edited, d.user_edited, k.work_mode, d.work_mode),
    job_url = public.merge_pick('job_url', k.user_edited, d.user_edited, k.job_url, d.job_url),
    requisition_id = public.merge_pick('requisition_id', k.user_edited, d.user_edited, k.requisition_id, d.requisition_id),
    recruiter_name = public.merge_pick('recruiter_name', k.user_edited, d.user_edited, k.recruiter_name, d.recruiter_name),
    recruiter_email = public.merge_pick('recruiter_email', k.user_edited, d.user_edited, k.recruiter_email, d.recruiter_email),
    next_action_date = public.merge_pick('next_action_date', k.user_edited, d.user_edited, k.next_action_date::text, d.next_action_date::text)::date,
    notes = case when k.notes is null then d.notes when d.notes is null then k.notes
                 else k.notes || E'\n\n' || d.notes end,
    applied_at = least(k.applied_at, d.applied_at),
    status = w.status, status_at = w.status_at, status_manual = w.status_manual,
    confidence = greatest(k.confidence, d.confidence),
    starred = k.starred or d.starred,
    needs_review = k.needs_review or d.needs_review,
    user_edited = array(select distinct f from unnest(k.user_edited || d.user_edited) f)
  where id = k.id returning * into m;
  -- Not shown any more, but still in the history. (Its applied date is in the text below.)
  select string_agg(format('%s: %s', replace(f, '_', ' '), to_jsonb(d) ->> f), '; ') into v_lost
  from unnest(d.user_edited) f
  where f not in ('notes', 'applied_at') and to_jsonb(d) ->> f is distinct from to_jsonb(m) ->> f and to_jsonb(d) ->> f is not null;
  -- "Keep both" answers about d now apply to k.
  insert into public.duplicate_pairs (user_id, app_a, app_b, status, reason)
  select p_user, least(k.id, x.other), greatest(k.id, x.other), 'kept_both', x.reason
  from (select case when app_a = d.id then app_b else app_a end other, reason from public.duplicate_pairs
        where user_id = p_user and status = 'kept_both' and d.id in (app_a, app_b)) x
  where x.other <> k.id
  on conflict (user_id, app_a, app_b) do update set status = 'kept_both';
  insert into public.application_events (user_id, application_id, event_type, details, source, reason)
  values (p_user, k.id, 'note',
          left(format('%s %s%s (%s, applied %s)', case when p_reason is null then 'Merged by you with' else 'Merged automatically with' end,
                      d.company, coalesce(' · ' || d.job_title, ''), d.platform, to_char(d.applied_at, 'FMDD Mon YYYY'))
               || coalesce('. You had entered ' || v_lost, ''), 2000),
          case when p_reason is null then 'manual' else 'rules' end, p_reason);
  delete from public.applications where id = d.id;  -- nothing is lost: its events now belong to k
  perform set_config('jobtrail.from_email', '', true);

  if p_reason is null and p_fields <> '{}'::jsonb then
    -- Normal update: the trigger records what the user changed as their edits.
    update public.applications set
      company = coalesce(nullif(btrim(p_fields ->> 'company'), ''), company),
      job_title = case when p_fields ? 'job_title' then nullif(btrim(p_fields ->> 'job_title'), '') else job_title end,
      platform = coalesce(nullif(btrim(p_fields ->> 'platform'), ''), platform),
      status = coalesce(p_fields ->> 'status', status),
      applied_at = coalesce((p_fields ->> 'applied_at')::timestamptz, applied_at)
    where id = k.id;
  end if;
end $$;

-- Merges exact matches (unless the user turned that off) and lists the rest as possible duplicates.
-- Pairs that no longer match are dropped; "keep both" answers are kept. Returns the number merged.
create function public.detect_duplicates(p_user uuid) returns int
language plpgsql set search_path = '' as $$
declare
  v_auto boolean := coalesce((select auto_merge from public.profiles where user_id = p_user), true);
  c record;
  n int := 0;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 0));
  if v_auto then
    loop
      select * into c from public.duplicate_candidates(p_user) x where x.auto order by x.keep_id, x.drop_id limit 1;
      exit when not found or n >= 500;
      perform public.merge_core(p_user, c.keep_id, c.drop_id, '{}'::jsonb, c.reason);
      n := n + 1;
    end loop;
  end if;
  delete from public.duplicate_pairs d where d.user_id = p_user and d.status = 'open'
    and not exists (select 1 from public.duplicate_candidates(p_user) x
                    where least(x.keep_id, x.drop_id) = d.app_a and greatest(x.keep_id, x.drop_id) = d.app_b);
  insert into public.duplicate_pairs (user_id, app_a, app_b, reason)
  select p_user, least(keep_id, drop_id), greatest(keep_id, drop_id), reason from public.duplicate_candidates(p_user)
  on conflict (user_id, app_a, app_b) do update set reason = excluded.reason where public.duplicate_pairs.status = 'open';
  return n;
end $$;

-- ---------- No response ----------
-- Applied, no email for N days (the user's setting), status not set by hand: "No response". Returns how many.
create function public.mark_no_response(p_user uuid) returns int
language plpgsql set search_path = '' as $$
declare
  r record;
  n int := 0;
begin
  perform set_config('jobtrail.from_email', '1', true);
  for r in
    select a.id, a.user_id, p.no_response_days days, x.last
    from public.applications a
    join public.profiles p on p.user_id = a.user_id
    cross join lateral (select greatest(a.applied_at, (select max(e.event_at) from public.application_events e
                                                        where e.application_id = a.id and e.event_type <> 'note')) last) x
    where (p_user is null or a.user_id = p_user) and a.deleted_at is null and a.status = 'applied' and not a.status_manual
      and x.last < now() - make_interval(days => p.no_response_days)
  loop
    update public.applications set status = 'no_response', status_at = r.last + make_interval(days => r.days) where id = r.id;
    insert into public.application_events (user_id, application_id, event_type, event_at, source, reason)
    values (r.user_id, r.id, 'no_response', r.last + make_interval(days => r.days), 'rules', format('No reply for %s days', r.days));
    n := n + 1;
  end loop;
  perform set_config('jobtrail.from_email', '', true);
  return n;
end $$;

-- After every sync and re-scan.
create function public.maintain_applications(p_user uuid) returns jsonb
language plpgsql set search_path = '' as $$
begin
  return jsonb_build_object('merged', public.detect_duplicates(p_user), 'no_response', public.mark_no_response(p_user));
end $$;

-- ---------- Client actions (security definer: each checks the caller owns the rows) ----------
create function public.merge_applications(p_keep uuid, p_drop uuid, p_fields jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_user uuid := (select auth.uid());
begin
  if v_user is null then raise exception 'Not signed in'; end if;
  perform pg_advisory_xact_lock(hashtextextended(v_user::text, 0));
  perform public.merge_core(v_user, p_keep, p_drop, coalesce(p_fields, '{}'::jsonb), null);
  return p_keep;
end $$;

create function public.check_duplicates() returns int
language plpgsql security definer set search_path = '' as $$
declare v_user uuid := (select auth.uid());
begin
  if v_user is null then raise exception 'Not signed in'; end if;
  return public.detect_duplicates(v_user);
end $$;

-- Renaming moves every application to the new name. The old name is kept as an alias, so emails
-- detected under it get the new name too. Not marked as a user edit: a re-scan maps it the same way.
create function public.rename_platform(p_id uuid, p_name text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
  v public.platforms;
  v_new text := btrim(p_name);
begin
  select * into strict v from public.platforms where id = p_id and user_id = v_user for update;
  if lower(v.name) = 'other' then raise exception 'Other cannot be renamed'; end if;
  perform set_config('jobtrail.from_email', '1', true);
  update public.applications set platform = v_new where user_id = v_user and lower(platform) = lower(v.name);
  update public.platforms set name = v_new, is_new = false,
    aliases = array(select distinct x from unnest(aliases || lower(v.name)) x where x <> lower(v_new))
  where id = p_id;
  perform set_config('jobtrail.from_email', '', true);
end $$;

-- Deleting moves its applications to another platform (default Other), which also takes over its names.
create function public.delete_platform(p_id uuid, p_move_to text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
  v public.platforms;
  t public.platforms;
begin
  select * into strict v from public.platforms where id = p_id and user_id = v_user for update;
  if lower(v.name) = 'other' then raise exception 'Other cannot be deleted'; end if;
  select * into t from public.platforms where user_id = v_user and lower(name) = lower(btrim(coalesce(p_move_to, 'Other')));
  if not found or t.id = v.id then raise exception 'Choose another platform for its applications'; end if;
  perform set_config('jobtrail.from_email', '1', true);
  update public.applications set platform = t.name where user_id = v_user and lower(platform) = lower(v.name);
  update public.platforms set aliases = array(select distinct x from unnest(aliases || v.aliases || lower(v.name)) x)
  where id = t.id;
  delete from public.platforms where id = v.id;
  perform set_config('jobtrail.from_email', '', true);
end $$;

-- ---------- Saving one email ----------
-- As in round 1, plus: the "Why?" reason, the user's platform names, the no-response status, and
-- applications in Recently deleted, which are never brought back by an email or a re-scan.
create or replace function public.record_email_event(
  p_user uuid, p_message_id text, p_thread_id text, p_event_at timestamptz,
  p_application_id uuid, p_data jsonb, p_source text, p_hold boolean,
  p_part int default 0, p_rfc822 text default null, p_rescan boolean default false
) returns uuid
language plpgsql set search_path = '' as $$
declare
  v_app public.applications;
  v_event public.application_events;
  v_type text := p_data ->> 'event_type';
  v_status text := case when p_data ->> 'event_type' = 'acknowledged' then 'applied' else p_data ->> 'event_type' end;
  v_id uuid := p_application_id;
  v_changed boolean := true;   -- the email says something new about the status
  v_origin boolean := false;   -- this email created the application
  v_move boolean := false;
  v_flag boolean := p_hold;
  v_revive boolean := false;   -- an email after "no response"
  v_over boolean;
  v_platform text;
  v_reason text := left(nullif(btrim(p_data ->> 'reason'), ''), 200);
  ranks constant jsonb := '{"applied":1,"shortlisted":2,"assessment":3,"interview":4,"offer":5}';
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 0));
  select * into v_event from public.application_events
  where user_id = p_user and gmail_message_id = p_message_id and part = p_part;
  if found then
    if not p_rescan then return null; end if;
    v_id := v_event.application_id;
    if exists (select 1 from public.applications where id = v_id and deleted_at is not null) then return v_id; end if;
    v_changed := v_event.event_type is distinct from v_type;
    v_flag := p_hold and v_changed;
    v_origin := not exists (
      select 1 from public.application_events e
      where e.application_id = v_id and e.gmail_message_id is not null
        and (e.event_at, e.id) < (v_event.event_at, v_event.id));
  end if;
  perform set_config('jobtrail.from_email', '1', true);
  v_platform := public.map_platform(p_user, p_data ->> 'platform');

  if v_id is null then
    insert into public.applications
      (user_id, company, job_title, location, work_mode, platform, ats, applied_at, status, status_at,
       job_url, requisition_id, recruiter_name, recruiter_email, confidence, needs_review)
    values
      (p_user, p_data ->> 'company', p_data ->> 'job_title', p_data ->> 'location', p_data ->> 'work_mode',
       coalesce(v_platform, 'Other'), p_data ->> 'ats', p_event_at,
       case when p_hold then 'applied' else v_status end, p_event_at,
       p_data ->> 'job_url', p_data ->> 'requisition_id', p_data ->> 'recruiter_name',
       p_data ->> 'recruiter_email', (p_data ->> 'confidence')::real, p_hold)
    returning id into v_id;
  else
    select * into strict v_app from public.applications where id = v_id and user_id = p_user for update;
    if v_app.deleted_at is not null then
      -- A new email about an application in Recently deleted: kept there, out of sight, never re-imported.
      insert into public.application_events
        (user_id, application_id, event_type, event_at, source, gmail_message_id, gmail_thread_id, part, rfc822_message_id, reason)
      values (p_user, v_id, v_type, p_event_at, p_source, p_message_id, p_thread_id, p_part, p_rfc822, v_reason);
      update public.processed_messages set result = 'deleted_by_user', processed_at = now(), rescan = false
      where user_id = p_user and gmail_message_id = p_message_id;
      perform set_config('jobtrail.from_email', '', true);
      return v_id;
    end if;
    if v_app.status = 'no_response' then
      v_revive := true;
      v_app.status := 'applied';
      v_app.status_at := '-infinity';
    end if;
    if v_changed and not p_hold then
      if v_type in ('rejected', 'position_closed') then
        v_move := p_event_at >= v_app.status_at and v_app.status <> v_type;
      elsif ranks ? v_type and v_type <> 'applied' then
        if v_app.status in ('rejected', 'position_closed', 'withdrawn') then
          v_flag := p_event_at >= v_app.status_at;  -- contradicts a closed application: ask the user
        else
          v_move := (ranks ->> v_type)::int > (ranks ->> v_app.status)::int;
        end if;
      elsif v_revive and v_status = 'applied' then
        v_move := true;
      end if;
    end if;
    v_over := p_rescan and v_origin;
    update public.applications set
      company = public.pick('company', user_edited, v_over, company, p_data ->> 'company'),
      job_title = public.pick('job_title', user_edited, v_over, job_title, p_data ->> 'job_title'),
      location = public.pick('location', user_edited, v_over, location, p_data ->> 'location'),
      work_mode = public.pick('work_mode', user_edited, v_over, work_mode, p_data ->> 'work_mode'),
      job_url = public.pick('job_url', user_edited, v_over, job_url, p_data ->> 'job_url'),
      requisition_id = public.pick('requisition_id', user_edited, v_over, requisition_id, p_data ->> 'requisition_id'),
      recruiter_name = public.pick('recruiter_name', user_edited, v_over, recruiter_name, p_data ->> 'recruiter_name'),
      recruiter_email = public.pick('recruiter_email', user_edited, v_over, recruiter_email, p_data ->> 'recruiter_email'),
      platform = case when v_over and not 'platform' = any (user_edited) then coalesce(v_platform, platform) else platform end,
      ats = case when v_over then coalesce(p_data ->> 'ats', ats) else coalesce(ats, p_data ->> 'ats') end,
      applied_at = case when 'applied_at' = any (user_edited) then applied_at else least(applied_at, p_event_at) end,
      status = case when v_move then v_status else status end,
      status_at = case when v_move then p_event_at else status_at end,
      status_manual = case when v_move then false else status_manual end,
      needs_review = needs_review or v_flag
    where id = v_id;
  end if;

  if v_event.id is null then
    insert into public.application_events
      (user_id, application_id, event_type, event_at, details, source, gmail_message_id, gmail_thread_id, part, rfc822_message_id, reason)
    values (p_user, v_id, v_type, p_event_at,
            case when p_hold then 'Needs review: status not changed automatically' end,
            p_source, p_message_id, p_thread_id, p_part, p_rfc822, v_reason);
  else
    update public.application_events set
      event_type = case when v_event.event_type = 'note' and v_event.source = 'manual' then event_type else v_type end,
      source = case when v_event.source = 'manual' then source else p_source end,
      reason = case when v_event.source = 'manual' then reason else coalesce(v_reason, reason) end,
      rfc822_message_id = coalesce(p_rfc822, rfc822_message_id)
    where id = v_event.id;
  end if;

  update public.processed_messages set result = 'job_related', processed_at = now(), rfc822_message_id = coalesce(p_rfc822, rfc822_message_id)
  where user_id = p_user and gmail_message_id = p_message_id;
  perform set_config('jobtrail.from_email', '', true);
  return v_id;
end $$;

-- ---------- Grants ----------
revoke all on function
  public.seed_platforms(uuid), public.map_platform(uuid, text), public.on_application_removed(), public.purge_deleted(),
  public.norm_text(text), public.norm_company(text), public.same_company(text, text), public.similar_titles(text, text),
  public.merge_status(text, timestamptz, boolean, text, timestamptz, boolean), public.duplicate_candidates(uuid),
  public.merge_pick(text, text[], text[], text, text), public.merge_core(uuid, uuid, uuid, jsonb, text), public.detect_duplicates(uuid), public.mark_no_response(uuid),
  public.maintain_applications(uuid), public.merge_applications(uuid, uuid, jsonb), public.check_duplicates(),
  public.rename_platform(uuid, text), public.delete_platform(uuid, text)
  from public, anon, authenticated;
grant execute on function public.merge_applications(uuid, uuid, jsonb), public.check_duplicates(),
  public.rename_platform(uuid, text), public.delete_platform(uuid, text) to authenticated;
grant execute on function
  public.map_platform(uuid, text), public.norm_text(text), public.norm_company(text), public.same_company(text, text),
  public.similar_titles(text, text), public.merge_status(text, timestamptz, boolean, text, timestamptz, boolean),
  public.duplicate_candidates(uuid), public.merge_pick(text, text[], text[], text, text), public.merge_core(uuid, uuid, uuid, jsonb, text), public.detect_duplicates(uuid),
  public.mark_no_response(uuid), public.maintain_applications(uuid)
  to service_role;

-- ---------- One-time pass over existing data ----------
select public.seed_platforms(user_id) from public.profiles;
insert into public.platforms (user_id, name)
select distinct user_id, platform from public.applications on conflict do nothing;
select public.detect_duplicates(user_id) from public.profiles;
