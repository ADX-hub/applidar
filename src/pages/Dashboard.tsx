import { useQuery } from '@tanstack/react-query'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import ActionNeeded from '../components/ActionNeeded'
import ApplicationForm from '../components/ApplicationForm'
import ApplicationsTable from '../components/ApplicationsTable'
import DuplicatesList from '../components/DuplicatesList'
import IgnoredList from '../components/IgnoredList'
import { AttachDialog, IgnoreDialog } from '../components/ReviewDialogs'
import ReviewList from '../components/ReviewList'
import SuggestionsList from '../components/SuggestionsList'
import SyncBar from '../components/SyncBar'
import { Alert, Card, ListSkeleton, Skeleton } from '../components/ui'
import { askAgain } from '../lib/ai'
import { check, message, setMessageResult, STATUSES, statusLabel, type Application, type LatestEmail, type ReviewMessage } from '../lib/data'
import { Q, refresh, useCounts, withCount } from '../lib/store'
import { supabase } from '../lib/supabase'

export type Tab = 'applications' | 'review' | 'duplicates' | 'suggestions' | 'ignored'

// The chart library is the largest part of the app, so it is fetched only when the chart comes into view.
const PlatformChart = lazy(() => import('../components/PlatformChart'))
function ChartWhenVisible({ apps }: { apps: Application[] }) {
  const ref = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const seen = new IntersectionObserver(([e]) => { if (e.isIntersecting) setVisible(true) })
    seen.observe(ref.current!)
    return () => seen.disconnect()
  }, [])
  const height = new Set(apps.map((a) => a.platform)).size * 34 + 8 // the chart's own height
  return (
    <div ref={ref} style={{ minHeight: height }}>
      {visible && <Suspense fallback={<div style={{ height }}><Skeleton className="h-full" /></div>}><PlatformChart apps={apps} /></Suspense>}
    </div>
  )
}

const NO_EMAILS = new Map<string, LatestEmail>()
const NONE: never[] = []
const TILE = 'rounded-lg border border-line bg-surface p-3'

export default function Dashboard({ tab }: { tab: Tab }) {
  const counts = useCounts()
  const appsQuery = useQuery(Q.apps)
  const latest = useQuery(Q.latest).data ?? NO_EMAILS
  const integrations = useQuery(Q.integrations).data
  const platforms = useQuery(Q.platforms).data ?? NONE
  // Lists behind the other tabs load after the applications, so the tabs open without waiting.
  const ready = !!appsQuery.data
  const review = useQuery({ ...Q.review, enabled: ready || tab === 'review' })
  const pairs = useQuery({ ...Q.pairs, enabled: ready || tab === 'duplicates' })
  const suggestions = useQuery({ ...Q.suggestions, enabled: ready || tab === 'suggestions' })
  const ignored = useQuery({ ...Q.ignored, enabled: tab === 'ignored' })
  const [form, setForm] = useState<{ initial: Partial<Application>; from?: ReviewMessage } | null>(null)
  const [attach, setAttach] = useState<ReviewMessage | null>(null)
  const [ignore, setIgnore] = useState<ReviewMessage | null>(null)
  const apps = appsQuery.data
  const failed = [appsQuery, review, pairs, suggestions, ignored].find((q) => q.error)?.error

  async function saved(app: Application) {
    const from = form?.from
    if (from) {
      // Remember the thread, so later replies in it are matched to this application.
      check(await supabase.from('application_events').insert({
        application_id: app.id, event_type: 'note', details: 'Added from an email you reviewed',
        event_at: from.received_at ?? undefined, gmail_message_id: from.gmail_message_id, gmail_thread_id: from.gmail_thread_id,
        rfc822_message_id: from.rfc822_message_id,
      }))
      await setMessageResult(from.gmail_message_id, 'job_related')
    }
    // A new application may duplicate one you have: merge it if exact, else list it under Possible duplicates.
    if (!form?.initial.id) check(await supabase.rpc('check_duplicates'))
    void refresh()
  }

  const flagged = apps?.filter((a) => a.needs_review) ?? NONE
  const gmailEmail = integrations?.google?.email
  const tabClass = (active: boolean) =>
    `relative px-3 py-2 text-sm after:absolute after:inset-x-0 after:-bottom-px after:h-0.5 after:bg-accent after:transition-transform after:duration-200 ${active ? 'font-semibold after:scale-x-100' : 'text-muted after:scale-x-0 hover:text-ink'}`
  const byStatus = new Map<string, number>()
  for (const a of apps ?? NONE) byStatus.set(a.status, (byStatus.get(a.status) ?? 0) + 1)
  const tiles: [string, number | null][] = [
    ['Total', counts.applications], ['Starred', apps ? apps.filter((a) => a.starred).length : null], ['Possible duplicates', counts.duplicates],
    ...STATUSES.map((s): [string, number | null] => [statusLabel(s), apps ? byStatus.get(s) ?? 0 : null]),
  ]
  const data = tab === 'review' ? review.data : tab === 'duplicates' ? pairs.data : tab === 'suggestions' ? suggestions.data : tab === 'ignored' ? ignored.data : apps
  const loading = !apps || !data

  return (
    <div className="space-y-5">
      <ActionNeeded />
      <SyncBar />
      {failed && <Alert>{message(failed)}</Alert>}

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
        {tiles.map(([label, n]) => (
          <div key={label} className={TILE}>
            <dt className="text-xs text-muted">{label}</dt>
            <dd className="text-2xl font-semibold">{n ?? <Skeleton className="my-1 h-6 w-10" />}</dd>
          </div>
        ))}
      </dl>

      <div role="tablist" className="flex flex-wrap gap-1 border-b border-line">
        <Link role="tab" aria-selected={tab === 'applications'} to="/" className={tabClass(tab === 'applications')}>
          {withCount('Applications', counts.applications)}
        </Link>
        <Link role="tab" aria-selected={tab === 'review'} to="/review" className={tabClass(tab === 'review')}>
          {withCount('Needs review', counts.review)}
        </Link>
        <Link role="tab" aria-selected={tab === 'duplicates'} to="/duplicates" className={tabClass(tab === 'duplicates')}>
          {withCount('Possible duplicates', counts.duplicates)}
        </Link>
        <Link role="tab" aria-selected={tab === 'suggestions'} to="/suggestions" className={tabClass(tab === 'suggestions')}>
          {withCount('Suggested changes', counts.suggestions)}
        </Link>
        <Link role="tab" aria-selected={tab === 'ignored'} to="/ignored" className={tabClass(tab === 'ignored')}>
          {withCount('Ignored by AI', counts.ignored)}
        </Link>
      </div>

      {loading && !failed && <Card><ListSkeleton /></Card>}
      {tab === 'review' && apps && review.data && (
        <Card>
          <ReviewList flagged={flagged} emails={review.data} gmailEmail={gmailEmail} canAttach={apps.length > 0}
            hasAi={!!integrations?.ai} onAsk={(ids) => askAgain(ids, () => refresh())}
            onAdd={(m) => setForm({ initial: { company: m.company_guess ?? '', applied_at: m.received_at ?? undefined }, from: m })}
            onAttach={setAttach} onIgnore={setIgnore} />
        </Card>
      )}
      {tab === 'duplicates' && apps && pairs.data && <Card><DuplicatesList pairs={pairs.data} apps={apps} platforms={platforms} /></Card>}
      {tab === 'suggestions' && apps && suggestions.data && (
        <Card><SuggestionsList suggestions={suggestions.data} apps={apps} gmailEmail={gmailEmail} /></Card>
      )}
      {tab === 'ignored' && ignored.data && <Card><IgnoredList emails={ignored.data} gmailEmail={gmailEmail} /></Card>}
      {tab === 'applications' && apps && (
        <>
          <Card title="Applications by platform"><ChartWhenVisible apps={apps} /></Card>
          <Card>
            <ApplicationsTable apps={apps} latest={latest} gmailEmail={gmailEmail} platforms={platforms} onAdd={() => setForm({ initial: {} })} />
          </Card>
        </>
      )}
      {form && <ApplicationForm initial={form.initial} platforms={platforms} existing={apps ?? NONE} fromEmail={!!form.from} onSaved={saved} onClose={() => setForm(null)} />}
      {attach && <AttachDialog email={attach} apps={apps ?? NONE} onClose={() => setAttach(null)} />}
      {ignore && <IgnoreDialog email={ignore} onClose={() => setIgnore(null)} />}
    </div>
  )
}
