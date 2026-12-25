import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import type { SyncResult } from '../lib/ai'
import { message } from '../lib/data'
import { connectGmail } from '../lib/google'
import { Q, refresh } from '../lib/store'
import { callFunction } from '../lib/supabase'
import SyncSummary from './SyncSummary'
import { Alert, Button, Skeleton } from './ui'

export default function SyncBar() {
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<{ done: number; left: number } | null>(null)
  const [note, setNote] = useState<{ tone: 'ok' | 'warn' | 'error'; text: string } | null>(null)
  const { data: integrations, isError } = useQuery(Q.integrations)
  const google = integrations?.google

  async function sync() {
    setBusy(true)
    setProgress(null)
    setNote(null)
    let processed = 0
    let matched = 0
    let filled = 0
    let suggested = 0
    try {
      for (;;) {
        const r = await callFunction<SyncResult>('sync', {})
        processed += r.processed
        matched += r.matched
        filled += r.filled
        suggested += r.suggested
        setProgress({ done: processed, left: r.remaining })
        void refresh()
        const summary = `${processed} emails checked, ${matched} job updates saved.${filled ? ` AI filled gaps in ${filled}.` : ''}${suggested ? ` ${suggested} suggested changes.` : ''}`
        if (r.needsReconnect) break // the banner below takes over
        // Stop on problems, and if a round makes no progress.
        if (r.remaining === 0 || r.processed === 0) {
          setNote(r.warning ? { tone: 'warn', text: `${summary} ${r.warning}` }
            : { tone: 'ok', text: processed ? summary : r.remaining ? `${r.remaining} emails could not be read yet. Try again later.` : 'Already up to date.' })
          break
        }
        setNote({ tone: 'ok', text: `${summary} ${r.remaining} to go… You can leave this page; the next sync continues.` })
      }
    } catch (e) {
      setNote({ tone: 'error', text: message(e) })
      void refresh()
    }
    setBusy(false)
  }

  async function reconnect() {
    try { await connectGmail() } catch (e) { setNote({ tone: 'error', text: message(e) }) }
  }

  if (!integrations) return <div className="space-y-3">{isError ? <Alert>Could not load the Gmail connection. Please reload the page.</Alert> : <Skeleton className="h-9 w-80" />}<SyncSummary /></div>
  return (
    <div className="space-y-3">
      {google?.status === 'needs_reconnect' && (
        <Alert tone="warn">
          <div className="flex flex-wrap items-center gap-3">
            <span><strong>Gmail is disconnected.</strong> Google access expired, so new emails are not being read.</span>
            <Button onClick={reconnect}>Reconnect Gmail</Button>
          </div>
        </Alert>
      )}
      {!google && <Alert tone="warn">Gmail is not connected yet. <Link to="/settings" className="underline">Connect it in Settings</Link> or add applications by hand.</Alert>}
      {google?.status === 'active' && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <Button onClick={sync} disabled={busy}>{busy ? 'Syncing…' : 'Sync now'}</Button>
          <span className="text-muted">
            {google.email} · last synced {google.last_synced_at ? new Date(google.last_synced_at).toLocaleString() : 'never'}
          </span>
        </div>
      )}
      {busy && (
        <div className="h-1 overflow-hidden rounded-full bg-line" role="progressbar" aria-label="Sync progress"
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress ? Math.round((100 * progress.done) / Math.max(1, progress.done + progress.left)) : undefined}>
          {progress
            ? <div className="h-full origin-left bg-accent transition-transform duration-200" style={{ transform: `scaleX(${progress.done / Math.max(1, progress.done + progress.left)})` }} />
            : <div className="h-full w-1/4 animate-[slide_1.2s_ease-in-out_infinite] rounded-full bg-accent" />}
        </div>
      )}
      {note && <Alert tone={note.tone}>{note.text}</Alert>}
      <SyncSummary />
    </div>
  )
}
