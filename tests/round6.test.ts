import type { PGlite } from '@electric-sql/pglite'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { encrypt } from '../supabase/functions/_shared/crypto.ts'
import { syncUser } from '../supabase/functions/_shared/sync.ts'
import { fakeAdmin } from './admin.ts'
import { A, as, B, createDb } from './db.ts'

// Deadlines from email to "Action needed". Invented names; no request leaves this machine (fetch is replaced).

const MASTER = btoa('0123456789abcdef0123456789abcdef')
const ENV: Record<string, string> = { TOKEN_ENCRYPTION_KEY: MASTER, GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' }
vi.stubGlobal('Deno', { env: { get: (n: string) => ENV[n] } })
afterEach(() => { vi.restoreAllMocks() })

const HOUR = 3_600_000
const hours = (n: number) => new Date(Date.now() + n * HOUR)
const iso = (n: number) => hours(n).toISOString()
interface Row { id: string; application_id: string; kind: string; due_at: string; phrase: string; state: string; gmail_message_id: string }
let db: PGlite
beforeEach(async () => { db = await createDb() })
const rows = async () => (await db.query<Row>('select * from deadlines order by due_at')).rows
const newApp = async (company: string, user = A) =>
  (await db.query<{ id: string }>('insert into applications (user_id, company, job_title) values ($1, $2, $3) returning id', [user, company, 'Data Clerk'])).rows[0].id
const record = (app: string, due: string, message: string, emailAt: string, kind = 'assessment', user = A) =>
  db.query('select record_deadline($1, $2, $3, $4, $5, $6, null, $7)', [user, app, kind, due, 'within 48 hours', message, emailAt])
const mark = (id: string, state: string, user = A) => as(db, 'authenticated', user, 'update deadlines set state = $2 where id = $1', [id, state])

describe('saving a deadline', () => {
  test('a reminder moves the deadline of the same application, an older email does not', async () => {
    const app = await newApp('Juniper Works')
    await record(app, iso(40), 'm1', iso(-8))
    await record(app, iso(20), 'm2', iso(-2))
    await record(app, iso(90), 'm0', iso(-30))
    expect(await rows()).toMatchObject([{ gmail_message_id: 'm2', state: 'open' }])
  })
  test('Done stays Done for reminders and re-scans; a clearly new date opens it again', async () => {
    const app = await newApp('Juniper Works')
    await record(app, iso(40), 'm1', iso(-8))
    await mark((await rows())[0].id, 'done')
    await record(app, iso(40), 'm1', iso(-8)) // re-scan
    await record(app, iso(38), 'm2', iso(-2)) // "less than two days left"
    expect(await rows()).toMatchObject([{ state: 'done', gmail_message_id: 'm1' }])
    await record(app, iso(200), 'm3', iso(-1)) // second round
    expect(await rows()).toMatchObject([{ state: 'open', gmail_message_id: 'm3' }])
  })
  test('one that was long over when first read is left out, a recent one is asked about', async () => {
    const app = await newApp('Juniper Works')
    await record(app, iso(-100), 'm1', iso(-150))
    expect(await rows()).toEqual([])
    await record(app, iso(-5), 'm2', iso(-50))
    expect(await rows()).toHaveLength(1)
  })
  test('merging keeps the deadline of the later email', async () => {
    const [x, y] = [await newApp('Juniper Works'), await newApp('Otter Labs')]
    const event = (app: string, m: string) => db.query(`insert into application_events (user_id, application_id, event_type, source, gmail_message_id) values ($1, $2, 'assessment', 'rules', $3)`, [A, app, m])
    await event(x, 'm1'); await event(y, 'm2'); await event(y, 'm3')
    await record(x, iso(40), 'm1', iso(-8))
    await record(y, iso(20), 'm2', iso(-2))
    await record(y, iso(60), 'm3', iso(-1), 'interview')
    await as(db, 'authenticated', A, `select merge_applications($1, $2, '{}')`, [x, y])
    expect(await rows()).toMatchObject([{ application_id: x, gmail_message_id: 'm2' }, { application_id: x, kind: 'interview' }])
  })
})

describe('access', () => {
  test('a user sees and marks only their own, and cannot change anything else', async () => {
    await record(await newApp('Juniper Works'), iso(40), 'm1', iso(-8))
    const [d] = await rows()
    expect(await as(db, 'authenticated', B, 'select * from deadlines')).toEqual([])
    await mark(d.id, 'done', B)
    expect((await rows())[0].state).toBe('open')
    await mark(d.id, 'missed')
    expect((await rows())[0].state).toBe('missed')
    await expect(as(db, 'authenticated', A, 'update deadlines set due_at = now()')).rejects.toThrow(/permission denied/)
    await expect(as(db, 'authenticated', A, 'delete from deadlines')).rejects.toThrow(/permission denied/)
    await expect(as(db, 'anon', null, 'select * from deadlines')).rejects.toThrow(/permission denied/)
    await expect(as(db, 'authenticated', A, `select record_deadline($1, $2, 'reply', now(), 'x', 'm', null, now())`, [A, d.application_id])).rejects.toThrow(/permission denied/)
  })
  test('the server cannot attach a deadline to the application of someone else', async () => {
    const other = await newApp('Other User Co', B)
    await expect(record(other, iso(40), 'm1', iso(-8))).rejects.toThrow(/foreign key/)
  })
})

test('a whole sync: the invitation creates the deadline, the reminder moves it, a deleted application gets none', async () => {
  await db.query(`insert into google_connections (user_id, google_email, refresh_token_enc, scopes) values ($1, 'a@example.com', $2, 's')`, [A, await encrypt('refresh', MASTER, A, 'google')])
  const mails: Record<string, { at: Date; subject: string; text: string }> = {
    m1: { at: hours(-10), subject: 'Online assessment for Data Clerk at Juniper Works',
      text: 'Hi,\n\nThank you for applying for the Data Clerk position at Juniper Works. Please complete the online assessment within 48 hours.\n\nJuniper Works' },
  }
  const b64 = (s: string) => btoa(s).replace(/\+/g, '-').replace(/\//g, '_')
  const json = (b: unknown) => new Response(JSON.stringify(b))
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (u) => {
    const url = String(u)
    if (url.startsWith('https://oauth2.googleapis.com/')) return json({ access_token: 't', scope: '' })
    if (url.includes('/messages?')) return json({ messages: Object.keys(mails).map((id) => ({ id, threadId: 't1' })) })
    const id = /\/messages\/(\w+)\?/.exec(url)![1]
    return json({ id, threadId: 't1', internalDate: String(mails[id].at.getTime()), payload: { mimeType: 'text/plain', body: { data: b64(mails[id].text) },
      headers: [{ name: 'From', value: 'Juniper Works <careers@juniper.example>' }, { name: 'Subject', value: mails[id].subject }] } })
  })
  const sync = (opts = {}) => syncUser(fakeAdmin(db), A, 'manual', Date.now() + 30_000, opts)
  await sync()
  let [d] = await rows()
  expect(d).toMatchObject({ kind: 'assessment', phrase: 'within 48 hours', state: 'open' })
  expect(new Date(d.due_at).getTime()).toBe(mails.m1.at.getTime() + 48 * HOUR)

  mails.m2 = { at: hours(-1), subject: 'Reminder: online assessment for Data Clerk at Juniper Works',
    text: 'Hi,\n\nPlease complete the online assessment for the Data Clerk position at Juniper Works. You have 24 hours left to complete it.\n\nJuniper Works' }
  await db.query(`update google_connections set last_listed_at = now() - interval '1 hour'`)
  await sync()
  expect((await db.query('select id from applications')).rows).toHaveLength(1)
  const list = await rows()
  expect(list).toHaveLength(1)
  expect(new Date(list[0].due_at).getTime()).toBe(mails.m2.at.getTime() + 24 * HOUR)

  await mark(list[0].id, 'done')
  await sync({ rescan: true, start: true })
  expect(await rows()).toMatchObject([{ state: 'done' }]);
  [d] = await rows()
  await db.query('delete from deadlines')
  await db.query('update applications set deleted_at = now()')
  await sync({ rescan: true, start: true })
  expect(await rows()).toEqual([])
})
