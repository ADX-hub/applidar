import { Link } from 'react-router-dom'
import { check, formatDate, gmailLink, GMAIL_LINK_TITLE, statusLabel, type Application, type Suggestion } from '../lib/data'
import { supabase } from '../lib/supabase'
import { change, dropSuggestions, fadeRows } from '../lib/store'
import { Button } from './ui'

const LABEL: Record<string, string> = {
  company: 'Company', job_title: 'Job title', platform: 'Applied through', location: 'Location', work_mode: 'Work mode',
  requisition_id: 'Requisition ID', recruiter_name: 'Recruiter', recruiter_email: 'Recruiter email', status: 'Status',
}

/** Changes the AI suggests ("Check everything"). Nothing is applied until the user accepts it. */
export default function SuggestionsList({ suggestions, apps, gmailEmail }: {
  suggestions: Suggestion[]
  apps: Application[]
  gmailEmail?: string
}) {
  if (!suggestions.length) {
    return (
      <p className="py-6 text-center text-muted">
        No suggested changes. To get some, choose "Check everything" under <Link to="/settings" className="underline">Settings → What should AI do?</Link>
      </p>
    )
  }
  const byId = new Map(apps.map((a) => [a.id, a]))
  const groups = new Map<string, Suggestion[]>()
  for (const s of suggestions) groups.set(s.application_id, [...(groups.get(s.application_id) ?? []), s])
  const show = (s: Suggestion, v: string | null) => (v === null ? 'empty' : s.field === 'status' ? statusLabel(v) : v)
  const resolve = async (ids: string[], accept: boolean) => {
    await fadeRows(ids)
    await change(() => dropSuggestions(ids), async () => check(await supabase.rpc('resolve_suggestions', { p_ids: ids, p_accept: accept })),
      accept ? ['suggestions', 'apps', 'app', 'events', 'platforms', 'pairs', 'counts'] : ['suggestions', 'counts'])
  }
  const n = suggestions.length

  return (
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <p className="flex-1 basis-60 text-muted">
          The AI read these emails differently from what is saved. Accepted changes are kept like your own edits. Rejected ones are not suggested again.
        </p>
        <Button onClick={() => {
          if (window.confirm(`Accept all ${n} suggested change${n === 1 ? '' : 's'}?\n\nThe AI can be wrong. Each change is written to the application's history with the old value.`)) {
            void resolve(suggestions.map((s) => s.id), true)
          }
        }}>Accept all ({n})</Button>
      </div>
      <ol className="space-y-4">
        {[...groups].map(([id, items], i) => (
          <li key={id} className="rounded-md border border-line p-3">
            <p>
              <span className="font-medium tabular-nums">{i + 1}.</span>{' '}
              <Link to={`/applications/${id}`} className="font-medium underline">{byId.get(id)?.company ?? 'Application'}</Link>
              {byId.get(id)?.job_title && <span className="text-muted"> · {byId.get(id)!.job_title}</span>}
            </p>
            <ul className="divide-y divide-line">
              {items.map((s) => (
                <li key={s.id} data-row={s.id} className="flex flex-wrap items-center gap-3 py-2">
                  <div className="min-w-0 flex-1 basis-60">
                    <p className="break-words">
                      <span className="text-muted">{LABEL[s.field]}:</span>{' '}
                      <span className={s.current_value === null ? 'text-muted italic' : 'line-through decoration-muted'}>{show(s, s.current_value)}</span>
                      {' → '}<strong>{show(s, s.suggested_value)}</strong>
                    </p>
                    <p className="break-words text-muted">
                      {s.reason} · email of {formatDate(s.email_at)} ·{' '}
                      <a href={gmailLink(s, gmailEmail)} title={GMAIL_LINK_TITLE} target="_blank" rel="noreferrer" className="underline">Open in Gmail</a>
                    </p>
                  </div>
                  <Button onClick={() => resolve([s.id], true)}>Accept</Button>
                  <Button variant="outline" onClick={() => resolve([s.id], false)}>Reject</Button>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ol>
    </div>
  )
}
