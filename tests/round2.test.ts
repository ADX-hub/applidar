import type { PGlite } from '@electric-sql/pglite'
import { beforeEach, describe, expect, test } from 'vitest'
import { needsHold, type Email, type Extraction } from '../supabase/functions/_shared/extraction.ts'
import { findApplication, normCompany, base, type AppRow } from '../supabase/functions/_shared/match.ts'
import { parseWithRules } from '../supabase/functions/_shared/rules.ts'
import { findSameJob, mergeDefaults, mergedStatus } from '../src/lib/merge.ts'
import { A, as, createDb } from './db.ts'
import * as f from './fixtures.ts'

// Feedback round 2: duplicates, "Why?", status mapping, Indeed, no response, Recently deleted, platforms.
// All names are invented.

let db: PGlite
beforeEach(async () => { db = await createDb() })

type App = {
  id: string; company: string; job_title: string | null; platform: string; status: string; status_manual: boolean
  needs_review: boolean; user_edited: string[]; deleted_at: string | null; starred: boolean; applied_at: string
}
const apps = async () => (await db.query<App>('select * from applications where user_id = $1 order by applied_at', [A])).rows
const app = async (id: string | null) => (await db.query<App>('select * from applications where id = $1', [id])).rows[0]
const events = async (id: string) =>
  (await db.query<{ event_type: string; reason: string | null; details: string | null; gmail_message_id: string | null }>(
    'select event_type, reason, details, gmail_message_id from application_events where application_id = $1 order by event_at, created_at', [id])).rows
const ledger = async (msg: string) =>
  (await db.query<{ result: string }>('select result from processed_messages where user_id = $1 and gmail_message_id = $2', [A, msg])).rows[0]?.result
const service = <T>(sql: string, params: unknown[] = []) => as<T>(db, 'service_role', null, sql, params)
const asUser = <T>(sql: string, params: unknown[] = []) => as<T>(db, 'authenticated', A, sql, params)
const pairs = async () =>
  (await db.query<{ app_a: string; app_b: string; status: string; reason: string }>('select * from duplicate_pairs where user_id = $1', [A])).rows
const maintain = async () => (await service<{ r: { merged: number; no_response: number } }>('select maintain_applications($1) r', [A]))[0].r

/** What sync.ts does with one email: parse, match from stored data only, save. */
async function ingest(email: Email, msg: string, at: string, o: { thread?: string; rescan?: boolean } = {}) {
  const r = parseWithRules(email)
  if (r.kind !== 'match') throw new Error(`expected a match, got ${r.kind}`)
  await db.query('insert into processed_messages (user_id, gmail_message_id) values ($1, $2) on conflict do nothing', [A, msg])
  const rows = (await db.query<AppRow>('select id, company, job_title, job_url, requisition_id, applied_at::text, platform, deleted_at::text from applications where user_id = $1', [A])).rows
  const thread = (await db.query<{ application_id: string }>('select application_id from application_events where user_id = $1 and gmail_thread_id = $2', [A, o.thread ?? `t-${msg}`])).rows
  const match = findApplication(rows, thread.map((t) => t.application_id), r.data, new Date(at))
  const [{ id }] = await service<{ id: string | null }>(
    `select record_email_event($1::uuid, $2, $3, $4::timestamptz, $5::uuid, $6::jsonb, 'rules', $7, 0, null, $8) id`,
    [A, msg, o.thread ?? `t-${msg}`, at, match.id, r.data, match.hold || needsHold(r.data), o.rescan ?? false])
  return id
}
const data = (o: Partial<Extraction> = {}) => ({
  event_type: 'applied', company: 'Acme', job_title: 'Data Analyst', platform: 'LinkedIn', ats: null, confidence: 0.9, ...o,
})
const record = async (msg: string, at: string, d: object, appId: string | null = null, rescan = false) => {
  await db.query('insert into processed_messages (user_id, gmail_message_id) values ($1, $2) on conflict do nothing', [A, msg])
  return (await service<{ id: string | null }>(
    `select record_email_event($1::uuid, $2, $3, $4::timestamptz, $5::uuid, $6::jsonb, 'rules', false, 0, null, $7) id`,
    [A, msg, `t-${msg}`, at, appId, d, rescan]))[0].id
}

describe('1.1 matching', () => {
  test('rejection after an application with the same company, title and platform: one application, Rejected', async () => {
    const first = await ingest(f.quillApplied, 'm1', '2026-12-18T10:00:00Z')
    const second = await ingest(f.quillRejected, 'm2', '2026-12-21T10:00:00Z')
    expect(second).toBe(first)
    expect(await apps()).toMatchObject([{ company: 'Quillmark Labs', job_title: 'Lead Data Engineer-Search Tools', status: 'rejected' }])
    expect((await events(first!)).map((e) => e.event_type)).toEqual(['applied', 'rejected'])
  })

  test('rejection from an unknown platform (Other) with the same company and title: merged', async () => {
    const first = await record('m1', '2026-12-18', data({ company: 'Fernway', job_title: 'Regional Support Manager' }))
    const other = { ...data({ event_type: 'rejected', company: 'Fernway Technologies', job_title: 'Regional  Support-Manager', platform: 'Other' }),
      location: null, work_mode: null, requisition_id: null, recruiter_name: null, recruiter_email: null, job_url: null } as Extraction
    const rows = (await db.query<AppRow>('select id, company, job_title, job_url, requisition_id, applied_at::text, platform from applications')).rows
    expect(findApplication(rows, [], other, new Date('2026-12-19'))).toEqual({ id: first, hold: false })
  })

  test('same company and title on two different known platforms: a new application and a Possible duplicate, no merge', async () => {
    await record('m1', '2026-12-10', data({ company: 'Bramble Quest', job_title: 'AI Automation Engineer', event_type: 'rejected' }))
    const site = { ...data({ company: 'Bramble Quest', job_title: 'AI Automation Engineer', platform: 'Company website' }),
      location: null, work_mode: null, requisition_id: null, recruiter_name: null, recruiter_email: null, job_url: null } as Extraction
    const rows = (await db.query<AppRow>('select id, company, job_title, job_url, requisition_id, applied_at::text, platform from applications')).rows
    expect(findApplication(rows, [], site, new Date('2026-12-18'))).toEqual({ id: null, hold: false })
    await record('m2', '2026-12-18', site)
    expect(await maintain()).toMatchObject({ merged: 0 })
    expect(await apps()).toHaveLength(2)
    expect(await pairs()).toMatchObject([{ status: 'open', reason: 'Same company and job title, applied through LinkedIn and Company website' }])
  })

  test('similar title at the same company: Possible duplicate, not merged', async () => {
    await record('m1', '2026-12-10', data({ job_title: 'Business Analyst' }))
    await record('m2', '2026-12-11', data({ job_title: 'Business Analyst – Data', platform: 'Naukri' }))
    await record('m3', '2026-12-12', data({ job_title: 'Designer', platform: 'Naukri' }))
    await maintain()
    expect(await apps()).toHaveLength(3)
    expect(await pairs()).toMatchObject([{ reason: 'Same company, similar job title' }])
  })

  test('the database and the sync normalise names the same way', async () => {
    const names = ['Quillmark Labs Pvt. Ltd.', 'ACME Technologies India', 'Café & Co', 'Lead Data Engineer - Search Tools', 'Solutions']
    for (const n of names) {
      const [{ c, t }] = (await db.query<{ c: string; t: string }>('select norm_company($1) c, norm_text($1) t', [n])).rows
      expect([c, t]).toEqual([normCompany(n), base(n)])
    }
    expect(normCompany('Quillmark Labs Pvt Ltd')).toBe(normCompany('quillmark labs'))
    expect(base('Data Engineer - Search Tools')).toBe(base('Data Engineer-Search Tools'))
  })
})

describe('1.2 / 1.3 merging', () => {
  test('existing exact duplicates are merged by the one-time pass; the newest status wins and all events are kept', async () => {
    const seeded = await createDb({
      before: '20261223000001',
      seed: async (d) => {
        await d.query('select set_config($1, $2, false)', ['jobtrail.from_email', '1'])
        const ins = `insert into applications (user_id, company, job_title, platform, status, applied_at, status_at)
          values ($1, $2, $3, $4, $5, $6, $6) returning id`
        const a = (await d.query<{ id: string }>(ins, [A, 'Quillmark Labs', 'Lead Data Engineer-Search Tools', 'LinkedIn', 'applied', '2026-12-18'])).rows[0].id
        const b = (await d.query<{ id: string }>(ins, [A, 'Quillmark Labs', 'Lead Data Engineer - Search Tools', 'LinkedIn', 'rejected', '2026-12-21'])).rows[0].id
        await d.query(ins, [A, 'Bramble Quest', 'AI Automation Engineer', 'LinkedIn', 'rejected', '2026-12-18'])
        await d.query(ins, [A, 'Bramble Quest', 'AI Automation Engineer', 'Company website', 'shortlisted', '2026-12-20'])
        for (const [app, type, at, msg] of [[a, 'applied', '2026-12-18', 'g1'], [b, 'rejected', '2026-12-21', 'g2']]) {
          await d.query(`insert into application_events (user_id, application_id, event_type, event_at, source, gmail_message_id)
            values ($1, $2, $3, $4, 'rules', $5)`, [A, app, type, at, msg])
        }
        await d.query('select set_config($1, $2, false)', ['jobtrail.from_email', ''])
      },
    })
    const rows = (await seeded.query<App & { id: string }>('select * from applications order by company, applied_at')).rows
    expect(rows.map((r) => [r.company, r.platform, r.status])).toEqual([
      ['Bramble Quest', 'LinkedIn', 'rejected'], ['Bramble Quest', 'Company website', 'shortlisted'], // asked, not merged
      ['Quillmark Labs', 'LinkedIn', 'rejected'],
    ])
    const kept = rows[2].id
    const ev = (await seeded.query<{ event_type: string; details: string | null; reason: string | null }>(
      'select event_type, details, reason from application_events where application_id = $1 order by event_at', [kept])).rows
    expect(ev.map((e) => e.event_type)).toEqual(['applied', 'rejected', 'note'])
    expect(ev[2]).toMatchObject({ details: 'Merged automatically with Quillmark Labs · Lead Data Engineer - Search Tools (LinkedIn, applied 21 Dec 2026)',
      reason: 'Same company, job title and platform' })
    expect((await seeded.query('select * from duplicate_pairs')).rows).toHaveLength(1)
    expect((await seeded.query<{ name: string }>('select name from platforms where user_id = $1 order by name', [A])).rows.map((r) => r.name))
      .toContain('Company website')
  })

  test('merge by the user keeps every event, applies the chosen fields as edits, and removes the pair', async () => {
    const a = await record('m1', '2026-12-10', data({ job_title: 'Business Analyst' }))
    const b = await record('m2', '2026-12-12', data({ job_title: 'Business Analyst – Data', platform: 'Naukri', event_type: 'interview' }))
    await record('m3', '2026-12-13', { ...data(), event_type: 'note' }, b)
    await maintain()
    expect(await pairs()).toHaveLength(1)
    await asUser('select merge_applications($1, $2, $3)', [a, b, { job_title: 'Business Analyst (Data)', platform: 'Naukri' }])
    const [only] = await apps()
    expect(only).toMatchObject({ id: a, job_title: 'Business Analyst (Data)', platform: 'Naukri', status: 'interview', status_manual: false })
    expect(only.user_edited.sort()).toEqual(['job_title', 'platform'])
    const types = (await events(a!)).map((e) => e.event_type)
    expect(types.filter((t) => t !== 'note')).toEqual(['applied', 'interview'])
    expect(types.filter((t) => t === 'note')).toHaveLength(3) // email note, "Merged by you", "Platform changed"
    expect(await pairs()).toEqual([])
  })

  test('"keep both" is never asked again; auto-merge off sends exact matches to review', async () => {
    const a = await record('m1', '2026-12-10', data())
    const b = await record('m2', '2026-12-12', data({ platform: 'Naukri' }))
    await maintain()
    await asUser(`update duplicate_pairs set status = 'kept_both'`)
    await maintain()
    expect(await pairs()).toMatchObject([{ status: 'kept_both' }])

    await asUser(`update profiles set auto_merge = false`)
    await record('m3', '2026-12-14', data({ company: 'Globex' }))
    await record('m4', '2026-12-15', data({ company: 'Globex', platform: 'Other' }), null)
    await maintain()
    expect(await apps()).toHaveLength(4)
    expect((await pairs()).filter((p) => p.status === 'open')).toHaveLength(1)
    await asUser(`update profiles set auto_merge = true`)
    expect((await asUser<{ n: number }>('select check_duplicates() n'))[0].n).toBe(1)
    expect((await apps()).map((x) => x.id)).toEqual(expect.arrayContaining([a, b]))
  })

  test('a status set by hand wins over an older email status, and loses to a newer one (same in the UI)', async () => {
    const a = await record('m1', '2026-12-01', data({ event_type: 'interview' }))
    const [{ id: b }] = await asUser<{ id: string }>(
      `insert into applications (company, job_title, platform, status) values ('Acme', 'Data Analyst', 'Other', 'withdrawn') returning id`)
    expect((await app(b)).status_manual).toBe(true)
    await maintain()
    expect(await apps()).toMatchObject([{ id: a, status: 'withdrawn', platform: 'LinkedIn' }])
    const row = (s: string, at: string, manual: boolean) => ({ status: s, status_at: at, status_manual: manual })
    expect(mergedStatus(row('interview', '2026-12-01', false), row('withdrawn', '2026-12-20', true))).toBe('withdrawn')
    expect(mergedStatus(row('interview', '2026-12-01', false), row('applied', '2026-12-05', false))).toBe('interview')
    expect(mergedStatus(row('applied', '2026-12-18', false), row('rejected', '2026-12-21', false))).toBe('rejected')
    expect(mergedStatus(row('withdrawn', '2026-12-01', true), row('rejected', '2026-12-05', false))).toBe('rejected')
  })
})

test('live data: statuses set by hand before round 2 are marked as such, also after the one-time merge', async () => {
  const live = await createDb({
    before: '20261223000001',
    seed: async (d) => {
      const user = (sql: string) => as(d, 'authenticated', A, sql)
      await user(`insert into applications (company, job_title, platform, status) values ('By hand', 'Analyst', 'Other', 'rejected')`)
      await user(`insert into applications (company, job_title, platform) values ('Untouched', 'Analyst', 'Other')`)
      await user(`insert into applications (company, job_title, platform) values ('Merged', 'Analyst', 'LinkedIn')`)
      await user(`insert into applications (company, job_title, platform, status) values ('Merged', 'Analyst', 'Other', 'rejected')`)
    },
  })
  const rows = (await live.query<App>('select company, status, status_manual from applications order by company')).rows
  expect(rows).toEqual([
    { company: 'By hand', status: 'rejected', status_manual: true },
    { company: 'Merged', status: 'rejected', status_manual: true },
    { company: 'Untouched', status: 'applied', status_manual: false },
  ])
})

test('adding by hand: the same company and job title is found however it is typed', () => {
  const list = [{ company: 'Quillmark Labs Pvt Ltd', job_title: 'AI Engineer - Agents' }, { company: 'Globex', job_title: null }]
  expect(findSameJob(list, 'quillmark labs', 'AI Engineer-Agents')).toEqual([list[0]])
  expect(findSameJob(list, 'Quillmark Labs', 'Data Analyst')).toEqual([])
  expect(findSameJob(list, 'Initech', 'AI Engineer - Agents')).toEqual([])
  expect(findSameJob(list, 'Globex', null)).toEqual([list[1]])
})

test('"Add anyway" keeps both: exact matches are neither merged nor listed, now or after a sync', async () => {
  const add = async (platform: string) => (await asUser<{ id: string }>(
    `insert into applications (company, job_title, platform) values ('Quillmark Labs', 'AI Engineer', $1) returning id`, [platform]))[0].id
  const first = await record('m1', '2026-12-01', data({ company: 'Quillmark Labs', job_title: 'AI Engineer' }))
  const second = await add('LinkedIn') // same platform: would merge
  await asUser('select keep_both($1, $2)', [second, [first]])
  const third = await add('Naukri') // other platform: would be listed
  await asUser('select keep_both($1, $2)', [third, [first, second]])
  expect((await asUser<{ n: number }>('select check_duplicates() n'))[0].n).toBe(0)
  expect(await maintain()).toMatchObject({ merged: 0 })
  expect(await apps()).toHaveLength(3)
  expect((await pairs()).map((p) => p.status)).toEqual(['kept_both', 'kept_both', 'kept_both'])

  // Only for those pairs: one more, added without the answer, is still merged.
  await add('Referral')
  await add('Referral')
  expect((await asUser<{ n: number }>('select check_duplicates() n'))[0].n).toBe(1)
})

describe('merging carries over everything the user entered on the removed row', () => {
  test('hand-entered rejection merges into the emailed application: notes, star, typed fields, manual status', async () => {
    const k = await record('m1', '2026-12-01', { ...data({ company: 'Fernway', job_title: 'Account Manager' }), location: 'Delhi' })
    await asUser(`update applications set notes = 'kept note' where id = $1`, [k])
    const [{ id: d }] = await asUser<{ id: string }>(`insert into applications
      (company, job_title, platform, status, location, notes, starred, recruiter_name, next_action_date, applied_at)
      values ('Fernway Ltd', 'Account-Manager', 'Other', 'rejected', 'Pune', 'removed note', true, 'Priya', '2026-12-30', '2026-12-05') returning id`)
    const both = (await db.query<App & { status_at: string }>(
      'select a.*, a.status_at::text, a.applied_at::text from applications a order by a.applied_at')).rows
    const ui = mergeDefaults(both[0], both[1])
    expect(await maintain()).toMatchObject({ merged: 1 })
    const [m] = (await db.query<Record<string, unknown>>(`select *, next_action_date::text nad, applied_at::date::text ad from applications`)).rows
    expect(m).toMatchObject({ id: k, company: 'Fernway Ltd', job_title: 'Account-Manager', platform: 'LinkedIn', location: 'Pune',
      notes: 'kept note\n\nremoved note', starred: true, recruiter_name: 'Priya', nad: '2026-12-30', ad: '2026-12-01',
      status: 'rejected', status_manual: true })
    expect(ui).toMatchObject({ company: m.company, job_title: m.job_title, platform: m.platform, status: m.status })
    expect(m.user_edited).toEqual(expect.arrayContaining(['company', 'job_title', 'platform', 'location', 'notes', 'recruiter_name']))
    // Still protected: a re-scan of the original email changes none of it.
    await record('m1', '2026-12-01', { ...data({ company: 'Fernway', job_title: 'Account Manager', platform: 'Naukri' }), location: 'Delhi' }, null, true)
    expect(await app(k)).toMatchObject({ company: 'Fernway Ltd', platform: 'LinkedIn', status: 'rejected', location: 'Pune' })
    expect(await app(d)).toBeUndefined()
  })

  test('typed on both: the kept value shows, the other stays in the history; "keep both" moves along; long notes are asked', async () => {
    const insert = async (loc: string, platform: string, at: string, company = 'Acme') => (await asUser<{ id: string }>(
      `insert into applications (company, job_title, platform, location, applied_at) values ($1, 'Data Analyst', $2, $3, $4) returning id`,
      [company, platform, loc, at]))[0].id
    const k = await insert('Pune', 'LinkedIn', '2026-12-01')
    const d = await insert('Delhi', 'LinkedIn', '2026-12-02')
    const e = await insert('Pune', 'Naukri', '2026-12-03')
    const [x, y] = [d, e].sort()
    await db.query(`insert into duplicate_pairs (user_id, app_a, app_b, status) values ($1, $2, $3, 'kept_both')`, [A, x, y])
    await maintain()
    expect((await events(k)).some((ev) => ev.details?.endsWith('You had entered location: Delhi'))).toBe(true)
    expect(await pairs()).toMatchObject([{ status: 'kept_both' }])
    for (const at of ['2026-12-01', '2026-12-02']) {
      const id = await insert('Pune', 'LinkedIn', at, 'Globex')
      await asUser(`update applications set notes = repeat('x', 6000) where id = $1`, [id])
    }
    expect(await maintain()).toMatchObject({ merged: 0 })
    expect((await pairs()).filter((p) => p.status === 'open')).toHaveLength(1)
  })
})

describe('1.4 / 1.5 status reasons and mapping', () => {
  test('screening invitation is Shortlisted / Next round; a real test link is Assessment pending', () => {
    expect(parseWithRules(f.screening)).toMatchObject({ kind: 'match', data: {
      event_type: 'shortlisted', company: 'Bramble Quest', reason: 'Rule "screening / next round": "Congratulations, you are invited to Screening"' } })
    expect(parseWithRules(f.screeningWithTest)).toMatchObject({ data: { event_type: 'assessment' } })
    expect(parseWithRules(f.assessment)).toMatchObject({ data: { event_type: 'assessment', reason: 'Rule "assessment": "complete the online coding test"' } })
  })

  test('"Why?" is stored with the event; a weak phrase goes to Needs review without changing the status', async () => {
    const first = await ingest(f.quillApplied, 'm1', '2026-12-18')
    await ingest(f.quillRejected, 'm2', '2026-12-21')
    expect((await events(first!))[1].reason).toBe('Rule "rejection": "not be moving forward"')

    const weak = parseWithRules(f.weakReject)
    expect(weak).toMatchObject({ kind: 'match', data: { event_type: 'rejected', confidence: 0.6,
      reason: 'Unclear, so not applied: rule "rejection": "with other candidates"' } })
    const id = await ingest(f.weakReject, 'm3', '2026-12-19')
    expect(await app(id)).toMatchObject({ status: 'applied', needs_review: true })
  })
})

describe('2.1 Indeed', () => {
  test('an Indeed email about one named role is an application; without an employer it goes to review; alerts stay ignored', () => {
    expect(parseWithRules(f.indeedGetStarted)).toMatchObject({ kind: 'match', data: {
      event_type: 'applied', company: 'Initech', job_title: 'Junior Data Analyst', platform: 'Indeed' } })
    expect(parseWithRules(f.indeedNoCompany)).toEqual({ kind: 'unknown', company: null, title: 'Cloud Support Engineer' })
    expect(parseWithRules(f.indeedAlert).kind).toBe('ignore')
    expect(parseWithRules(f.indeed)).toMatchObject({ data: { event_type: 'applied', company: 'Initech', job_title: 'ETL Developer' } })
  })
})

describe('2.3 no response', () => {
  const old = () => new Date(Date.now() - 45 * 86_400_000).toISOString()

  test('set after 30 days without a reply, recorded with a reason; a later email moves it on', async () => {
    const id = await record('m1', old(), data())
    expect(await maintain()).toMatchObject({ no_response: 1 })
    expect(await app(id)).toMatchObject({ status: 'no_response' })
    expect((await events(id!)).at(-1)).toMatchObject({ event_type: 'no_response', reason: 'No reply for 30 days' })
    expect(await maintain()).toMatchObject({ no_response: 0 }) // once only

    // An email dated before the mark but synced later still counts.
    await record('m2', new Date(Date.now() - 20 * 86_400_000).toISOString(), data({ event_type: 'acknowledged' }), id)
    expect((await app(id)).status).toBe('applied')
    await record('m3', new Date().toISOString(), data({ event_type: 'rejected' }), id)
    expect((await app(id)).status).toBe('rejected')
  })

  test('a status set by hand is never changed; the number of days is a setting', async () => {
    const id = await record('m1', old(), data())
    await asUser(`update applications set status = 'interview' where id = $1`, [id])
    await asUser(`update applications set status = 'applied' where id = $1`, [id])
    const other = await record('m2', old(), data({ company: 'Globex' }))
    await asUser(`update profiles set no_response_days = 60`)
    await maintain()
    expect([(await app(id)).status, (await app(other)).status]).toEqual(['applied', 'applied'])
    await asUser(`update profiles set no_response_days = 40`)
    await maintain()
    expect([(await app(id)).status, (await app(other)).status]).toEqual(['applied', 'no_response'])
  })
})

describe('2.4 stars and 3.3 Recently deleted', () => {
  test('a deleted application is never re-imported by sync or re-scan, and can be restored', async () => {
    const id = await ingest(f.quillApplied, 'm1', '2026-12-18')
    await asUser('update applications set starred = true, deleted_at = now() where id = $1', [id])
    expect(await ledger('m1')).toBe('deleted_by_user')

    // Sync lists the email again: the ledger keeps it as it is, so it is never queued.
    await db.query(`insert into processed_messages (user_id, gmail_message_id) values ($1, 'm1') on conflict do nothing`, [A])
    expect(await ledger('m1')).toBe('deleted_by_user')
    // A re-scan of it (or a replay) changes nothing and creates nothing.
    expect(await ingest(f.quillApplied, 'm1', '2026-12-18', { rescan: true })).toBe(id)
    // A new email in its thread stays with it, hidden.
    expect(await ingest(f.quillRejected, 'm2', '2026-12-21', { thread: 't-m1' })).toBe(id)
    expect(await ledger('m2')).toBe('deleted_by_user')
    expect(await apps()).toHaveLength(1)
    expect((await app(id)).deleted_at).not.toBeNull()

    await asUser('update applications set deleted_at = null where id = $1', [id])
    expect([await ledger('m1'), await ledger('m2')]).toEqual(['job_related', 'job_related'])
    expect(await app(id)).toMatchObject({ starred: true, deleted_at: null })
  })

  test('after 30 days Recently deleted is emptied, and the emails stay blocked', async () => {
    const live = await record('m0', '2024-01-01', data({ company: 'Old but live' })) // never touched, whatever its age
    const id = await record('m1', '2026-12-01', data())
    await asUser(`update applications set deleted_at = now() - interval '29 days' where id = $1`, [id])
    expect((await db.query<{ n: number }>('select purge_deleted() n')).rows[0].n).toBe(0)
    await asUser(`update applications set deleted_at = now() - interval '31 days' where id = $1`, [id])
    expect((await db.query<{ n: number }>('select purge_deleted() n')).rows[0].n).toBe(1)
    expect([(await apps()).map((a) => a.id), await ledger('m1')]).toEqual([[live], 'deleted_by_user'])
  })

  test('deleting one role of a multi-role email leaves the email open for the others', async () => {
    const a = await record('m1', '2026-12-01', data({ job_title: 'Tax Analyst' }))
    await service(`select record_email_event($1, 'm1', 't', '2026-12-01', null, $2::jsonb, 'rules', false, 1)`, [A, data({ job_title: 'Audit Associate' })])
    await asUser('update applications set deleted_at = now() where id = $1', [a])
    expect(await ledger('m1')).toBe('job_related')
  })
})

describe('3.1 platforms', () => {
  const platforms = async () =>
    (await asUser<{ id: string; name: string; is_new: boolean; aliases: string[] }>('select id, name, is_new, aliases from platforms order by name'))
  const idOf = async (name: string) => (await platforms()).find((p) => p.name === name)!.id

  test('every user starts with the default list; unknown detected platforms are added as new', async () => {
    expect((await platforms()).map((p) => p.name)).toEqual(['Company website', 'Foundit', 'HiRist', 'Indeed', 'Instahyre',
      'LinkedIn', 'Naukri', 'Other', 'Referral', 'TavoLingo', 'Wellfound'])
    await record('m1', '2026-12-01', data({ platform: 'iimjobs' }))
    expect((await platforms()).find((p) => p.name === 'iimjobs')).toMatchObject({ is_new: true })
  })

  test('renaming updates applications and maps later emails to the new name', async () => {
    const id = await record('m1', '2026-12-01', data())
    await asUser('select rename_platform($1, $2)', [await idOf('LinkedIn'), 'LinkedIn Jobs'])
    expect(await app(id)).toMatchObject({ platform: 'LinkedIn Jobs', user_edited: [] })
    const later = await record('m2', '2026-12-02', data({ company: 'Globex' }))
    expect((await app(later)).platform).toBe('LinkedIn Jobs')
  })

  test('deleting a used platform moves its applications to the chosen one; Other cannot be deleted', async () => {
    const id = await record('m1', '2026-12-01', data({ platform: 'Naukri' }))
    await asUser(`insert into platforms (name) values ('Referral by friend')`)
    await asUser('select delete_platform($1, $2)', [await idOf('Naukri'), 'Referral by friend'])
    expect((await app(id)).platform).toBe('Referral by friend')
    expect((await platforms()).some((p) => p.name === 'Naukri')).toBe(false)
    expect((await app(await record('m2', '2026-12-02', data({ company: 'Globex', platform: 'Naukri' })))).platform).toBe('Referral by friend')
    await expect(asUser('select delete_platform($1, $2)', [await idOf('Other'), 'LinkedIn'])).rejects.toThrow()
  })

  test('a platform the user picks by hand is protected from re-scans and logged', async () => {
    const id = await record('m1', '2026-12-01', data())
    await asUser(`update applications set platform = 'Referral' where id = $1`, [id])
    await record('m1', '2026-12-01', data({ platform: 'Naukri' }), null, true)
    expect(await app(id)).toMatchObject({ platform: 'Referral', user_edited: ['platform'] })
    expect((await events(id!)).at(-1)?.details).toBe('Platform changed from LinkedIn to Referral')
  })
})
