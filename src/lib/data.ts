import type { ProviderName } from '../../supabase/functions/_shared/providers.ts'
import { addSummaries, REVIEW_RESULTS, type Summary } from '../../supabase/functions/_shared/review.ts'
import { demo, supabase } from './supabase'

export const STATUSES = ['applied', 'shortlisted', 'assessment', 'interview', 'offer', 'rejected', 'position_closed', 'withdrawn', 'no_response'] as const
export type Status = (typeof STATUSES)[number]
export const STATUS_LABEL: Record<string, string> = {
  applied: 'Applied', acknowledged: 'Acknowledged', shortlisted: 'Shortlisted / Next round', assessment: 'Assessment pending',
  interview: 'Interview scheduled', offer: 'Offer', rejected: 'Rejected', position_closed: 'Position closed',
  withdrawn: 'Withdrawn', no_response: 'No response (30+ days)', note: 'Note',
}
export const statusLabel = (s: string) => STATUS_LABEL[s] ?? s

export interface Application {
  id: string
  company: string
  job_title: string | null
  location: string | null
  work_mode: 'remote' | 'hybrid' | 'onsite' | null
  platform: string
  /** Tracking software behind the emails (Lever, Workday…). Shown small; not where the user applied. */
  ats: string | null
  applied_at: string
  status: Status
  status_at: string
  job_url: string | null
  requisition_id: string | null
  recruiter_name: string | null
  recruiter_email: string | null
  next_action_date: string | null
  notes: string | null
  needs_review: boolean
  review_reason: string | null
  user_edited: string[]
  starred: boolean
  status_manual: boolean
  /** Set while in Recently deleted. */
  deleted_at: string | null
}
export interface AppEvent {
  id: string
  event_type: string
  event_at: string
  details: string | null
  source: 'manual' | 'rules' | 'ai'
  gmail_message_id: string | null
  rfc822_message_id: string | null
  /** "Why?" for automatic status changes. */
  reason: string | null
}
export const EVENT_COLUMNS = 'id, application_id, event_type, event_at, details, source, gmail_message_id, rfc822_message_id, reason'
export interface Platform { id: string; name: string; hidden: boolean; is_new: boolean }
export interface DuplicatePair { app_a: string; app_b: string; status: 'open' | 'kept_both'; reason: string | null; created_at: string }
export interface Suggestion {
  id: string
  application_id: string
  field: string
  current_value: string | null
  suggested_value: string
  reason: string | null
  gmail_message_id: string
  rfc822_message_id: string | null
  email_at: string
}
export interface ReviewMessage {
  gmail_message_id: string
  gmail_thread_id: string | null
  sender_domain: string | null
  company_guess: string | null
  received_at: string | null
  rfc822_message_id: string | null
  review_reason: string | null
}
/** A time by which the user has to act, read from an email. */
export interface Deadline {
  id: string
  application_id: string
  kind: 'assessment' | 'interview' | 'reply'
  due_at: string
  phrase: string
  state: 'open' | 'done' | 'missed'
  gmail_message_id: string
  rfc822_message_id: string | null
}
export interface Integrations {
  google: { email: string; status: 'active' | 'needs_reconnect'; last_synced_at: string | null } | null
  ai: { provider: ProviderName; last4: string; model: string } | null
}

export const APP_COLUMNS =
  'id, company, job_title, location, work_mode, platform, ats, applied_at, status, status_at, job_url, requisition_id, recruiter_name, recruiter_email, next_action_date, notes, needs_review, review_reason, user_edited, starred, status_manual, deleted_at'

export function check<T>(r: { data: T; error: unknown }): T {
  if (r.error) throw new Error('Could not load or save your data. Please try again.')
  return r.data
}

/** Live applications, or with `deleted` those in Recently deleted. */
export async function loadApplications(deleted = false) {
  const all: Application[] = []
  // The API returns at most 1000 rows per request.
  for (;;) {
    const q = supabase.from('applications').select(APP_COLUMNS)
    const page = check(await (deleted ? q.not('deleted_at', 'is', null) : q.is('deleted_at', null))
      .order('applied_at', { ascending: false }).order('id').range(all.length, all.length + 999)) as Application[]
    all.push(...page)
    if (page.length < 1000) return all
  }
}

export interface LatestEmail { gmail_message_id: string; rfc822_message_id: string | null }

/** The most recent email behind each application, for the Gmail button in the list. */
export async function loadLatestEmails() {
  const latest = new Map<string, LatestEmail>()
  for (let from = 0; ; from += 1000) {
    const page = check(await supabase.from('application_events')
      .select('application_id, gmail_message_id, rfc822_message_id')
      .not('gmail_message_id', 'is', null)
      .order('event_at', { ascending: false }).order('id').range(from, from + 999)) as (LatestEmail & { application_id: string })[]
    for (const e of page) if (!latest.has(e.application_id)) latest.set(e.application_id, e)
    if (page.length < 1000) return latest
  }
}

const MESSAGE_COLUMNS = 'gmail_message_id, gmail_thread_id, sender_domain, company_guess, received_at, rfc822_message_id, review_reason'
/** Emails that need the user or still wait for the AI. */
export const loadReview = async () =>
  check(await supabase.from('processed_messages').select(MESSAGE_COLUMNS)
    .in('result', REVIEW_RESULTS).not('review_reason', 'is', null).order('received_at', { ascending: false }).limit(200)) as ReviewMessage[]

export const loadAiIgnored = async () =>
  check(await supabase.from('processed_messages').select(MESSAGE_COLUMNS)
    .eq('result', 'ignored').eq('ai_ignored', true).order('received_at', { ascending: false }).limit(200)) as ReviewMessage[]

export interface SyncReport extends Summary {
  kind: 'sync' | 'rescan' | 'check'
  automatic: boolean
  finished_at: string | null
  running: boolean
  failed: boolean
  error: string | null
}
interface SyncRun {
  batch: string; kind: SyncReport['kind']; trigger: string; status: string; error_message: string | null
  started_at: string; finished_at: string | null; summary: Partial<Summary> | null
}
/** The latest syncs and re-scans, newest first, with the slices of a long one added up. */
export async function loadSyncReports(): Promise<SyncReport[]> {
  const runs = check(await supabase.from('sync_runs')
    .select('batch, kind, trigger, status, error_message, started_at, finished_at, summary')
    .not('batch', 'is', null).order('started_at', { ascending: false }).limit(60)) as SyncRun[]
  const batches = new Map<string, SyncRun[]>()
  for (const r of runs) batches.set(r.batch, [r, ...(batches.get(r.batch) ?? [])]) // oldest first inside a batch
  // The oldest batch may be cut off by the limit.
  const list = [...batches.values()].slice(0, runs.length === 60 && batches.size > 1 ? -1 : undefined)
  return list.slice(0, 5).map((slices) => {
    const last = slices[slices.length - 1]
    return { ...addSummaries(slices.map((s) => s.summary ?? {})), kind: last.kind, automatic: last.trigger === 'scheduled',
      finished_at: last.finished_at, running: last.status === 'running', failed: last.status === 'error', error: last.error_message }
  })
}

export const loadIntegrations = async () => check(await supabase.rpc('my_integrations')) as Integrations

export const setMessageResult = async (id: string, result: 'ignored' | 'job_related' | 'deleted_by_user') => {
  check(await supabase.from('processed_messages').update({ result }).eq('gmail_message_id', id))
}

export const loadPlatforms = async () =>
  check(await supabase.from('platforms').select('id, name, hidden, is_new').order('name')) as Platform[]

/** Adds a platform the user typed under "Other: ___". Already there (any case) is fine. */
export async function addPlatform(name: string) {
  const { error } = await supabase.from('platforms').insert({ name })
  if (error && (error as { code?: string }).code !== '23505') throw new Error('Could not save the platform. Please try again.')
}

export const loadDeadlines = async () =>
  check(await supabase.from('deadlines').select('id, application_id, kind, due_at, phrase, state, gmail_message_id, rfc822_message_id')
    .order('due_at', { ascending: false }).limit(500)) as Deadline[]

export const loadDuplicates = async () =>
  check(await supabase.from('duplicate_pairs').select('app_a, app_b, status, reason, created_at')
    .eq('status', 'open').order('created_at')) as DuplicatePair[]

export const loadSuggestions = async () =>
  check(await supabase.from('ai_suggestions')
    .select('id, application_id, field, current_value, suggested_value, reason, gmail_message_id, rfc822_message_id, email_at')
    .eq('status', 'open').order('email_at', { ascending: false }).order('id')) as Suggestion[]

export async function loadEvents(appIds: string[]) {
  const all: (AppEvent & { application_id: string })[] = []
  for (let i = 0; i < appIds.length; i += 100) {
    all.push(...check(await supabase.from('application_events').select(EVENT_COLUMNS)
      .in('application_id', appIds.slice(i, i + 100)).order('event_at', { ascending: false })) as (AppEvent & { application_id: string })[])
  }
  return all
}

/** One update for many rows, in chunks so the request URL stays short. */
export async function updateApplications(ids: string[], values: Partial<Application>) {
  for (let i = 0; i < ids.length; i += 100) {
    check(await supabase.from('applications').update(values).in('id', ids.slice(i, i + 100)))
  }
}
export async function updateMessages(ids: string[], result: 'ignored' | 'deleted_by_user' | 'needs_review' | 'pending') {
  for (let i = 0; i < ids.length; i += 100) {
    check(await supabase.from('processed_messages').update({ result }).in('gmail_message_id', ids.slice(i, i + 100)))
  }
}

export const restoreApplications = (ids: string[]) => updateApplications(ids, { deleted_at: null })

/** Starred first, then newest first: the default order, which row numbers follow. */
export const byDefaultOrder = (a: Application, b: Application) =>
  Number(b.starred) - Number(a.starred) || b.applied_at.localeCompare(a.applied_at) || a.id.localeCompare(b.id)

export const message = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.')
// One formatter for all dates: making a new one per date is most of the cost of drawing a long list.
// The demo shows India time to everyone, because its sample emails name times in IST.
const LOCALE = demo ? 'en-IN' : undefined
const timeZone = demo ? 'Asia/Kolkata' : undefined
const DATE = new Intl.DateTimeFormat(LOCALE, { timeZone, day: 'numeric', month: 'short', year: 'numeric' })
export const formatDate = (iso: string | null) => (iso ? DATE.format(new Date(iso)) : '—')
const DATE_TIME = new Intl.DateTimeFormat(LOCALE, { timeZone, weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })
export const formatDateTime = (iso: string) => DATE_TIME.format(new Date(iso))
/**
 * Searches all of Gmail, Trash included, for the email's Message-ID, so the link still works after the
 * email is deleted (until Gmail empties the Trash). Older rows without a Message-ID open by Gmail ID.
 */
export function gmailLink(m: { gmail_message_id: string | null; rfc822_message_id?: string | null }, email?: string) {
  const base = `https://mail.google.com/mail/${email ? `?authuser=${encodeURIComponent(email)}` : 'u/0/'}`
  if (m.rfc822_message_id) return `${base}#search/${encodeURIComponent(`in:anywhere rfc822msgid:${m.rfc822_message_id}`)}`
  return `${base}#all/${encodeURIComponent(m.gmail_message_id ?? '')}`
}
export const SAMPLE_EMAIL = 'Sample email, nothing to open'
export const GMAIL_LINK_TITLE = 'Opens the email in Gmail if it still exists.'
