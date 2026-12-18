import { createContext, use, useCallback, useEffect, useState, type ReactNode } from 'react'
import { supabase } from './supabase'

interface Counts { applications: number | null; review: number | null; refresh: () => Promise<void> }
const CountsContext = createContext<Counts>({ applications: null, review: null, refresh: async () => {} })
export const useCounts = () => use(CountsContext)

/** Counts shown in the navigation and on the dashboard tabs. Pages call refresh() after a change. */
export function CountsProvider({ children }: { children: ReactNode }) {
  const [counts, setCounts] = useState<{ applications: number | null; review: number | null }>({ applications: null, review: null })
  const refresh = useCallback(async () => {
    const head = { count: 'exact' as const, head: true }
    const [apps, flagged, emails] = await Promise.all([
      supabase.from('applications').select('id', head),
      supabase.from('applications').select('id', head).eq('needs_review', true),
      supabase.from('processed_messages').select('gmail_message_id', head).eq('result', 'needs_review'),
    ])
    if (apps.error || flagged.error || emails.error) return // the page itself shows load errors
    setCounts({ applications: apps.count ?? 0, review: (flagged.count ?? 0) + Math.min(emails.count ?? 0, 200) })
  }, [])
  useEffect(() => { void refresh() }, [refresh])
  return <CountsContext value={{ ...counts, refresh }}>{children}</CountsContext>
}

export const withCount = (label: string, n: number | null) => (n === null ? label : `${label} (${n})`)
