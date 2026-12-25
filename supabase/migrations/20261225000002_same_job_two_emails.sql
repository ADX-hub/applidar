-- Feedback round 4, sections 1 and 2: one job, two emails (a job board's and the employer's).
-- Replaces two functions; both are the live versions plus the lines described here. No table, column, policy or
-- row changes: applications change only when the user runs a re-scan, and never in a field the user typed.
--
-- record_email_event:
--   * on a re-scan, a newly matched email older than the ones an application was made from counts as its first email,
--     so its company, title and platform replace what an older version read wrongly
--   * a job board's email sets the platform when it was only known as "Company website"
--   * a job title that is just the company's name is emptied
-- duplicate_candidates: also lists, never merges, a job board and an employer within 30 minutes when only the company
--   or only the title fits.

create or replace function public.duplicate_candidates(p_user uuid)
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
  union all
  -- A job board and an employer within 30 minutes: the company fits but the title doesn't, or the other way round.
  select x_id, y_id, false, case when same_c then 'Same company within 30 minutes, different job title'
                                 else 'Same job title within 30 minutes, different company' end
  from (
    select w.*, count(*) over (partition by employer_id) n
    from (
      select x.id x_id, y.id y_id, public.same_company(x.c, y.c) same_c, x.t xt, y.t yt,
             case when x.lp = 'company website' then x.id else y.id end employer_id
      from a x join a y on (x.applied_at, x.id) < (y.applied_at, y.id) and y.applied_at - x.applied_at <= interval '30 minutes'
      where (x.lp = 'company website') <> (y.lp = 'company website') and 'other' not in (x.lp, y.lp) and x.t <> '' and y.t <> ''
    ) w
    where same_c <> (xt = yt) and not (same_c and public.similar_titles(xt, yt))
  ) z
  -- One employer email that fits several jobs says nothing, so it is not listed.
  where n = 1 and not exists (select 1 from public.duplicate_pairs d
                              where d.user_id = p_user and d.status = 'kept_both'
                                and d.app_a = least(x_id, y_id) and d.app_b = greatest(x_id, y_id))
$$;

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
  elsif p_rescan and v_id is not null and not p_hold then
    -- A re-scan found an email that is older than the ones the application was made from: it is the first one now.
    v_origin := not exists (
      select 1 from public.application_events e
      where e.application_id = v_id and e.gmail_message_id is not null and e.event_at <= p_event_at);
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
      platform = case when v_over and not 'platform' = any (user_edited) then coalesce(v_platform, platform)
                      -- The employer wrote first, but a job board knows where the user applied.
                      when (p_data ->> 'board')::boolean and not p_hold and not 'platform' = any (user_edited)
                           and lower(platform) = 'company website' then coalesce(v_platform, platform)
                      else platform end,
      ats = case when v_over then coalesce(p_data ->> 'ats', ats) else coalesce(ats, p_data ->> 'ats') end,
      applied_at = case when 'applied_at' = any (user_edited) then applied_at else least(applied_at, p_event_at) end,
      status = case when v_move then v_status else status end,
      status_at = case when v_move then p_event_at else status_at end,
      status_manual = case when v_move then false else status_manual end,
      needs_review = needs_review or v_flag
    where id = v_id;
    -- An older version read the company as the title too. Nothing better was found, so the title is empty.
    update public.applications set job_title = null
    where id = v_id and v_over and p_data ->> 'job_title' is null and not 'job_title' = any (user_edited)
      and public.norm_company(job_title) = public.norm_company(company);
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
