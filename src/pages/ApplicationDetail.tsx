import { useQuery } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import ApplicationForm from '../components/ApplicationForm'
import EventList from '../components/EventList'
import PlatformSelect, { isNewPlatform } from '../components/PlatformSelect'
import StarButton from '../components/StarButton'
import StatusBadge from '../components/StatusBadge'
import { Alert, Button, Card, Input, ListSkeleton, Skeleton } from '../components/ui'
import { addPlatform, check, formatDate, formatDateTime, gmailLink, GMAIL_LINK_TITLE, message, updateApplications, type Application } from '../lib/data'
import { TODO } from '../lib/deadlines'
import { change, markDeadline, patchApps, Q, refresh, saveApps, trashApps } from '../lib/store'
import { supabase } from '../lib/supabase'

const DAY = 86_400_000

export default function ApplicationDetail() {
  const { id = '' } = useParams()
  return <Detail key={id} id={id} />
}

function Detail({ id }: { id: string }) {
  const navigate = useNavigate()
  const appQuery = useQuery(Q.app(id))
  const eventsQuery = useQuery(Q.events(id))
  const platforms = useQuery(Q.platforms).data ?? []
  const email = useQuery(Q.integrations).data?.google?.email
  const [chosen, setPlatform] = useState<string | null>(null) // a platform picked but not saved yet
  const [editing, setEditing] = useState(false)
  const [error, setError] = useState('')
  const app = appQuery.data
  const deadlines = useQuery(Q.deadlines).data?.filter((d) => d.application_id === id) ?? []

  async function remove() {
    if (!window.confirm('Delete this application?\n\nIt goes to Recently deleted (Settings), where you can restore it for 30 days. Its emails won\'t be imported again.')) return
    navigate('/')
    await trashApps([id])
  }

  async function addNote(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = e.currentTarget
    const details = String(new FormData(form).get('note')).trim()
    if (!details) return
    try {
      check(await supabase.from('application_events').insert({ application_id: id, event_type: 'note', details }))
      form.reset()
      setError('')
      await refresh('events')
    } catch (err) { setError(message(err)) }
  }

  if (app === undefined) {
    return appQuery.error ? <Alert>{message(appQuery.error)}</Alert> : (
      <div className="space-y-5"><Skeleton className="h-12 w-72" /><Card title="Details"><ListSkeleton rows={4} /></Card></div>
    )
  }
  if (app === null) return <p>Application not found. It may have been merged into another one. <Link to="/" className="underline">Back to applications</Link></p>

  const platform = chosen ?? app.platform
  const savePlatform = async () => {
    const name = platform.trim() || 'Other'
    const ok = await change(() => patchApps([id], { platform: name }), async () => {
      if (isNewPlatform(platforms, name)) await addPlatform(name)
      await updateApplications([id], { platform: name })
    }, ['apps', 'app', 'platforms', 'pairs', 'counts'])
    if (ok) setPlatform(null)
  }
  const restore = () => change(() => patchApps([id], { deleted_at: null }), () => updateApplications([id], { deleted_at: null }),
    ['apps', 'app', 'deleted', 'pairs', 'counts'])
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
            <Button variant="outline" onClick={restore}>Restore</Button>
          </span>
        </Alert>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <StarButton starred={app.starred} label={app.company} onToggle={() => saveApps([id], { starred: !app.starred })} />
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
      {deadlines.length > 0 && (
        <Card title="Deadlines">
          <ul className="divide-y divide-line text-sm">
            {deadlines.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center gap-3 py-2">
                <div className="flex-1 basis-60">
                  <p>{TODO[d.kind]}: <span className="font-medium">{formatDateTime(d.due_at)}</span></p>
                  <p className="text-muted">
                    "{d.phrase}" · <a href={gmailLink(d, email)} title={GMAIL_LINK_TITLE} target="_blank" rel="noreferrer" className="underline">Open email</a>
                  </p>
                </div>
                {d.state === 'open' ? (
                  <>
                    <Button onClick={() => markDeadline(d.id, 'done')}>Done</Button>
                    <Button variant="outline" onClick={() => markDeadline(d.id, 'missed')}>Missed</Button>
                  </>
                ) : (
                  <>
                    <span className="text-muted">{d.state === 'done' ? 'Done' : 'Missed'}</span>
                    <Button variant="outline" onClick={() => markDeadline(d.id, 'open')}>Open again</Button>
                  </>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Card title="History">
        <form onSubmit={addNote} className="mb-4 flex gap-2">
          <Input name="note" aria-label="New note" placeholder="Add a note…" maxLength={2000} />
          <Button type="submit" variant="outline">Add</Button>
        </form>
        {eventsQuery.error ? <Alert>{message(eventsQuery.error)}</Alert>
          : eventsQuery.data ? <EventList events={eventsQuery.data} email={email} /> : <ListSkeleton rows={2} />}
      </Card>
      {editing && <ApplicationForm initial={app} platforms={platforms} onSaved={async (saved: Application) => { patchApps([id], saved); setPlatform(null); void refresh() }} onClose={() => setEditing(false)} />}
    </div>
  )
}
