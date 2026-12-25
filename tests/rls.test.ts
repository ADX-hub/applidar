import { beforeAll, expect, test } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { A, B, as, createDb } from './db.ts'

let db: PGlite
let appB: string
const TABLES = ['profiles', 'google_connections', 'oauth_states', 'ai_credentials', 'applications',
  'application_events', 'processed_messages', 'sync_runs', 'ignore_rules', 'platforms', 'duplicate_pairs', 'ai_suggestions', 'deadlines']
const SECRET = ['google_connections', 'oauth_states', 'ai_credentials']

beforeAll(async () => {
  db = await createDb()
  for (const u of [A, B]) {
    await db.query(`insert into google_connections (user_id, google_email, refresh_token_enc, scopes) values ($1::uuid, $1::uuid::text || '@g', 'cipher', 's')`, [u])
    await db.query(`insert into ai_credentials (user_id, provider, api_key_enc, last4, model) values ($1, 'gemini', 'cipher', 'abcd', 'm')`, [u])
    await db.query(`insert into oauth_states values ($1::uuid::text, $1::uuid, 'v', 'r', now())`, [u])
    await db.query(`insert into processed_messages (user_id, gmail_message_id) values ($1, 'm1')`, [u])
    await db.query(`insert into sync_runs (user_id, trigger) values ($1, 'manual')`, [u])
    await as(db, 'authenticated', u, `insert into applications (company) values ('Co')`)
    await as(db, 'authenticated', u, `insert into ignore_rules (sender, subject_contains) values ('news.example', 'top jobs')`)
    await as(db, 'authenticated', u, `insert into applications (company, platform) values ('Co', 'Naukri')`)
    await db.query(`insert into duplicate_pairs (user_id, app_a, app_b)
      select $1::uuid, min(id::text)::uuid, max(id::text)::uuid from applications where user_id = $1`, [u])
    await db.query(`insert into ai_suggestions (user_id, application_id, field, current_value, suggested_value, confidence, gmail_message_id, email_at)
      select user_id, id, 'job_title', null, 'Analyst', 0.9, 'm1', now() from applications where user_id = $1 limit 1`, [u])
    await db.query(`insert into deadlines (user_id, application_id, kind, due_at, phrase, gmail_message_id, email_at)
      select user_id, id, 'reply', now(), 'by tomorrow', 'm1', now() from applications where user_id = $1 limit 1`, [u])
  }
  appB = (await db.query<{ id: string }>('select id from applications where user_id = $1 limit 1', [B])).rows[0].id
})

test('every public table has RLS enabled', async () => {
  const { rows } = await db.query<{ relname: string; relrowsecurity: boolean }>(
    `select relname, relrowsecurity from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'`)
  expect(rows.map((r) => r.relname).sort()).toEqual([...TABLES].sort())
  expect(rows.every((r) => r.relrowsecurity)).toBe(true)
})

test.each(TABLES.filter((t) => !SECRET.includes(t)))('user A sees only own rows in %s', async (t) => {
  const rows = await as<{ user_id: string }>(db, 'authenticated', A, `select user_id from ${t}`)
  expect(rows.length).toBeGreaterThan(0)
  expect(rows.every((r) => r.user_id === A)).toBe(true)
})

test.each(SECRET)('signed-in clients cannot read or write %s at all', async (t) => {
  await expect(as(db, 'authenticated', A, `select * from ${t}`)).rejects.toThrow(/permission denied/)
  await expect(as(db, 'authenticated', A, `delete from ${t}`)).rejects.toThrow(/permission denied/)
})

test.each(TABLES)('anonymous clients cannot read %s', async (t) => {
  await expect(as(db, 'anon', null, `select * from ${t}`)).rejects.toThrow(/permission denied/)
})

test("A cannot update, delete, forge or attach to B's rows", async () => {
  expect(await as(db, 'authenticated', A, `update applications set company = 'x' where id = $1 returning id`, [appB])).toEqual([])
  expect(await as(db, 'authenticated', A, `delete from applications where id = $1 returning id`, [appB])).toEqual([])
  await expect(as(db, 'authenticated', A, `insert into applications (user_id, company) values ($1, 'x')`, [B])).rejects.toThrow(/row-level security/)
  await expect(as(db, 'authenticated', A, `insert into application_events (application_id, event_type) values ($1, 'note')`, [appB])).rejects.toThrow(/foreign key/)
  await expect(as(db, 'authenticated', A, `update applications set user_id = $1`, [B])).rejects.toThrow()
})

test('my_integrations returns own safe fields only', async () => {
  const [{ r }] = await as<{ r: unknown }>(db, 'authenticated', A, 'select my_integrations() r')
  expect(JSON.stringify(r)).toContain(A)
  expect(JSON.stringify(r)).not.toContain(B)
  expect(JSON.stringify(r)).not.toContain('cipher')
  await expect(as(db, 'anon', null, 'select my_integrations()')).rejects.toThrow(/permission denied/)
})

test('ignore rules: values that could break a Gmail search are refused', async () => {
  for (const [sender, subject] of [['a b@x.com', null], ['x.com} OR {', null], ['x.com', 'say "hi"']]) {
    await expect(as(db, 'authenticated', A, `insert into ignore_rules (sender, subject_contains) values ($1, $2)`, [sender, subject])).rejects.toThrow(/check constraint/)
  }
})

test('round 2: platforms and duplicate pairs are guarded', async () => {
  // Clients can't delete platforms directly (that would strand applications) or write aliases.
  await expect(as(db, 'authenticated', A, `delete from platforms`)).rejects.toThrow(/permission denied/)
  await expect(as(db, 'authenticated', A, `insert into platforms (name, aliases) values ('X', '{linkedin}')`)).rejects.toThrow(/permission denied/)
  await expect(as(db, 'authenticated', A, `insert into duplicate_pairs (user_id, app_a, app_b) values ($1, $2, $2)`, [A, appB])).rejects.toThrow(/permission denied/)
  // B's rows are out of reach of A's actions.
  const [pB] = await db.query<{ id: string }>('select id from platforms where user_id = $1 and name = $2', [B, 'Naukri']).then((r) => r.rows)
  await expect(as(db, 'authenticated', A, 'select rename_platform($1, $2)', [pB.id, 'Hacked'])).rejects.toThrow()
  await expect(as(db, 'authenticated', A, 'select delete_platform($1, $2)', [pB.id, 'Other'])).rejects.toThrow()
  const bApps = (await db.query<{ id: string }>('select id from applications where user_id = $1', [B])).rows
  await expect(as(db, 'authenticated', A, 'select merge_applications($1, $2, $3)', [bApps[0].id, bApps[1].id, {}])).rejects.toThrow()
  expect((await db.query('select 1 from applications where user_id = $1', [B])).rows).toHaveLength(2)
  await expect(as(db, 'authenticated', A, 'select keep_both($1, $2)', [bApps[0].id, [bApps[1].id]])).rejects.toThrow(/not found/)
  await expect(as(db, 'anon', null, 'select keep_both($1, $2)', [bApps[0].id, [bApps[1].id]])).rejects.toThrow(/permission denied/)
  const [aApp] = (await db.query<{ id: string }>('select id from applications where user_id = $1 limit 1', [A])).rows
  await as(db, 'authenticated', A, 'select keep_both($1, $2)', [aApp.id, [bApps[0].id]]) // B's application is ignored
  expect((await db.query(`select 1 from duplicate_pairs where status = 'kept_both'`)).rows).toEqual([])
  for (const fn of ['detect_duplicates($1)', 'mark_no_response($1)', 'maintain_applications($1)', 'merge_core($1, $1, $1, \'{}\', null)']) {
    await expect(as(db, 'authenticated', A, `select ${fn}`, [B])).rejects.toThrow(/permission denied/)
  }
})

test('round 3: suggestions can only be resolved by their owner, and clients cannot write them', async () => {
  for (const sql of [`update ai_suggestions set suggested_value = 'x'`, 'delete from ai_suggestions', 'insert into ai_suggestions (user_id) values (auth.uid())']) {
    await expect(as(db, 'authenticated', A, sql)).rejects.toThrow(/permission denied/)
  }
  const [sB] = (await db.query<{ id: string }>('select id from ai_suggestions where user_id = $1', [B])).rows
  for (const accept of [true, false]) {
    expect(await as(db, 'authenticated', A, 'select resolve_suggestions($1, $2) n', [[sB.id], accept])).toEqual([{ n: 0 }])
  }
  expect((await db.query('select status from ai_suggestions where user_id = $1', [B])).rows).toEqual([{ status: 'open' }])
  await expect(as(db, 'anon', null, 'select resolve_suggestions($1, true)', [[sB.id]])).rejects.toThrow(/permission denied/)
  await expect(as(db, 'authenticated', A, 'update profiles set ai_check_total = 1')).rejects.toThrow(/permission denied/)
  for (const fn of ['queue_ai_tasks($1)', `ai_fill($1, 'm1', '{}')`, `ai_suggest($1, 'm1', '{}', '')`, 'ai_check_messages($1)', `known_platform($1, 'x')`]) {
    await expect(as(db, 'authenticated', A, `select ${fn}`, [B])).rejects.toThrow(/permission denied/)
  }
})

test('clients cannot call the internal functions', async () => {
  await expect(as(db, 'authenticated', A, `select acquire_sync_lock($1, 60)`, [B])).rejects.toThrow(/permission denied/)
  await expect(as(db, 'authenticated', A, `select record_email_event($1,'m','t',now(),null,'{}','ai',false)`, [B])).rejects.toThrow(/permission denied/)
})

test('manual status change is written to the history', async () => {
  await as(db, 'authenticated', A, `update applications set status = 'interview'`)
  const rows = await as<{ event_type: string }>(db, 'authenticated', A, 'select event_type from application_events')
  expect([...new Set(rows.map((r) => r.event_type))].sort()).toEqual(['applied', 'interview'])
})
