import type { PGlite } from '@electric-sql/pglite'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { findSameJob } from '../src/lib/merge.ts'
import { encrypt } from '../supabase/functions/_shared/crypto.ts'
import { findSubmission } from '../supabase/functions/_shared/deadlines.ts'
import type { Email } from '../supabase/functions/_shared/extraction.ts'
import { sameTitle, titleKey } from '../supabase/functions/_shared/match.ts'
import { parseWithRules, readEmail } from '../supabase/functions/_shared/rules.ts'
import { syncUser } from '../supabase/functions/_shared/sync.ts'
import { fakeAdmin } from './admin.ts'
import { A, as, createDb } from './db.ts'

// Fixes from live use: short forms in titles, handed-in tests, course adverts. Invented names and wording only.

const MASTER = btoa('0123456789abcdef0123456789abcdef')
const ENV: Record<string, string> = { TOKEN_ENCRYPTION_KEY: MASTER, GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' }
vi.stubGlobal('Deno', { env: { get: (n: string) => ENV[n] } })
afterEach(() => { vi.restoreAllMocks() })
const mail = (from: string, subject: string, text: string): Email => ({ from, subject, text, links: [] })

const TITLES: [string, string, string][] = [
  ['Tech and Workflows Associate', 'Copper Lantern', 'technology and workflows associate'],
  ['Technology and Workflows Associate- Copper Lantern', 'Copper Lantern', 'technology and workflows associate'],
  ['Copper Lantern Technology & Workflows Associate', 'Copper Lantern Pvt Ltd', 'technology and workflows associate'],
  ['Sr. Data Engr | Otter', 'Otter Technologies', 'senior data engineer'],
  ['Data Analyst at Otter', 'Otter', 'data analyst'],
  ['Data Analyst', 'Data Ltd', 'data analyst'],
  ['Copper Lantern', 'Copper Lantern', 'copper lantern'],
  ['Full-Stack Dev (Remote)', 'Otter', 'full stack developer remote'],
  ['constructor', 'Otter', 'constructor'],
  ['', 'Otter', ''],
]
let db: PGlite
beforeEach(async () => { db = await createDb() })

describe('the same job written differently', () => {
  test.each(TITLES)('%s at %s', (title, company, key) => expect(titleKey(title, company)).toBe(key))
  test('the database compares titles in the same way', async () => {
    for (const [title, company, key] of TITLES) expect((await db.query<{ k: string }>('select title_key($1, $2) k', [title, company])).rows[0].k, title).toBe(key)
    expect((await db.query<{ k: string }>('select title_key(null, null) k')).rows[0].k).toBe('')
  })
  test('different jobs stay different', () => {
    expect(sameTitle('Tech Associate', 'Tech Lead', 'Otter')).toBe(false)
    expect(sameTitle('Tech Associate (India)', 'Technology Associate', 'Otter')).toBe(true)
  })
  test('adding by hand warns about it too', () =>
    expect(findSameJob([{ company: 'Copper Lantern', job_title: 'Tech Associate' }], 'Copper Lantern', 'Technology Associate - Copper Lantern')).toHaveLength(1))

  const add = async (title: string, platform = 'Company website') => (await db.query<{ id: string }>(
    `insert into applications (user_id, company, job_title, platform, applied_at) values ($1, 'Copper Lantern', $2, $3, now()) returning id`, [A, title, platform])).rows[0].id
  const check = () => as(db, 'service_role', null, 'select maintain_applications($1)', [A])
  test('two saved applications for it are merged, similar ones become a Possible duplicate', async () => {
    await add('Tech and Workflows Associate')
    await add('Technology and Workflows Associate- Copper Lantern')
    await add('Tech and Workflows Associate, Night Shift')
    await add('Kitchen Manager')
    await check()
    expect((await db.query('select 1 from applications where deleted_at is null')).rows).toHaveLength(3)
    expect((await db.query('select reason, status from duplicate_pairs')).rows).toEqual([{ reason: 'Same company, similar job title', status: 'open' }])
  })
  test('nothing merges by itself when that is switched off', async () => {
    await db.query('update profiles set auto_merge = false where user_id = $1', [A])
    await add('Tech and Workflows Associate')
    await add('Technology and Workflows Associate- Copper Lantern')
    await check()
    expect((await db.query('select 1 from applications where deleted_at is null')).rows).toHaveLength(2)
    expect((await db.query('select status from duplicate_pairs')).rows).toEqual([{ status: 'open' }])
  })
})

describe('handed in', () => {
  const read = (text: string, subject = 'Your application') => findSubmission(mail('Otter <jobs@otter.example>', subject, text))?.kind ?? null
  test.each([
    ['Your video interview has been received. We will be in touch.', 'interview'],
    ['Your online assessment for the Data Clerk role was successfully submitted.', 'assessment'],
    ['We have received your coding test.', 'assessment'],
    ['Thank you for completing the assessment. We will reply within 5 days.', 'assessment'],
    ['Thanks for taking your one-way interview!', 'interview'],
    ["You've successfully completed the online test.", 'assessment'],
  ])('%s', (text, kind) => expect(read(text)).toBe(kind))
  test('in the subject', () => expect(read('Hello Sam.', 'Assessment submitted')).toBe('assessment'))
  test.each([
    'Please complete the assessment within 48 hours.',
    'Once your assessment has been submitted, we will review it.',
    'We have not received your assessment yet.',
    'If you completed the test, ignore this reminder.',
    'Please make sure your video interview is submitted by Friday.',
    'Your interview request has been received.',
    'We have received your application and will send an assessment.',
    'Your interview is scheduled for Monday.',
    'After completing the test you will hear from us.',
  ])('not yet: %s', (text) => expect(read(text)).toBeNull())
  test('without AI, such an email is an update and no new invitation', () => {
    expect(parseWithRules(mail('Copper Lantern <careers@copperlantern.example>', 'Your video interview',
      'Hi Sam, thank you for applying to Copper Lantern for the role of Data Clerk. Your video interview has been received.')))
      .toMatchObject({ kind: 'match', data: { event_type: 'acknowledged', company: 'Copper Lantern' } })
  })
})

const ADVERTS: [string, Email][] = [
  ['a false refusal', mail('Brightpath Learning <hello@brightpath.example>', 'Update on your application', // no hint in the subject
    '"We regret to inform you." Tired of this line?\n\nOur Data Science course helps you crack your next interview. Enroll now, limited seats, 40% off.')],
  ['interview preparation', mail('Prep Harbor <team@prepharbor.example>', 'You are shortlisted for our interview prep program', 'Ace your next interview with mock interviews. Register now.')],
  ['a course as an application', mail('Skill Orchard <hi@skillorchard.example>', 'Complete your enrollment for the bootcamp', 'Hi Sam, your candidature was selected for the next cohort. Book your seat. Scholarship and no-cost EMI.')],
  ['from a job board', mail('Naukri <info@naukri.com>', 'Crack your next interview with our certification course', 'Recruiters look for certified candidates. Enrol today.')],
]
describe('course and interview-preparation adverts', () => {
  test.each(ADVERTS)('%s', (_n, email) => expect(readEmail(email).rules).toMatchObject({ kind: 'ignore' }))
  test('an advert only in the HTML part counts as well', () =>
    expect(readEmail({ ...mail('Brightpath Learning <hello@brightpath.example>', 'About your job application', 'We regret to inform you: see the online version.'), htmlText: ADVERTS[0][1].text }).rules.kind).toBe('ignore'))
  test('one that also talks about an application goes to Needs review, not to the AI', () =>
    expect(readEmail(mail('Brightpath Learning <hello@brightpath.example>', 'Your application',
      'We regret to inform you that your application for the Data Clerk position was not selected. Join our course: enroll now, 40% off.')).rules).toEqual({ kind: 'unknown', company: null, advert: true }))
  test.each<[string, Email, string]>([
    ['a teaching job', mail('Fernhill Academy <careers@fernhill.example>', 'Thank you for applying to Fernhill Academy', 'We have received your application for the Course Designer position at Fernhill Academy.'), 'acknowledged'],
    ['a real refusal', mail('Fernhill Academy <careers@fernhill.example>', 'Your application to Fernhill Academy', 'Thank you for applying for the Training Manager position at Fernhill Academy. We are not moving forward with your application.'), 'rejected'],
    ['an advert below a job board confirmation', mail('Naukri <info@naukri.com>', 'Application submitted: Data Clerk at Otter Labs', 'You have successfully applied to this job.\n\nUpskill with a certification course. Enroll now, 40% off.'), 'applied'],
  ])('still read: %s', (_n, email, event_type) => expect(readEmail(email).rules).toMatchObject({ kind: 'match', data: { event_type } }))
})

describe('platforms from the user\'s own list', () => {
  const own = (...names: string[]) => names.map((name) => ({ name, aliases: [] as string[] }))
  const tavo = (text: string, subject = 'Tavo Data - Next Steps on your application', from = 'Tavolingo <no-reply@hire.lever.co>') => mail(from, subject, text)
  const HI = tavo('Hi Sam,\n\nWe have received your application for Quiz Writer.\n\nWarm regards,\nTalent Team\nTavo Data')
  test('the sender\'s name decides, and the brand named twice is the employer', () => {
    expect(parseWithRules(HI, own('TavoLingo'))).toMatchObject({ kind: 'match', data: { platform: 'TavoLingo', ats: 'Lever', company: 'Tavo Data' } })
    expect(parseWithRules(HI, [{ name: 'Language jobs', aliases: ['tavolingo'] }])).toMatchObject({ data: { platform: 'Language jobs' } })
  })
  test('not on the list: the company\'s own website', () => {
    for (const list of [[], own('Tavo'), own('Lingo'), own('Tavolingo Plus')]) expect(parseWithRules(HI, list)).toMatchObject({ data: { platform: 'Company website', company: 'Tavolingo' } })
  })
  test('one mention, or another word with the same start, is no employer', () => {
    expect(parseWithRules(tavo('We have received your application for Quiz Writer.'), own('TavoLingo'))).toMatchObject({ data: { company: 'Tavolingo' } })
    expect(parseWithRules(tavo('We have received your application for Quiz Writer. Taverna Data and Taverna Data.', 'Your application'), own('TavoLingo'))).toMatchObject({ data: { company: 'Tavolingo' } })
  })
  test('links count only as the page on a tracking system; job boards and general entries never match', () => {
    const plain = mail('Otter Labs <no-reply@hire.lever.co>', 'Thank you for applying to Otter Labs', 'We have received your application for Quiz Writer.')
    const at = (link: string, ...names: string[]) => { const r = parseWithRules({ ...plain, links: [link] }, own(...names)); return r.kind === 'match' && r.data.platform }
    expect(at('https://jobs.lever.co/tavolingo/123', 'TavoLingo')).toBe('TavoLingo')
    expect(at('https://www.tavolingo.example/tavolingo', 'TavoLingo')).toBe('Company website')
    expect(at('https://jobs.lever.co/linkedin/1', 'LinkedIn')).toBe('Company website')
    expect(parseWithRules(mail('Other <no-reply@hire.lever.co>', 'Your application to Otter Labs', 'We have received your application for Quiz Writer at Otter Labs.'), own('Other'))).toMatchObject({ data: { platform: 'Company website' } })
  })
})

describe('a whole sync', () => {
  const HOUR = 3_600_000
  const mails: Record<string, { hoursAgo: number; from: string; subject: string; text: string }> = {}
  const b64 = (s: string) => btoa(s).replace(/\+/g, '-').replace(/\//g, '_')
  const json = (b: unknown) => new Response(JSON.stringify(b))
  const sync = async (opts = {}) => {
    await db.query(`update google_connections set last_listed_at = now() - interval '1 hour'`)
    return syncUser(fakeAdmin(db), A, 'manual', Date.now() + 30_000, opts)
  }
  const states = async () => (await db.query<{ kind: string; state: string }>('select kind, state from deadlines order by kind')).rows
  const FROM = 'Copper Lantern <careers@copperlantern.example>'
  const HEAD = 'Hi Sam,\n\nThank you for applying to Copper Lantern for the role of'
  beforeEach(async () => {
    for (const k of Object.keys(mails)) delete mails[k]
    await db.query(`insert into google_connections (user_id, google_email, refresh_token_enc, scopes) values ($1, 'a@example.com', $2, 's')`, [A, await encrypt('refresh', MASTER, A, 'google')])
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (u) => {
      const url = String(u)
      if (url.startsWith('https://oauth2.googleapis.com/')) return json({ access_token: 't', scope: '' })
      if (url.includes('/messages?')) return json({ messages: Object.keys(mails).map((id) => ({ id, threadId: `t${id}` })) })
      const id = /\/messages\/(\w+)\?/.exec(url)![1]
      const m = mails[id]
      return json({ id, threadId: `t${id}`, internalDate: String(Date.now() - m.hoursAgo * HOUR), payload: { mimeType: 'text/plain', body: { data: b64(m.text) },
        headers: [{ name: 'From', value: m.from }, { name: 'Subject', value: m.subject }] } })
    })
  })

  test('the confirmation closes the open deadline of the same job, also when its title is written differently', async () => {
    mails.m1 = { hoursAgo: 20, from: FROM, subject: 'Your video interview', text: `${HEAD} Tech Associate.\n\nPlease complete your video interview within 48 hours.` }
    await sync()
    expect(await states()).toEqual([{ kind: 'reply', state: 'open' }])
    mails.m2 = { hoursAgo: 2, from: FROM, subject: 'Your video interview', text: `${HEAD} Technology Associate - Copper Lantern.\n\nYour video interview has been received.` }
    await sync()
    expect((await db.query('select status from applications')).rows).toEqual([{ status: 'interview' }])
    expect(await states()).toEqual([{ kind: 'reply', state: 'done' }])

    // The user opens it again: a re-scan leaves that alone.
    await as(db, 'authenticated', A, `update deadlines set state = 'open'`)
    await sync({ rescan: true, start: true })
    expect(await states()).toEqual([{ kind: 'reply', state: 'open' }])
  })
  test('a deadline that came later, and the one of another job, stay open', async () => {
    mails.m1 = { hoursAgo: 20, from: FROM, subject: 'Next step', text: `${HEAD} Data Clerk.\n\nPlease complete the online assessment within 48 hours.` }
    mails.m2 = { hoursAgo: 10, from: 'Otter Labs <jobs@otterlabs.example>', subject: 'Your test', text: 'Hi Sam,\n\nThank you for applying to Otter Labs for the role of Data Clerk.\n\nThank you for completing the assessment.' }
    mails.m3 = { hoursAgo: 30, from: FROM, subject: 'Your test', text: `${HEAD} Data Clerk.\n\nThank you for completing the assessment.` }
    await sync()
    expect(await states()).toEqual([{ kind: 'assessment', state: 'open' }])
  })
  test('each user\'s own platform list is used', async () => {
    await db.query(`update platforms set name = 'Lingo Harbor' where name = 'TavoLingo'`)
    mails.m1 = { hoursAgo: 5, from: 'Lingo Harbor <no-reply@hire.lever.co>', subject: 'Your application', text: 'We have received your application for Quiz Writer.' }
    mails.m2 = { hoursAgo: 4, from: 'Tavolingo <no-reply@hire.lever.co>', subject: 'Your application', text: 'We have received your application for Quiz Writer.' }
    await sync()
    expect((await db.query('select company, platform, ats from applications order by company')).rows).toEqual([
      { company: 'Lingo Harbor', platform: 'Lingo Harbor', ats: 'Lever' }, { company: 'Tavolingo', platform: 'Company website', ats: 'Lever' }])
  })
  test('adverts create nothing', async () => {
    ADVERTS.forEach(([, e], i) => { mails[`a${i}`] = { hoursAgo: 5, from: e.from, subject: e.subject, text: e.text } })
    mails.b1 = { hoursAgo: 5, from: 'Brightpath Learning <hello@brightpath.example>', subject: 'Your application',
      text: 'We regret to inform you that your application for the Data Clerk position was not selected. Join our course: enroll now, 40% off.' }
    await sync()
    expect((await db.query('select 1 from applications')).rows).toEqual([])
    expect((await db.query('select review_reason from processed_messages where result = $1', ['needs_review'])).rows).toEqual([{ review_reason: 'advert' }])
  })
})
