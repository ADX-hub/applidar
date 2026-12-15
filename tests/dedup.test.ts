import type { PGlite } from '@electric-sql/pglite'
import { beforeEach, expect, test } from 'vitest'
import { A, B, as, createDb } from './db.ts'

let db: PGlite
beforeEach(async () => { db = await createDb() })

const record = async (msg: string, type: string, at: string, appId: string | null = null, hold = false, user = A) =>
  (await as<{ id: string | null }>(db, 'service_role', null,
    `select record_email_event($1::uuid, $2::text, 't1', $3::timestamptz, $4::uuid, $5::jsonb, 'rules', $6::boolean) id`,
    [user, msg, at, appId, { event_type: type, company: 'Acme', platform: 'LinkedIn', confidence: 0.9 }, hold]))[0].id
const app = async (id: string | null) =>
  (await db.query<{ status: string; needs_review: boolean; platform: string }>('select * from applications where id = $1', [id])).rows[0]
const count = async (t: string) => (await db.query<{ n: number }>(`select count(*)::int n from ${t}`)).rows[0].n

test('same email twice creates one application and one event', async () => {
  expect(await record('m1', 'applied', '2026-12-01')).toBeTruthy()
  expect(await record('m1', 'applied', '2026-12-01')).toBeNull()
  expect([await count('applications'), await count('application_events')]).toEqual([1, 1])
})

test('re-listing an already processed email does not queue it again', async () => {
  const queue = () => db.query(`insert into processed_messages (user_id, gmail_message_id) values ($1, 'm1') on conflict do nothing`, [A])
  await queue()
  await record('m1', 'applied', '2026-12-01')
  await queue()
  expect((await db.query('select result from processed_messages')).rows).toEqual([{ result: 'job_related' }])
})

test('the same message id for two users stays separate', async () => {
  await record('m1', 'applied', '2026-12-01')
  expect(await record('m1', 'applied', '2026-12-01', null, false, B)).toBeTruthy()
})

test('status transitions', async () => {
  const id = await record('m1', 'applied', '2026-12-01')
  await record('m2', 'interview', '2026-12-05', id)
  expect((await app(id)).status).toBe('interview')
  await record('m3', 'acknowledged', '2026-12-06', id)
  await record('m4', 'assessment', '2026-12-06', id)
  expect((await app(id)).status).toBe('interview') // vague or lower steps never move it back
  await record('m5', 'rejected', '2026-12-02', id)
  expect((await app(id)).status).toBe('interview') // older than the current status
  await record('m6', 'offer', '2026-12-07', id, true)
  expect(await app(id)).toMatchObject({ status: 'interview', needs_review: true }) // held for the user
  await record('m7', 'rejected', '2026-12-08', id)
  expect(await app(id)).toMatchObject({ status: 'rejected', platform: 'LinkedIn' })
  expect(await count('application_events')).toBe(7)
})

test("an email cannot be attached to another user's application", async () => {
  const id = await record('m1', 'applied', '2026-12-01')
  await expect(record('m2', 'rejected', '2026-12-02', id, false, B)).rejects.toThrow()
})

test('only one sync can hold the lock', async () => {
  await db.query(`insert into google_connections (user_id, google_email, refresh_token_enc, scopes) values ($1, 'g', 'c', 's')`, [A])
  const lock = async () => (await as<{ l: boolean }>(db, 'service_role', null, 'select acquire_sync_lock($1, 60) l', [A]))[0].l
  expect([await lock(), await lock()]).toEqual([true, false])
})
