import { createContext, use, useCallback, useEffect, useState, type ReactNode } from 'react'
import { REVIEW_RESULTS } from '../../supabase/functions/_shared/review.ts'
import { supabase } from './supabase'

interface Values { applications: number | null; review: number | null; duplicates: number | null; suggestions: number | null; starred: number | null }
interface Counts extends Values { refresh: () => Promise<void> }
const EMPTY: Values = { applications: null, review: null, duplicates: null, suggestions: null, starred: null }
const CountsContext = createContext<Counts>({ ...EMPTY, refresh: async () => {} })
export const useCounts = () => use(CountsContext)

/** Counts shown in the navigation and on the dashboard tabs. Pages call refresh() after a change. */
export function CountsProvider({ children }: { children: ReactNode }) {
  const [counts, setCounts] = useState<Values>(EMPTY)
  const refresh = useCallback(async () => {
    const head = { count: 'exact' as const, head: true }
    const live = () => supabase.from('applications').select('id', head).is('deleted_at', null)
    const results = await Promise.all([
      live(),
      live().eq('needs_review', true),
      supabase.from('processed_messages').select('gmail_message_id', head).in('result', REVIEW_RESULTS).not('review_reason', 'is', null),
      supabase.from('duplicate_pairs').select('app_a', head).eq('status', 'open'),
      live().eq('starred', true),
      supabase.from('ai_suggestions').select('id', head).eq('status', 'open'),
    ])
    if (results.some((r) => r.error)) return // the page itself shows load errors
    const [apps, flagged, emails, duplicates, starred, suggestions] = results.map((r) => r.count ?? 0)
    setCounts({ applications: apps, review: flagged + Math.min(emails, 200), duplicates, suggestions, starred })
  }, [])
  useEffect(() => { void refresh() }, [refresh])
  return <CountsContext value={{ ...counts, refresh }}>{children}</CountsContext>
}

export const withCount = (label: string, n: number | null) => (n === null ? label : `${label} (${n})`)
