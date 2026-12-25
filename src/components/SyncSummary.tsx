import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { loadSyncReports, type SyncReport } from '../lib/data'

const NAME = { sync: 'Sync', rescan: 'Re-scan', check: 'AI check of all applications' }
const title = (r: SyncReport) => (r.daily ? 'Daily sync' : NAME[r.kind])
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '')
const state = (r: SyncReport) => (r.running ? 'running' : r.failed ? 'stopped early' : r.remaining ? `${r.remaining} emails to go` : r.error ? 'finished, but AI paused' : 'finished')

function Report({ r }: { r: SyncReport }) {
  const tiles: [string, number, string?][] = [
    ['Added', r.added], ['Updated', r.updated], ['Ignored', r.ignored + r.ignored_ai, '/ignored'],
    ['Needs review', r.review, '/review'], ['Waiting for AI', r.waiting_ai, '/review'],
  ]
  return (
    <div className="space-y-2">
      <p><span className="font-medium">{title(r)}</span> <span className="text-muted">{when(r.finished_at)} · {state(r)}</span></p>
      <dl className="flex flex-wrap gap-x-6 gap-y-2">
        {tiles.map(([label, n, to]) => (
          <div key={label}>
            <dt className="text-xs text-muted">{to && n > 0 ? <Link to={to} className="underline">{label}</Link> : label}</dt>
            <dd className="text-lg font-semibold tabular-nums">{n}</dd>
          </div>
        ))}
      </dl>
      <p className="text-muted">
        {r.read_rules} emails read by the rules, {r.sent_ai} sent to AI.
        {r.ignored_ai > 0 && ` Ignored by AI: ${r.ignored_ai}.`}
        {r.unchanged > 0 && ` Already up to date: ${r.unchanged}.`}
        {r.filled > 0 && ` AI filled gaps in ${r.filled}.`}
        {r.suggested > 0 && ` ${r.suggested} suggested changes.`}
      </p>
      {r.error && <p>{r.error}</p>}
    </div>
  )
}

/** What the last sync or re-scan did, also the daily one, with the ones before it. Reloads when `version` changes. */
export default function SyncSummary({ version }: { version: string }) {
  const [reports, setReports] = useState<SyncReport[]>([])
  useEffect(() => {
    let current = true
    loadSyncReports().then((r) => { if (current) setReports(r) }, () => {}) // the page itself shows load errors
    return () => { current = false }
  }, [version])
  const [latest, ...earlier] = reports
  if (!latest) return null
  return (
    <section aria-label="Last sync" className="rounded-lg border border-line bg-surface p-4 text-sm">
      <Report r={latest} />
      {earlier.length > 0 && (
        <details className="mt-3 border-t border-line pt-2">
          <summary className="cursor-pointer text-muted">Earlier syncs</summary>
          <div className="mt-2 space-y-4">{earlier.map((r, i) => <Report key={i} r={r} />)}</div>
        </details>
      )}
    </section>
  )
}
