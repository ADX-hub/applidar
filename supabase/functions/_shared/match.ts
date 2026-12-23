import type { Extraction } from './extraction.ts'

export interface AppRow {
  id: string
  company: string
  job_title: string | null
  job_url: string | null
  requisition_id: string | null
  applied_at: string
  platform: string
  /** Set while the application is in Recently deleted. */
  deleted_at?: string | null
}

// Kept identical to public.norm_text and public.norm_company in the round-2 migration.
export const base = (s: string) =>
  s.normalize('NFKD').toLowerCase().replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
export const normCompany = (s: string) =>
  base(s).replace(/\b(inc|llc|llp|ltd|limited|pvt|private|pte|gmbh|corp|corporation|co|company|plc|technologies|technology|solutions|india)\b/g, '')
    .replace(/\s+/g, ' ').trim() || base(s)

/** "Vardeco" and "VARDECO Consulting Services" are the same employer: one name starts the other, word by word. */
export function sameCompanyName(a: string, b: string) {
  const [x, y] = [normCompany(a), normCompany(b)].sort((p, q) => p.length - q.length)
  return x === y || (x.length >= 3 && y.startsWith(`${x} `))
}

const unknownPlatform = (p: string | null | undefined) => !p || p.toLowerCase() === 'other'
/** Same platform, or one of them unknown. */
export const samePlatform = (a: string | null | undefined, b: string | null | undefined) =>
  unknownPlatform(a) || unknownPlatform(b) || a!.toLowerCase() === b!.toLowerCase()

const WINDOW_MS = 180 * 24 * 3600 * 1000

/**
 * Finds the application an email belongs to, before a new one is created. `hold` means "ask the user".
 * 1. same Gmail thread; 2. same requisition ID or job link; 3. same company + title + platform (or one platform unknown).
 * Same company and title on two different known platforms is not matched: it becomes a new application, and the
 * duplicate check after the sync lists the pair under Possible duplicates.
 * Applications in Recently deleted are matched only by thread, so their emails stay with them.
 */
export function findApplication(apps: AppRow[], threadAppIds: string[], e: Extraction, eventAt: Date): { id: string | null; hold: boolean } {
  const title = e.job_title ? base(e.job_title) : null
  const sameCompany = apps.filter((a) => sameCompanyName(a.company, e.company))
  // Templated mails can share a thread, so a different company or title overrules the thread.
  const titleConflict = (a: AppRow) => title !== null && a.job_title !== null && base(a.job_title) !== title
  const pick = (list: AppRow[]) => {
    if (list.length === 1) return { id: list[0].id, hold: false }
    // Several candidates: attach to the latest but let the user confirm.
    const latest = list.reduce((x, y) => (Date.parse(x.applied_at) > Date.parse(y.applied_at) ? x : y))
    return { id: latest.id, hold: true }
  }

  const byThread = sameCompany.filter((a) => threadAppIds.includes(a.id) && !titleConflict(a))
  if (byThread.length === 1) return { id: byThread[0].id, hold: false }

  const live = sameCompany.filter((a) => !a.deleted_at)
  const byId = live.find((a) =>
    (e.requisition_id && a.requisition_id === e.requisition_id) || (e.job_url && a.job_url === e.job_url))
  if (byId) return { id: byId.id, hold: false }

  const nearby = live.filter((a) => Math.abs(eventAt.getTime() - Date.parse(a.applied_at)) <= WINDOW_MS)
  const exact = nearby.filter((a) => title !== null && a.job_title !== null && base(a.job_title) === title)
  if (exact.length) {
    const same = exact.filter((a) => samePlatform(a.platform, e.platform))
    return same.length ? pick(same) : { id: null, hold: false }
  }
  // The email or the application has no title: one candidate at the company is enough.
  const possible = nearby.filter((a) => !titleConflict(a))
  return possible.length ? pick(possible) : { id: null, hold: false }
}
