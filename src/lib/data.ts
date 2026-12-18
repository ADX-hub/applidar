import { supabase } from './supabase'

export const STATUSES = ['applied', 'assessment', 'interview', 'offer', 'rejected', 'withdrawn'] as const
export type Status = (typeof STATUSES)[number]
export const PLATFORMS = [
  'LinkedIn', 'Naukri', 'Indeed', 'Wellfound', 'Instahyre', 'Foundit', 'Workday', 'Greenhouse', 'Lever',
  'SmartRecruiters', 'Ashby', 'Workable', 'Rippling', 'Keka', 'iCIMS', 'Taleo', 'Company website', 'Referral', 'Other',
]

export interface Application {
  id: string
  company: string
  job_title: string | null
  location: string | null
  work_mode: 'remote' | 'hybrid' | 'onsite' | null
  platform: string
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
}
export interface AppEvent {
  id: string
  event_type: string
  event_at: string
  details: string | null
  source: 'manual' | 'rules' | 'ai'
  gmail_message_id: string | null
}
export interface ReviewMessage {
  gmail_message_id: string
  gmail_thread_id: string | null
  sender_domain: string | null
  company_guess: string | null
  received_at: string | null
}
export interface Integrations {
  google: { email: string; status: 'active' | 'needs_reconnect'; last_synced_at: string | null } | null
  ai: { provider: string; last4: string; model: string } | null
}

export const APP_COLUMNS =
  'id, company, job_title, location, work_mode, platform, applied_at, status, status_at, job_url, requisition_id, recruiter_name, recruiter_email, next_action_date, notes, needs_review'

export function check<T>(r: { data: T; error: unknown }): T {
  if (r.error) throw new Error('Could not load or save your data. Please try again.')
  return r.data
}

export async function loadApplications() {
  const all: Application[] = []
  // The API returns at most 1000 rows per request.
  for (;;) {
    const page = check(await supabase.from('applications').select(APP_COLUMNS)
      .order('applied_at', { ascending: false }).order('id').range(all.length, all.length + 999)) as Application[]
    all.push(...page)
    if (page.length < 1000) return all
  }
}

export const loadReview = async () =>
  check(await supabase.from('processed_messages')
    .select('gmail_message_id, gmail_thread_id, sender_domain, company_guess, received_at')
    .eq('result', 'needs_review').order('received_at', { ascending: false }).limit(200)) as ReviewMessage[]

export const loadIntegrations = async () => check(await supabase.rpc('my_integrations')) as Integrations

export const setMessageResult = async (id: string, result: 'ignored' | 'job_related') => {
  check(await supabase.from('processed_messages').update({ result }).eq('gmail_message_id', id))
}

export const message = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.')
export const formatDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—'
export const gmailLink = (id: string, email?: string) =>
  `https://mail.google.com/mail/${email ? `?authuser=${encodeURIComponent(email)}` : 'u/0/'}#all/${encodeURIComponent(id)}`
