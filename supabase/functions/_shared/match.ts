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

const SHORT_FORMS: Record<string, string> = {
  tech: 'technology', engr: 'engineer', engg: 'engineering', sr: 'senior', jr: 'junior', mgr: 'manager', asst: 'assistant', assoc: 'associate',
  dev: 'developer', ops: 'operations', mktg: 'marketing', coord: 'coordinator', rep: 'representative', admin: 'administrator',
}
/**
 * A job title for comparing: without the company's name, short forms written out. "Tech Associate - Acme" at Acme and
 * "Technology Associate" are the same. Kept identical to public.title_key.
 */
export function titleKey(title: string, company = '') {
  const [full, short] = [base(company), normCompany(company)]
  const parts = title.split(/[-–—|,:;()/]+|\bat\b/i).map(base).filter(Boolean)
  const kept = parts.filter((p) => p !== full && normCompany(p) !== short)
  let key = (kept.length ? kept : parts).join(' ')
  // A name of one word can be part of the title itself ("Data Analyst" at Data Ltd), so in running text only longer ones go.
  for (const name of [full, short]) if (name.includes(' ')) key = ` ${key} `.replaceAll(` ${name} `, ' ').trim() || key
  return key.split(' ').map((w) => (Object.hasOwn(SHORT_FORMS, w) ? SHORT_FORMS[w] : w)).join(' ')
}

/** Titles at one company are equal, also when only one of them has a "(India)" at the end. */
export function sameTitle(a: string, b: string, company = '') {
  const key = (s: string) => titleKey(s, company)
  const bare = (s: string) => key(s.replace(/\s*\([^()]*\)\s*$/, ''))
  return key(a) === key(b) || key(a) === bare(b) || bare(a) === key(b)
}
/** "Business Analyst" and "Business Analyst, Field Support". Kept identical to public.similar_titles. */
const similarTitles = (a: string, b: string, company: string) => {
  const [x, y] = [titleKey(a, company).split(' '), titleKey(b, company).split(' ')].sort((p, q) => p.length - q.length)
  return x.length >= 2 && x.every((w) => y.includes(w))
}

/** A job board and the employer both confirm one application within minutes of each other. */
export const PAIR_MS = 30 * 60_000
const EMPLOYER = 'company website'
const oneBoardOneEmployer = (a: string, b: string) =>
  !unknownPlatform(a) && !unknownPlatform(b) && (a.toLowerCase() === EMPLOYER) !== (b.toLowerCase() === EMPLOYER)

const WINDOW_MS = 180 * 24 * 3600 * 1000

/**
 * Finds the application an email belongs to, before a new one is created. `hold` means "ask the user".
 * 1. same Gmail thread; 2. same requisition ID or job link; 3. same company + title + platform (or one platform unknown).
 * 4. a job board and the employer confirming the same company within 30 minutes, unless the titles clearly differ.
 * Two confirmations for the same company and title on two different known platforms are otherwise not matched: the second
 * becomes a new application, and the duplicate check after the sync lists the pair under Possible duplicates.
 * Any later step (a rejection, an interview, "application viewed") belongs to the application, whoever sent it.
 * Applications in Recently deleted are matched only by thread, so their emails stay with them.
 */
export function findApplication(apps: AppRow[], threadAppIds: string[], e: Extraction, eventAt: Date): { id: string | null; hold: boolean } {
  const title = e.job_title ? base(e.job_title) : null
  const sameCompany = apps.filter((a) => sameCompanyName(a.company, e.company))
  // Templated mails can share a thread, so a different company or title overrules the thread.
  const titleConflict = (a: AppRow) => title !== null && a.job_title !== null && !sameTitle(a.job_title, e.job_title!, a.company)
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
  const gap = (a: AppRow) => Math.abs(eventAt.getTime() - Date.parse(a.applied_at))
  const isConfirmation = e.event_type === 'applied' || (e.event_type === 'acknowledged' && e.platform.toLowerCase() === EMPLOYER)
  if (isConfirmation) {
    const pair = nearby.filter((a) => gap(a) <= PAIR_MS && oneBoardOneEmployer(a.platform, e.platform)
      && (title === null || a.job_title === null || sameTitle(a.job_title, e.job_title!, a.company) || similarTitles(a.job_title, e.job_title!, a.company)))
    const best = pair.filter((a) => title !== null && a.job_title !== null && sameTitle(a.job_title, e.job_title!, a.company))
    if (pair.length) return pick(best.length ? best : pair)
  }
  const exact = nearby.filter((a) => title !== null && a.job_title !== null && sameTitle(a.job_title, e.job_title!, a.company))
  if (exact.length) {
    const same = exact.filter((a) => samePlatform(a.platform, e.platform)
      || (!isConfirmation && oneBoardOneEmployer(a.platform, e.platform)))
    return same.length ? pick(same) : { id: null, hold: false }
  }
  // The email or the application has no title: one candidate at the company is enough.
  const possible = nearby.filter((a) => !titleConflict(a))
  return possible.length ? pick(possible) : { id: null, hold: false }
}

/**
 * A job-board email that names the role but not the employer: the one employer confirmation for that role within
 * 30 minutes tells which company it was. Null when there is none, or more than one.
 */
export function employerFor(apps: AppRow[], title: string, eventAt: Date): string | null {
  const hits = apps.filter((a) => !a.deleted_at && a.platform.toLowerCase() === EMPLOYER && a.job_title !== null
    && sameTitle(a.job_title, title, a.company) && Math.abs(eventAt.getTime() - Date.parse(a.applied_at)) <= PAIR_MS)
  return hits.length === 1 ? hits[0].company : null
}
