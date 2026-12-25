import { describe, expect, test, vi } from 'vitest'
import { findDeadlines } from '../supabase/functions/_shared/deadlines.ts'
import type { EventType } from '../supabase/functions/_shared/extraction.ts'
import type { Application, Deadline } from '../src/lib/data'
import { actionItems, calendarLink, duration, urgent } from '../src/lib/deadlines'

vi.mock('../src/lib/supabase', () => ({ demo: false, supabase: {} })) // needs a browser

// Invented sentences. The email is sent on Thursday 10 December 2026, 15:30 in India (10:00 UTC).
const SENT = new Date('2026-12-10T10:00:00Z')
const read = (text: string, type: EventType = 'assessment', subject = 'Next step', zone?: string) =>
  findDeadlines({ from: 'Team <hello@juniper.example>', subject, text, links: [] }, SENT, type, zone)
const due = (text: string, type?: EventType) => read(text, type)[0]?.due.toISOString().slice(0, 16) ?? null

describe('counted from the time of the email', () => {
  test.each([
    ['Please complete the assessment within 48 hours.', '2026-12-12T10:00'],
    ['Kindly submit your assignment within the next 3 days.', '2026-12-13T10:00'],
    ['Please finish the test within 48 (forty-eight) hours of receiving this email.', '2026-12-12T10:00'],
    ['The test link expires in 24 hours.', '2026-12-11T10:00'],
    ['The link is valid for 7 days.', '2026-12-17T10:00'],
    ['Reminder: you have 5 hours left to finish your online test.', '2026-12-10T15:00'],
    ['You have three days to complete the challenge.', '2026-12-13T10:00'],
    ['Complete the test within 2 business days.', '2026-12-14T10:00'], // Friday, then Monday
    ['Please complete the\nassessment within one\nweek.', '2026-12-17T10:00'], // lines wrapped by the sender
  ])('%s', (text, expected) => expect(due(text)).toBe(expected))
})

describe('written dates and times', () => {
  test.each([
    ['Please complete the test by tomorrow.', '2026-12-11T18:29'], // end of the day in India
    ['Please complete the test by tomorrow 5 PM.', '2026-12-11T11:30'],
    ['Please complete the test tomorrow.', '2026-12-11T18:29'],
    ['Submit your assignment by EOD.', '2026-12-10T18:29'],
    ['Submit the test by 6:30 p.m. today.', '2026-12-10T13:00'],
    ['Deadline: 14 December 2026, 11:59 PM IST', '2026-12-14T18:29'],
    ['Please submit the test before 11:59 PM (IST) on 14th Dec.', '2026-12-14T18:29'],
    ['The assessment is due on December 14, 2026 at 5:00 PM EST.', '2026-12-14T22:00'],
    ['Your test expires on 2026-12-14 23:59 UTC.', '2026-12-14T23:59'],
    ['The assessment closes on 14/12/2026 at 18:00 GMT+5:30.', '2026-12-14T12:30'],
    ['Complete the test no later than Monday, 9 am PST.', '2026-12-14T17:00'],
    ['Please complete the quiz by 5 January.', '2027-01-05T18:29'], // no year: the next one
  ])('%s', (text, expected) => expect(due(text)).toBe(expected))

  test('the zone of the user counts when the email names none', () => {
    expect(read('Complete the test by 14 Dec, 5 PM.', 'assessment', 'Test', 'Europe/London')[0].due.toISOString()).toBe('2026-12-14T17:00:00.000Z')
    expect(read('Complete the test by 14 Dec, 5 PM.', 'assessment', 'Test', 'Not/AZone')[0].due.toISOString()).toBe('2026-12-14T11:30:00.000Z')
  })

  test('the written time wins over a rounded "24 hours left" for the same deadline', () => {
    const [d] = read('Complete the test by 11 Dec 2026, 8:00 PM IST.', 'assessment', 'Only 24 hours left for your assessment')
    expect(d.due.toISOString()).toBe('2026-12-11T14:30:00.000Z')
    expect(d.phrase).toBe('by 11 Dec 2026, 8:00 PM IST')
  })
  test('of two different deadlines the earlier one counts', () =>
    expect(due('Complete the test within 48 hours. The portal closes on 30 December 2026.')).toBe('2026-12-12T10:00'))
})

describe('not a deadline for the user', () => {
  test.each([
    ['We will get back to you within 48 hours.'],
    ['Thank you for completing the test. Our team will review it within 5 days.'],
    ['Within 3 days, we will share the result of your assessment.'],
    ['You should hear from us by 14 December.'],
    ['You will receive the result within 72 hours.'],
    ['Once you start the test, you must finish it within 24 hours.'],
    ['You have 2 hours to complete the test.'],
    ['The assessment has a duration of 90 minutes.'],
    ['Submit your feedback within 24 hours of the interview.'],
    ['The test was due by 1 December 2026.'], // already over when it was sent
    ['Complete the test by 31 February.'],
    ['The role is based in Pune. Founded by 3 friends in 2019.'],
    ['Thanks!\n\nOn Tue, 8 Dec 2026 at 10:00, Team <hello@juniper.example> wrote:\n> Please complete the test within 48 hours.'],
  ])('%s', (text) => expect(read(text)).toEqual([]))

  test('a rejection never has one', () => expect(read('Reply within 48 hours to give feedback.', 'rejected')).toEqual([]))
  test('a confirmation only with a test or a form', () => {
    expect(read('Please confirm your email within 48 hours.', 'acknowledged')).toEqual([])
    expect(read('Please complete the questionnaire within 48 hours.', 'acknowledged')).toHaveLength(1)
  })
})

describe('what has to be done', () => {
  test('an interview gets its own time, next to a slot to confirm', () => {
    const list = read('Your interview is scheduled for Tuesday, 15 December 2026 at 3:00 PM IST.\n\nPlease confirm your slot by tomorrow.', 'interview')
    expect(list.map((d) => [d.kind, d.due.toISOString().slice(0, 16)])).toEqual([['reply', '2026-12-11T18:29'], ['interview', '2026-12-15T09:30']])
  })
  test('an interview day without a time is not enough', () => expect(read('Your interview is scheduled for 15 December.', 'interview')).toEqual([]))
  test('a test in a "next round" email', () => expect(read('You are shortlisted. Complete the online test within 48 hours.', 'shortlisted')[0].kind).toBe('assessment'))
  test('the phrase is kept, and nothing else of the email', () =>
    expect(read('Dear candidate, please complete the assessment within 48 hours, else the link dies.')[0].phrase).toBe('within 48 hours'))
})

describe('Action needed', () => {
  const now = Date.parse('2026-12-10T10:00:00Z')
  const app = (id: string, status = 'assessment') => ({ id, status, company: id }) as Application
  const d = (id: string, h: number, state = 'open') => ({ id, application_id: id, state, due_at: new Date(now + h * 3_600_000).toISOString() }) as Deadline
  test('soonest first, passed ones apart, nothing for finished, closed or deleted applications', () => {
    const { next, passed } = actionItems(
      [d('late', 50), d('soon', 5), d('over', -3), d('done', 4, 'done'), d('rejected', 4), d('deleted', 4)],
      [app('late'), app('soon'), app('over'), app('done'), app('rejected', 'rejected')], now)
    expect(next.map((i) => i.app.id)).toEqual(['soon', 'late'])
    expect(passed.map((i) => i.app.id)).toEqual(['over'])
    expect(next.map((i) => urgent(i.left))).toEqual([true, false])
  })
  test('time left in words', () => expect([53 * 60, 24 * 60, 310, 60, 8].map((m) => duration(m * 60_000)))
    .toEqual(['2 days 5 h', '1 day', '5 h 10 min', '1 h', '8 min']))
})

describe('Add to Google Calendar', () => {
  const d = { id: '1', application_id: 'a', kind: 'assessment', due_at: '2026-12-14T18:29:00+00:00', phrase: 'by 14 Dec', state: 'open',
    gmail_message_id: 'g1', rfc822_message_id: 'x+1@mail.example' } as Deadline
  test('a filled-in event that ends at the deadline', () => {
    const url = new URL(calendarLink(d, 'Otter & Finch #1', 'me@example.com'))
    expect(url.origin + url.pathname).toBe('https://calendar.google.com/calendar/render')
    expect(url.searchParams.get('action')).toBe('TEMPLATE')
    expect(url.searchParams.get('text')).toBe('Otter & Finch #1: Complete the assessment')
    expect(url.searchParams.get('dates')).toBe('20261214T175900Z/20261214T182900Z')
    const details = url.searchParams.get('details')!
    expect(details).toMatch(/^Company: Otter & Finch #1\nTask: Complete the assessment\nDeadline: .+\nEmail: https:\/\/mail\.google\.com\//)
    expect(details).toContain(encodeURIComponent('rfc822msgid:x+1@mail.example'))
  })
  test('an interview starts at its time', () =>
    expect(new URL(calendarLink({ ...d, kind: 'interview' }, 'Otter')).searchParams.get('dates')).toBe('20261214T182900Z/20261214T192900Z'))
})
