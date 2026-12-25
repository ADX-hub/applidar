-- Deadlines read from emails, for "Action needed". New table, new column with a default, new functions.
-- No existing row changes. Deadlines appear with the next emails, and for older emails with a re-scan.

-- Times written without a time zone are read in this one.
alter table public.profiles add column time_zone text not null default 'Asia/Kolkata' check (time_zone ~ '^[A-Za-z0-9_+/-]{1,64}$');
grant update (time_zone) on public.profiles to authenticated;

create table public.deadlines (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  application_id uuid not null,
  kind text not null check (kind in ('assessment', 'interview', 'reply')),
  due_at timestamptz not null,
  phrase text not null check (length(phrase) <= 120),            -- the few words it was read from
  state text not null default 'open' check (state in ('open', 'done', 'missed')),  -- only the user changes it
  state_at timestamptz not null default now(),
  gmail_message_id text not null,                                -- the email it was read from
  rfc822_message_id text,
  email_at timestamptz not null,
  created_at timestamptz not null default now(),
  foreign key (application_id, user_id) references public.applications (id, user_id) on delete cascade,
  unique (application_id, kind)                                  -- a reminder moves the deadline, it never adds a second one
);
create index deadlines_open on public.deadlines (user_id, due_at) where state = 'open';

alter table public.deadlines enable row level security;
revoke all on public.deadlines from anon, authenticated;
grant select, update (state) on public.deadlines to authenticated;   -- the time itself comes from the email only
grant select, insert, update, delete on public.deadlines to service_role;
create policy own_select on public.deadlines for select to authenticated using ((select auth.uid()) = user_id);
create policy own_update on public.deadlines for update to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

create function public.touch_deadline() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.state is distinct from old.state then new.state_at := now(); end if;
  return new;
end $$;
create trigger touch before update on public.deadlines for each row execute function public.touch_deadline();

-- Saves what one email says. A later email (a reminder) moves the deadline. What the user marked Done or Missed stays,
-- unless a later email names a clearly different time: then it is a new round.
create function public.record_deadline(
  p_user uuid, p_app uuid, p_kind text, p_due timestamptz, p_phrase text, p_message_id text, p_rfc822 text, p_email_at timestamptz
) returns void
language plpgsql set search_path = '' as $$
declare
  d public.deadlines;
begin
  -- Long over when first read (a re-scan of old emails): asking about it now is no use.
  if p_due < now() - interval '3 days' then return; end if;
  if exists (select 1 from public.applications where id = p_app and user_id = p_user and deleted_at is not null) then return; end if;
  select * into d from public.deadlines where application_id = p_app and kind = p_kind and user_id = p_user for update;
  if not found then
    insert into public.deadlines (user_id, application_id, kind, due_at, phrase, gmail_message_id, rfc822_message_id, email_at)
    values (p_user, p_app, p_kind, p_due, left(p_phrase, 120), p_message_id, p_rfc822, p_email_at);
    return;
  end if;
  if p_email_at < d.email_at then return; end if;
  if d.state <> 'open' and (p_message_id = d.gmail_message_id or abs(extract(epoch from p_due - d.due_at)) <= 86400) then return; end if;
  update public.deadlines set due_at = p_due, phrase = left(p_phrase, 120), state = 'open',
    gmail_message_id = p_message_id, rfc822_message_id = p_rfc822, email_at = p_email_at
  where id = d.id;
end $$;

-- Merging two applications moves their emails to the one that is kept. Their deadlines go along; of two for the same
-- thing the one from the later email stays.
create function public.move_deadline() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.deadlines a using public.deadlines b
  where a.gmail_message_id = new.gmail_message_id and a.application_id = old.application_id and a.user_id = new.user_id
    and b.application_id = new.application_id and b.kind = a.kind and b.email_at >= a.email_at;
  delete from public.deadlines b using public.deadlines a
  where a.gmail_message_id = new.gmail_message_id and a.application_id = old.application_id and a.user_id = new.user_id
    and b.application_id = new.application_id and b.kind = a.kind;
  update public.deadlines set application_id = new.application_id
  where gmail_message_id = new.gmail_message_id and application_id = old.application_id and user_id = new.user_id;
  return null;
end $$;
create trigger move_deadline after update of application_id on public.application_events
  for each row when (new.application_id is distinct from old.application_id and new.gmail_message_id is not null)
  execute function public.move_deadline();

revoke all on function public.touch_deadline(), public.move_deadline(),
  public.record_deadline(uuid, uuid, text, timestamptz, text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.record_deadline(uuid, uuid, text, timestamptz, text, text, text, timestamptz) to service_role;
