import type { PGlite } from '@electric-sql/pglite'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createDemoClient } from '../src/lib/demo'
import { encrypt } from '../supabase/functions/_shared/crypto.ts'
import type { Email } from '../supabase/functions/_shared/extraction.ts'
import { addSummaries, canAskAi, REVIEW_REASONS, reviewText, type Summary } from '../supabase/functions/_shared/review.ts'
import { syncUser } from '../supabase/functions/_shared/sync.ts'
import { fakeAdmin } from './admin.ts'
import { A, as, B, createDb } from './db.ts'
import * as f from './fixtures.ts'

// Sync summary, reasons in Needs review, Ignored by AI. Invented names; no request leaves this machine (fetch is replaced).

const MASTER = btoa('0123456789abcdef0123456789abcdef')
const ENV: Record<string, string> = { TOKEN_ENCRYPTION_KEY: MASTER, GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' }
vi.stubGlobal('Deno', { env: { get: (n: string) => ENV[n] } })
afterEach(() => { vi.restoreAllMocks() })

let db: PGlite
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers })
const answer = (o: object = {}) => json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
  is_job_related: true, event_type: 'acknowledged', company: null, job_title: null, location: null, work_mode: null,
  requisition_id: null, recruiter_name: null, recruiter_email: null, evidence: null, confidence: 0.9, ...o }) } }] })
const b64url = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, '-').replace(/\//g, '_')
const unclear = (n: number): Email => ({ from: `Team <hello@unclear${n}.example>`, subject: `About your candidature ${n}`, links: [],
  text: `Dear candidate, a note on your candidature with Unclear${n} Works for the Analyst role.` })
const DAILY = () => json({ error: { message: 'requests per day (RPD)' } }, 429)

/** Stands in for Google and the AI. `ai` gets the email's subject. */
function world(mails: Record<string, Email>, ai: (subject: string) => Response = () => { throw new Error('AI must not be called') }) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (u, init) => {
    const url = String(u)
    if (url.startsWith('https://oauth2.googleapis.com/')) return json({ access_token: 't', scope: '' })
    if (url.includes('/messages?')) return json({ messages: Object.keys(mails).map((id) => ({ id, threadId: `t-${id}` })) })
    const id = /\/messages\/(\w+)\?/.exec(url)?.[1]
    if (id) {
      const m = mails[id]
      return m ? json({ id, threadId: `t-${id}`, internalDate: String(Date.parse('2026-12-20T10:00:00Z')), payload: {
        mimeType: 'text/plain', body: { data: b64url(m.text) },
        headers: [{ name: 'From', value: m.from }, { name: 'Subject', value: m.subject }] } }) : json({}, 404)
    }
    return ai(JSON.parse(JSON.parse(String(init!.body)).messages[1].content).email.subject)
  })
}
async function connect(ai = true) {
  await db.query(`insert into google_connections (user_id, google_email, refresh_token_enc, scopes) values ($1, 'a@example.com', $2, 's')`,
    [A, await encrypt('refresh', MASTER, A, 'google')])
  if (ai) await db.query(`insert into ai_credentials (user_id, provider, api_key_enc, last4, model) values ($1, 'groq', $2, 'abcd', 'm')`,
    [A, await encrypt('key', MASTER, A, 'ai:groq')])
}
const run = (opts: Parameters<typeof syncUser>[4] = {}, ms = 40_000) => syncUser(fakeAdmin(db), A, 'manual', Date.now() + ms, opts)
const later = () => db.query(`update google_connections set last_listed_at = now() - interval '1 hour'`)
type Mail = { gmail_message_id: string; result: string; review_reason: string | null; ai_ignored: boolean; sender_domain: string | null; attempts: number }
const mail = async (id: string) => (await db.query<Mail>('select * from processed_messages where gmail_message_id = $1', [id])).rows[0]
const asUser = <T>(sql: string, params: unknown[] = []) => as<T>(db, 'authenticated', A, sql, params)
const shown = async () => (await asUser<Mail>(`select * from processed_messages where review_reason is not null
  and result in ('needs_review','pending_ai','pending','failed') order by 1, 2`)).map((m) => m.gmail_message_id)
type Run = { kind: string; batch: string; status: string; summary: Summary }
const runs = async () => (await db.query<Run>('select * from sync_runs order by started_at')).rows

describe('sync', () => {
  beforeEach(async () => { db = await createDb() })

  test('the summary counts every outcome, and is stored with the run', async () => {
    await connect()
    world({ m1: f.naukri, m2: f.naukriSummary, m3: unclear(3), m4: unclear(4), m5: unclear(5) }, (s) =>
      s.endsWith('3') ? answer({ company: 'Unclear3 Works', job_title: 'Analyst' }) : s.endsWith('4') ? answer({ is_job_related: false }) : answer())
    const r = await run()
    expect(r.summary).toEqual({ added: 2, updated: 0, unchanged: 0, ignored: 1, ignored_ai: 1, review: 1, waiting_ai: 0,
      read_rules: 5, sent_ai: 3, filled: 0, suggested: 0, remaining: 0 })
    expect(await runs()).toMatchObject([{ kind: 'sync', status: 'success', summary: r.summary }])
  })

  test('each unusable answer gets its own reason; the AI answer itself is not stored', async () => {
    await connect()
    world({ m1: unclear(1), m2: unclear(2), m3: unclear(3), m4: unclear(4) }, (s) =>
      s.endsWith('1') ? answer() : s.endsWith('2') ? answer({ company: 'Invented Corp' })
        : s.endsWith('3') ? answer({ company: 'Unclear3 Works', event_type: null }) : json({ choices: [{ finish_reason: 'stop', message: { content: 'hello' } }] }))
    await run()
    expect((await Promise.all(['m1', 'm2', 'm3', 'm4'].map(mail))).map((m) => m.review_reason))
      .toEqual(['ai_no_company', 'ai_unsure_company', 'ai_no_status', 'ai_unusable'])
    expect(JSON.stringify((await db.query('select * from processed_messages')).rows)).not.toContain('Invented')
  })

  test('daily limit: waiting emails stay visible with the reason, and "Ask AI again" works right away', async () => {
    await connect()
    const mails = { m1: unclear(1), m2: unclear(2) }
    world(mails, DAILY)
    expect((await run()).summary).toMatchObject({ waiting_ai: 2, sent_ai: 0, read_rules: 2, review: 0 })
    expect(await shown()).toEqual(['m1', 'm2'])
    expect(await mail('m1')).toMatchObject({ result: 'pending_ai', review_reason: 'ai_limit_day', sender_domain: 'unclear1.example' })
    expect(await mail('m2')).toMatchObject({ result: 'pending_ai', review_reason: 'ai_limit_day' })
    await asUser(`update processed_messages set result = 'pending' where gmail_message_id = 'm1'`)
    expect(await shown()).toEqual(['m1', 'm2']) // still listed until the AI has answered
    world(mails, () => answer({ company: 'Unclear1 Works', job_title: 'Analyst' }))
    expect((await run()).summary).toMatchObject({ added: 1, sent_ai: 1, waiting_ai: 1 }) // no two-minute wait
    expect(await shown()).toEqual(['m2'])
  })

  test('without a key: "Not checked by AI yet"', async () => {
    await connect(false)
    world({ m1: unclear(1) })
    expect((await run()).summary).toMatchObject({ review: 1, sent_ai: 0, read_rules: 1 })
    expect(reviewText((await mail('m1')).review_reason)).toBe('Not checked by AI yet')
  })

  test('Ignored by AI: restoring keeps it in Needs review, even after a re-scan', async () => {
    await connect()
    world({ m1: unclear(1), m2: f.naukriSummary }, () => answer({ is_job_related: false }))
    await run()
    expect(await mail('m1')).toMatchObject({ result: 'ignored', ai_ignored: true, sender_domain: 'unclear1.example' })
    expect(await mail('m2')).toMatchObject({ result: 'ignored', ai_ignored: false }) // by the rules
    await as(db, 'authenticated', B, `update processed_messages set result = 'needs_review'`) // someone else's: nothing happens
    expect((await mail('m1')).result).toBe('ignored')
    await asUser(`update processed_messages set result = 'needs_review' where gmail_message_id = 'm1'`)
    expect(await mail('m1')).toMatchObject({ result: 'needs_review', ai_ignored: false, review_reason: 'restored' })
    expect((await run({ rescan: true, start: true })).summary).toMatchObject({ ignored_ai: 0, review: 1 })
    expect(await mail('m1')).toMatchObject({ result: 'needs_review', review_reason: 'restored' })
    // Ignoring it by hand is the user's decision, not the AI's.
    await asUser(`update processed_messages set result = 'ignored' where gmail_message_id = 'm1'`)
    expect((await mail('m1')).ai_ignored).toBe(false)
  })

  test('the user still cannot write the reason or the AI flag directly', async () => {
    await expect(asUser(`update processed_messages set review_reason = 'x'`)).rejects.toThrow(/permission denied/)
    await expect(asUser(`update processed_messages set ai_ignored = true`)).rejects.toThrow(/permission denied/)
    await expect(asUser(`update sync_runs set summary = '{}'`)).rejects.toThrow(/permission denied/)
  })

  test('re-scan: only real changes count as updated, and its slices form one report', async () => {
    await connect(false)
    world({ m1: f.naukri, m2: f.hiristApplied })
    await run()
    await db.exec(`select set_config('jobtrail.from_email', '1', false);
      update applications set job_title = 'Old Title' where company like 'Globex%'; select set_config('jobtrail.from_email', '', false)`)
    expect((await run({ rescan: true, start: true }, -1)).summary).toMatchObject({ read_rules: 0, remaining: 2 }) // no time left: only queued
    expect((await run({ rescan: true })).summary).toMatchObject({ added: 0, updated: 1, unchanged: 1, read_rules: 2, remaining: 0 })
    const [first, a, b] = await runs()
    expect(a).toMatchObject({ kind: 'rescan', batch: b.batch })
    expect(first.batch).not.toBe(a.batch)
    await later()
    await run()
    expect((await runs())[3].batch).not.toBe(b.batch)
  })

  test('applications in Needs review say why', async () => {
    await connect()
    world({ m1: unclear(1), m2: unclear(2) }, (s) => s.endsWith('1') ? answer({ company: 'Unclear1 Works', confidence: 0.4 })
      : answer({ company: 'Unclear2 Works', event_type: 'offer' }))
    expect((await run()).summary).toMatchObject({ added: 2, review: 2 })
    const rows = (await db.query<{ company: string; review_reason: string }>('select company, review_reason from applications order by company')).rows
    expect(rows).toEqual([{ company: 'Unclear1 Works', review_reason: 'ai_unsure' }, { company: 'Unclear2 Works', review_reason: 'offer' }])
  })

  test('an email that could match two applications says so', async () => {
    await connect()
    for (const [i, title] of ['Analyst', 'Tester'].entries()) {
      await db.query(`insert into applications (user_id, company, job_title, platform, applied_at) values ($1, 'Unclear1 Works', $2, 'LinkedIn', $3)`,
        [A, title, `2026-12-1${i}T10:00:00Z`])
    }
    world({ m1: unclear(1) }, () => answer({ company: 'Unclear1 Works' }))
    expect((await run()).summary).toMatchObject({ added: 0, updated: 1, review: 1 })
    expect((await db.query(`select review_reason from applications where needs_review`)).rows).toEqual([{ review_reason: 'two_matches' }])
  })
})

test('the migration explains existing items and changes nothing else', async () => {
  const row = (id: string, result: string, sender: string | null, at: string) =>
    `('${A}', '${id}', '${result}', ${sender ? `'${sender}'` : 'null'}, '${at}')`
  let before: unknown
  const OLD = 'select user_id, gmail_message_id, result, attempts, sender_domain, company_guess, processed_at from processed_messages order by 2'
  db = await createDb({ before: '20261225000001', seed: async (d) => {
    await d.exec(`insert into ai_credentials (user_id, provider, api_key_enc, last4, model, validated_at) values ('${A}', 'groq', 'x', 'abcd', 'm', '2026-12-23');
      insert into processed_messages (user_id, gmail_message_id, result, sender_domain, processed_at) values
      ${[row('read', 'needs_review', 'a.example', '2026-12-24'), row('old', 'needs_review', 'a.example', '2026-12-20'),
        row('ai', 'ignored', 'a.example', '2026-12-24'), row('hand', 'ignored', 'a.example', '2026-12-20'),
        row('rules', 'ignored', null, '2026-12-24')].join()};
      insert into sync_runs (user_id, trigger) values ('${A}', 'manual')`)
    before = (await d.query(OLD)).rows
  } })
  expect((await db.query(OLD)).rows).toEqual(before)
  const got = (await db.query<Mail>('select * from processed_messages')).rows
  expect(Object.fromEntries(got.map((m) => [m.gmail_message_id, m.review_reason ?? m.ai_ignored])))
    .toEqual({ read: 'ai_unusable', old: 'not_checked', ai: true, hand: false, rules: false })
  expect(await runs()).toMatchObject([{ kind: 'sync', summary: null }])
})

test('slices add up; what still waits comes from the last one', () => {
  expect(addSummaries([{ added: 1, waiting_ai: 5, remaining: 9 }, { added: 2, waiting_ai: 1 }])).toMatchObject({ added: 3, waiting_ai: 1, remaining: 0 })
})

test('"Ask AI again" only where it can help; unknown codes still get a text', () => {
  const ask = Object.keys(REVIEW_REASONS).filter(canAskAi)
  expect(ask).toContain('ai_limit_day')
  expect(ask).not.toContain('ai_no_company')
  expect(ask).not.toContain('restored')
  expect(reviewText('something_new')).toBe('Please check')
})

test('demo: restoring an ignored email', async () => {
  const demo = createDemoClient()
  await demo.from('processed_messages').update({ result: 'needs_review' }).eq('ai_ignored', true)
  const { data } = await demo.from('processed_messages').select('*').eq('review_reason', 'restored')
  expect(data).toHaveLength(1)
})
