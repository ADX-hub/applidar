import type { PGlite } from '@electric-sql/pglite'
import { beforeEach, expect, test } from 'vitest'
import type { Extraction } from '../supabase/functions/_shared/extraction.ts'
import { findApplication, type AppRow } from '../supabase/functions/_shared/match.ts'
import { A, as, createDb } from './db.ts'

// Feedback round 1: emails are history, the user's typing wins, re-scans never duplicate or delete.

let db: PGlite
beforeEach(async () => { db = await createDb() })

const data = (o: Partial<Extraction> = {}) => ({
  event_type: 'applied', company: 'Acme', job_title: 'Data Analyst', platform: 'Company website', ats: null, confidence: 0.9, ...o,
})
interface Opts { thread?: string; appId?: string | null; part?: number; rfc822?: string | null; rescan?: boolean; hold?: boolean }
const record = async (msg: string, at: string, d: object, o: Opts = {}) =>
  (await as<{ id: string | null }>(db, 'service_role', null,
    `select record_email_event($1::uuid, $2, $3, $4::timestamptz, $5::uuid, $6::jsonb, 'rules', $7, $8, $9, $10) id`,
    [A, msg, o.thread ?? `t-${msg}`, at, o.appId ?? null, d, o.hold ?? false, o.part ?? 0, o.rfc822 ?? null, o.rescan ?? false]))[0].id
type App = { id: string; company: string; job_title: string | null; location: string | null; platform: string; ats: string | null; status: string; needs_review: boolean; user_edited: string[] }
const app = async (id: string | null) => (await db.query<App>('select * from applications where id = $1', [id])).rows[0]
const count = async (t: string) => (await db.query<{ n: number }>(`select count(*)::int n from ${t}`)).rows[0].n
const asUser = <T>(sql: string, params: unknown[] = []) => as<T>(db, 'authenticated', A, sql, params)

test('new statuses: shortlisted moves forward, position closed ends it', async () => {
  const id = await record('m1', '2026-12-01', data())
  await record('m2', '2026-12-03', data({ event_type: 'shortlisted' }), { appId: id })
  expect((await app(id)).status).toBe('shortlisted')
  await record('m3', '2026-12-05', data({ event_type: 'assessment' }), { appId: id })
  expect((await app(id)).status).toBe('assessment')
  await record('m4', '2026-12-06', data({ event_type: 'shortlisted' }), { appId: id })
  expect((await app(id)).status).toBe('assessment') // never backwards
  await record('m5', '2026-12-08', data({ event_type: 'position_closed' }), { appId: id })
  expect((await app(id)).status).toBe('position_closed')
  await record('m6', '2026-12-09', data({ event_type: 'interview' }), { appId: id })
  expect(await app(id)).toMatchObject({ status: 'position_closed', needs_review: true }) // contradiction: ask the user
})

test('1.2 original email deleted, follow-up still matches from stored data only, no duplicate', async () => {
  const first = await record('m1', '2026-12-01', data({ ats: 'Lever' }))
  // The first email is now gone from Gmail. Nothing reads it again: matching uses the database only.
  const apps = (await db.query<AppRow>('select id, company, job_title, job_url, requisition_id, applied_at::text, platform from applications')).rows
  const followUp = { ...data({ event_type: 'rejected', company: 'ACME Pvt Ltd' }), location: null, work_mode: null,
    requisition_id: null, recruiter_name: null, recruiter_email: null, job_url: null } as Extraction
  const match = findApplication(apps, [], followUp, new Date('2026-12-10'))
  expect(match).toEqual({ id: first, hold: false })
  await record('m2', '2026-12-10', followUp, { appId: match.id })
  expect([await count('applications'), await count('application_events')]).toEqual([1, 2])
  expect((await app(first)).status).toBe('rejected')
})

test('1.4 manual entry: emails add events and advance the status, but never overwrite typed fields', async () => {
  const [{ id }] = await asUser<{ id: string }>(
    `insert into applications (company, job_title, platform) values ('Vardeco', 'Consultant', 'Indeed') returning id`)
  expect((await app(id)).user_edited.sort()).toEqual(['applied_at', 'company', 'job_title', 'platform'])
  await record('m1', '2026-12-05', data({ event_type: 'shortlisted', company: 'VARDECO Consulting', job_title: 'Other role', platform: 'Company website', ats: 'Keka' }), { appId: id })
  await record('m1', '2026-12-05', { ...data({ event_type: 'shortlisted', company: 'VARDECO Consulting', job_title: 'Other role' }), location: 'Pune' }, { appId: id, rescan: true })
  expect(await app(id)).toMatchObject({ company: 'Vardeco', job_title: 'Consultant', platform: 'Indeed', status: 'shortlisted', location: 'Pune' })
})

test('1.4 edits are tracked per field and survive a re-scan; other fields are corrected', async () => {
  const id = await record('m1', '2026-12-01', data({ company: 'hiring team', job_title: null, platform: 'Company website', ats: 'Lever' }))
  await asUser(`update applications set job_title = 'Implementation Consultant' where id = $1`, [id])
  await asUser(`update applications set user_edited = '{}' where id = $1`, [id]) // a client can't clear the list
  expect((await app(id)).user_edited).toEqual(['job_title'])
  await record('m1', '2026-12-01', data({ company: 'Fernbrook', job_title: 'Junior Engineer', platform: 'TavoLingo', ats: 'Lever' }), { rescan: true, rfc822: 'abc@mail.example' })
  expect(await app(id)).toMatchObject({ company: 'Fernbrook', job_title: 'Implementation Consultant', platform: 'TavoLingo', ats: 'Lever' })
  const ev = (await db.query<{ rfc822_message_id: string }>('select rfc822_message_id from application_events')).rows
  expect(ev).toEqual([{ rfc822_message_id: 'abc@mail.example' }]) // backfilled, no second event
  expect(await count('applications')).toBe(1)
})

test('re-scan of a later email only fills gaps, it does not rename the application', async () => {
  const id = await record('m1', '2026-12-01', data({ company: 'Acme' }))
  await record('m2', '2026-12-04', data({ event_type: 'interview', company: 'Acme Global', job_title: null }), { appId: id })
  await record('m2', '2026-12-04', data({ event_type: 'interview', company: 'Acme Global', job_title: 'Analyst' }), { rescan: true })
  expect(await app(id)).toMatchObject({ company: 'Acme', job_title: 'Data Analyst', status: 'interview' })
})

test('one email with several roles makes one application per role, idempotently', async () => {
  const roles = ['Tax Analyst', 'Audit Associate', 'Risk Consultant']
  for (const [part, job_title] of roles.entries()) await record('m1', '2026-12-01', data({ company: 'EYX', job_title }), { part })
  expect(await record('m1', '2026-12-01', data({ company: 'EYX', job_title: roles[1] }), { part: 1 })).toBeNull()
  expect([await count('applications'), await count('application_events')]).toEqual([3, 3])
})

test('re-scan never re-flags or moves a status the email already set', async () => {
  const id = await record('m1', '2026-12-01', data())
  await asUser(`update applications set status = 'withdrawn' where id = $1`, [id])
  await record('m1', '2026-12-01', data(), { rescan: true })
  expect(await app(id)).toMatchObject({ status: 'withdrawn', needs_review: false })
})
