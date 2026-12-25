import { useState } from 'react'
import { Link } from 'react-router-dom'
import {
  formatDate, gmailLink, GMAIL_LINK_TITLE, message, updateApplications, updateMessages,
  type Application, type ReviewMessage,
} from '../lib/data'
import { canAskAi, reviewText } from '../../supabase/functions/_shared/review.ts'
import { change, dropEmails, fadeRows, patchApps, refresh, removeApps, saveApps, setNotice } from '../lib/store'
import { Button } from './ui'

type Item = { key: string; app: Application; email?: never } | { key: string; email: ReviewMessage; app?: never }

const Reason = ({ code }: { code: string | null }) => (
  <span className="rounded-md border border-amber-500 bg-amber-500/10 px-2 py-0.5 text-xs">{reviewText(code)}</span>
)

/** Unclear applications and emails, numbered, with per-item and bulk actions. */
export default function ReviewList({ flagged, emails, gmailEmail, canAttach, hasAi, onAsk, onAdd, onAttach, onIgnore }: {
  flagged: Application[]
  emails: ReviewMessage[]
  gmailEmail?: string
  canAttach: boolean
  hasAi: boolean
  onAsk: (ids: string[]) => Promise<unknown>
  onAdd: (m: ReviewMessage) => void
  onAttach: (m: ReviewMessage) => void
  onIgnore: (m: ReviewMessage) => void
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [asking, setAsking] = useState(false)
  const items: Item[] = [
    ...flagged.map((app) => ({ key: `a:${app.id}`, app })),
    ...emails.map((email) => ({ key: `m:${email.gmail_message_id}`, email })),
  ]
  if (!items.length) return <p className="py-6 text-center text-muted">Nothing to review.</p>

  const chosen = items.filter((i) => selected.has(i.key))
  const appIds = chosen.flatMap((i) => (i.app ? [i.app.id] : []))
  const mailIds = chosen.flatMap((i) => (i.email ? [i.email.gmail_message_id] : []))
  const askIds = (list: Item[]) => list.flatMap((i) => (i.email && canAskAi(i.email.review_reason) ? [i.email.gmail_message_id] : []))
  const ask = async (ids: string[]) => {
    setAsking(true)
    setNotice(null)
    try { await onAsk(ids) } catch (e) {
      setNotice(message(e))
      await refresh('review', 'counts')
    }
    setAsking(false)
  }
  const askTitle = hasAi ? 'Sends this email to your AI provider again' : 'Add an AI key in Settings first'
  const all = chosen.length === items.length
  const toggle = (key: string) => setSelected((s) => {
    const next = new Set(s)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    return next
  })
  /** Ignore ("looks right" for applications) or delete the selected items: gone from the list at once. */
  const finish = async (remove: boolean) => {
    setSelected(new Set())
    await fadeRows(chosen.map((c) => c.key))
    const deleted_at = new Date().toISOString()
    await change(() => {
      if (remove) removeApps(appIds)
      else patchApps(appIds, { needs_review: false })
      dropEmails(mailIds)
    }, async () => {
      if (appIds.length) await updateApplications(appIds, remove ? { deleted_at } : { needs_review: false })
      if (mailIds.length) await updateMessages(mailIds, remove ? 'deleted_by_user' : 'ignored')
    }, ['apps', 'app', 'deleted', 'pairs', 'review', 'counts'])
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={all} onChange={() => setSelected(all ? new Set() : new Set(items.map((i) => i.key)))} />
          Select all ({items.length})
        </label>
        {chosen.length > 0 && (
          <>
            <span className="font-medium">{chosen.length} selected</span>
            <Button variant="outline" title="Applications: looks right. Emails: not job-related."
              onClick={() => finish(false)}>Ignore</Button>
            {askIds(chosen).length > 0 && (
              <Button variant="outline" disabled={!hasAi || asking} title={askTitle} onClick={() => ask(askIds(chosen))}>Ask AI again ({askIds(chosen).length})</Button>
            )}
            <Button variant="danger" onClick={() => {
              if (!window.confirm(`Delete ${chosen.length} item${chosen.length === 1 ? '' : 's'}?\n\nApplications go to Recently deleted (restorable for 30 days). Emails are never imported.`)) return
              void finish(true)
            }}>Delete</Button>
          </>
        )}
      </div>
      <ol className="divide-y divide-line text-sm">
        {items.map((item, i) => (
          <li key={item.key} data-row={item.key} className="flex flex-wrap items-center gap-2 py-2">
            <span className="w-6 text-muted tabular-nums">{i + 1}</span>
            <input type="checkbox" aria-label={`Select item ${i + 1}`} checked={selected.has(item.key)} onChange={() => toggle(item.key)} />
            {item.app ? (
              <>
                <Link to={`/applications/${item.app.id}`} className="font-medium underline">{item.app.company}</Link>
                <span className="text-muted">{item.app.job_title ?? 'Unknown title'}</span>
                <Reason code={item.app.review_reason} />
                <span className="ml-auto">
                  <Button variant="outline" onClick={() => fadeRows([item.key]).then(() => saveApps([item.app.id], { needs_review: false }))}>Looks right</Button>
                </span>
              </>
            ) : (
              <>
                <span className="font-medium">{item.email.company_guess ?? item.email.sender_domain ?? 'Unknown sender'}</span>
                <span className="text-muted">email from {item.email.sender_domain ?? 'unknown'}, {formatDate(item.email.received_at)}</span>
                <Reason code={item.email.review_reason} />
                <span className="ml-auto flex flex-wrap items-center gap-2">
                  <a className="px-2 underline" target="_blank" rel="noreferrer" title={GMAIL_LINK_TITLE} href={gmailLink(item.email, gmailEmail)}>Open in Gmail</a>
                  {canAskAi(item.email.review_reason) && (
                    <Button variant="outline" disabled={!hasAi || asking} title={askTitle}
                      onClick={() => ask([item.email.gmail_message_id])}>{asking ? 'Please wait…' : 'Ask AI again'}</Button>
                  )}
                  <Button variant="outline" onClick={() => onAdd(item.email)}>Add as application</Button>
                  <Button variant="outline" disabled={!canAttach} onClick={() => onAttach(item.email)}>Attach to existing</Button>
                  <Button variant="outline" onClick={() => onIgnore(item.email)}>Ignore</Button>
                </span>
              </>
            )}
          </li>
        ))}
      </ol>
    </div>
  )
}
