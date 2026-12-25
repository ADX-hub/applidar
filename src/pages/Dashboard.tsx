import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import ApplicationForm from '../components/ApplicationForm'
import ApplicationsTable from '../components/ApplicationsTable'
import DuplicatesList from '../components/DuplicatesList'
import IgnoredList from '../components/IgnoredList'
import PlatformChart from '../components/PlatformChart'
import { AttachDialog, IgnoreDialog } from '../components/ReviewDialogs'
import ReviewList from '../components/ReviewList'
import SuggestionsList from '../components/SuggestionsList'
import SyncBar from '../components/SyncBar'
import { Alert, Card } from '../components/ui'
import { askAgain } from '../lib/ai'
import { useCounts, withCount } from '../lib/counts'
import {
  check, loadAiIgnored, loadApplications, loadDuplicates, loadIntegrations, loadLatestEmails, loadPlatforms, loadReview, loadSuggestions, message,
  setMessageResult, STATUSES, statusLabel, type Application, type DuplicatePair, type Integrations, type LatestEmail,
  type Platform, type ReviewMessage, type Suggestion,
} from '../lib/data'
import { supabase } from '../lib/supabase'

export type Tab = 'applications' | 'review' | 'duplicates' | 'suggestions' | 'ignored'

export default function Dashboard({ tab }: { tab: Tab }) {
  const { refresh } = useCounts()
  const [apps, setApps] = useState<Application[] | null>(null)
  const [latest, setLatest] = useState<Map<string, LatestEmail>>(new Map())
  const [review, setReview] = useState<ReviewMessage[]>([])
  const [ignored, setIgnored] = useState<ReviewMessage[]>([])
  const [pairs, setPairs] = useState<DuplicatePair[]>([])
  const [suggestions, setSuggestions] = useState<Suggestion[]>([])
  const [platforms, setPlatforms] = useState<Platform[]>([])
  const [integrations, setIntegrations] = useState<Integrations>({ google: null, ai: null })
  const [error, setError] = useState('')
  const [form, setForm] = useState<{ initial: Partial<Application>; from?: ReviewMessage } | null>(null)
  const [attach, setAttach] = useState<ReviewMessage | null>(null)
  const [ignore, setIgnore] = useState<ReviewMessage | null>(null)

  const load = useCallback(async () => {
    try {
      const [a, r, i, l, d, p, s, g] = await Promise.all([
        loadApplications(), loadReview(), loadIntegrations(), loadLatestEmails(), loadDuplicates(), loadPlatforms(), loadSuggestions(), loadAiIgnored(),
      ])
      setApps(a)
      setReview(r)
      setIntegrations(i)
      setLatest(l)
      setPairs(d)
      setPlatforms(p)
      setSuggestions(s)
      setIgnored(g)
      setError('')
      await refresh()
    } catch (e) {
      setError(message(e))
    }
  }, [refresh])
  useEffect(() => { void load() }, [load])

  const act = async (fn: () => Promise<unknown>) => {
    try { await fn(); await load() } catch (e) { await load(); setError(message(e)) }
  }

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
    await load()
  }

  if (!apps) return error ? <Alert>{error}</Alert> : <p className="text-muted">Loading…</p>

  const flagged = apps.filter((a) => a.needs_review)
  const starred = apps.filter((a) => a.starred).length
  const gmailEmail = integrations.google?.email
  const tabClass = (active: boolean) =>
    `-mb-px border-b-2 px-3 py-2 text-sm ${active ? 'border-accent font-semibold' : 'border-transparent text-muted hover:text-ink'}`
  const tiles: [string, number][] = [
    ['Total', apps.length], ['Starred', starred], ['Possible duplicates', pairs.length],
    ...STATUSES.map((s): [string, number] => [statusLabel(s), apps.filter((a) => a.status === s).length]),
  ]

  return (
    <div className="space-y-5">
      <SyncBar integrations={integrations} onSynced={load} />
      {error && <Alert>{error}</Alert>}

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
        {tiles.map(([label, n]) => (
          <div key={label} className="rounded-lg border border-line bg-surface p-3">
            <dt className="text-xs text-muted">{label}</dt><dd className="text-2xl font-semibold">{n}</dd>
          </div>
        ))}
      </dl>

      <div role="tablist" className="flex flex-wrap gap-1 border-b border-line">
        <Link role="tab" aria-selected={tab === 'applications'} to="/" className={tabClass(tab === 'applications')}>
          {withCount('Applications', apps.length)}
        </Link>
        <Link role="tab" aria-selected={tab === 'review'} to="/review" className={tabClass(tab === 'review')}>
          {withCount('Needs review', flagged.length + review.length)}
        </Link>
        <Link role="tab" aria-selected={tab === 'duplicates'} to="/duplicates" className={tabClass(tab === 'duplicates')}>
          {withCount('Possible duplicates', pairs.length)}
        </Link>
        <Link role="tab" aria-selected={tab === 'suggestions'} to="/suggestions" className={tabClass(tab === 'suggestions')}>
          {withCount('Suggested changes', suggestions.length)}
        </Link>
        <Link role="tab" aria-selected={tab === 'ignored'} to="/ignored" className={tabClass(tab === 'ignored')}>
          {withCount('Ignored by AI', ignored.length)}
        </Link>
      </div>

      {tab === 'review' && (
        <Card>
          <ReviewList flagged={flagged} emails={review} gmailEmail={gmailEmail} canAttach={apps.length > 0} act={act}
            hasAi={!!integrations.ai} onAsk={(ids) => askAgain(ids, load)}
            onAdd={(m) => setForm({ initial: { company: m.company_guess ?? '', applied_at: m.received_at ?? undefined }, from: m })}
            onAttach={setAttach} onIgnore={setIgnore} />
        </Card>
      )}
      {tab === 'duplicates' && (
        <Card><DuplicatesList pairs={pairs} apps={apps} platforms={platforms} act={act} reload={load} /></Card>
      )}
      {tab === 'suggestions' && (
        <Card><SuggestionsList suggestions={suggestions} apps={apps} gmailEmail={gmailEmail} act={act} /></Card>
      )}
      {tab === 'ignored' && <Card><IgnoredList emails={ignored} gmailEmail={gmailEmail} act={act} /></Card>}
      {tab === 'applications' && (
        <>
          <Card title="Applications by platform"><PlatformChart apps={apps} /></Card>
          <Card>
            <ApplicationsTable apps={apps} latest={latest} gmailEmail={gmailEmail} platforms={platforms} act={act}
              onAdd={() => setForm({ initial: {} })} />
          </Card>
        </>
      )}
      {form && <ApplicationForm initial={form.initial} platforms={platforms} existing={apps} fromEmail={!!form.from} onSaved={saved} onClose={() => setForm(null)} />}
      {attach && <AttachDialog email={attach} apps={apps} onDone={load} onClose={() => setAttach(null)} />}
      {ignore && <IgnoreDialog email={ignore} onDone={load} onClose={() => setIgnore(null)} />}
    </div>
  )
}
