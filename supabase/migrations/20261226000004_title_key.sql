-- "Tech Associate" and "Technology Associate - Acme" at Acme are the same job.
-- One new function, and the duplicate check compares titles through it. No table, column, policy or row changes here.
-- With the next sync, applications that are now the same (company, title, platform) are merged as before, if automatic
-- merging is on; similar ones are listed under Possible duplicates.

-- A job title for comparing: without the company's name, short forms written out. Kept identical to titleKey() in match.ts.
create function public.title_key(p_title text, p_company text) returns text
language sql immutable set search_path = '' as $$
  with c as (
    select public.norm_text(p_company) full_name, public.norm_company(p_company) short_name
  ), parts as (
    select public.norm_text(x.s) n, x.i
    from regexp_split_to_table(coalesce(p_title, ''), '[-–—|,:;()/]+|\mat\M', 'i') with ordinality x(s, i)
  ), kept as (
    -- "Analyst - Acme": the part that is only the company's name goes, unless nothing else is left.
    select coalesce(string_agg(n, ' ' order by i) filter (where n <> c.full_name and public.norm_company(n) <> c.short_name),
                    string_agg(n, ' ' order by i), '') t
    from parts cross join c where n <> ''
  ), once as (
    -- A name of one word can be part of the title itself ("Data Analyst" at Data Ltd), so in running text only longer ones go.
    select case when c.full_name like '% %'
      then coalesce(nullif(btrim(replace(' ' || t || ' ', ' ' || c.full_name || ' ', ' ')), ''), t) else t end t
    from kept cross join c
  ), twice as (
    select case when c.short_name like '% %'
      then coalesce(nullif(btrim(replace(' ' || t || ' ', ' ' || c.short_name || ' ', ' ')), ''), t) else t end t
    from once cross join c
  )
  select coalesce(string_agg(coalesce('{"tech":"technology","engr":"engineer","engg":"engineering","sr":"senior","jr":"junior",
    "mgr":"manager","asst":"assistant","assoc":"associate","dev":"developer","ops":"operations","mktg":"marketing",
    "coord":"coordinator","rep":"representative","admin":"administrator"}'::jsonb ->> w.w, w.w), ' ' order by w.i), '')
  from twice, regexp_split_to_table(twice.t, ' ') with ordinality w(w, i)
$$;
revoke all on function public.title_key(text, text) from public, anon, authenticated;
grant execute on function public.title_key(text, text) to authenticated, service_role;

-- The live version, with title_key instead of norm_text for the title. Nothing else is different.
create or replace function public.duplicate_candidates(p_user uuid)
returns table (keep_id uuid, drop_id uuid, auto boolean, reason text)
language sql stable set search_path = '' as $$
  with a as (
    select id, applied_at, platform, lower(platform) lp, requisition_id, job_url, coalesce(length(notes), 0) nl,
           public.norm_company(company) c, public.title_key(job_title, company) t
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
