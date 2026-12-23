-- Feedback round 3, part 2: what the AI is used for.
--   unclear = only emails the rules can't read (as before, the default)
--   fill    = also fills missing or low-confidence fields of applications
--   check   = re-reads the emails behind every application and only writes suggestions
-- Adds columns with defaults and one empty table. No existing application, event or email row changes its content.

alter table public.profiles
  add column ai_mode text not null default 'unclear' check (ai_mode in ('unclear', 'fill', 'check')),
  add column ai_check_total int;  -- size of the last "check everything", for the progress display; server only
grant update (ai_mode) on public.profiles to authenticated;

alter table public.processed_messages
  add column ai_task text check (ai_task in ('fill', 'check')),  -- waiting to be read by the AI for this
  add column ai_read boolean not null default false;             -- the AI already filled what it could from this email
create index on public.processed_messages (user_id, gmail_message_id) where ai_task is not null;

-- ---------- Suggested changes ----------
create table public.ai_suggestions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  application_id uuid not null,
  field text not null check (field in ('company', 'job_title', 'platform', 'location', 'work_mode',
                                       'requisition_id', 'recruiter_name', 'recruiter_email', 'status')),
  current_value text,                                   -- what the application held when this was suggested
  suggested_value text not null check (length(suggested_value) between 1 and 320),
  confidence real not null,
  reason text check (length(reason) <= 200),
  gmail_message_id text not null,
  rfc822_message_id text,
  email_at timestamptz not null,
  status text not null default 'open' check (status in ('open', 'rejected')),  -- rejected ones are never suggested again
  created_at timestamptz not null default now(),
  foreign key (application_id, user_id) references public.applications (id, user_id) on delete cascade
);
create unique index ai_suggestions_one_open on public.ai_suggestions (application_id, field) where status = 'open';
create index on public.ai_suggestions (user_id, status);
alter table public.ai_suggestions enable row level security;
-- Read only for the user: accepting and rejecting go through resolve_suggestions().
revoke all on public.ai_suggestions from anon, authenticated;
grant select on public.ai_suggestions to authenticated;
grant select, insert, update, delete on public.ai_suggestions to service_role;
create policy own_select on public.ai_suggestions for select to authenticated using ((select auth.uid()) = user_id);

-- A suggestion is about the value it saw. When that changes, the user types the field, or the application is
-- deleted, the suggestion goes.
create function public.drop_stale_suggestions() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.ai_suggestions s
  where s.application_id = new.id and s.status = 'open'
    and (new.deleted_at is not null or s.field = any (new.user_edited) or (s.field = 'status' and new.status_manual)
         or to_jsonb(new) ->> s.field is distinct from s.current_value);
  return null;
end $$;
create trigger drop_stale_suggestions after update on public.applications
  for each row execute function public.drop_stale_suggestions();

-- ---------- Which emails to read ----------
-- Missing title or platform, or an unclear result the user hasn't confirmed. Fields the user typed (or cleared) are not gaps.
create function public.has_gaps(a public.applications) returns boolean
language sql immutable set search_path = '' as $$
  select a.deleted_at is null and (
    (a.job_title is null and not 'job_title' = any (a.user_edited))
    or (lower(a.platform) = 'other' and not 'platform' = any (a.user_edited))
    or (a.confidence < 0.7 and a.needs_review))
$$;

-- The emails behind every live application.
create function public.ai_check_messages(p_user uuid) returns setof text
language sql stable set search_path = '' as $$
  select m.gmail_message_id from public.processed_messages m
  where m.user_id = p_user and m.result = 'job_related' and exists (
    select 1 from public.application_events e join public.applications a on a.id = e.application_id
    where e.user_id = p_user and e.gmail_message_id = m.gmail_message_id and a.deleted_at is null)
$$;

-- For the estimate before "check everything".
create function public.ai_check_size() returns int
language sql stable security definer set search_path = '' as $$
  select count(*)::int from public.ai_check_messages((select auth.uid()))
$$;

-- Queues emails for the user's mode and drops tasks of another mode, so changing the mode stops a running check.
-- p_check starts "check everything".
create function public.queue_ai_tasks(p_user uuid, p_check boolean default false) returns void
language plpgsql set search_path = '' as $$
declare
  v_mode text := (select ai_mode from public.profiles where user_id = p_user);
  n int;
begin
  update public.processed_messages set ai_task = null
  where user_id = p_user and ai_task is not null and (ai_task <> v_mode or result <> 'job_related');
  if v_mode = 'check' and p_check then
    update public.processed_messages set ai_task = 'check', attempts = 0
    where user_id = p_user and gmail_message_id in (select public.ai_check_messages(p_user));
    get diagnostics n = row_count;
    update public.profiles set ai_check_total = n where user_id = p_user;
  elsif v_mode = 'fill' then
    update public.processed_messages m set ai_task = 'fill', attempts = 0
    where m.user_id = p_user and m.result = 'job_related' and m.ai_task is null and not m.ai_read and exists (
      select 1 from public.application_events e join public.applications a on a.id = e.application_id
      where e.user_id = p_user and e.gmail_message_id = m.gmail_message_id and public.has_gaps(a));
  end if;
end $$;

-- The user's own name for a platform in their list, or null. Unlike map_platform() it never adds one.
create function public.known_platform(p_user uuid, p_name text) returns text
language sql stable set search_path = '' as $$
  select name from public.platforms
  where user_id = p_user and (lower(name) = lower(btrim(p_name)) or lower(btrim(p_name)) = any (aliases))
  order by lower(name) = lower(btrim(p_name)) desc limit 1
$$;

-- ---------- Mode "fill" ----------
-- Uses one validated AI answer to fill the applications this email belongs to: only empty fields, and company and
-- title when the application is an unconfirmed low-confidence one. Never a field the user typed, never the status.
create function public.ai_fill(p_user uuid, p_message_id text, p_data jsonb) returns int
language plpgsql set search_path = '' as $$
declare
  a public.applications;
  b public.applications;
  v_sure real := (p_data ->> 'confidence')::real;
  v_platform text := public.known_platform(p_user, p_data ->> 'platform');
  v_several boolean;  -- one email about several roles: the AI's single title and ID can't be assigned
  v_low boolean;
  v_filled text;
  n int := 0;
begin
  if v_sure is null or v_sure < 0.7 or (select ai_mode from public.profiles where user_id = p_user) <> 'fill' then return 0; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 0));
  v_several := (select count(*) > 1 from public.application_events where user_id = p_user and gmail_message_id = p_message_id);
  for a in
    select x.* from public.applications x
    where x.user_id = p_user and public.has_gaps(x) and x.id in
      (select application_id from public.application_events where user_id = p_user and gmail_message_id = p_message_id)
    for update
  loop
    v_low := coalesce(a.confidence < 0.7 and a.needs_review, false);
    b := a;
    b.company := public.pick('company', a.user_edited, v_low, a.company, p_data ->> 'company');
    b.location := public.pick('location', a.user_edited, false, a.location, p_data ->> 'location');
    b.work_mode := public.pick('work_mode', a.user_edited, false, a.work_mode, p_data ->> 'work_mode');
    b.recruiter_name := public.pick('recruiter_name', a.user_edited, false, a.recruiter_name, p_data ->> 'recruiter_name');
    b.recruiter_email := public.pick('recruiter_email', a.user_edited, false, a.recruiter_email, p_data ->> 'recruiter_email');
    if not v_several then
      b.job_title := public.pick('job_title', a.user_edited, v_low, a.job_title, p_data ->> 'job_title');
      b.requisition_id := public.pick('requisition_id', a.user_edited, false, a.requisition_id, p_data ->> 'requisition_id');
    end if;
    if lower(a.platform) = 'other' and not 'platform' = any (a.user_edited) then b.platform := coalesce(v_platform, a.platform); end if;
    if v_low then b.confidence := v_sure; end if;
    continue when b is not distinct from a;
    perform set_config('jobtrail.from_email', '1', true);
    update public.applications set
      company = b.company, job_title = b.job_title, platform = b.platform, location = b.location, work_mode = b.work_mode,
      requisition_id = b.requisition_id, recruiter_name = b.recruiter_name, recruiter_email = b.recruiter_email, confidence = b.confidence
    where id = a.id;
    select string_agg(format('%s: %s', replace(f, '_', ' '), to_jsonb(b) ->> f), '; ') into v_filled
    from unnest(public.tracked_fields()) f where to_jsonb(b) ->> f is distinct from to_jsonb(a) ->> f;
    if v_filled is not null then
      insert into public.application_events (user_id, application_id, event_type, details, source)
      values (p_user, a.id, 'note', left('Filled in by AI: ' || v_filled, 2000), 'ai');
      n := n + 1;
    end if;
    perform set_config('jobtrail.from_email', '', true);
  end loop;
  -- Applications that are complete now need no further emails read.
  update public.processed_messages m set ai_task = null
  where m.user_id = p_user and m.ai_task = 'fill' and not exists (
    select 1 from public.application_events e join public.applications x on x.id = e.application_id
    where e.user_id = p_user and e.gmail_message_id = m.gmail_message_id and public.has_gaps(x));
  return n;
end $$;

-- ---------- Mode "check" ----------
-- Compares one validated AI answer with what is saved and writes suggestions. Changes nothing else.
-- An answer "not about an application" gives no suggestion: that could only mean deleting it.
create function public.ai_suggest(p_user uuid, p_message_id text, p_data jsonb, p_reason text) returns int
language plpgsql set search_path = '' as $$
declare
  r record;
  a public.applications;
  f text;
  v_old text;
  v_new text;
  v_ai text := case when p_data ->> 'event_type' = 'acknowledged' then 'applied' else p_data ->> 'event_type' end;
  v_read text;       -- the status the saved history has for this email
  v_origin boolean;  -- the application's first email
  v_latest boolean;  -- its last one
  v_several boolean;
  v_sure real := (p_data ->> 'confidence')::real;
  n int := 0;
  ranks constant jsonb := '{"no_response":1,"applied":1,"shortlisted":2,"assessment":3,"interview":4,"offer":5}';
begin
  if v_sure is null or v_sure < 0.7 or (select ai_mode from public.profiles where user_id = p_user) <> 'check' then return 0; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 0));
  v_several := (select count(*) > 1 from public.application_events where user_id = p_user and gmail_message_id = p_message_id);
  for r in select * from public.application_events where user_id = p_user and gmail_message_id = p_message_id loop
    select * into a from public.applications where id = r.application_id and user_id = p_user and deleted_at is null;
    continue when not found;
    v_read := case when r.event_type = 'acknowledged' then 'applied' else r.event_type end;
    v_origin := not exists (select 1 from public.application_events e where e.application_id = a.id
                              and e.gmail_message_id is not null and (e.event_at, e.id) < (r.event_at, r.id));
    v_latest := not exists (select 1 from public.application_events e where e.application_id = a.id
                              and e.gmail_message_id is not null and e.event_type <> 'note' and e.event_at > r.event_at);
    foreach f in array array['company', 'job_title', 'platform', 'location', 'work_mode', 'requisition_id',
                             'recruiter_name', 'recruiter_email', 'status'] loop
      continue when f = any (a.user_edited) or (v_several and f in ('job_title', 'requisition_id'));
      v_old := to_jsonb(a) ->> f;
      v_new := case f when 'status' then v_ai when 'platform' then public.known_platform(p_user, p_data ->> 'platform')
                      else nullif(p_data ->> f, '') end;
      continue when v_new is null or v_new = v_old;
      if f = 'status' then
        -- Only when the AI reads this email differently from what is saved for it, and that matters now.
        continue when a.status_manual or v_read = 'note' or v_ai = v_read or not (
          coalesce((ranks ->> v_ai)::int > (ranks ->> a.status)::int, false)
          or (v_latest and (a.status in (v_read, 'no_response') or v_ai in ('rejected', 'position_closed'))));
      elsif f = 'company' then
        continue when public.same_company(public.norm_company(v_old), public.norm_company(v_new));
      elsif f = 'platform' then
        -- Later emails often come from the company itself; only the first one shows where the user applied.
        continue when lower(v_new) = 'other' or not (v_origin or lower(v_old) = 'other');
      elsif f in ('recruiter_name', 'recruiter_email') then
        continue when v_old is not null;  -- several people may write about one application
      else
        continue when v_old is not null and public.norm_text(v_old) = public.norm_text(v_new);
      end if;
      continue when exists (select 1 from public.ai_suggestions s where s.application_id = a.id and s.field = f
                              and s.status = 'rejected' and lower(s.suggested_value) = lower(v_new));
      insert into public.ai_suggestions as s (user_id, application_id, field, current_value, suggested_value, confidence, reason,
                                              gmail_message_id, rfc822_message_id, email_at)
      values (p_user, a.id, f, v_old, v_new, v_sure, left(p_reason, 200), p_message_id, r.rfc822_message_id, r.event_at)
      on conflict (application_id, field) where status = 'open' do update set
        current_value = excluded.current_value, suggested_value = excluded.suggested_value, confidence = excluded.confidence,
        reason = excluded.reason, gmail_message_id = excluded.gmail_message_id, rfc822_message_id = excluded.rfc822_message_id,
        email_at = excluded.email_at
      where excluded.confidence >= s.confidence;
      if found then n := n + 1; end if;
    end loop;
  end loop;
  return n;
end $$;

-- ---------- Accept / Reject ----------
-- Only the caller's own open suggestions. Accepting applies the value, writes it to the history as an accepted AI
-- suggestion, and protects it from later syncs like something the user typed. Returns how many were handled.
create function public.resolve_suggestions(p_ids uuid[], p_accept boolean) returns int
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
  s public.ai_suggestions;
  a public.applications;
  v text;
  n int := 0;
begin
  if v_user is null then raise exception 'Not signed in'; end if;
  perform pg_advisory_xact_lock(hashtextextended(v_user::text, 0));
  if not p_accept then
    update public.ai_suggestions set status = 'rejected' where user_id = v_user and status = 'open' and id = any (p_ids);
    get diagnostics n = row_count;
    return n;
  end if;
  for s in select * from public.ai_suggestions where user_id = v_user and status = 'open' and id = any (p_ids) order by created_at, id loop
    select * into a from public.applications where id = s.application_id and user_id = v_user for update;
    -- The trigger removes outdated suggestions; checked again because typed values must always win.
    if a.deleted_at is null and not s.field = any (a.user_edited) and not (s.field = 'status' and a.status_manual)
       and to_jsonb(a) ->> s.field is not distinct from s.current_value then
      v := case when s.field = 'platform' then coalesce(public.known_platform(v_user, s.suggested_value), s.suggested_value) else s.suggested_value end;
      perform set_config('jobtrail.from_email', '1', true);
      update public.applications set
        company = case when s.field = 'company' then v else company end,
        job_title = case when s.field = 'job_title' then v else job_title end,
        platform = case when s.field = 'platform' then v else platform end,
        location = case when s.field = 'location' then v else location end,
        work_mode = case when s.field = 'work_mode' then v else work_mode end,
        requisition_id = case when s.field = 'requisition_id' then v else requisition_id end,
        recruiter_name = case when s.field = 'recruiter_name' then v else recruiter_name end,
        recruiter_email = case when s.field = 'recruiter_email' then v else recruiter_email end,
        status = case when s.field = 'status' then v else status end,
        status_at = case when s.field = 'status' then s.email_at else status_at end,
        status_manual = case when s.field = 'status' then v <> 'applied' else status_manual end,
        user_edited = case when s.field = 'status' then user_edited else user_edited || s.field end
      where id = a.id;
      insert into public.application_events (user_id, application_id, event_type, event_at, details, source, reason)
      values (v_user, a.id, case when s.field = 'status' then v else 'note' end,
              case when s.field = 'status' then s.email_at else now() end,
              left(format('AI suggestion you accepted: %s changed from %s to %s', replace(s.field, '_', ' '),
                          coalesce(replace(s.current_value, '_', ' '), 'empty'), replace(v, '_', ' ')), 2000), 'ai', s.reason);
      perform set_config('jobtrail.from_email', '', true);
      n := n + 1;
    end if;
    delete from public.ai_suggestions where id = s.id;
  end loop;
  return n;
end $$;

revoke all on function
  public.drop_stale_suggestions(), public.has_gaps(public.applications), public.ai_check_messages(uuid), public.ai_check_size(),
  public.queue_ai_tasks(uuid, boolean), public.known_platform(uuid, text), public.ai_fill(uuid, text, jsonb),
  public.ai_suggest(uuid, text, jsonb, text), public.resolve_suggestions(uuid[], boolean)
  from public, anon, authenticated;
grant execute on function public.ai_check_size(), public.resolve_suggestions(uuid[], boolean) to authenticated;
grant execute on function public.has_gaps(public.applications), public.ai_check_messages(uuid), public.queue_ai_tasks(uuid, boolean),
  public.known_platform(uuid, text), public.ai_fill(uuid, text, jsonb), public.ai_suggest(uuid, text, jsonb, text) to service_role;
