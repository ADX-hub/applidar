# Learn from my corrections: design

Status (2026-12-25): **paused, design only.** No code or migration exists yet. Don't resume until the user says so.
When resuming: build locally, show the migration dry run first, and get approval before pushing or deploying.

## What was asked for

- When I change a value that came from an email, or resolve a Needs review or Possible duplicates item, ask:
  "App got it wrong, fix similar emails", "Only this one" or "Something changed in real life". Only the first creates a rule.
- Keep rules narrow: exact sender plus a subject pattern. Never a rule for a whole job site such as linkedin.com.
- Before saving, preview which existing emails the rule would affect.
- Never overwrite what I typed.
- Order: my learned rules, then built-in rules, then AI.
- Send AI a few relevant past corrections as examples, treated as data and not instructions.
- Settings → Learned rules: see, edit, switch off or delete each rule, and how often it was used.
- If two rules conflict, send the email to Needs review.
- Turn my corrections into anonymised tests, so each new version is checked against past mistakes. Show how many it gets right.
- Rules are private to each user, with RLS.
- Show the migration dry run first.

## Migration

Planned name: `supabase/migrations/20261226000001_learned_rules.sql` (use a later timestamp if other migrations land first).
Generate the two long functions from the newest live SQL, so nothing else in them changes.

- **`learned_rules`**
  - `sender`: a full address with @ (check constraint), never a domain.
  - `subject_pattern`: `*` wildcard, plus captures `{company}`, `{job_title}`, `{location}`, `{requisition_id}`, `{recruiter_name}`, `{recruiter_email}`.
  - `body_pattern` (optional): one line the email must also contain.
  - `company`, `platform`, `event_type`, `ignore`, `keep_separate`, `enabled`, timestamps.
  - Checks: enough literal letters (8 with wildcards, 3 for an exact subject), and the rule must do something.
  - RLS on own rows. The client may select, delete and update `enabled` only. The server writes the rest, after a preview.
- **`corrections`**
  - Primary key (`user_id`, `gmail_message_id`); `rule_id` (set null on delete); `sender_key` (short fingerprint); `masked` jsonb; `expected` jsonb.
  - RLS on own rows. The client may select and delete only.
- **Other columns:** `processed_messages.learned_rules uuid[]`, `applications.keep_separate`.
- **`learned_rule_usage()`**: counts emails per rule, runs as the caller.
- **`duplicate_candidates`**: skip pairs where both are `keep_separate`, unless they match exactly or share an ID.
- **`record_email_event`**: a `learned` flag in `p_data`.
  - A learned rule can undo a status that came from the same email's earlier wrong reading, falling back to the other events' status.
  - It can settle a held event, clearing a `rules_unsure` or `ai_unsure` review.
  - An email older than a status the user set by hand never changes that status.

## Shared code

- **`_shared/learned.ts`**
  - Linear glob matcher, with no regex backtracking.
  - `applyLearned`: if two rules disagree, or a rule and an old `ignore_rules` entry disagree, the email goes to Needs review with the new reason `rules_conflict`.
  - `readLearned`, `suggestRule`, `validateRule`.
  - `isSharedSender`: job sites and tracking systems, except Workday company tenants. A fixed company isn't allowed for a shared sender; it must be captured from the email.
- **Order of reading:** `parseWithRules(email, known)`, `readEmail(email, known)` and `parseAiOutput` take the known values, so learned rules win over built-in rules, and those over AI. Offers still always need confirmation.
- **`_shared/anonymise.ts`**
  - Keep only words from a fixed job-email vocabulary. Replace names, numbers, links and addresses, and use an invented company and title.
  - Shrink to the lines needed to repeat the mistake. Store only if the masked copy behaves like the original.
  - The same rows are the tests and the AI examples: up to 3 from the same sender, in the user message as data, and the prompt says so.
- **`_shared/learn.ts` and a new Edge Function `learn`** (needs an entry in `supabase/config.jsonc`)
  - Actions: draft, preview, save, note.
  - Preview lists the sender's emails already in the ledger with from → to, and the typed fields that stay.
  - Refuse a status or ignore rule that matches 80% or more of at least 5 emails from a shared sender.
  - Saving marks the affected emails `rescan` and runs the existing re-scan slices (`mode: 'rescan', start: false`). `deleted_by_user` is never touched.

## Screens

- **The question:** an app-level `LearnProvider` with `ask(corrections)`, called after the change is saved.
  - "App got it wrong, fix similar emails": draft, preview, save a rule.
  - "Only this one": stores the test, no rule.
  - "Something changed in real life": stores nothing.
  - Several corrections are handled one by one, with Skip.
- **Where it is asked:** application edit and platform change; bulk status and platform; review Add, Attach, Ignore, Looks right, bulk Ignore and Delete; duplicates Merge, Keep both and Delete.
- **When:** only if the value came from an email and the user hadn't already typed it.
- **Old "Always ignore" dialog:** replaced, because it allowed rules for a whole domain. Old `ignore_rules` are listed in Settings with delete.
- **Settings → Learned rules:** see, edit (with preview), switch off, delete, usage count.
- **Score:** "this version gets X of Y past corrections right" (right, unsure, wrong), computed in the browser. Downloadable for a git-ignored local Vitest regression test.
- **Demo mode:** needs a stand-in for `learn` and the new tables.
- **Not learnable:** work mode, job link and applied date. Tell the user so.

## Tests to update

- `tests/rls.test.ts`: table list.
- `tests/admin.ts`.
- The round 3 `select *` migration test: exclude the new columns.
