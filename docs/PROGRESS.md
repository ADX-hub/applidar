# Progress

Resume here. Spec: `docs/PROJECT_BRIEF.md`. Rules: `AGENTS.md`.

## Current phase
Phase 1 — Architecture & accounts: plan not yet written or approved.

## Done
### Phase 0 — Environment check (2026-12-12)
- OS: Windows 11, 16 GB RAM. Shell: PowerShell (Git Bash also available).
- Node v26.14.0, npm 11.21.3, Git 2.56.1 (author: GitHub noreply email).
- Installed via winget: GitHub CLI 2.106.1, Deno 2.9.9.
- Repo initialised on branch `main` with `.gitignore` (blocks `.env*` except `.env.example`).
- Added `AGENTS.md` (project rules) and `CLAUDE.md` (imports AGENTS.md).

## Decisions
- Supabase CLI: project dev dependency (`npx supabase`), added in Phase 3. No global install.
- Local Supabase via Docker Desktop: yes, install before Phase 4 (needs `wsl --install` + reboot first).

## Next
1. User runs `gh auth login` in their own terminal (browser login; never paste tokens in chat).
2. Write the Phase 1 plan → user approval → `docs/ARCHITECTURE.md`.

## Open issues
- `gh` is not yet authenticated.
- Docker/WSL2 not installed yet (needed before Phase 4).
