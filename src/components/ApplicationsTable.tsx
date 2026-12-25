import { useState } from 'react'
import { Link } from 'react-router-dom'
import { downloadCsv, toCsv } from '../lib/csv'
import {
  byDefaultOrder, formatDate, gmailLink, GMAIL_LINK_TITLE, STATUSES, statusLabel, trashApplications, updateApplications,
  type Application, type LatestEmail, type Platform,
} from '../lib/data'
import { lastChange } from '../lib/merge'
import StarButton from './StarButton'
import StatusBadge from './StatusBadge'
import { Button, Input, Select } from './ui'

const CSV_FIELDS = ['company', 'job_title', 'platform', 'ats', 'status', 'applied_at', 'location', 'work_mode', 'job_url',
  'requisition_id', 'recruiter_name', 'recruiter_email', 'next_action_date', 'notes', 'needs_review', 'starred'] as const
const PAGE = 50

const MailIcon = () => (
  <svg aria-hidden viewBox="0 0 20 20" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.6">
    <rect x="2.5" y="4.5" width="15" height="11" rx="1.5" /><path d="m3 5.5 7 5.5 7-5.5" />
  </svg>
)

export default function ApplicationsTable({ apps, latest, gmailEmail, platforms, act, onAdd }: {
  apps: Application[]
  latest: Map<string, LatestEmail>
  gmailEmail?: string
  platforms: Platform[]
  /** Runs a change, then reloads; shows errors. */
  act: (fn: () => Promise<unknown>) => Promise<void>
  onAdd: () => void
}) {
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('')
  const [platform, setPlatform] = useState('')
  const [starredOnly, setStarredOnly] = useState(false)
  const [shown, setShown] = useState(PAGE)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [bulkStatus, setBulkStatus] = useState('')
  const [bulkPlatform, setBulkPlatform] = useState('')

  const q = search.trim().toLowerCase()
  const rows = apps.filter((a) =>
    (!status || a.status === status) && (!platform || a.platform === platform) && (!starredOnly || a.starred) &&
    (!q || [a.company, a.job_title, a.location, a.recruiter_name, a.notes].some((v) => v?.toLowerCase().includes(q))))
    .sort(byDefaultOrder)
  const inUse = [...new Set(apps.map((a) => a.platform))].sort()
  const platformNames = [...new Set([...platforms.filter((p) => !p.hidden).map((p) => p.name), ...inUse])].sort()
  // Only rows that still match the filters count as selected.
  const chosen = rows.filter((r) => selected.has(r.id)).map((r) => r.id)
  const allChosen = rows.length > 0 && chosen.length === rows.length
  const filter = (fn: () => void) => { fn(); setShown(PAGE) }
  const toggle = (id: string) => setSelected((s) => {
    const next = new Set(s)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })
  const bulk = (fn: () => Promise<unknown>) => act(async () => { await fn(); setSelected(new Set()) })
  const exportCsv = () => downloadCsv(`jobtrail-${new Date().toISOString().slice(0, 10)}.csv`,
    toCsv([...CSV_FIELDS], rows.map((r) => CSV_FIELDS.map((k) => r[k]))))

  return (
    <>
      <div className="mb-3 flex flex-wrap gap-2">
        <Input aria-label="Search" type="search" placeholder="Search company, title, notes…" className="min-w-48 flex-1 basis-60"
          value={search} onChange={(e) => filter(() => setSearch(e.target.value))} />
        <Select aria-label="Filter by status" className="w-auto!" value={status} onChange={(e) => filter(() => setStatus(e.target.value))}>
          <option value="">All statuses</option>{STATUSES.map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}
        </Select>
        <Select aria-label="Filter by platform" className="w-auto!" value={platform} onChange={(e) => filter(() => setPlatform(e.target.value))}>
          <option value="">All platforms</option>{inUse.map((p) => <option key={p}>{p}</option>)}
        </Select>
        <Button variant="outline" aria-pressed={starredOnly} className={starredOnly ? 'border-amber-500!' : ''}
          onClick={() => filter(() => setStarredOnly(!starredOnly))}>{starredOnly ? '★' : '☆'} Starred ({apps.filter((a) => a.starred).length})</Button>
        <Button variant="outline" onClick={exportCsv} disabled={!rows.length}>Export CSV</Button>
        <Button onClick={onAdd}>Add application</Button>
      </div>

      {chosen.length > 0 && (
        <div role="region" aria-label="Bulk actions" className="mb-3 flex flex-wrap items-center gap-2 rounded-md border border-accent bg-bg p-2 text-sm">
          <span className="font-medium">{chosen.length} selected</span>
          <Select aria-label="New status for the selected applications" className="w-auto!" value={bulkStatus} onChange={(e) => setBulkStatus(e.target.value)}>
            <option value="">Change status…</option>{STATUSES.map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}
          </Select>
          <Button variant="outline" disabled={!bulkStatus}
            onClick={() => bulk(() => updateApplications(chosen, { status: bulkStatus as Application['status'], needs_review: false }))}>Apply</Button>
          <Select aria-label="New platform for the selected applications" className="w-auto!" value={bulkPlatform} onChange={(e) => setBulkPlatform(e.target.value)}>
            <option value="">Change platform…</option>{platformNames.map((p) => <option key={p}>{p}</option>)}
          </Select>
          <Button variant="outline" disabled={!bulkPlatform} onClick={() => bulk(() => updateApplications(chosen, { platform: bulkPlatform }))}>Apply</Button>
          <Button variant="outline" onClick={() => bulk(() => updateApplications(chosen, { starred: true }))}>★ Star</Button>
          <Button variant="outline" onClick={() => bulk(() => updateApplications(chosen, { starred: false }))}>☆ Unstar</Button>
          <Button variant="danger" onClick={() => {
            const n = chosen.length
            if (window.confirm(`Delete ${n} application${n === 1 ? '' : 's'}?\n\nThey go to Recently deleted (Settings), where you can restore them for 30 days. Their emails won't be imported again.`)) {
              void bulk(() => trashApplications(chosen))
            }
          }}>Delete</Button>
          <Button variant="outline" className="ml-auto" onClick={() => setSelected(new Set())}>Clear selection</Button>
        </div>
      )}

      {rows.length === 0 ? (
        <p className="py-6 text-center text-muted">{apps.length ? 'No applications match these filters.' : 'No applications yet. Sync Gmail or add one by hand.'}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-line text-muted">
              <tr>
                <th className="w-8 px-2 py-2 font-medium">#</th>
                <th className="w-8 px-1 py-2">
                  <input type="checkbox" aria-label={`Select all ${rows.length} applications matching the filters`} checked={allChosen}
                    onChange={() => setSelected(allChosen ? new Set() : new Set(rows.map((r) => r.id)))} />
                </th>
                <th className="w-8 px-1 py-2"><span className="sr-only">Star</span></th>
                {['Company', 'Job title', 'Status', 'Platform', 'Applied', 'Last change'].map((h) => <th key={h} className="px-2 py-2 font-medium">{h}</th>)}
                <th className="px-2 py-2"><span className="sr-only">Email</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.slice(0, shown).map((a, i) => {
                const mail = latest.get(a.id)
                return (
                  <tr key={a.id} className={selected.has(a.id) ? 'bg-accent/5' : ''}>
                    <td className="px-2 py-2 text-muted tabular-nums">{i + 1}</td>
                    <td className="px-1 py-2"><input type="checkbox" aria-label={`Select ${a.company}`} checked={selected.has(a.id)} onChange={() => toggle(a.id)} /></td>
                    <td className="px-1 py-1">
                      <StarButton starred={a.starred} label={a.company} onToggle={() => act(() => updateApplications([a.id], { starred: !a.starred }))} />
                    </td>
                    <td className="px-2 py-2 font-medium"><Link to={`/applications/${a.id}`} className="underline-offset-2 hover:underline">{a.company}</Link></td>
                    <td className="px-2 py-2">{a.job_title ?? '—'}</td>
                    <td className="px-2 py-2"><StatusBadge status={a.status} /></td>
                    <td className="px-2 py-2">{a.platform}</td>
                    <td className="px-2 py-2 whitespace-nowrap">{formatDate(a.applied_at)}</td>
                    <td className="px-2 py-2 whitespace-nowrap">{formatDate(lastChange(a))}</td>
                    <td className="px-2 py-1">
                      {mail && (
                        <a href={gmailLink(mail, gmailEmail)} target="_blank" rel="noreferrer" title={GMAIL_LINK_TITLE}
                          aria-label={`Open the latest email about ${a.company} in Gmail`}
                          className="inline-flex rounded-md p-1.5 text-muted hover:bg-bg hover:text-ink"><MailIcon /></a>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {rows.length > shown && <Button variant="outline" className="mt-3" onClick={() => setShown(shown + PAGE)}>Show more ({rows.length - shown} left)</Button>}
        </div>
      )}
    </>
  )
}
