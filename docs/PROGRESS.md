# Progress

Resume here. Spec: `docs/PROJECT_BRIEF.md`. Rules: `AGENTS.md`.

## Current phase
Phase 1 — Architecture & accounts: done. Next is the Phase 2 (Design) plan.

## Done
### Phase 0 — Environment check (2026-12-12)
- OS: Windows 11, 16 GB RAM. Shell: PowerShell (Git Bash also available).
- Node v26.14.0, npm 11.21.3, Git 2.56.1 (author: GitHub noreply email).
- Installed via winget: GitHub CLI 2.106.1, Deno 2.9.9.
- Repo initialised on branch `main` with `.gitignore` (blocks `.env*` except `.env.example`).
- Added `AGENTS.md` (project rules) and `CLAUDE.md` (imports AGENTS.md).

- `gh` authenticated as `ADX-hub` (HTTPS, token in Windows keyring; scopes repo + workflow).

### Phase 1 — Architecture & accounts (2026-12-12)
- `docs/ARCHITECTURE.md`: stack confirmed, component diagram, where each secret lives, hosting + encryption choices, accounts list, costs, free-tier limits, decisions (§9).

## Decisions
- Supabase CLI: project dev dependency (`npx supabase`), added in Phase 3. No global install.
- Local Supabase via Docker Desktop: install before Phase 4 (needs `wsl --install` + reboot first).
- Hosting: Cloudflare Pages on the free `*.pages.dev` subdomain. No domain for now.
- Encryption: app-level AES-256-GCM (Web Crypto) with the key in Edge Function secrets; Vault only for the pg_cron shared secret.
- Auth: email + password; email confirmation off; admin password resets via the Supabase dashboard. Upgrade path: Gmail SMTP from a separate app-only Gmail account.
- Google OAuth: Testing mode while building. Before inviting friends, check whether unverified production works without an owned domain; switch if it does.
- First sync: 90 days default, per-user setting.
- Gemini free-tier data-use warning shown in Settings.
- Backups: Supabase free has none; CSV export (Phase 7) is the user's backup.

## Next
1. Phase 2 — Design: final schema, RLS policies, OAuth flow diagram, sync pipeline, `docs/SECURITY.md`. Show the plan, wait for approval.

## Open issues
- Sign-up control with confirmation off (ARCHITECTURE §10): invite-only vs email allowlist. Decide in Phase 4.
- Docker/WSL2 not installed yet (needed before Phase 4).
- Supabase free projects pause after ~7 days of low activity; accepted risk for v1.
- Before inviting friends: test unverified-production publishing with `*.pages.dev`.
