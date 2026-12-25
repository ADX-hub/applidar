# Applidar

Tracks your job applications from your Gmail, so you don't have to keep a spreadsheet.

Applidar reads only job-related emails (application confirmations, rejections, interview and assessment invites) with read-only Gmail access. It turns them into a dashboard of applications and their status history. Built-in rules handle the common templates. An optional AI model that you bring your own key for handles the rest. Anything still unclear goes to a review list for you to decide.

**[Try the demo →](https://applidar.pages.dev/?demo)** It uses fictional sample data, needs no account, and saves nothing.

Built with [Claude Code](https://claude.com/claude-code).

![Dashboard](docs/screenshots/dashboard.png)

| Application history | Settings |
|---|---|
| ![Application detail](docs/screenshots/application.png) | ![Settings](docs/screenshots/settings.png) |

The screenshots show demo mode with fictional data.

## Features

- **Gmail sync:** manual, plus every 3 hours automatically. A narrow Gmail search means unrelated mail is never opened. Duplicates are skipped.
- **Rules first, AI second:** templates from LinkedIn, Naukri, Indeed, Wellfound, Instahyre, Foundit, HiRist, company careers sites and tracking systems (Greenhouse, Lever, Workday, SmartRecruiters, Ashby, Workable and others) are parsed without AI. For the rest you can add your own key for Groq, Gemini or OpenRouter (free tiers) or Mistral, Claude or OpenAI (paid), or use none. Settings shows what each provider does with your emails and how to get a key. Alerts, recommendations and profile-view mail are skipped.
- **You choose what AI does:** only unclear emails (default), also fill empty fields, or check everything and suggest changes that you accept or reject. It never overwrites what you typed.
- **Your history is permanent:** deleting an email in Gmail never changes what Applidar saved. Follow-up emails are matched using saved data, and "Open in Gmail" also finds emails in Trash.
- **Your edits win:** fields you typed are never overwritten by a sync.
- **Re-scan with latest rules:** reads the emails already imported again after a parser update. It corrects only fields you haven't edited and never duplicates or deletes anything.
- **Careful with status:** rules never mark an offer. Offers and low-confidence results are saved to history, but the status only changes after you confirm.
- **Deadlines:** dates such as "within 48 hours" are read from the emails and listed under Action needed, soonest first. Mark them Done or Missed, or open a filled-in Google Calendar event (no calendar access needed).
- **Dashboard:** counts by status (Applied, Shortlisted / Next round, Assessment pending, Interview scheduled, Offer, Rejected, Position closed, Withdrawn), a chart by platform, search and filters, CSV export, and a Gmail button on every row.
- **Per-application history**, plus adding, editing and deleting by hand, and notes.
- **Needs review list** for emails the app couldn't read with confidence. Each one can be added as an application, attached to an existing one, or ignored, optionally with a rule that ignores emails like it from then on.

## Privacy and security

- Gmail access is `gmail.readonly` only. Email bodies and attachments are **never stored**. Applidar keeps only the extracted fields and Gmail message and thread IDs.
- Google refresh tokens and AI keys are encrypted (AES-256-GCM) inside Edge Functions. The browser never sees them.
- Every table has row-level security, so you can only read your own rows. Token and key tables can't be read from the browser at all.
- Email text is treated as untrusted data. The AI call has no tools, and its JSON output is checked against a schema.

No app is perfectly secure. The known remaining risks are listed in [docs/SECURITY.md](docs/SECURITY.md).

## Stack

React + TypeScript + Vite and Tailwind CSS on Cloudflare Pages. The backend is Supabase (Postgres with RLS, Auth, Deno Edge Functions, pg_cron). Tests use Vitest, with PGlite for database and RLS tests. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Run it locally

Requirements: Node 24+, Deno (for `check:functions`), a Supabase project and a Google Cloud OAuth client.

```bash
npm install
cp .env.example .env.local   # fill in VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY (public values only)
npm run dev                  # http://localhost:5173
```

To try the UI without a backend, open http://localhost:5173/?demo.

| Command | What it does |
|---|---|
| `npm test` | Unit, parser and database/RLS tests |
| `npm run lint` | oxlint |
| `npm run build` | Type check and production build |
| `npm run check:functions` | Type-check the Edge Functions with Deno |

### Backend setup (once)

1. Create a Supabase project, then `npx supabase login` and `npx supabase link`.
2. Apply the schema and auth config: `npx supabase db push --remote` and `npx supabase config push`.
3. Generate the encryption key and set the allowed addresses: `npm run setup:project`. This allows `http://localhost:5173`. For a published site, add its address: `npm run setup:project https://your-app.pages.dev`.
4. In Google Cloud, enable the Gmail API, set up the consent screen with the `gmail.readonly` scope and yourself as a test user, and create a Web OAuth client. Its redirect URIs are `http://localhost:5173/oauth/google` and `https://your-app.pages.dev/oauth/google`. Then run `npm run secrets:google`.
5. Deploy the Edge Functions: `npx supabase functions deploy --use-api`.
6. Sign-ups are off, so create your account in the Supabase dashboard under Authentication > Users, with "Auto Confirm User" on.
7. To publish the frontend, run `npm run build` and upload `dist/` to a static host. For Cloudflare Pages: `npx wrangler pages deploy dist --project-name your-app`. The link-preview tags in `index.html` name this site's address, so change them to yours.

Secrets go in Supabase secrets, never in `.env.local` or the repo. The design behind this is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Demo mode

Open any page with `?demo` (for example `/?demo`), or build with `VITE_DEMO=true`. The app then uses an in-memory copy of fictional sample data instead of Supabase. No network calls are made, edits last until you reload, and Gmail actions are disabled. "Leave demo" goes back to the normal login.

## Limits

- Invite-only: sign-ups are off. Accounts are created by the admin.
- While the Google OAuth app is in Testing mode, Gmail has to be reconnected every 7 days.
- The parser is tuned to common English-language templates. Unusual emails end up in Needs review.

What's done and what's next: [docs/ROADMAP.md](docs/ROADMAP.md).
