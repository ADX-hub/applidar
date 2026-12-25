-- What every sync did, why each item is in Needs review, and which emails the AI ignored.
-- Only adds columns and one trigger. No application, history entry or email result is changed or deleted.
-- Reasons are fixed codes: no email text and no raw AI answer is stored.

-- ---------- Summary of each sync ----------
alter table public.sync_runs
  add column kind text not null default 'sync' check (kind in ('sync', 'rescan', 'check')),
  add column batch uuid,        -- a long re-scan runs in slices: slices of one click share this
  add column summary jsonb;     -- counts only (see Summary in _shared/sync.ts); null for runs before this migration

-- ---------- Why an email is in Needs review ----------
alter table public.processed_messages
  add column review_reason text check (length(review_reason) <= 30),
  add column ai_ignored boolean not null default false;  -- the AI said "not about an application"
create index on public.processed_messages (user_id) where ai_ignored;

-- Emails in Needs review now. After the AI key was saved every one of them was sent to the AI.
update public.processed_messages m set review_reason = case
  when m.result = 'pending_ai' then 'ai_waiting'
  when exists (select 1 from public.ai_credentials c where c.user_id = m.user_id and m.processed_at >= c.validated_at) then 'ai_unusable'
  else 'not_checked' end
where m.result in ('needs_review', 'pending_ai');

-- Emails the AI has ignored so far: they had been unclear to the rules (only those have a sender saved)
-- and were settled after the key was saved. May include one the user ignored by hand since; restoring is harmless.
update public.processed_messages m set ai_ignored = true
where m.result = 'ignored' and m.sender_domain is not null and exists (
  select 1 from public.ai_credentials c where c.user_id = m.user_id and m.processed_at >= c.validated_at);

-- The user may only change `result` (existing column grant), so what follows from that is set here.
create function public.review_state() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.result is distinct from old.result and (select auth.uid()) is not null then
    new.ai_ignored := false;  -- the user decided
    if old.result = 'ignored' and new.result = 'needs_review' then
      new.review_reason := 'restored';  -- never ignored automatically again
    elsif new.result = 'pending' then
      new.attempts := 0;  -- "Ask AI again"
    end if;
  end if;
  if new.result = 'needs_review' and new.review_reason is null then new.review_reason := 'unclear'; end if;
  return new;
end $$;
revoke all on function public.review_state() from public, anon, authenticated;
create trigger review_state before insert or update of result on public.processed_messages
  for each row execute function public.review_state();

-- ---------- Why an application is in Needs review ----------
alter table public.applications add column review_reason text check (length(review_reason) <= 30);
