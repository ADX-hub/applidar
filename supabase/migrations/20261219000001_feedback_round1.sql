-- Feedback round 1: new statuses, fields the user typed are protected, separate ATS field,
-- Message-ID for Gmail links that also find trashed mail, one email listing several roles,
-- a re-scan queue, and per-user ignore rules.

-- ---------- Statuses ----------
alter table public.applications drop constraint applications_status_check;
alter table public.applications add constraint applications_status_check check (status in
  ('applied', 'shortlisted', 'assessment', 'interview', 'offer', 'rejected', 'position_closed', 'withdrawn'));
alter table public.application_events drop constraint application_events_event_type_check;
alter table public.application_events add constraint application_events_event_type_check check (event_type in
  ('applied', 'acknowledged', 'shortlisted', 'assessment', 'interview', 'offer', 'rejected', 'position_closed', 'withdrawn', 'note'));

-- ---------- New columns ----------
alter table public.applications
  add column ats text check (length(ats) <= 50),                 -- tracking software behind the email (Lever, Workday…)
  add column user_edited text[] not null default '{}';           -- fields the user typed: sync never overwrites them

alter table public.application_events
  add column rfc822_message_id text check (length(rfc822_message_id) <= 998), -- header only, for Gmail search links
  add column part smallint not null default 0 check (part between 0 and 19);  -- nth role in a multi-role email
alter table public.application_events drop constraint application_events_user_id_gmail_message_id_key;
alter table public.application_events add constraint application_events_message_part_key unique (user_id, gmail_message_id, part);

alter table public.processed_messages
  add column rfc822_message_id text check (length(rfc822_message_id) <= 998),
  add column rescan boolean not null default false;
create index on public.processed_messages (user_id) where rescan;

-- ---------- Ignore rules ("always ignore emails like this") ----------
create table public.ignore_rules (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  -- An address or a domain. Restricted characters: the value goes into a Gmail search.
  sender text not null check (sender ~ '^[a-z0-9._%+-]+(@[a-z0-9.-]+)?$' and length(sender) <= 320),
  subject_contains text check (length(trim(subject_contains)) between 2 and 200 and subject_contains !~ '["\\]'),
  created_at timestamptz not null default now()
);
create index on public.ignore_rules (user_id);
alter table public.ignore_rules enable row level security;
grant select, insert, delete on public.ignore_rules to authenticated;
grant select, insert, update, delete on public.ignore_rules to service_role;
create policy own_all on public.ignore_rules for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- ---------- Per-field tracking of manual edits ----------
create function public.tracked_fields() returns text[]
language sql immutable set search_path = '' as $$
  select array['company', 'job_title', 'location', 'work_mode', 'platform', 'applied_at', 'job_url',
               'requisition_id', 'recruiter_name', 'recruiter_email', 'next_action_date', 'notes']
$$;

create function public.mark_manual_insert() returns trigger
language plpgsql set search_path = '' as $$
begin
  if coalesce(current_setting('jobtrail.from_email', true), '') <> '1' then
    new.user_edited := array(select f from unnest(public.tracked_fields()) f where to_jsonb(new) ->> f is not null);
  end if;
  return new;
end $$;
create trigger mark_manual_insert before insert on public.applications
  for each row execute function public.mark_manual_insert();

create or replace function public.track_application() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_old jsonb := to_jsonb(old);
  v_new jsonb := to_jsonb(new);
  f text;
begin
  new.updated_at := now();
  if coalesce(current_setting('jobtrail.from_email', true), '') <> '1' then
    -- Only the server adds to this list; a client can't clear it.
    new.user_edited := old.user_edited;
    foreach f in array public.tracked_fields() loop
      if v_new -> f is distinct from v_old -> f and not f = any (new.user_edited) then
        new.user_edited := new.user_edited || f;
      end if;
    end loop;
    if new.status is distinct from old.status then
      new.status_at := now();
      insert into public.application_events (user_id, application_id, event_type, details)
      values (new.user_id, new.id, new.status, 'Status changed manually');
    end if;
  end if;
  return new;
end $$;

-- Applications already added by hand: everything they hold was typed by the user.
select set_config('jobtrail.from_email', '1', false);
update public.applications a
set user_edited = array(select f from unnest(public.tracked_fields()) f where to_jsonb(a) ->> f is not null)
where exists (select 1 from public.application_events e where e.application_id = a.id and e.details = 'Added manually');
select set_config('jobtrail.from_email', '', false);

-- ---------- Saving one email ----------
-- Keeps the field when the user typed it; on a re-scan of the email that created the application,
-- takes the newly read value; otherwise only fills a gap.
create function public.pick(p_field text, p_edited text[], p_overwrite boolean, p_old text, p_new text) returns text
language sql immutable set search_path = '' as $$
  select case
    when p_field = any (p_edited) then p_old
    when p_overwrite then coalesce(nullif(p_new, ''), p_old)
    else coalesce(p_old, nullif(p_new, ''))
  end
$$;

drop function public.record_email_event(uuid, text, text, timestamptz, uuid, jsonb, text, boolean);

-- Saves one email's outcome in one transaction: application + event + ledger row.
-- Returns the application id, or null if this email (and role part) was already recorded.
-- p_hold = we are unsure: keep the event, do not move the status, flag for review.
-- p_rescan = the email was read again with newer rules: update what it recorded, never duplicate.
-- Never deletes anything, and never needs the original email again: matching uses stored data only.
create function public.record_email_event(
  p_user uuid, p_message_id text, p_thread_id text, p_event_at timestamptz,
  p_application_id uuid, p_data jsonb, p_source text, p_hold boolean,
  p_part int default 0, p_rfc822 text default null, p_rescan boolean default false
) returns uuid
language plpgsql set search_path = '' as $$
declare
  v_app public.applications;
  v_event public.application_events;
  v_type text := p_data ->> 'event_type';
  v_id uuid := p_application_id;
  v_changed boolean := true;   -- the email says something new about the status
  v_origin boolean := false;   -- this email created the application
  v_move boolean := false;
  v_flag boolean := p_hold;
  v_over boolean;
  ranks constant jsonb := '{"applied":1,"shortlisted":2,"assessment":3,"interview":4,"offer":5}';
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 0));
  select * into v_event from public.application_events
  where user_id = p_user and gmail_message_id = p_message_id and part = p_part;
  if found then
    if not p_rescan then return null; end if;
    v_id := v_event.application_id;
    v_changed := v_event.event_type is distinct from v_type;
    v_flag := p_hold and v_changed;
    v_origin := not exists (
      select 1 from public.application_events e
      where e.application_id = v_id and e.gmail_message_id is not null
        and (e.event_at, e.id) < (v_event.event_at, v_event.id));
  end if;
  perform set_config('jobtrail.from_email', '1', true);

  if v_id is null then
    insert into public.applications
      (user_id, company, job_title, location, work_mode, platform, ats, applied_at, status, status_at,
       job_url, requisition_id, recruiter_name, recruiter_email, confidence, needs_review)
    values
      (p_user, p_data ->> 'company', p_data ->> 'job_title', p_data ->> 'location', p_data ->> 'work_mode',
       coalesce(p_data ->> 'platform', 'Other'), p_data ->> 'ats', p_event_at,
       case when p_hold or v_type = 'acknowledged' then 'applied' else v_type end, p_event_at,
       p_data ->> 'job_url', p_data ->> 'requisition_id', p_data ->> 'recruiter_name',
       p_data ->> 'recruiter_email', (p_data ->> 'confidence')::real, p_hold)
    returning id into v_id;
  else
    select * into strict v_app from public.applications where id = v_id and user_id = p_user for update;
    if v_changed and not p_hold then
      if v_type in ('rejected', 'position_closed') then
        v_move := p_event_at >= v_app.status_at and v_app.status <> v_type;
      elsif ranks ? v_type and v_type <> 'applied' then
        if v_app.status in ('rejected', 'position_closed', 'withdrawn') then
          v_flag := p_event_at >= v_app.status_at;  -- contradicts a closed application: ask the user
        else
          v_move := (ranks ->> v_type)::int > (ranks ->> v_app.status)::int;
        end if;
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
      platform = case when v_over and not 'platform' = any (user_edited) then coalesce(p_data ->> 'platform', platform) else platform end,
      ats = case when v_over then coalesce(p_data ->> 'ats', ats) else coalesce(ats, p_data ->> 'ats') end,
      applied_at = case when 'applied_at' = any (user_edited) then applied_at else least(applied_at, p_event_at) end,
      status = case when v_move then v_type else status end,
      status_at = case when v_move then p_event_at else status_at end,
      needs_review = needs_review or v_flag
    where id = v_id;
  end if;

  if v_event.id is null then
    insert into public.application_events
      (user_id, application_id, event_type, event_at, details, source, gmail_message_id, gmail_thread_id, part, rfc822_message_id)
    values (p_user, v_id, v_type, p_event_at,
            case when p_hold then 'Needs review: status not changed automatically' end,
            p_source, p_message_id, p_thread_id, p_part, p_rfc822);
  else
    update public.application_events set
      event_type = case when v_event.event_type = 'note' and v_event.source = 'manual' then event_type else v_type end,
      source = case when v_event.source = 'manual' then source else p_source end,
      rfc822_message_id = coalesce(p_rfc822, rfc822_message_id)
    where id = v_event.id;
  end if;

  update public.processed_messages set result = 'job_related', processed_at = now(), rfc822_message_id = coalesce(p_rfc822, rfc822_message_id)
  where user_id = p_user and gmail_message_id = p_message_id;
  perform set_config('jobtrail.from_email', '', true);
  return v_id;
end $$;

revoke all on function public.tracked_fields(), public.mark_manual_insert(), public.pick(text, text[], boolean, text, text),
  public.record_email_event(uuid, text, text, timestamptz, uuid, jsonb, text, boolean, int, text, boolean)
  from public, anon, authenticated;
grant execute on function public.record_email_event(uuid, text, text, timestamptz, uuid, jsonb, text, boolean, int, text, boolean)
  to service_role;
-- Used inside triggers and the function above, which run as the calling role.
grant execute on function public.tracked_fields(), public.pick(text, text[], boolean, text, text) to authenticated, service_role;
