-- All numbers in the navigation and tabs in one request instead of six. Reads only; RLS limits it to the caller's rows.
create function public.my_counts() returns json
language sql stable security invoker set search_path = '' as $$
  select json_build_object(
    'applications', a.total, 'flagged', a.flagged, 'starred', a.starred,
    'emails', (select count(*) from public.processed_messages
      where result in ('needs_review', 'pending_ai', 'pending', 'failed') and review_reason is not null),
    'ignored', (select count(*) from public.processed_messages where result = 'ignored' and ai_ignored),
    'duplicates', (select count(*) from public.duplicate_pairs where status = 'open'),
    'suggestions', (select count(*) from public.ai_suggestions where status = 'open'))
  from (select count(*) as total, count(*) filter (where needs_review) as flagged, count(*) filter (where starred) as starred
    from public.applications where deleted_at is null) a
$$;
revoke all on function public.my_counts() from public, anon;
grant execute on function public.my_counts() to authenticated;
