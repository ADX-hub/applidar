import type { PGlite } from '@electric-sql/pglite'
import { beforeEach, describe, expect, test } from 'vitest'
import { lastChange } from '../src/lib/merge.ts'
import { parseAiOutput, type Email, type Extraction } from '../supabase/functions/_shared/extraction.ts'
import { toEmail } from '../supabase/functions/_shared/gmail.ts'
import { employerFor, findApplication, sameTitle, type AppRow } from '../supabase/functions/_shared/match.ts'
import { parseWithRules, plausibleCompany } from '../supabase/functions/_shared/rules.ts'
import { A, as, createDb } from './db.ts'

// Feedback round 4, sections 1 and 2: reading names and refusals, and one job confirmed by two emails. All names are invented.

const mail = (from: string, subject: string, text: string): Email => ({ from, subject, text, links: [] })

test.each<[string, Email, string, string, string | null]>([
  ['no space after the full stop', mail('Tindle Health <no-reply@recooty.com>', 'Application Received - Thank You!',
    'Thank you for applying for the Data Analyst, Field Support position at Tindle Health.We have received your application.'),
  'acknowledged', 'Tindle Health', 'Data Analyst, Field Support'],
  ['the sentence goes on after the company', mail('Larkfen <no-reply@pinpoint.email>', 'Larkfen Application Received - Thank you',
    "We got your application for the Robotics Engineer position. We value your interest in joining Larkfen and the effort you've put into it."),
  'acknowledged', 'Larkfen', 'Robotics Engineer'],
  ['Workable: title in the body', mail('Workable <noreply@candidates.workablemail.com>', 'Thanks for applying to Quarrystone',
    'Your application for the Support Engineer for Billing Tools job was submitted successfully.'),
  'acknowledged', 'Quarrystone', 'Support Engineer for Billing Tools'],
  ['Workable: comma in the title', mail('Workable <noreply@candidates.workablemail.com>', 'Thanks for applying to Copper Lantern',
    'Your application for the Field Engineer, Smart Meters job was submitted successfully.'),
  'acknowledged', 'Copper Lantern', 'Field Engineer, Smart Meters'],
  ['Keka: company from the sender', mail('Harrowgate Hiring team <no-reply@kekamail.com>', 'Application for Junior Test Engineer received, Thank you!',
    'Thank you for applying to Harrowgate for the role of Junior Test Engineer through our career portal. Our team and will closely review your skills.'),
  'acknowledged', 'Harrowgate', 'Junior Test Engineer'],
  ['Workday: company from the sender', mail('Pellworth Global <pellworth@myworkday.com>', 'Thank You for Applying!',
    'Thank you for your interest in Assoc Member Care Advocate .'), 'acknowledged', 'Pellworth Global', 'Assoc Member Care Advocate'],
  ['subject names the company, not a title', mail('Marrowbay Team <team@marrowbay.example>', 'Application Received - Marrowbay Technologies',
    'We have received your application and will get back to you.'), 'acknowledged', 'Marrowbay Technologies', null],
  ['job ID in front of the title', mail('Oceanic Air <recruiting@oceanicair.example>', 'Thank you for applying!',
    'Thank you for applying for the position of 20417 - Associate Analyst - Cabin Systems. We will review it.'),
  'acknowledged', 'Oceanic Air', 'Associate Analyst - Cabin Systems'],
  ['"Sr." does not end the title', mail('Stonebrook <noreply@stonebrook.example>', 'Position Filled – Sr. Analyst, Risk, Audit and Controls 2C at Stonebrook',
    'Thank you for your application. The position has been filled.'), 'position_closed', 'Stonebrook', 'Sr. Analyst, Risk, Audit and Controls 2C'],
  ['HiRist unpublished job', mail('hirist.com <info@hirist.com>', 'Unpublished Job Notification - Bright Nook - Growth Analyst - Web Tools',
    'This is regarding your application for the posting - Bright Nook - Growth Analyst - Web Tools. The concerned recruiter has removed the job posting.'),
  'position_closed', 'Bright Nook', 'Growth Analyst - Web Tools'],
  ['refusal: does not match the requirements', mail('Taskwell <no-reply@hire.lever.co>', 'Thanks for your interest in Taskwell ,Sam',
    'Thank you for applying for the Program Manager role at Taskwell. Unfortunately, your background does not match the requirements of this job.'),
  'rejected', 'Taskwell', 'Program Manager'],
])('reads: %s', (_n, email, event_type, company, job_title) => {
  expect(parseWithRules(email)).toMatchObject({ kind: 'match', data: { event_type, company, job_title } })
})

test('"if you don\'t hear from us, we are not moving forward" is no refusal', () => {
  const r = parseWithRules(mail('Fernhill <no-reply@hire.lever.co>', 'We received your application @ Fernhill, Sam',
    "Thanks for applying for the Field Support Engineer position at Fernhill. If your experience matches the role, we will contact you. If you don't hear from us, it means we're not moving forward with your application for this role."))
  expect(r.kind === 'match' && r.data.event_type === 'rejected').toBe(false)
})

test.each<[string, Email]>([
  ['course advert', mail('Coding Ninjas <hello@careercamp.codingninjas.com>', 'Update: Confirm your application to build the skills', '"We regret to inform you." Never read this again.')],
  ['one-job summary', mail('Naukri <info@naukri.com>', 'You applied for 1 job on 3 Dec', 'Your applications were sent, Good luck!')],
  ['unfinished application', mail('LinkedIn <jobs-noreply@linkedin.com>', "Sam, don't forget to complete your application to Pinecrest", 'Almost there! We saved your application.')],
  ['recruiter mass mail', mail('Scout <business@messages.naukri.com>', 'Reminder: Complete your application for the Cloud Data Engineer role!', 'Register to complete your application.')],
])('not an application: %s', (_n, email) => {
  expect(parseWithRules(email).kind).toBe('ignore')
})

test('a sentence or one general word is never a company, from the rules or from AI', () => {
  for (const s of ['team and will closely review your skills', 'Tindle Health We have received your application', 'posting', 'Sr', '1 job on 3 Dec'])
    expect(plausibleCompany(s), s).toBe(false)
  for (const s of ['Morvane', 'zed.cc', 'Dunmore Advisory Private Ltd', 'Ostrava (India)']) expect(plausibleCompany(s), s).toBe(true)
  const email = mail('x <hi@x.example>', 'Hello', 'Regarding your application for the posting we made.')
  const out = parseAiOutput(JSON.stringify({ is_job_related: true, event_type: 'acknowledged', company: 'posting', job_title: null, location: null,
    work_mode: null, requisition_id: null, recruiter_name: null, recruiter_email: null, evidence: null, confidence: 0.9 }), email)
  expect(out).toMatchObject({ kind: 'invalid', why: 'ai_unsure_company' })
})

test('&nbsp; and other codes in the plain part and the subject are decoded', () => {
  const b64 = btoa('position of 20417&nbsp;-&nbsp;Analyst').replace(/\+/g, '-').replace(/\//g, '_')
  const e = toEmail({ id: 'm', threadId: 't', internalDate: '0', payload: { mimeType: 'text/plain', body: { data: b64 },
    headers: [{ name: 'Subject', value: 'R&amp;D role' }, { name: 'From', value: 'a@b.example' }] } } as never)
  expect(e.text).toMatch(/^position of 20417\s-\sAnalyst$/)
  expect(e.subject).toBe('R&D role')
})

test('"Last change" is never before the Applied date', () => {
  expect(lastChange({ applied_at: '2026-12-23T06:30:00Z', status_at: '2026-12-22T11:44:00Z' })).toBe('2026-12-23T06:30:00Z')
  expect(lastChange({ applied_at: '2026-12-20T00:00:00Z', status_at: '2026-12-22T00:00:00Z' })).toBe('2026-12-22T00:00:00Z')
})

describe('one job, two emails', () => {
  const T = Date.parse('2026-12-24T09:00:00Z')
  const row = (o: Partial<AppRow> = {}): AppRow => ({ id: 'a', company: 'Tindle Health', job_title: 'Business Analyst', job_url: null,
    requisition_id: null, applied_at: new Date(T).toISOString(), platform: 'Company website', ...o })
  const e = (o: Partial<Extraction> = {}): Extraction => ({ event_type: 'applied', company: 'Tindle Health', job_title: 'Business Analyst', platform: 'Indeed',
    ats: null, location: null, work_mode: null, requisition_id: null, recruiter_name: null, recruiter_email: null, job_url: null, confidence: 0.9, ...o } as Extraction)
  const at = (min: number) => new Date(T + min * 60_000)

  test('job board and employer within 30 minutes', () => {
    expect(findApplication([row()], [], e(), at(-2))).toEqual({ id: 'a', hold: false })
    expect(findApplication([row({ job_title: null })], [], e(), at(29))).toEqual({ id: 'a', hold: false })
    expect(findApplication([row()], [], e(), at(31))).toEqual({ id: null, hold: false }) // too late: Possible duplicates
    expect(findApplication([row()], [], e({ job_title: 'Designer' }), at(1))).toEqual({ id: null, hold: false })
    expect(findApplication([row({ platform: 'LinkedIn' })], [], e(), at(1))).toEqual({ id: null, hold: false }) // two boards
    expect(findApplication([row({ job_title: null }), row({ id: 'b', job_title: null })], [], e(), at(1)).hold).toBe(true)
  })
  test('LinkedIn "viewed" goes to the employer\'s application', () => {
    expect(findApplication([row({ company: 'Brightwell Inc' })], [], e({ company: 'Brightwell', event_type: 'acknowledged', platform: 'LinkedIn' }), at(3000)))
      .toEqual({ id: 'a', hold: false })
  })
  test('a board email without the employer takes the name only from one clear match', () => {
    expect(employerFor([row()], 'Business Analyst', at(5))).toBe('Tindle Health')
    expect(employerFor([row(), row({ id: 'b', company: 'Other Co' })], 'Business Analyst', at(5))).toBeNull()
    expect(employerFor([row()], 'Business Analyst', at(45))).toBeNull()
    expect(sameTitle('Engineer (India)', 'Engineer')).toBe(true)
    expect(sameTitle('Engineer (India)', 'Engineer (Peru)')).toBe(false)
  })

  let db: PGlite
  beforeEach(async () => { db = await createDb() })
  const record = async (msg: string, min: number, d: object, app: string | null = null, rescan = false) => {
    await db.query('insert into processed_messages (user_id, gmail_message_id) values ($1, $2) on conflict do nothing', [A, msg])
    return (await as<{ id: string }>(db, 'service_role', null,
      `select record_email_event($1::uuid, $2, $2, $3::timestamptz, $4::uuid, $5::jsonb, 'rules', false, 0, null, $6) id`, [A, msg, at(min).toISOString(), app, d, rescan]))[0].id
  }
  const app = async (id: string) => (await db.query<Record<string, unknown>>('select * from applications where id = $1', [id])).rows[0]
  const board = { ...e(), board: true }
  const employer = { ...e({ event_type: 'acknowledged', platform: 'Company website' }), board: false }

  test('the job board becomes the platform, in either order, and nothing is added', async () => {
    const id = await record('emp', 1, { ...employer, job_title: null })
    expect(await record('ind', 3, board, id)).toBe(id)
    expect(await app(id)).toMatchObject({ platform: 'Indeed', job_title: 'Business Analyst' })
    const second = await record('ind2', 100, { ...board, company: 'Quarrystone' })
    await record('emp2', 101, { ...employer, company: 'Quarrystone' }, second)
    expect((await app(second)).platform).toBe('Indeed')
  })
  test('re-scan: an earlier board email corrects names, but never what the user typed', async () => {
    const id = await record('emp', 1, { ...employer, company: 'Tindle Health.We have', job_title: 'Tindle Health' })
    await as(db, 'authenticated', A, `update applications set platform = 'Referral', job_title = 'My own title' where id = $1`, [id])
    await record('ind', 0, board, id, true)
    expect(await app(id)).toMatchObject({ company: 'Tindle Health', job_title: 'My own title', platform: 'Referral' })
  })
  test('re-scan: a title that is only the company name is emptied', async () => {
    const id = await record('emp', 1, { ...employer, job_title: 'Tindle Health' })
    await record('emp', 1, { ...employer, job_title: null }, null, true)
    expect((await app(id)).job_title).toBeNull()
  })
  test('unsure pairs are listed as Possible duplicates, never merged', async () => {
    await record('emp', 1, { ...employer, company: 'Tindle Group' })
    await record('ind', 0, { ...board, company: 'Nordhaven' })
    await record('late', 90, { ...board, company: 'Westfold' })
    await as(db, 'service_role', null, 'select maintain_applications($1)', [A])
    expect((await db.query('select reason, status from duplicate_pairs')).rows).toEqual([{ reason: 'Same job title within 30 minutes, different company', status: 'open' }])
    expect((await db.query('select 1 from applications')).rows).toHaveLength(3)
  })
})
