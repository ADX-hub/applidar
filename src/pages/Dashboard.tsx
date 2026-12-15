import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import ApplicationForm from '../components/ApplicationForm'
import PlatformChart from '../components/PlatformChart'
import StatusBadge from '../components/StatusBadge'
import SyncBar from '../components/SyncBar'
import { Alert, Button, Card, Input, Select } from '../components/ui'
import { downloadCsv, toCsv } from '../lib/csv'
import {
  check, formatDate, gmailLink, loadApplications, loadIntegrations, loadReview, message, setMessageResult, STATUSES,
  type Application, type Integrations, type ReviewMessage,
} from '../lib/data'
import { supabase } from '../lib/supabase'

const CSV_FIELDS = ['company', 'job_title', 'platform', 'status', 'applied_at', 'location', 'work_mode', 'job_url',
  'requisition_id', 'recruiter_name', 'recruiter_email', 'next_action_date', 'notes', 'needs_review'] as const
const PAGE = 50

export default function Dashboard() {
  const [apps, setApps] = useState<Application[] | null>(null)
  const [review, setReview] = useState<ReviewMessage[]>([])
  const [integrations, setIntegrations] = useState<Integrations>({ google: null, ai: null })
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('')
  const [platform, setPlatform] = useState('')
  const [shown, setShown] = useState(PAGE)
  const [form, setForm] = useState<{ initial: Partial<Application>; from?: ReviewMessage } | null>(null)

  const load = useCallback(async () => {
    try {
      const [a, r, i] = await Promise.all([loadApplications(), loadReview(), loadIntegrations()])
      setApps(a)
      setReview(r)
      setIntegrations(i)
      setError('')
    } catch (e) {
      setError(message(e))
    }
  }, [])
  useEffect(() => { void load() }, [load])

  const act = async (fn: () => Promise<unknown>) => {
    try { await fn(); await load() } catch (e) { setError(message(e)) }
  }

  async function saved(app: Application) {
    const from = form?.from
    if (from) {
      // Remember the thread, so later replies in it are matched to this application.
      check(await supabase.from('application_events').insert({
        application_id: app.id, event_type: 'note', details: 'Added from an email you reviewed',
        event_at: from.received_at ?? undefined, gmail_message_id: from.gmail_message_id, gmail_thread_id: from.gmail_thread_id,
      }))
      await setMessageResult(from.gmail_message_id, 'job_related')
    }
    await load()
  }

  if (!apps) return error ? <Alert>{error}</Alert> : <p className="text-muted">Loading…</p>

  const q = search.trim().toLowerCase()
  const rows = apps.filter((a) =>
    (!status || a.status === status) && (!platform || a.platform === platform) &&
    (!q || [a.company, a.job_title, a.location, a.recruiter_name, a.notes].some((v) => v?.toLowerCase().includes(q))))
  const flagged = apps.filter((a) => a.needs_review)
  const platforms = [...new Set(apps.map((a) => a.platform))].sort()
  const exportCsv = () => downloadCsv(`jobtrail-${new Date().toISOString().slice(0, 10)}.csv`,
    toCsv([...CSV_FIELDS], rows.map((r) => CSV_FIELDS.map((k) => r[k]))))

  return (
    <div className="space-y-5">
      <SyncBar integrations={integrations} onSynced={load} />
      {error && <Alert>{error}</Alert>}

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
        {[['total', apps.length] as const, ...STATUSES.map((s) => [s, apps.filter((a) => a.status === s).length] as const)].map(([label, n]) => (
          <div key={label} className="rounded-lg border border-line bg-surface p-3">
            <dt className="text-sm text-muted capitalize">{label}</dt><dd className="text-2xl font-semibold">{n}</dd>
          </div>
        ))}
      </dl>

      {(flagged.length > 0 || review.length > 0) && (
        <Card title={`Needs review (${flagged.length + review.length})`}>
          <ul className="max-h-80 divide-y divide-line overflow-y-auto text-sm">
            {flagged.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-2 py-2">
                <Link to={`/applications/${a.id}`} className="font-medium underline">{a.company}</Link>
                <span className="text-muted">{a.job_title ?? 'Unknown title'} · an email was unclear, check the status</span>
                <Button variant="outline" className="ml-auto"
                  onClick={() => act(async () => check(await supabase.from('applications').update({ needs_review: false }).eq('id', a.id)))}>
                  Looks right
                </Button>
              </li>
            ))}
            {review.map((m) => (
              <li key={m.gmail_message_id} className="flex flex-wrap items-center gap-2 py-2">
                <span className="font-medium">{m.company_guess ?? m.sender_domain ?? 'Unknown sender'}</span>
                <span className="text-muted">email from {m.sender_domain ?? 'unknown'}, {formatDate(m.received_at)}</span>
                <span className="ml-auto flex flex-wrap items-center gap-2">
                  <a className="px-2 underline" target="_blank" rel="noreferrer" href={gmailLink(m.gmail_message_id, integrations.google?.email)}>Open in Gmail</a>
                  <Button variant="outline" onClick={() => setForm({ initial: { company: m.company_guess ?? '', applied_at: m.received_at ?? undefined }, from: m })}>Add</Button>
                  <Button variant="outline" onClick={() => act(() => setMessageResult(m.gmail_message_id, 'ignored'))}>Dismiss</Button>
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title="Applications by platform"><PlatformChart apps={apps} /></Card>

      <Card title="Applications">
        <div className="mb-3 flex flex-wrap gap-2">
          <Input aria-label="Search" type="search" placeholder="Search company, title, notes…" className="min-w-48 flex-1 basis-60"
            value={search} onChange={(e) => { setSearch(e.target.value); setShown(PAGE) }} />
          <Select aria-label="Filter by status" className="w-auto! capitalize" value={status} onChange={(e) => { setStatus(e.target.value); setShown(PAGE) }}>
            <option value="">All statuses</option>{STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
          </Select>
          <Select aria-label="Filter by platform" className="w-auto!" value={platform} onChange={(e) => { setPlatform(e.target.value); setShown(PAGE) }}>
            <option value="">All platforms</option>{platforms.map((p) => <option key={p}>{p}</option>)}
          </Select>
          <Button variant="outline" onClick={exportCsv} disabled={!rows.length}>Export CSV</Button>
          <Button onClick={() => setForm({ initial: {} })}>Add application</Button>
        </div>
        {rows.length === 0 ? (
          <p className="py-6 text-center text-muted">{apps.length ? 'No applications match these filters.' : 'No applications yet. Sync Gmail or add one by hand.'}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-line text-muted">
                <tr>{['Company', 'Job title', 'Status', 'Platform', 'Applied', 'Last change'].map((h) => <th key={h} className="px-2 py-2 font-medium">{h}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.slice(0, shown).map((a) => (
                  <tr key={a.id}>
                    <td className="px-2 py-2 font-medium"><Link to={`/applications/${a.id}`} className="underline-offset-2 hover:underline">{a.company}</Link></td>
                    <td className="px-2 py-2">{a.job_title ?? '—'}</td>
                    <td className="px-2 py-2"><StatusBadge status={a.status} /></td>
                    <td className="px-2 py-2">{a.platform}</td>
                    <td className="px-2 py-2 whitespace-nowrap">{formatDate(a.applied_at)}</td>
                    <td className="px-2 py-2 whitespace-nowrap">{formatDate(a.status_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {rows.length > shown && <Button variant="outline" className="mt-3" onClick={() => setShown(shown + PAGE)}>Show more ({rows.length - shown} left)</Button>}
          </div>
        )}
      </Card>
      {form && <ApplicationForm initial={form.initial} onSaved={saved} onClose={() => setForm(null)} />}
    </div>
  )
}
