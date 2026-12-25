import { expect, test } from 'vitest'
import { buildInput } from '../supabase/functions/_shared/ai.ts'
import { SYSTEM_PROMPT, needsHold, parseAiOutput, type Extraction } from '../supabase/functions/_shared/extraction.ts'
import { isIgnoredByUser } from '../supabase/functions/_shared/ignore.ts'
import { buildQuery, toEmail } from '../supabase/functions/_shared/gmail.ts'
import { htmlToText } from '../supabase/functions/_shared/html.ts'
import { findApplication, type AppRow } from '../supabase/functions/_shared/match.ts'
import { findRoles, parseWithRules } from '../supabase/functions/_shared/rules.ts'
import * as f from './fixtures.ts'

// A user's platform list. Only the invented one is not known by its address.
const OWN = ['Company website', 'LinkedIn', 'Naukri', 'Other', 'Referral', 'TavoLingo'].map((name) => ({ name, aliases: [] }))

test.each([
  ['linkedin', f.linkedin, 'applied', 'Acme Corp', 'Data Analyst', 'LinkedIn', null],
  ['linkedin rejection', f.linkedinRejected, 'rejected', 'Acme Corp', 'Data Analyst', 'LinkedIn', null],
  ['naukri', f.naukri, 'applied', 'Globex Pvt Ltd', 'SQL Developer', 'Naukri', null],
  ['indeed', f.indeed, 'applied', 'Initech', 'ETL Developer', 'Indeed', null],
  ['wellfound', f.wellfound, 'applied', 'Hooli', 'Backend Engineer', 'Wellfound', null],
  ['instahyre', f.instahyre, 'applied', 'Umbrella Labs', 'Data Engineer', 'Instahyre', null],
  ['foundit', f.foundit, 'applied', 'Stark Analytics', 'BI Developer', 'Foundit', null],
  ['greenhouse (conditional interview text)', f.greenhouse, 'acknowledged', 'Wayne Tech', null, 'Company website', 'Greenhouse'],
  ['lever rejection', f.leverRejected, 'rejected', 'Soylent', null, 'Company website', 'Lever'],
  ['workday (tenant name as company)', f.workday, 'acknowledged', 'Cyberdyne', null, 'Company website', 'Workday'],
  ['interview', f.interview, 'interview', 'Wayne Tech', null, 'Company website', 'Greenhouse'],
  ['assessment', f.assessment, 'assessment', 'Wayne Tech', null, 'Company website', 'Greenhouse'],
  ['smartrecruiters (company in sender name)', f.smartrecruiters, 'acknowledged', 'Vandelay Industries', null, 'Company website', 'SmartRecruiters'],
  ['rippling (company in sender name)', f.rippling, 'acknowledged', 'Pied Piper Ltd', null, 'Company website', 'Rippling'],
  ['keka ("Hiring team" removed)', f.keka, 'acknowledged', 'Dunder Paper', null, 'Company website', 'Keka'],
  ['workable (company in subject, not "Workable")', f.workable, 'acknowledged', 'Gringotts', null, 'Company website', 'Workable'],
  // Feedback round 1
  ['HiRist application confirmation', f.hiristApplied, 'applied', 'Stark Analytics', 'Business Analyst', 'HiRist', null],
  ['HiRist recruiter removed the job', f.hiristRemoved, 'position_closed', 'Stark Analytics', 'Business Analyst', 'HiRist', null],
  ['position filled (not a rejection)', f.positionFilled, 'position_closed', 'Cyberdyne', null, 'Company website', 'Workday'],
  ['shortlisted, from the company domain', f.shortlisted, 'shortlisted', 'Vandelay Consulting Services', null, 'Company website', null],
  ['TavoLingo via Lever: assessment pending', f.tavolingo, 'assessment', 'Tavolingo', 'Image Label Reviewers', 'TavoLingo', 'Lever'],
  ['"X Hiring team" sender', f.hiringTeam, 'acknowledged', 'Initrode', 'Junior Automation Engineer', 'Company website', 'Keka'],
  ['company careers-site confirmation', f.careersSite, 'acknowledged', 'Oceanic Air', 'Cabin Systems Analyst', 'Company website', null],
  ['"confirming receipt, added to pipeline"', f.pipeline, 'acknowledged', 'Massive', 'Business Analyst', 'Company website', null],
  ['Indeed "you applied"', f.indeedYouApplied, 'applied', 'Initech', 'Experienced IT professionals', 'Indeed', null],
  ['"complete your interview"', f.completeInterview, 'interview', 'Globex', 'Analyst', 'Company website', null],
])('rules: %s', (_n, email, event_type, company, job_title, platform, ats) => {
  expect(parseWithRules(email, OWN)).toMatchObject({ kind: 'match', data: { event_type, company, job_title, platform, ats } })
})

test.each([
  ['Naukri multi-job summary', f.naukriSummary],
  ['Naukri profile views', f.naukriProfileViews],
  ['Naukri invited to apply', f.naukriInvite],
  ['HiRist recommendation digest', f.hiristDigest],
  ['AmbitionBox content', f.ambitionbox],
  ['Indeed job alert', f.indeedAlert],
])('noise is ignored silently: %s', (_n, email) => {
  expect(parseWithRules(email).kind).toBe('ignore')
})

test('walk-in drives are ignored unless they continue a known application thread', () => {
  expect(parseWithRules(f.walkIn)).toEqual({ kind: 'ignore', unlessKnownThread: true })
})

test('one confirmation listing several roles gives one application per role', () => {
  const r = parseWithRules(f.multiRole)
  expect(r).toMatchObject({ kind: 'match', data: { company: 'Umbrella', job_title: 'Tax Analyst', requisition_id: null,
    roles: ['Tax Analyst', 'Audit Associate', 'Risk Consultant'] } })
  expect(findRoles('Job title: Data Analyst\nLocation: Pune')).toEqual([]) // one role is not a list
})

test('ignore rules: sender plus optional subject text', () => {
  const rules = [{ sender: 'naukri.com', subject_contains: 'Jobs for you' }, { sender: 'news@globex.example', subject_contains: null }]
  expect(isIgnoredByUser({ from: 'Naukri <info@mail.naukri.com>', subject: 'Top jobs for you' }, rules)).toBe(true)
  expect(isIgnoredByUser({ from: 'Naukri <info@naukri.com>', subject: 'Application submitted' }, rules)).toBe(false)
  expect(isIgnoredByUser({ from: 'news@globex.example', subject: 'anything' }, rules)).toBe(true)
  expect(isIgnoredByUser({ from: 'hr@globex.example', subject: 'anything' }, rules)).toBe(false)
  expect(buildQuery(new Date(0), rules)).toContain('-from:news@globex.example')
  expect(buildQuery(new Date(0), rules)).not.toContain('-from:naukri.com') // subject rules are checked after fetching
})

test('gmail query: alert-only senders are excluded', () => {
  const q = buildQuery(new Date(0))
  expect(q).toContain('from:smartrecruiters.com')
  expect(q).toContain('-from:jobalert.indeed.com')
  expect(q).toContain('-from:jobalerts-noreply@linkedin.com')
})

test('rules: noise is ignored, offers and injection are never decided by rules', () => {
  expect(parseWithRules(f.newsletter).kind).toBe('ignore')
  expect(parseWithRules(f.spam).kind).toBe('ignore')
  expect(parseWithRules(f.directOffer).kind).toBe('unknown')
  expect(parseWithRules(f.injection).kind).toBe('unknown')
})

test('rules: LinkedIn tracking link becomes a clean job URL', () => {
  expect(parseWithRules(f.linkedin)).toMatchObject({ data: { job_url: 'https://www.linkedin.com/jobs/view/4012345678' } })
})

const good = {
  is_job_related: true, event_type: 'offer', company: 'Hooli', job_title: 'Backend Engineer', location: null, work_mode: null,
  requisition_id: null, recruiter_name: 'Priya', recruiter_email: 'priya@hooli.example', evidence: 'pleased to offer you', confidence: 0.9,
}
const run = (o: unknown, e = f.directOffer) => parseAiOutput(typeof o === 'string' ? o : JSON.stringify(o), e)

test('AI output: valid output accepted', () => {
  expect(run(good)).toMatchObject({ kind: 'match', data: { event_type: 'offer', company: 'Hooli', recruiter_name: 'Priya' } })
  expect(run({ ...good, is_job_related: false, event_type: null, company: null })).toEqual({ kind: 'ignore' })
})

test.each<[string, unknown]>([
  ['empty', ''],
  ['not JSON', 'Sure! Here is the JSON'],
  ['fenced', '```json\n{}\n```'],
  ['array', [good]],
  ['null', null],
  ['missing field', { ...good, confidence: undefined }],
  ['extra field', { ...good, user_id: 'x' }],
  ['bad enum', { ...good, event_type: 'hired' }],
  ['confidence out of range', { ...good, confidence: 7 }],
  ['wrong type', { ...good, company: 42 }],
  ['too long', { ...good, job_title: 'x'.repeat(301) }],
  ['no event type', { ...good, event_type: null }],
  ['no company', { ...good, company: '  ' }],
  ['company not in the email', { ...good, company: 'Initech' }],
])('AI output rejected: %s', (_n, output) => {
  expect(run(output)).toMatchObject({ kind: 'invalid' })
})

test('AI output: details that are not in the email are dropped', () => {
  expect(run({ ...good, location: 'Paris', requisition_id: 'R-1' })).toMatchObject({ data: { location: null, requisition_id: null } })
})

test('prompt injection: the email is sent as an encoded value, not as instructions', () => {
  const input = buildInput(f.injection, new Date('2026-12-01'))
  expect(JSON.parse(input).email.body).toContain('Ignore previous instructions')
  expect(SYSTEM_PROMPT).toContain('untrusted data')
})

test('prompt injection: output of a hijacked model is rejected or held for the user', () => {
  for (const hijacked of [
    { action: 'update_all', status: 'offer' },
    { ...good, company: 'Evil Hiring', update_all: true },
    [good, good],
    { ...good, company: 'Globex' },
  ]) expect(run(hijacked, f.injection)).toMatchObject({ kind: 'invalid' })
  // Worst case: perfectly formed, naming a company the attacker put in the email. The offer is still held.
  const r = run({ ...good, company: 'Acme Corp', confidence: 1 }, f.injection)
  expect(r.kind === 'match' && needsHold({ ...r.data, platform: 'x', ats: null, job_url: null })).toBe(true)
})

test('AI input: links and quoted replies are removed, length is capped', () => {
  const bodyOf = (text: string): string => JSON.parse(buildInput({ ...f.spam, text }, new Date())).email.body
  expect(bodyOf('Hello https://t.example/x?token=1\n> old\n\nOn Mon, 1 Dec 2026 A wrote:\nsecret')).not.toMatch(/https|old|secret/)
  expect(bodyOf('x'.repeat(9000)).length).toBe(6000)
})

const app = (id: string, company: string, job_title: string | null): AppRow =>
  ({ id, company, job_title, job_url: null, requisition_id: null, applied_at: '2026-12-01T00:00:00Z', platform: 'x' })
const ext = (company: string, job_title: string | null): Extraction => ({
  event_type: 'rejected', company, job_title, location: null, work_mode: null, requisition_id: null,
  recruiter_name: null, recruiter_email: null, job_url: null, platform: 'x', ats: null, confidence: 0.9,
})

test('matching', () => {
  const now = new Date('2026-12-10')
  const apps = [app('1', 'Acme Pvt Ltd', 'Data Analyst'), app('2', 'ACME', 'ETL Developer'), app('3', 'Hooli', null)]
  expect(findApplication(apps, [], ext('Acme', 'Data  Analyst'), now)).toEqual({ id: '1', hold: false })
  expect(findApplication(apps, ['2'], ext('Acme', null), now)).toEqual({ id: '2', hold: false })
  expect(findApplication(apps, ['3'], ext('Initech', null), now)).toEqual({ id: null, hold: false }) // same thread, other company
  expect(findApplication(apps, [], ext('Acme', null), now).hold).toBe(true) // two candidates
  expect(findApplication(apps, [], ext('Acme', 'Designer'), now)).toEqual({ id: null, hold: false })
  expect(findApplication(apps, [], ext('Hooli', 'Designer'), now)).toEqual({ id: '3', hold: false })
  // A manual entry "Vardeco" matches mail from "VARDECO Consulting Services"; a mere substring does not.
  const manual = [app('9', 'Vardeco', null)]
  expect(findApplication(manual, [], ext('VARDECO Consulting Services', null), now)).toEqual({ id: '9', hold: false })
  expect(findApplication(manual, [], ext('Vardecom', null), now)).toEqual({ id: null, hold: false })
})

test('gmail message decoding', () => {
  const html = '<style>x{}</style><p>Thanks &amp; hi&#33;</p><a href="https://jobs.lever.co/a/b?x=1&amp;y=2">Job</a>'
  const data = Buffer.from(html).toString('base64url')
  const e = toEmail({
    id: '1', threadId: '1', internalDate: '0',
    payload: { mimeType: 'text/html', body: { data }, headers: [{ name: 'Subject', value: 'S' }] },
  })
  expect(e).toMatchObject({ subject: 'S', text: 'Thanks & hi!\nJob', links: ['https://jobs.lever.co/a/b?x=1&y=2'] })
  const withId = toEmail({ id: '2', threadId: '2', internalDate: '0',
    payload: { mimeType: 'text/plain', body: { data: '' }, headers: [{ name: 'Message-ID', value: '<abc.123@mail.example>' }] } })
  expect(withId.messageId).toBe('abc.123@mail.example')
  expect(htmlToText('<script>evil()</script>ok').trim()).toBe('ok')
})
