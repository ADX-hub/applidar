# Progress

Resume here. Rules: `AGENTS.md`. Spec: `docs/PROJECT_BRIEF.md` (phases overridden by fast-track mode, 2026-12-15).

## v1 scope (fast track)
Email+password auth, Gmail connect/disconnect, manual + daily sync with dedup, rules parser, AI fallback (Gemini/Claude/OpenAI/None), dashboard, detail + history, manual add/edit/delete, CSV, needs review, reconnect banner, Cloudflare Pages deploy.

## State (2026-12-16)
All v1 code is written. Verified locally: 65 tests pass, build/lint/`deno check` clean, UI driven in a real browser against a **mocked** API.
Live Supabase project (`jobtrail`, linked): both migrations, auth config (sign-ups off), secrets and all four Edge Functions are deployed. Checked live: RLS on every table, no client access to secret tables, cron jobs active, functions return 401 without a login.
2026-12-18: demo mode (`?demo` or `VITE_DEMO=true`, in-memory fictional data), README with screenshots (`docs/screenshots`, taken from demo mode), more ATS senders (SmartRecruiters, Ashby, Workable, Rippling, Keka, iCIMS, Taleo) and job-alert senders excluded from the Gmail search. 74 tests pass.
2026-12-19: feedback round 1 (`docs/feedback-round-1.md`, kept out of git because it names real employers) built and tested, 103 tests pass:
- Core: email history is permanent, matching uses stored data only, Message-ID stored for Gmail links that also find Trash, fields the user typed are tracked per field (`user_edited`) and never overwritten, re-scan action (Settings) that never duplicates or deletes.
- Statuses: Shortlisted / Next round, Position closed (labels: Assessment pending, Interview scheduled).
- Rules: noise skipped (multi-job summaries, profile views, invitations, digests, AmbitionBox, alerts, walk-ins), careers-site and HiRist confirmations imported, multi-role emails split, platform = where you applied with the ATS as a separate field, TavoLingo via Lever.
- UI: counts in nav and tabs, Gmail button per row, review actions (add, attach, ignore + always-ignore rules).
2026-12-23: feedback round 2 (`docs/feedback-round-2.md`, kept out of git because it names real employers) built, 134 tests pass:
- Duplicates: exact matches merge automatically (setting), others go to Possible duplicates (merge, keep both, delete one). A merge keeps all events, notes, star, typed fields and a status set by hand.
- "Why?" per automatic status, weak phrases go to Needs review, screening = Shortlisted, Indeed role emails, No response after N days, stars.
- Platforms per user, row numbers, bulk actions, Recently deleted (30 days; deleted emails are never re-imported).
- Deployed: migrations `20261223000001` and `20261223000002`, 4 functions (401 without login checked).
- `20261223000003_status_manual_backfill.sql` pushed: the backfill in `...0001` had no effect (blocked by a trigger). Checked live: statuses set by hand before round 2 are now marked as such.
- Adding by hand warns when the same company and job title already exists, with a link to open it, or "Add anyway", which records "keep both" for the pair. Clicked through in a browser (demo mode).
- `20261223000004_keep_both.sql` pushed. Checked live: `keep_both` has an empty `search_path`, and only signed-in users can execute it (not anon or public).
- Rest of the round 2 UI checked in demo mode by screenshot only; merge dialog and bulk actions not clicked through.

2026-12-23: feedback round 3 (`docs/feedback-round-3.md`, kept out of git) built, 174 tests pass, and deployed: migrations `20261224000001` and `20261224000002` pushed, 4 functions redeployed.
- Checked live: existing rows identical before and after the push (count and hash per table); `ai_suggestions` has RLS, one policy (own rows, select only), no anon access; only signed-in users can execute `resolve_suggestions` and `ai_check_size`, the other new functions are server only; functions return 401 without a login and 403 for another origin. That one user can't read, accept or reject another's suggestions is covered by `tests/rls.test.ts`.
- Next [user]: add an AI key in Settings and try each mode for real.
- Providers: Groq, OpenRouter and Mistral added (one shared adapter). Facts, sources, limits and default models are in `_shared/providers.ts`; update `CHECKED` there after re-checking them. Mistral is under Paid: its free mode no longer includes API use.
- Limits: a per-minute limit is waited out; a daily one pauses AI, leaves the emails queued, and the rest of the sync goes on.
- AI modes (`profiles.ai_mode`): unclear (default), fill (`ai_fill`), check (`ai_suggest`, `ai_suggestions`, `resolve_suggestions`). Queue: `processed_messages.ai_task`, continued by every sync.
- Key guides: `src/lib/guides.ts`.
- Tested with fake provider and Gmail replies on the real migrations, and clicked through in a browser in demo mode. No real AI key has been used with any provider.

2026-12-25: sync summary, review reasons and "Ignored by AI" built, 216 tests pass, clicked through in demo mode. Migration `20261225000001_sync_summary.sql` pushed 2026-12-25. All 4 functions deployed the same day from tested code (`bc2ad5c`), now version 6. Checked live: 401 without a login, with an invalid one, or (`scheduled-sync`) without the right secret; 403 for another origin.
- `sync_runs.summary` holds counts per run; slices of one re-scan share `batch`. Reason codes and their texts: `_shared/review.ts`. Restored emails are never ignored automatically again.
- Fixed and live: Indeed confirmations name the employer only in the HTML part. `readEmail` (`_shared/rules.ts`) reads the HTML part when the plain text lacks the company or role; `_shared/html.ts` leaves out scripts, styles and hidden text.
- "Your application expired" is Position closed; a Wellfound email listing several expired applications goes to Needs review.
- Tests: `createDb` runs the migrations once per file and gives each test a copy.
- Paused by the user until the re-scan is checked: "Learn from my corrections" (rules from the user's corrections). Designed only; no code or migration in the repo.

2026-12-25: feedback round 4, sections 1 and 2 (`docs/feedback-round-4.md`, kept out of git) built, 242 tests pass, and live: migration `20261225000002_same_job_two_emails.sql` pushed (rows identical before and after), 4 functions deployed (version 7) from `886c132`. Checked live: 401 without a login or with an invalid one, 403 from another origin.
- Reading: names stop at the sentence end, HTML codes are decoded, job IDs and edge words are dropped; a sentence or one general word is never saved as a company (`plausibleCompany` in `_shared/rules.ts`, also for AI answers). More refusal wordings. One-job summaries, course adverts and "complete your application" reminders are ignored.
- One job, two emails: a job board and an employer within 30 minutes give one application with the board as the platform (`_shared/match.ts`). Unsure pairs are listed under Possible duplicates, never merged.
- "Last change" is never shown before the Applied date.
- Known limits: an application that already holds emails for several roles is not split by a re-scan. Typed titles are never corrected.
- Decided: Naukri summary emails stay skipped. They say several jobs but name only one.
- Next: see 2026-12-26 below. Then, when the user says so, "Learn from my corrections" (`docs/learned-rules-design.md`).

2026-12-26: speed, deadlines and the 3-hour sync built and deployed: migrations `20261226000001_my_counts.sql`, `20261226000002_deadlines.sql` and `20261226000003_three_hour_sync_cron.sql` pushed, 4 functions redeployed.
- Checked live: applications, events, messages and pairs identical before and after (count and hash); functions return 401 without a login or with an invalid one and 403 from another origin; `scheduled-sync` 401 without the secret; `deadlines` and `my_counts` refuse access without a login; the schedule is `30 1-22/3 * * *`.
- Speed: one shared store (`src/lib/store.ts`, TanStack Query). Changes show at once and are undone with a message if saving fails. Production build, old and new measured in turns against a stand-in server (200 ms per request, a long list, half processor speed): first load 21 requests -> 10, Settings 25 -> 2, back to Applications 421 -> 81 ms and no "Loading", star 582 -> 66 ms.
- Deadlines: `_shared/deadlines.ts` reads them with fixed rules, no AI. Table `deadlines`: one per application and kind, a reminder email moves it, the user marks Done or Missed, and an email confirming it was handed in marks it Done. Shown under "Action needed". Tested on invented emails only; older emails get theirs with a re-scan.
- Times without a zone use `profiles.time_zone` (default Asia/Kolkata, Settings).
- "Add to Google Calendar" on each deadline: a plain link with the event filled in. No calendar access.

2026-12-26: fixes from live use (`tests/round7.test.ts`):
- Titles are compared without the company's name and with short forms written out (`titleKey` in `_shared/match.ts`, `title_key` in migration `20261226000004_title_key.sql`). Similar titles go to Possible duplicates as before.
- An email that confirms a handed-in assessment or interview marks the open deadline as done (`findSubmission` in `_shared/deadlines.ts`). Not when it is unsure which application is meant, and not again after the user reopened it.
- Course and interview-preparation adverts are ignored before anything else reads them. One that also mentions an application goes to Needs review and is never sent to the AI.

- Platforms that write through a tracking system are recognised by the user's own platform list (`ownPlatform` in `_shared/rules.ts`): the sender's name, or the page on the tracking system, must be exactly a name on it. No such name is in the code.

2026-12-26: the app is called Applidar now (was JobTrail). Internal names that stayed: the Supabase project and its `project_id`, database settings (`jobtrail.from_email`), cron jobs `jobtrail-daily-sync` and `jobtrail-cleanup`, old migrations, the local folder, `~/.jobtrail`, the temp folder prefix in `scripts/lib.mjs`, and the browser key `jobtrail-demo`.

Demo: deadlines are made in India time together with their quoted words, and shown in India time (`tests/demo.test.ts` reads each quote with the real deadline reader). Demo emails open nothing. Screenshots for the landing page are in `src/assets`; retake them when the dashboard changes.

Deployed 2026-12-26: site to https://applidar.pages.dev and the four functions; tested logged out on desktop and phone size. Migration `20261226000004_title_key.sql` was approved and pushed the same day.

Link previews: Open Graph and Twitter tags in `index.html`, picture `public/og.png` (1200×630, made from the demo dashboard). They name the full address, so change them when the address changes. LinkedIn keeps an old card for some days; its Post Inspector refreshes it.

2026-12-26: the repo is public (https://github.com/ADX-hub/applidar), and the landing page links to it. Next: the user decides about a licence.

## Private data and git
2026-12-26: the history was rewritten before the first GitHub push. Real employer names, close copies of email wording, job IDs and distinctive job titles were replaced with invented ones in every commit. Dates, messages and order are unchanged; commit IDs are new.
Check again at any time: `node scripts/check-names.mjs --history` must find nothing.

Every commit is checked against a private list of names by `.git/hooks/commit-msg` (runs `scripts/check-names.mjs`). The list is `~/.jobtrail/employer-names.txt`, outside the repo; add new employers to it. In a fresh clone the hook must be installed again:
`printf '#!/bin/sh\nexec node scripts/check-names.mjs "$1"\n' > .git/hooks/commit-msg`

## Next (in order)
0. Round 1 deploy: DONE 2026-12-19 (migration `20261219000001` pushed, 4 functions redeployed, 401/403 checks pass).
1. Done: Supabase link, migrations, config, `setup:project`, functions deploy.
2. Done [user]: Google Cloud (Gmail API, consent screen in Testing, test user) and `npm run secrets:google`.
3. [user] Put the publishable key in `.env.local`; create own account in dashboard > Authentication > Users (auto-confirm).
4. [user] Check the Google Web client has the redirect URI `http://localhost:5173/oauth/google`.
5. Test for real (next): RLS with two users, connect, sync, disconnect, AI key, `select public.run_daily_sync()`. Tune `_shared/rules.ts` to real email templates.
6. Frontend: https://applidar.pages.dev (Cloudflare Pages project `applidar`). Allowed origins: this address and `http://localhost:5173`, set with `npm run setup:project https://applidar.pages.dev`. The first Pages project (`jobtrail-adx`) was deleted on 2026-12-26.
   - Deploy again: `npm run build`, then `npx wrangler pages deploy dist --project-name applidar --branch main`. Pushing to GitHub does not deploy.
   - Login, Connect Gmail and Sync now work there (checked by the user, 2026-12-26).

## After publishing
- Chrome button: when I click it, the open job page is saved to Applidar. Not started; don't build before v1 is published.

## Later, once I have a domain
- Email reminders to my own address: when a deadline is found, 24 hours before and 3 hours before. Stop when it is marked Done. Say what is due, when, and link to the original email. On/off setting. Gmail access stays read-only, so another service sends them.

Sending services, compared 2026-12-26 for use without a domain. Check again then: with a domain, Resend and Brevo can send from an address of my own.

| Option | Free limit | Good | Bad |
|---|---|---|---|
| Resend (first choice) | 100 a day, 3,000 a month | Its key can't open Gmail; without a domain it can only send to the account's own address | New account; without a domain mail comes from `onboarding@resend.dev` |
| Google Apps Script | 100 a day | Mail comes from my own address, no new company | A script with a secret web address to set up and maintain |
| Gmail app password | About 500 a day | Reliable delivery | The password can open the whole mailbox, which defeats read-only |
| Brevo | 300 a day | Well known | Without a domain it replaces the sender address and warns that Gmail may reject the mail |
| SMTP2GO | 1,000 a month | - | No sign-up with a Gmail address |

Any of them sees the company, the task and the deadline. Supabase functions can't use ports 25 and 587.
Sources: resend.com/docs/knowledge-base/403-error-resend-dev-domain, developers.google.com/apps-script/guides/services/quotas, support.google.com/mail/answer/185833, brevo.com/features/email-api, help.brevo.com (domain setup), smtp2go.com/blog.

## Decisions since Phase 1
- Google redirects to the **app** (`/oauth/google`), which posts code + state to the Edge Function with the user's login. Stops someone linking a victim's Gmail to another account. (Replaces the Edge Function callback URL.)
- Incremental sync re-runs the narrow Gmail search from the last sync minus 1 day; the `processed_messages` ledger removes duplicates. No `history.list`, so unrelated emails are never opened.
- Needs-review emails store only message ID, sender domain, date and a company guess. No subject.
- Rules never declare an offer; offers and low-confidence results are saved as history but don't change the status until the user confirms.
- Migrations and RLS are tested with PGlite (in-process Postgres) instead of Docker.
- UI uses small hand-written components on native elements instead of shadcn/ui.
- New Supabase key format (`SUPABASE_SECRET_KEYS`, publishable key), with fallback to legacy.

## Open issues
- Re-scan flags (never deletes) applications whose email no longer looks like one.
- Review dialogs (attach, ignore) were type-checked and rendered but not clicked through in a browser.
- Rule patterns come from general knowledge of these emails, not real samples.
- Company career-site senders (e.g. Oracle Recruiting Cloud, SuccessFactors, own-domain career mail) are found only through the subject keywords.
- Google Testing mode: reconnect every 7 days. Supabase free projects pause when inactive and have no backups.
- Account deletion is not in v1: delete the user in the Supabase dashboard (data cascades) after disconnecting Gmail.
