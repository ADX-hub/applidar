import { beforeAll, expect, test } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { A, B, as, createDb } from './db.ts'

let db: PGlite
let appB: string
const TABLES = ['profiles', 'google_connections', 'oauth_states', 'ai_credentials', 'applications',
  'application_events', 'processed_messages', 'sync_runs', 'ignore_rules']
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
  }
  appB = (await db.query<{ id: string }>('select id from applications where user_id = $1', [B])).rows[0].id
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

test('clients cannot call the internal functions', async () => {
  await expect(as(db, 'authenticated', A, `select acquire_sync_lock($1, 60)`, [B])).rejects.toThrow(/permission denied/)
  await expect(as(db, 'authenticated', A, `select record_email_event($1,'m','t',now(),null,'{}','ai',false)`, [B])).rejects.toThrow(/permission denied/)
})

test('manual status change is written to the history', async () => {
  await as(db, 'authenticated', A, `update applications set status = 'interview'`)
  const rows = await as<{ event_type: string }>(db, 'authenticated', A, 'select event_type from application_events')
  expect(rows.map((r) => r.event_type).sort()).toEqual(['applied', 'interview'])
})
