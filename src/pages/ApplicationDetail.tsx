import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import ApplicationForm from '../components/ApplicationForm'
import StatusBadge from '../components/StatusBadge'
import { Alert, Button, Card, Input } from '../components/ui'
import { APP_COLUMNS, check, formatDate, gmailLink, GMAIL_LINK_TITLE, loadIntegrations, message, statusLabel, type AppEvent, type Application } from '../lib/data'
import { supabase } from '../lib/supabase'

const SOURCE = { manual: 'added by you', rules: 'from email', ai: 'from email, read by AI' }

export default function ApplicationDetail() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const [app, setApp] = useState<Application | null | undefined>(undefined)
  const [events, setEvents] = useState<AppEvent[]>([])
  const [email, setEmail] = useState<string>()
  const [editing, setEditing] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    try {
      const [a, e, i] = await Promise.all([
        supabase.from('applications').select(APP_COLUMNS).eq('id', id).maybeSingle(),
        supabase.from('application_events').select('id, event_type, event_at, details, source, gmail_message_id, rfc822_message_id')
          .eq('application_id', id).order('event_at', { ascending: false }),
        loadIntegrations(),
      ])
      setApp(check(a) as Application | null)
      setEvents(check(e) as AppEvent[])
      setEmail(i.google?.email)
    } catch (err) {
      setError(message(err))
    }
  }, [id])
  useEffect(() => { void load() }, [load])

  async function remove() {
    if (!window.confirm('Delete this application and its history? This cannot be undone.')) return
    try {
      check(await supabase.from('applications').delete().eq('id', id))
      navigate('/')
    } catch (e) { setError(message(e)) }
  }

  async function addNote(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = e.currentTarget
    const details = String(new FormData(form).get('note')).trim()
    if (!details) return
    try {
      check(await supabase.from('application_events').insert({ application_id: id, event_type: 'note', details }))
      form.reset()
      await load()
    } catch (err) { setError(message(err)) }
  }

  if (app === undefined) return error ? <Alert>{error}</Alert> : <p className="text-muted">Loading…</p>
  if (app === null) return <p>Application not found. <Link to="/" className="underline">Back to applications</Link></p>

  const facts: [string, string | null][] = [
    ['Applied', formatDate(app.applied_at)], ['Platform', app.platform], ['Location', app.location], ['Work mode', app.work_mode],
    ['Tracking system', app.ats],
    ['Requisition ID', app.requisition_id], ['Recruiter', [app.recruiter_name, app.recruiter_email].filter(Boolean).join(', ') || null],
    ['Next action', app.next_action_date && formatDate(`${app.next_action_date}T12:00:00`)],
  ]
  return (
    <div className="space-y-5">
      <Link to="/" className="text-sm text-muted underline">← Applications</Link>
      <div className="flex flex-wrap items-center gap-3">
        <div>
          <h1 className="text-xl font-semibold">{app.company}</h1>
          <p className="text-muted">{app.job_title ?? 'Unknown title'}</p>
        </div>
        <StatusBadge status={app.status} />
        <div className="ml-auto flex gap-2">
          <Button variant="outline" onClick={() => setEditing(true)}>Edit</Button>
          <Button variant="danger" onClick={remove}>Delete</Button>
        </div>
      </div>
      {error && <Alert>{error}</Alert>}
      {app.needs_review && <Alert tone="warn">An email about this application was unclear. Check the history, then use Edit to set the right status.</Alert>}
      <Card title="Details">
        <dl className="grid gap-3 text-sm sm:grid-cols-3">
          {facts.filter(([, v]) => v).map(([k, v]) => <div key={k}><dt className="text-muted">{k}</dt><dd className="break-words">{v}</dd></div>)}
        </dl>
        {app.job_url && /^https?:\/\//i.test(app.job_url) && (
          <a href={app.job_url} target="_blank" rel="noreferrer" className="mt-3 inline-block text-sm underline">Open job posting</a>
        )}
        {app.notes && <p className="mt-3 text-sm whitespace-pre-wrap">{app.notes}</p>}
      </Card>
      <Card title="History">
        <form onSubmit={addNote} className="mb-4 flex gap-2">
          <Input name="note" aria-label="New note" placeholder="Add a note…" maxLength={2000} />
          <Button type="submit" variant="outline">Add</Button>
        </form>
        <ol className="space-y-3 border-l border-line pl-4 text-sm">
          {events.map((ev) => (
            <li key={ev.id}>
              <p><span className="font-medium">{statusLabel(ev.event_type)}</span> <span className="text-muted">· {formatDate(ev.event_at)} · {SOURCE[ev.source]}</span></p>
              {ev.details && <p className="whitespace-pre-wrap">{ev.details}</p>}
              {ev.gmail_message_id && <a href={gmailLink(ev, email)} title={GMAIL_LINK_TITLE} target="_blank" rel="noreferrer" className="text-muted underline">Open in Gmail</a>}
            </li>
          ))}
        </ol>
      </Card>
      {editing && <ApplicationForm initial={app} onSaved={load} onClose={() => setEditing(false)} />}
    </div>
  )
}
