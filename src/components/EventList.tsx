import { formatDate, gmailLink, GMAIL_LINK_TITLE, statusLabel, type AppEvent } from '../lib/data'

const SOURCE = { manual: 'by you', rules: 'from email', ai: 'from email, read by AI' }

/** An application's history, newest first. Automatic status changes say why they happened. */
export default function EventList({ events, email, compact = false }: { events: AppEvent[]; email?: string; compact?: boolean }) {
  if (!events.length) return <p className="text-sm text-muted">No history.</p>
  return (
    <ol className={`border-l border-line pl-4 text-sm ${compact ? 'space-y-1.5' : 'space-y-3'}`}>
      {events.map((ev) => (
        <li key={ev.id}>
          <p>
            <span className="font-medium">{statusLabel(ev.event_type)}</span>{' '}
            <span className="text-muted">· {formatDate(ev.event_at)} · {ev.event_type === 'no_response' || (ev.source === 'rules' && !ev.gmail_message_id) ? 'automatic' : ev.source === 'ai' && !ev.gmail_message_id ? 'AI' : SOURCE[ev.source]}</span>
          </p>
          {ev.details && <p className="whitespace-pre-wrap">{ev.details}</p>}
          {ev.reason && (
            <details className="text-muted">
              <summary className="cursor-pointer select-none">Why?</summary>
              <p className="break-words">{ev.reason}</p>
            </details>
          )}
          {!compact && ev.gmail_message_id && (
            <a href={gmailLink(ev, email)} title={GMAIL_LINK_TITLE} target="_blank" rel="noreferrer" className="text-muted underline">Open in Gmail</a>
          )}
        </li>
      ))}
    </ol>
  )
}
