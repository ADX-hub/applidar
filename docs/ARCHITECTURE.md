# JobTrail — Architecture (Phase 1)

Status: proposed 2026-12-12; user decisions recorded in §9. Detailed schema, RLS policies, OAuth sequence and threat model come in Phase 2 (`docs/SECURITY.md`).

## 1. Stack (confirmed, no changes from the brief)

| Layer | Choice | Why |
|---|---|---|
| UI | React + TypeScript + Vite | Fast dev server, static build output, TypeScript catches mistakes early. |
| Styling / components | Tailwind CSS + shadcn/ui | shadcn copies accessible (Radix-based) components into our repo, so we own and can read the code. |
| Charts | Recharts | Simple declarative charts, enough for totals / by-status / by-platform. |
| Database | Supabase Postgres + Row Level Security | Privacy enforced by the database itself, not by frontend filtering. |
| Auth | Supabase Auth, email + password (decided) | Built in, issues JWTs that RLS understands (`auth.uid()`). |
| Privileged code | Supabase Edge Functions (Deno) | The only place secrets, Google tokens and AI keys exist. |
| Scheduling | `pg_cron` + `pg_net` | Runs inside Postgres; no extra scheduler service. |
| Gmail | Gmail REST API, `gmail.readonly` only | Least privilege: we can't send, delete or modify mail. |
| Validation | Zod | One schema validates AI output and form input; rejects anything malformed. |
| Tests | Vitest (frontend + shared logic), `deno test` (Edge Functions), SQL tests for RLS | |
| Hosting | **Cloudflare Pages** (`*.pages.dev`) | See §4. |

## 2. How the pieces connect

```mermaid
flowchart LR
  B[Browser<br/>React SPA<br/>holds: anon key + user JWT only]
  subgraph CF[Cloudflare Pages]
    S[Static files<br/>*.pages.dev]
  end
  subgraph SB[Supabase - NEW project]
    A[Auth]
    DB[(Postgres + RLS)]
    EF[Edge Functions<br/>google-oauth, sync,<br/>scheduled-sync, ai-key, delete-account]
    C[pg_cron + pg_net]
  end
  G[Google OAuth + Gmail API]
  AI[Anthropic / Gemini / OpenAI APIs]

  B -- loads app --> S
  B -- sign in --> A
  B -- reads/writes own rows (RLS) --> DB
  B -- calls with user JWT --> EF
  EF -- service role --> DB
  EF -- OAuth code exchange, Gmail reads --> G
  EF -- user's own key, JSON-only call --> AI
  C -- daily, with shared secret --> EF
```

Key idea: the browser only ever talks to Supabase as *the logged-in user*. Everything that needs a secret happens in an Edge Function, which checks the user's JWT first and then uses the service role internally.

## 3. Where every secret lives

| Secret | Stored in | Who can read it |
|---|---|---|
| Supabase anon (publishable) key | `.env.local`, Cloudflare build vars | Public by design; RLS is what protects data |
| Supabase service-role key | Supabase (auto-provided to Edge Functions) | Edge Functions only |
| Google OAuth client ID | Edge Function secret (`GOOGLE_CLIENT_ID`) | Edge Functions (not secret, but kept server-side) |
| Google OAuth client secret | Edge Function secret (`GOOGLE_CLIENT_SECRET`) | Edge Functions only |
| Encryption master key | Edge Function secret (`TOKEN_ENCRYPTION_KEY`) | Edge Functions only — never in the DB or repo |
| Scheduled-sync shared secret | Edge Function secret + Supabase Vault (for pg_cron to send it) | Edge Functions + the cron job |
| Users' Google refresh tokens | `google_connections`, **encrypted** | Edge Functions only (no client RLS read policy) |
| Users' AI API keys | `ai_credentials`, **encrypted** | Edge Functions only; UI shows provider + last 4 |
| SMTP credentials (later upgrade only, see §6) | Supabase Auth dashboard settings | Supabase |

Nothing in the right-hand column is ever the browser.

## 4. Hosting: Cloudflare Pages (decided)

- Free `<project>.pages.dev` subdomain, so no domain purchase is needed for v1.
- Static asset requests are free and unlimited; the free plan allows 500 builds/month (we deploy from `main` only).
- `_headers` file for security headers / CSP (Phase 9); `_redirects` for single-page-app routing.
- Note: Cloudflare now recommends Workers static assets for *new* projects (that gives a `*.workers.dev` address instead). Pages remains supported and fits our needs; moving later is a config change, not a rewrite.
- Alternatives considered: Netlify (fine, smaller free bandwidth), Vercel (Hobby plan is non-commercial only).
- A custom domain is a possible later upgrade.

## 5. Encryption recommendation: app-level AES-256-GCM (not Vault)

- Encrypt in the Edge Function with the Web Crypto API (built into Deno, no library).
- Random 12-byte IV per value; store `v1:<iv>:<ciphertext>` so we can rotate keys later (`v2:`…).
- Use "additional authenticated data" = `user_id + purpose`, so a ciphertext copied into another user's row fails to decrypt.
- **Why not Vault for these:** Vault's key is managed inside the same Supabase project, and decrypted values are reachable by any SQL running as a privileged role. With app-level encryption, a leaked database dump or a SQL-level mistake exposes only ciphertext; an attacker also needs the Edge Function secret. Vault is still a good fit for the one secret pg_cron must send (§3).
- Trade-off: we own the crypto code, so it gets dedicated unit tests (round-trip, tampering detected, wrong user rejected).

## 6. Accounts and settings you'll need (set up in the phase noted, not now)

| # | Account / setting | Phase | Notes |
|---|---|---|---|
| 1 | GitHub private repo, secret scanning + push protection on | 3 | `gh` is ready. |
| 2 | Docker Desktop (+ `wsl --install`, reboot) | before 4 | Local Supabase for safe RLS tests. |
| 3 | **New** Supabase project (free) | 4 | In a new or existing org; never the existing app's project. |
| 4 | Supabase Auth settings | 4 | Email provider on, **email confirmation off**. Password resets done by the admin in the Supabase dashboard. No SMTP needed for v1. |
| 5 | New Google Cloud project | 5 | Enable Gmail API; OAuth consent screen = External, **Testing** mode; scope `gmail.readonly`; add friends as test users; OAuth client type "Web application" with the Edge Function callback URL. |
| 6 | Cloudflare account (Pages) | 9 | Free plan, `*.pages.dev` subdomain. |

**Documented upgrade path for auth email:** a separate, app-only Gmail account (never your personal one) with 2-Step Verification and an app password, configured as custom SMTP in Supabase (`smtp.gmail.com:587`). Gmail caps sending at roughly 500 emails/day, far above our needs. This enables email confirmation and self-service password reset. A custom domain + transactional email provider is the later, more professional option.
| 7 | AI API keys (optional, per user) | 6 | Each user brings their own. |

## 7. Costs

| Item | Cost |
|---|---|
| Supabase, Google Cloud, Cloudflare, GitHub | $0 on free tiers |
| AI extraction | Paid by each user with their own key (pay-as-you-go), or $0 with "None" / Gemini free tier |
| Domain | $0 for v1 (`*.pages.dev`); ≈ $10/year if added later |
| Auth email | $0 (confirmation off; Gmail SMTP upgrade is also free) |

## 8. Free-tier limits that shape the design

| Limit | Effect | How we handle it |
|---|---|---|
| Google unverified app: max 100 users; Testing mode: refresh tokens expire after 7 days | Gmail access silently stops weekly | Detect `invalid_grant` → set `needs_reconnect` → "Reconnect Gmail" banner. |
| Supabase free project pauses after ~7 days of low activity (reports of pausing even when active) | App goes offline until restored | Daily sync writes to the DB; document "restore in dashboard"; acceptable for a friends-only v1. |
| Edge Function wall clock 150 s on free plan, plus CPU and memory limits | Can't process a whole inbox in one call | Batches of 20–25 emails, progress saved after each, resume on next call. |
| Gmail API per-user rate limits | 429 errors on big first syncs | Exponential backoff; first sync capped at 90 days. |
| AI provider rate limits / outages | Extraction fails | Mark emails "pending AI", retry next sync; rules-based parsing still works. |
| Cloudflare Pages free: 500 builds/month | Too many deploys | Deploy from `main` only. |
| Supabase free plan: **no automatic backups**, no point-in-time recovery | A bad migration or accidental delete is permanent | Migrations tested locally first (`supabase db reset`); each user can **export their applications as CSV** (Phase 7) as a personal backup; optional admin `supabase db dump` before risky changes (the dump contains encrypted tokens, so store it privately and never commit it). |

## 9. Decisions (2026-12-12)

1. **Google mode:** *Testing* while building (weekly reconnect expected). **Before inviting friends:** check whether *unverified production* mode can be published without a domain we own (consent-screen homepage/privacy links and authorized domains using the `*.pages.dev` subdomain). If it works, switch (no 7-day token expiry; users see a "Google hasn't verified this app" warning; 100-user cap still applies).
2. **Sign-in:** email + password.
3. **Auth email:** no domain for now. Email confirmation off; admin password resets from the Supabase dashboard. Upgrade path: Gmail SMTP from a separate app-only account (§6). Custom domain later, maybe.
4. **First sync:** 90 days by default, stored as a per-user setting (e.g. `profiles.initial_sync_days`).
5. **Gemini:** show the free-tier data-use warning in Settings.

## 10. Open question (raised by decision 3)

- **Sign-up control (Phase 4):** with email confirmation off, anyone who finds the URL can sign up, including with an email address they don't own. Recommendation: turn off public sign-ups in Supabase and create friends' accounts from the dashboard (invite-only). Alternative: keep sign-ups open but limited to an email allowlist checked in the database. To decide in the Phase 4 plan.
