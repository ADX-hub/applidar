# Progress

Resume here. Rules: `AGENTS.md`. Spec: `docs/PROJECT_BRIEF.md` (phases overridden by fast-track mode, 2026-12-15).

## v1 scope (fast track)
Email+password auth, Gmail connect/disconnect, manual + daily sync with dedup, rules parser, AI fallback (Gemini/Claude/OpenAI/None), dashboard, detail + history, manual add/edit/delete, CSV, needs review, reconnect banner, Cloudflare Pages deploy.

## State (2026-12-15)
All v1 code is written. Verified locally: 65 tests pass, build/lint/`deno check` clean, UI driven in a real browser against a **mocked** API.
**Not yet run against real Supabase, Gmail or any AI provider.** The cron migration has never been executed (its extensions don't exist in PGlite).

## Next (in order)
1. [user] Create the NEW Supabase project; `npx supabase login`; `npx supabase link --project-ref <ref>`.
2. `npx supabase db push --remote`, `npx supabase config push` (review the diff: sign-ups off), `npm run setup:project`, `npx supabase functions deploy --use-api`.
3. [user] Put the publishable key in `.env.local`; create own account in dashboard > Authentication > Users (auto-confirm).
4. [user] Google Cloud: Gmail API, consent screen (Testing, self as test user), Web client with redirect URI `http://localhost:5173/oauth/google`; then `npm run secrets:google`.
5. Test for real: RLS with two users, connect, sync, disconnect, AI key, `select public.run_daily_sync()`. Tune `_shared/rules.ts` to real email templates.
6. Deploy: [user] `npx wrangler login`, then `npm run build` and `npx wrangler pages deploy dist --project-name jobtrail`. Then `npm run setup:project https://<name>.pages.dev`, add `https://<name>.pages.dev/oauth/google` as a redirect URI, and change `site_url` in `supabase/config.jsonc`.

## Decisions since Phase 1
- Google redirects to the **app** (`/oauth/google`), which posts code + state to the Edge Function with the user's login. Stops someone linking a victim's Gmail to another account. (Replaces the Edge Function callback URL.)
- Incremental sync re-runs the narrow Gmail search from the last sync minus 1 day; the `processed_messages` ledger removes duplicates. No `history.list`, so unrelated emails are never opened.
- Needs-review emails store only message ID, sender domain, date and a company guess. No subject.
- Rules never declare an offer; offers and low-confidence results are saved as history but don't change the status until the user confirms.
- Migrations and RLS are tested with PGlite (in-process Postgres) instead of Docker.
- UI uses small hand-written components on native elements instead of shadcn/ui.
- New Supabase key format (`SUPABASE_SECRET_KEYS`, publishable key), with fallback to legacy.

## Open issues
- Rule patterns come from general knowledge of these emails, not real samples.
- Google Testing mode: reconnect every 7 days. Supabase free projects pause when inactive and have no backups.
- Account deletion is not in v1: delete the user in the Supabase dashboard (data cascades) after disconnecting Gmail.
