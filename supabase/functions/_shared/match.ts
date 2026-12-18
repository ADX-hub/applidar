import type { Extraction } from './extraction.ts'

export interface AppRow {
  id: string
  company: string
  job_title: string | null
  job_url: string | null
  requisition_id: string | null
  applied_at: string
}

const base = (s: string) =>
  s.normalize('NFKD').toLowerCase().replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const normCompany = (s: string) =>
  base(s).replace(/\b(inc|llc|ltd|limited|pvt|private|gmbh|corp|corporation|co|company|plc)\b/g, '')
    .replace(/\s+/g, ' ').trim() || base(s)

/** "Vardeco" and "VARDECO Consulting Services" are the same employer: one name starts the other, word by word. */
function sameCompanyName(a: string, b: string) {
  const [x, y] = [normCompany(a), normCompany(b)].sort((p, q) => p.length - q.length)
  return x === y || (x.length >= 3 && y.startsWith(`${x} `))
}

const WINDOW_MS = 180 * 24 * 3600 * 1000

/** Order: same thread, then requisition ID / job URL, then company + title. `hold` means "ask the user". */
export function findApplication(apps: AppRow[], threadAppIds: string[], e: Extraction, eventAt: Date): { id: string | null; hold: boolean } {
  const title = e.job_title ? base(e.job_title) : null
  const sameCompany = apps.filter((a) => sameCompanyName(a.company, e.company))
  // Templated mails can share a thread, so a different company or title overrules the thread.
  const titleConflict = (a: AppRow) => title !== null && a.job_title !== null && base(a.job_title) !== title

  const byThread = sameCompany.filter((a) => threadAppIds.includes(a.id) && !titleConflict(a))
  if (byThread.length === 1) return { id: byThread[0].id, hold: false }

  const byId = sameCompany.find((a) =>
    (e.requisition_id && a.requisition_id === e.requisition_id) || (e.job_url && a.job_url === e.job_url))
  if (byId) return { id: byId.id, hold: false }

  const nearby = sameCompany.filter((a) => Math.abs(eventAt.getTime() - Date.parse(a.applied_at)) <= WINDOW_MS)
  const exact = nearby.filter((a) => title !== null && a.job_title !== null && base(a.job_title) === title)
  const possible = exact.length ? exact : nearby.filter((a) => !titleConflict(a))
  if (possible.length === 1) return { id: possible[0].id, hold: false }
  if (possible.length > 1) {
    // Several candidates: attach to the latest but let the user confirm.
    const latest = possible.reduce((x, y) => (Date.parse(x.applied_at) > Date.parse(y.applied_at) ? x : y))
    return { id: latest.id, hold: true }
  }
  return { id: null, hold: false }
}
