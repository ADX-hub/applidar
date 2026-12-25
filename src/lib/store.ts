// One copy of the user's data for the whole app. Pages show what is here at once and refresh it in the background.
// It lives in memory only and is emptied on sign-out.
import { keepPreviousData, QueryClient, queryOptions, useQuery } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import type { AiMode } from './ai'
import {
  APP_COLUMNS, check, EVENT_COLUMNS, loadAiIgnored, loadApplications, loadDeadlines, loadDuplicates, loadEvents, loadIntegrations, loadLatestEmails,
  loadPlatforms, loadReview, loadSuggestions, loadSyncReports, message, updateApplications,
  type AppEvent, type Application, type Deadline, type DuplicatePair, type ReviewMessage, type Suggestion,
} from './data'
import { supabase } from './supabase'

export const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 60_000, gcTime: Infinity, retry: 1 } },
})

export interface Counts { applications: number; flagged: number; starred: number; emails: number; ignored: number; duplicates: number; suggestions: number }
export interface Profile { user_id: string; initial_sync_days: number; ai_mode: AiMode; auto_merge: boolean; no_response_days: number; time_zone: string }

const appById = (id: string) => queryClient.getQueryData(Q.apps.queryKey)?.find((a) => a.id === id)

export const Q = {
  apps: queryOptions({ queryKey: ['apps'], queryFn: () => loadApplications() }),
  deleted: queryOptions({ queryKey: ['deleted'], queryFn: () => loadApplications(true) }),
  latest: queryOptions({ queryKey: ['latest'], queryFn: loadLatestEmails }),
  review: queryOptions({ queryKey: ['review'], queryFn: loadReview }),
  ignored: queryOptions({ queryKey: ['ignored'], queryFn: loadAiIgnored }),
  pairs: queryOptions({ queryKey: ['pairs'], queryFn: loadDuplicates }),
  deadlines: queryOptions({ queryKey: ['deadlines'], queryFn: loadDeadlines }),
  suggestions: queryOptions({ queryKey: ['suggestions'], queryFn: loadSuggestions }),
  platforms: queryOptions({ queryKey: ['platforms'], queryFn: loadPlatforms }),
  integrations: queryOptions({ queryKey: ['integrations'], queryFn: loadIntegrations }),
  reports: queryOptions({ queryKey: ['reports'], queryFn: loadSyncReports }),
  counts: queryOptions({ queryKey: ['counts'], queryFn: async () => check(await supabase.rpc('my_counts')) as Counts }),
  profile: queryOptions({
    queryKey: ['profile'],
    queryFn: async () => check(await supabase.from('profiles')
      .select('user_id, initial_sync_days, ai_mode, auto_merge, no_response_days, time_zone').single()) as Profile,
  }),
  app: (id: string) => queryOptions({
    queryKey: ['app', id],
    queryFn: async () => check(await supabase.from('applications').select(APP_COLUMNS).eq('id', id).maybeSingle()) as Application | null,
    placeholderData: () => appById(id),
  }),
  events: (id: string) => queryOptions({
    queryKey: ['events', id],
    queryFn: async () => check(await supabase.from('application_events').select(EVENT_COLUMNS)
      .eq('application_id', id).order('event_at', { ascending: false })) as AppEvent[],
  }),
  eventsOf: (ids: string[]) => queryOptions({
    queryKey: ['events', 'many', ...ids],
    queryFn: async () => {
      const map = new Map<string, AppEvent[]>()
      for (const e of await loadEvents(ids)) map.set(e.application_id, [...(map.get(e.application_id) ?? []), e])
      return map
    },
    placeholderData: keepPreviousData, // after one pair is handled, the others keep their history on screen
    enabled: ids.length > 0,
  }),
}
type Key = 'deadlines' | 'apps' | 'app' | 'deleted' | 'latest' | 'review' | 'ignored' | 'pairs' | 'suggestions' | 'platforms' | 'integrations' | 'reports' | 'counts' | 'profile' | 'events'

/** Marks data as old: what is on screen reloads now (without disappearing), the rest when it is next shown. No keys: all of it. */
export async function refresh(...keys: Key[]) {
  if (!keys.length) await queryClient.invalidateQueries()
  else await Promise.all(keys.map((k) => queryClient.invalidateQueries({ queryKey: [k] })))
}

// ---------------------------------------------------------------- numbers in the navigation, tabs and tiles

/** From the lists once they are loaded, so they change together with them; until then from the database's count. */
export function useCounts() {
  const c = useQuery(Q.counts).data
  const cached = { enabled: false } as const
  const apps = useQuery({ ...Q.apps, ...cached }).data
  const review = useQuery({ ...Q.review, ...cached }).data
  const ignored = useQuery({ ...Q.ignored, ...cached }).data
  const pairs = useQuery({ ...Q.pairs, ...cached }).data
  const suggestions = useQuery({ ...Q.suggestions, ...cached }).data
  const flagged = apps?.filter((a) => a.needs_review).length ?? c?.flagged
  const emails = review?.length ?? (c && Math.min(c.emails, 200))
  return {
    applications: apps?.length ?? c?.applications ?? null,
    review: flagged === undefined || emails === undefined ? null : flagged + emails,
    ignored: ignored?.length ?? (c ? Math.min(c.ignored, 200) : null),
    duplicates: pairs?.length ?? c?.duplicates ?? null,
    suggestions: suggestions?.length ?? c?.suggestions ?? null,
  }
}
export const withCount = (label: string, n: number | null) => (n === null ? label : `${label} (${n})`)

// ---------------------------------------------------------------- message shown when a change could not be saved

let notice: { text: string; tone: 'error' | 'ok' } | null = null
const listeners = new Set<() => void>()
export function setNotice(text: string | null, tone: 'error' | 'ok' = 'error') {
  notice = text === null ? null : { text, tone }
  for (const l of listeners) l()
}
export const useNotice = () => useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, () => notice)

// ---------------------------------------------------------------- changes: on screen first, then saved

let pending = 0
const later = new Set<Key>()

/**
 * Shows a change at once, then saves it. If saving fails the old state comes back with a message.
 * `keys`: what the database may have changed along with it; reloaded in the background after the last open change.
 * Resolves to false when saving failed.
 */
export async function change(edit: () => void, save: () => Promise<unknown>, keys: Key[] = []): Promise<boolean> {
  // A load that started before this change would bring the old state back: stop it and reload afterwards.
  for (const q of queryClient.getQueryCache().findAll({ fetchStatus: 'fetching' })) {
    if (q.state.data !== undefined) later.add(q.queryKey[0] as Key)
  }
  void queryClient.cancelQueries({ predicate: (q) => q.state.data !== undefined })
  const before = queryClient.getQueriesData({})
  const alone = pending === 0
  pending++
  for (const k of keys) later.add(k)
  setNotice(null)
  edit()
  let ok = true
  try {
    await save()
  } catch (e) {
    ok = false
    // With other changes still being saved, going back would undo those too: reload everything instead.
    if (alone && pending === 1) for (const [key, data] of before) queryClient.setQueryData(key, data)
    for (const [key] of before) later.add(key[0] as Key)
    setNotice(`${message(e)} Your change was undone.`)
  }
  pending--
  if (pending === 0 && later.size) {
    const reload = [...later]
    later.clear()
    void refresh(...reload)
  }
  return ok
}

const patchList = <T,>(key: readonly unknown[], fn: (list: T[]) => T[]) =>
  queryClient.setQueryData<T[]>(key, (list) => list && fn(list))

export const editApps = (fn: (list: Application[]) => Application[]) => patchList(Q.apps.queryKey, fn)
export const dropEmails = (ids: string[]) =>
  patchList<ReviewMessage>(Q.review.queryKey, (l) => l.filter((m) => !ids.includes(m.gmail_message_id)))
export const dropIgnored = (ids: string[]) =>
  patchList<ReviewMessage>(Q.ignored.queryKey, (l) => l.filter((m) => !ids.includes(m.gmail_message_id)))
export const dropSuggestions = (ids: string[]) =>
  patchList<Suggestion>(Q.suggestions.queryKey, (l) => l.filter((s) => !ids.includes(s.id)))
export const dropPairs = (drop: (p: DuplicatePair) => boolean) =>
  patchList<DuplicatePair>(Q.pairs.queryKey, (l) => l.filter((p) => !drop(p)))

/** New values in the list and on the application's own page. */
export function patchApps(ids: string[], values: Partial<Application>) {
  const now = new Date().toISOString()
  // The database does the same: a changed status gets today's date and counts as set by the user.
  const patch = (a: Application): Application => ({
    ...a, ...values, ...(values.status && values.status !== a.status ? { status_at: now, status_manual: true } : {}),
  })
  editApps((l) => l.map((a) => (ids.includes(a.id) ? patch(a) : a)))
  for (const id of ids) queryClient.setQueryData(Q.app(id).queryKey, (a) => a && patch(a))
}

/** Takes applications out of every list on screen. */
export function removeApps(ids: string[]) {
  editApps((l) => l.filter((a) => !ids.includes(a.id)))
  dropPairs((p) => ids.includes(p.app_a) || ids.includes(p.app_b))
  patchList<Suggestion>(Q.suggestions.queryKey, (l) => l.filter((s) => !ids.includes(s.application_id)))
}

const onlyStar = (v: Partial<Application>) => Object.keys(v).every((k) => k === 'starred')
export const saveApps = (ids: string[], values: Partial<Application>) =>
  change(() => patchApps(ids, values), () => updateApplications(ids, values), onlyStar(values) ? [] : ['apps', 'app', 'events', 'pairs', 'counts'])

export const trashApps = (ids: string[]) => {
  const deleted_at = new Date().toISOString()
  return change(() => {
    for (const id of ids) queryClient.setQueryData(Q.app(id).queryKey, (a) => a && { ...a, deleted_at })
    removeApps(ids)
  }, () => updateApplications(ids, { deleted_at }), ['apps', 'app', 'deleted', 'pairs', 'suggestions', 'counts'])
}

export const markDeadline = (id: string, state: Deadline['state']) => change(
  () => patchList<Deadline>(Q.deadlines.queryKey, (l) => l.map((d) => (d.id === id ? { ...d, state } : d))),
  async () => { check(await supabase.from('deadlines').update({ state }).eq('id', id)) })

/** Lets rows fade out before they are taken off the list. Marked in the page with data-row. */
export async function fadeRows(ids: string[]) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const wanted = new Set(ids)
  const rows = [...document.querySelectorAll<HTMLElement>('[data-row]')].filter((el) => wanted.has(el.dataset.row!))
  const running = rows.map((el) => el.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateX(12px)' }], { duration: 150, easing: 'ease-out', fill: 'forwards' }))
  await Promise.all(running.map((a) => a.finished.catch(() => {})))
  setTimeout(() => { for (const a of running) a.cancel() }, 50) // a row that stays after all becomes visible again
}
