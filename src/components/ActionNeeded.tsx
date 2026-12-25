import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { formatDateTime, gmailLink, GMAIL_LINK_TITLE } from '../lib/data'
import { actionItems, duration, TODO, urgent, type Item } from '../lib/deadlines'
import { fadeRows, markDeadline, Q } from '../lib/store'
import { Button, Card } from './ui'

/** What has a deadline, soonest first. One that has passed moves to "Missed?" and asks; nothing is decided for the user. */
export default function ActionNeeded() {
  const deadlines = useQuery(Q.deadlines).data
  const apps = useQuery({ ...Q.apps, enabled: false }).data
  const email = useQuery({ ...Q.integrations, enabled: false }).data?.google?.email
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])
  if (!deadlines || !apps) return null
  const { next, passed } = actionItems(deadlines, apps, now)
  if (!next.length && !passed.length) return null

  const mark = (item: Item, state: 'done' | 'missed') => fadeRows([item.deadline.id]).then(() => markDeadline(item.deadline.id, state))
  const row = (item: Item) => {
    const { deadline: d, app, left } = item
    return (
      <li key={d.id} data-row={d.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
        <div className="min-w-0 flex-1 basis-64">
          <p>
            <Link to={`/applications/${app.id}`} className="font-medium underline-offset-2 hover:underline">{app.company}</Link>
            {app.job_title && <span className="text-muted"> · {app.job_title}</span>}
          </p>
          <p>{TODO[d.kind]}</p>
          <p className="text-muted">{formatDateTime(d.due_at)} · from the email: "{d.phrase}"</p>
        </div>
        {left > 0
          ? <span className={`font-semibold tabular-nums ${urgent(left) ? 'text-red-700 dark:text-red-400' : ''}`}>{duration(left)} left</span>
          : <span className="text-muted tabular-nums">ended {duration(left)} ago</span>}
        <span className="flex flex-wrap gap-2">
          <a className="rounded-md border border-line px-3 py-2 font-medium transition duration-150 hover:bg-bg active:scale-[0.97]"
            href={gmailLink(d, email)} target="_blank" rel="noreferrer" title={GMAIL_LINK_TITLE}>Open email</a>
          <Button onClick={() => mark(item, 'done')}>Done</Button>
          <Button variant="outline" onClick={() => mark(item, 'missed')}>Missed</Button>
        </span>
      </li>
    )
  }
  return (
    <Card title={`Action needed (${next.length + passed.length})`} className="text-sm">
      {next.length > 0 && <ol className="divide-y divide-line">{next.map(row)}</ol>}
      {passed.length > 0 && (
        <div className={next.length ? 'mt-3 border-t border-line pt-3' : ''}>
          <h3 className="font-medium">Missed?</h3>
          <p className="text-muted">The time is over. Did you do it?</p>
          <ol className="divide-y divide-line">{passed.map(row)}</ol>
        </div>
      )}
    </Card>
  )
}
