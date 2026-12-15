-- JobTrail schema. Every table has RLS. Tables holding secrets have no client access at all.

-- Start from zero: grants below are explicit, whatever the project's defaults are.
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;

create table public.profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  initial_sync_days int not null default 90 check (initial_sync_days between 1 and 365),
  created_at timestamptz not null default now()
);

create table public.google_connections (
  user_id uuid primary key references auth.users (id) on delete cascade,
  google_email text not null,
  refresh_token_enc text not null,
  scopes text not null,
  status text not null default 'active' check (status in ('active', 'needs_reconnect')),
  last_listed_at timestamptz,      -- start of the last complete Gmail listing
  locked_until timestamptz,        -- one sync per user at a time
  connected_at timestamptz not null default now()
);

create table public.oauth_states (
  state_hash text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  code_verifier_enc text not null,
  redirect_uri text not null,
  expires_at timestamptz not null
);

create table public.ai_credentials (
  user_id uuid primary key references auth.users (id) on delete cascade,
  provider text not null check (provider in ('anthropic', 'gemini', 'openai')),
  api_key_enc text not null,
  last4 text not null check (length(last4) = 4),
  model text not null,
  validated_at timestamptz not null default now()
);

create table public.applications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  company text not null check (length(trim(company)) between 1 and 200),
  job_title text check (length(job_title) <= 300),
  location text check (length(location) <= 200),
  work_mode text check (work_mode in ('remote', 'hybrid', 'onsite')),
  platform text not null default 'Other' check (length(platform) between 1 and 50),
  applied_at timestamptz not null default now(),
  status text not null default 'applied'
    check (status in ('applied', 'assessment', 'interview', 'offer', 'rejected', 'withdrawn')),
  status_at timestamptz not null default now(),
  job_url text check (job_url ~* '^https?://' and length(job_url) <= 2000),
  requisition_id text check (length(requisition_id) <= 100),
  recruiter_name text check (length(recruiter_name) <= 200),
  recruiter_email text check (length(recruiter_email) <= 320),
  next_action_date date,
  notes text check (length(notes) <= 10000),
  confidence real check (confidence between 0 and 1),
  needs_review boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);
create index on public.applications (user_id, applied_at desc);

create table public.application_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  application_id uuid not null,
  event_type text not null check (event_type in
    ('applied', 'acknowledged', 'assessment', 'interview', 'offer', 'rejected', 'withdrawn', 'note')),
  event_at timestamptz not null default now(),
  details text check (length(details) <= 2000),
  source text not null default 'manual' check (source in ('manual', 'rules', 'ai')),
  gmail_message_id text,
  gmail_thread_id text,
  created_at timestamptz not null default now(),
  -- Composite key: an event can never point at another user's application.
  foreign key (application_id, user_id) references public.applications (id, user_id) on delete cascade,
  -- Dedup: one email produces at most one event.
  unique (user_id, gmail_message_id)
);
create index on public.application_events (application_id, event_at);
create index on public.application_events (user_id, gmail_thread_id);

-- Work queue and dedup ledger. No subject or body is stored.
create table public.processed_messages (
  user_id uuid not null references auth.users (id) on delete cascade,
  gmail_message_id text not null,
  gmail_thread_id text,
  result text not null default 'pending'
    check (result in ('pending', 'pending_ai', 'job_related', 'ignored', 'needs_review', 'failed')),
  attempts int not null default 0,
  sender_domain text,
  company_guess text check (length(company_guess) <= 200),
  received_at timestamptz,
  processed_at timestamptz,
  primary key (user_id, gmail_message_id)
);
create index on public.processed_messages (user_id, result);

create table public.sync_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  trigger text not null check (trigger in ('manual', 'scheduled')),
  status text not null default 'running' check (status in ('running', 'success', 'partial', 'error')),
  processed int not null default 0,
  matched int not null default 0,
  error_message text,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);
create index on public.sync_runs (user_id, started_at desc);

-- ---------- RLS ----------
alter table public.profiles enable row level security;
alter table public.google_connections enable row level security;
alter table public.oauth_states enable row level security;
alter table public.ai_credentials enable row level security;
alter table public.applications enable row level security;
alter table public.application_events enable row level security;
alter table public.processed_messages enable row level security;
alter table public.sync_runs enable row level security;

revoke all on all tables in schema public from anon, authenticated;
grant select, insert, update, delete on all tables in schema public to service_role;

grant select on public.profiles to authenticated;
grant update (initial_sync_days) on public.profiles to authenticated;
create policy own_select on public.profiles for select to authenticated using ((select auth.uid()) = user_id);
create policy own_update on public.profiles for update to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.applications to authenticated;
create policy own_all on public.applications for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

grant select, insert, delete on public.application_events to authenticated;
create policy own_all on public.application_events for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

grant select on public.processed_messages to authenticated;
grant update (result) on public.processed_messages to authenticated;
create policy own_select on public.processed_messages for select to authenticated using ((select auth.uid()) = user_id);
create policy own_update on public.processed_messages for update to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

grant select on public.sync_runs to authenticated;
create policy own_select on public.sync_runs for select to authenticated using ((select auth.uid()) = user_id);

-- google_connections, oauth_states, ai_credentials: no grants and no policies = no client access.

-- ---------- Functions ----------
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (user_id) values (new.id);
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- The only view a client gets of its secret tables: safe display fields, own row only.
create function public.my_integrations() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'google', (select jsonb_build_object('email', g.google_email, 'status', g.status, 'last_synced_at', g.last_listed_at)
               from public.google_connections g where g.user_id = (select auth.uid())),
    'ai', (select jsonb_build_object('provider', a.provider, 'last4', a.last4, 'model', a.model)
           from public.ai_credentials a where a.user_id = (select auth.uid()))
  )
$$;
revoke all on function public.my_integrations() from public, anon;
grant execute on function public.my_integrations() to authenticated;

-- Manual status changes are recorded in the history automatically.
create function public.track_application() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  if new.status is distinct from old.status
     and coalesce(current_setting('jobtrail.from_email', true), '') <> '1' then
    new.status_at := now();
    insert into public.application_events (user_id, application_id, event_type, details)
    values (new.user_id, new.id, new.status, 'Status changed manually');
  end if;
  return new;
end $$;
create trigger track_application before update on public.applications
  for each row execute function public.track_application();

create function public.first_event() returns trigger
language plpgsql set search_path = '' as $$
begin
  if coalesce(current_setting('jobtrail.from_email', true), '') <> '1' then
    insert into public.application_events (user_id, application_id, event_type, event_at, details)
    values (new.user_id, new.id, new.status, new.applied_at, 'Added manually');
  end if;
  return new;
end $$;
create trigger first_event after insert on public.applications
  for each row execute function public.first_event();

create function public.acquire_sync_lock(p_user uuid, p_seconds int) returns boolean
language sql set search_path = '' as $$
  with l as (
    update public.google_connections set locked_until = now() + make_interval(secs => p_seconds)
    where user_id = p_user and (locked_until is null or locked_until < now())
    returning 1)
  select exists (select 1 from l)
$$;

-- Saves one email's outcome in one transaction: application + event + ledger row.
-- Returns the application id, or null if this email was already recorded.
-- p_hold = we are unsure: keep the event, do not move the status, flag for review.
create function public.record_email_event(
  p_user uuid, p_message_id text, p_thread_id text, p_event_at timestamptz,
  p_application_id uuid, p_data jsonb, p_source text, p_hold boolean
) returns uuid
language plpgsql set search_path = '' as $$
declare
  v_app public.applications;
  v_type text := p_data ->> 'event_type';
  v_id uuid := p_application_id;
  v_move boolean := false;
  v_flag boolean := p_hold;
  ranks constant jsonb := '{"applied":1,"assessment":2,"interview":3,"offer":4}';
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 0));
  if exists (select 1 from public.application_events
             where user_id = p_user and gmail_message_id = p_message_id) then
    return null;
  end if;
  perform set_config('jobtrail.from_email', '1', true);

  if v_id is null then
    insert into public.applications
      (user_id, company, job_title, location, work_mode, platform, applied_at, status, status_at,
       job_url, requisition_id, recruiter_name, recruiter_email, confidence, needs_review)
    values
      (p_user, p_data ->> 'company', p_data ->> 'job_title', p_data ->> 'location', p_data ->> 'work_mode',
       coalesce(p_data ->> 'platform', 'Other'), p_event_at,
       case when p_hold or v_type = 'acknowledged' then 'applied' else v_type end, p_event_at,
       p_data ->> 'job_url', p_data ->> 'requisition_id', p_data ->> 'recruiter_name',
       p_data ->> 'recruiter_email', (p_data ->> 'confidence')::real, p_hold)
    returning id into v_id;
  else
    select * into strict v_app from public.applications where id = v_id and user_id = p_user for update;
    if not p_hold then
      if v_type = 'rejected' then
        v_move := p_event_at >= v_app.status_at;
      elsif ranks ? v_type and v_type <> 'applied' then
        if v_app.status in ('rejected', 'withdrawn') then
          v_flag := p_event_at >= v_app.status_at;  -- contradicts a closed application: ask the user
        else
          v_move := (ranks ->> v_type)::int > (ranks ->> v_app.status)::int;
        end if;
      end if;
    end if;
    update public.applications set
      -- Fill gaps only; never overwrite what the user or an earlier email set.
      job_title = coalesce(job_title, p_data ->> 'job_title'),
      location = coalesce(location, p_data ->> 'location'),
      work_mode = coalesce(work_mode, p_data ->> 'work_mode'),
      job_url = coalesce(job_url, p_data ->> 'job_url'),
      requisition_id = coalesce(requisition_id, p_data ->> 'requisition_id'),
      recruiter_name = coalesce(recruiter_name, p_data ->> 'recruiter_name'),
      recruiter_email = coalesce(recruiter_email, p_data ->> 'recruiter_email'),
      applied_at = least(applied_at, p_event_at),
      status = case when v_move then v_type else status end,
      status_at = case when v_move then p_event_at else status_at end,
      needs_review = needs_review or v_flag
    where id = v_id;
  end if;

  insert into public.application_events
    (user_id, application_id, event_type, event_at, details, source, gmail_message_id, gmail_thread_id)
  values (p_user, v_id, v_type, p_event_at,
          case when p_hold then 'Needs review: status not changed automatically' end,
          p_source, p_message_id, p_thread_id);

  update public.processed_messages set result = 'job_related', processed_at = now()
  where user_id = p_user and gmail_message_id = p_message_id;
  perform set_config('jobtrail.from_email', '', true);
  return v_id;
end $$;

revoke all on function public.handle_new_user(), public.track_application(), public.first_event(),
  public.acquire_sync_lock(uuid, int),
  public.record_email_event(uuid, text, text, timestamptz, uuid, jsonb, text, boolean)
  from public, anon, authenticated;
grant execute on function public.acquire_sync_lock(uuid, int),
  public.record_email_event(uuid, text, text, timestamptz, uuid, jsonb, text, boolean) to service_role;
