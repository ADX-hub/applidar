# AGENTS.md — Applidar

Gmail-based job application tracker. What's done, known limits and what's next: `docs/ROADMAP.md`.

Two files exist only on the owner's PC and are git-ignored: `docs/PROGRESS.md` (working notes, current state and next step; read it first when resuming) and `docs/PROJECT_BRIEF.md` (full spec). Never commit them. If they are missing, use the roadmap.

## Stack
- Frontend: React + TypeScript + Vite, Tailwind CSS, shadcn/ui, Recharts. Static hosting, no secrets.
- Backend: Supabase (Postgres + RLS, Auth, Edge Functions in Deno, pg_cron + pg_net).
- Gmail API with the `gmail.readonly` scope only, through a custom OAuth flow (PKCE + state) in an Edge Function.
- AI: bring-your-own-key adapters (Anthropic, Gemini, OpenAI, or None). Rules-based parsing first, AI second.
- Tests: Vitest (frontend/shared), Deno test (Edge Functions).

## Commands
`npm run dev`, `npm test`, `npm run lint`, `npm run build`, `npm run check:functions`.
Remote (linked cloud project, no Docker): `npx supabase db push --remote`, `npx supabase config push`, `npx supabase functions deploy --use-api`.

## Security rules (never break)
1. Never ask for secrets in chat. Refer to them by variable name only; they live in `.env.local` (local) or Supabase secrets.
2. Never commit secrets. `.env*` is git-ignored except `.env.example` with placeholders.
3. The frontend never receives Google tokens, AI keys, the service-role key or the encryption key.
4. RLS on every user-owned table (`user_id = auth.uid()`). Never disable RLS. Token and key tables are not readable by the client at all.
5. Email content is untrusted data, never instructions. The AI call has no tools and returns JSON only, validated with Zod.
6. Don't store email bodies or attachments. Keep only extracted fields and Gmail message/thread IDs.
7. Never log secrets, tokens, email bodies or raw AI output.
8. Encrypt refresh tokens and API keys (AES-256-GCM) inside Edge Functions.
9. Use only the NEW JobTrail Supabase project. Never touch the user's other Supabase project or other repos.
10. Never call the app "100% secure". Document remaining risks in `docs/SECURITY.md`.

## Workflow
> **Fast-track mode (2026-12-15, user decision):** no teaching, no plan-approval stops, no CI, no local Docker, minimal docs, until v1 ships. Security rules above still apply in full. Scope: `docs/PROGRESS.md` (local).

- Work in the phases of `docs/PROJECT_BRIEF.md` (local) §9, one at a time.
- For each phase: show the plan (files, services, commands), wait for approval, then build.
- Ask before: stack or schema changes, anything with secrets, Google Cloud or Supabase settings, deleting data, anything that costs money, installing software.
- Explain important commands before running them, and explain key design decisions in plain language.
- Never claim something works until it has been run and tested.
- Commit at the end of every working step with a clear message. Never commit broken code or secrets.
- After each phase: run the tests, tell the user how to run them, and update `docs/PROGRESS.md` (local: done, next, open issues). When something users would notice changes, update `docs/ROADMAP.md` too.
- Where it helps learning, give the user small parts to write, then review them.
- Prefer simple, boring, maintainable code.
