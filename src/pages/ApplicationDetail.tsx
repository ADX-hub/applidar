import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import ApplicationForm from '../components/ApplicationForm'
import EventList from '../components/EventList'
import PlatformSelect, { isNewPlatform } from '../components/PlatformSelect'
import StarButton from '../components/StarButton'
import StatusBadge from '../components/StatusBadge'
import { Alert, Button, Card, Input } from '../components/ui'
import { useCounts } from '../lib/counts'
import {
  addPlatform, APP_COLUMNS, check, EVENT_COLUMNS, formatDate, loadIntegrations, loadPlatforms, message, restoreApplications,
  trashApplications, updateApplications, type AppEvent, type Application, type Platform,
} from '../lib/data'
import { supabase } from '../lib/supabase'

const DAY = 86_400_000

export default function ApplicationDetail() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const { refresh } = useCounts()
  const [app, setApp] = useState<Application | null | undefined>(undefined)
  const [events, setEvents] = useState<AppEvent[]>([])
  const [platforms, setPlatforms] = useState<Platform[]>([])
  const [platform, setPlatform] = useState('')
  const [email, setEmail] = useState<string>()
  const [editing, setEditing] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    try {
      const [a, e, i, p] = await Promise.all([
        supabase.from('applications').select(APP_COLUMNS).eq('id', id).maybeSingle(),
        supabase.from('application_events').select(EVENT_COLUMNS).eq('application_id', id).order('event_at', { ascending: false }),
        loadIntegrations(),
        loadPlatforms(),
      ])
      const row = check(a) as Application | null
      setApp(row)
      setPlatform(row?.platform ?? '')
      setEvents(check(e) as AppEvent[])
      setEmail(i.google?.email)
      setPlatforms(p)
      await refresh()
    } catch (err) {
      setError(message(err))
    }
  }, [id, refresh])
  useEffect(() => { void load() }, [load])

  const act = async (fn: () => Promise<unknown>) => {
    try { await fn(); await load() } catch (e) { setError(message(e)) }
  }

  async function remove() {
    if (!window.confirm('Delete this application?\n\nIt goes to Recently deleted (Settings), where you can restore it for 30 days. Its emails won\'t be imported again.')) return
    try {
      await trashApplications([id])
      await refresh()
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
  if (app === null) return <p>Application not found. It may have been merged into another one. <Link to="/" className="underline">Back to applications</Link></p>

  const savePlatform = () => act(async () => {
    const name = platform.trim() || 'Other'
    if (isNewPlatform(platforms, name)) await addPlatform(name)
    await updateApplications([id], { platform: name })
  })
  const facts: [string, string | null][] = [
    ['Applied', formatDate(app.applied_at)], ['Location', app.location], ['Work mode', app.work_mode],
    ['Tracking system', app.ats],
    ['Requisition ID', app.requisition_id], ['Recruiter', [app.recruiter_name, app.recruiter_email].filter(Boolean).join(', ') || null],
    ['Next action', app.next_action_date && formatDate(`${app.next_action_date}T12:00:00`)],
  ]
  const daysLeft = app.deleted_at ? Math.max(0, 30 - Math.floor((Date.now() - Date.parse(app.deleted_at)) / DAY)) : 0
  return (
    <div className="space-y-5">
      <Link to="/" className="text-sm text-muted underline">← Applications</Link>
      {app.deleted_at && (
        <Alert tone="warn">
          <span className="flex flex-wrap items-center gap-3">
            In Recently deleted: removed for good in {daysLeft} day{daysLeft === 1 ? '' : 's'}.
            <Button variant="outline" onClick={() => act(() => restoreApplications([id]))}>Restore</Button>
          </span>
        </Alert>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <StarButton starred={app.starred} label={app.company} onToggle={() => act(() => updateApplications([id], { starred: !app.starred }))} />
        <div>
          <h1 className="text-xl font-semibold">{app.company}</h1>
          <p className="text-muted">{app.job_title ?? 'Unknown title'}</p>
        </div>
        <StatusBadge status={app.status} />
        {!app.deleted_at && (
          <div className="ml-auto flex gap-2">
            <Button variant="outline" onClick={() => setEditing(true)}>Edit</Button>
            <Button variant="danger" onClick={remove}>Delete</Button>
          </div>
        )}
      </div>
      {error && <Alert>{error}</Alert>}
      {app.needs_review && <Alert tone="warn">An email about this application was unclear. Check the history, then use Edit to set the right status.</Alert>}
      <Card title="Details">
        <div className="mb-4 flex flex-wrap items-end gap-2 text-sm">
          <div className="space-y-1">
            <span className="text-muted">Applied through{app.user_edited.includes('platform') ? ' (set by you)' : ''}</span>
            <PlatformSelect platforms={platforms} value={platform} onChange={setPlatform} />
          </div>
          {platform !== app.platform && <Button variant="outline" onClick={savePlatform}>Save</Button>}
        </div>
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
        <EventList events={events} email={email} />
      </Card>
      {editing && <ApplicationForm initial={app} platforms={platforms} onSaved={load} onClose={() => setEditing(false)} />}
    </div>
  )
}
