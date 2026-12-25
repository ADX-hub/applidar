// Defaults for merging two applications. Kept identical to public.merge_status in the round-2 migration,
// which applies the same rule when it merges by itself.

import { sameCompanyName, titleKey } from '../../supabase/functions/_shared/match.ts'

interface StatusSide { status: string; status_at: string; status_manual: boolean }

const RANK: Record<string, number> = { applied: 1, no_response: 1, shortlisted: 2, assessment: 3, interview: 4, offer: 5 }

/**
 * The status the merged application gets. A status the user set wins unless the other one is newer.
 * A closed status (rejected, closed, withdrawn) or equal progress: the newest wins. Otherwise the further
 * step wins, so a late duplicate confirmation never moves an interview back to applied.
 */
export function mergedStatus(a: StatusSide, b: StatusSide) {
  const at = (s: StatusSide) => Date.parse(s.status_at)
  if (a.status_manual && at(a) >= at(b)) return a.status
  if (b.status_manual && at(b) >= at(a)) return b.status
  const ra = RANK[a.status]
  const rb = RANK[b.status]
  if (ra === undefined || rb === undefined || ra === rb) return at(a) >= at(b) ? a.status : b.status
  return ra > rb ? a.status : b.status
}

interface Side extends StatusSide { company: string; job_title: string | null; platform: string; applied_at: string; user_edited: string[] }

/**
 * Defaults shown in the merge dialog: the latest status, the earliest applied date, a known platform over Other,
 * and a value the user typed over one read from an email. Same as public.merge_core.
 */
export function mergeDefaults(keep: Side, other: Side) {
  const pick = (f: 'company' | 'job_title' | 'platform') =>
    (other.user_edited.includes(f) && !keep.user_edited.includes(f) ? other[f] ?? keep[f] : keep[f] ?? other[f]) ?? ''
  const unknown = (s: Side) => s.platform.toLowerCase() === 'other'
  return {
    company: pick('company'),
    job_title: pick('job_title'),
    platform: unknown(keep) ? other.platform : unknown(other) ? keep.platform : pick('platform'),
    status: mergedStatus(keep, other),
    applied_at: Date.parse(keep.applied_at) <= Date.parse(other.applied_at) ? keep.applied_at : other.applied_at,
  }
}

/** Applications with the same company and job title, compared the way the duplicate check does (case, dashes, "Pvt Ltd"…). */
export const findSameJob = <T extends { company: string; job_title: string | null }>(apps: T[], company: string, title: string | null) =>
  apps.filter((a) => sameCompanyName(a.company, company) && titleKey(a.job_title ?? '', a.company) === titleKey(title ?? '', a.company))

/** The last status change, but never before the Applied date: the user may have typed a later one. */
export const lastChange = (a: { status_at: string; applied_at: string }) =>
  Date.parse(a.status_at) < Date.parse(a.applied_at) ? a.applied_at : a.status_at
