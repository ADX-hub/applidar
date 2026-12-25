import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import {
  addPlatform, check, formatDate, loadEvents, message, STATUSES, statusLabel, trashApplications,
  type AppEvent, type Application, type DuplicatePair, type Platform,
} from '../lib/data'
import { lastChange, mergeDefaults } from '../lib/merge'
import { supabase } from '../lib/supabase'
import EventList from './EventList'
import PlatformSelect, { isNewPlatform } from './PlatformSelect'
import StatusBadge from './StatusBadge'
import { Alert, Button, Field, Input, Select } from './ui'

type Pair = { pair: DuplicatePair; keep: Application; other: Application }

const localDay = (iso: string) => {
  const d = new Date(iso)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Possible duplicates, both sides next to each other: merge, keep both, or delete one. */
export default function DuplicatesList({ pairs, apps, platforms, act, reload }: {
  pairs: DuplicatePair[]
  apps: Application[]
  platforms: Platform[]
  act: (fn: () => Promise<unknown>) => Promise<void>
  reload: () => Promise<void>
}) {
  const [events, setEvents] = useState<Map<string, AppEvent[]>>(new Map())
  const [merging, setMerging] = useState<Pair | null>(null)
  const byId = new Map(apps.map((a) => [a.id, a]))
  // The earlier application is kept; the other one's events move to it.
  const rows: Pair[] = pairs.flatMap((pair) => {
    const a = byId.get(pair.app_a)
    const b = byId.get(pair.app_b)
    if (!a || !b) return []
    const [keep, other] = a.applied_at <= b.applied_at ? [a, b] : [b, a]
    return [{ pair, keep, other }]
  })
  const ids = rows.flatMap((r) => [r.keep.id, r.other.id]).join(',')

  useEffect(() => {
    if (!ids) return
    loadEvents(ids.split(',')).then((all) => {
      const map = new Map<string, AppEvent[]>()
      for (const e of all) map.set(e.application_id, [...(map.get(e.application_id) ?? []), e])
      setEvents(map)
    }).catch(() => {}) // the list still works without the history
  }, [ids])

  if (!rows.length) return <p className="py-6 text-center text-muted">No possible duplicates.</p>

  const side = (a: Application, label: string) => (
    <div className="min-w-0 flex-1 space-y-2 rounded-md border border-line p-3">
      <p className="text-xs text-muted">{label}</p>
      <p><Link to={`/applications/${a.id}`} className="font-medium underline">{a.company}</Link></p>
      <p>{a.job_title ?? 'Unknown title'}</p>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
        <dt className="text-muted">Platform</dt><dd>{a.platform}</dd>
        <dt className="text-muted">Status</dt><dd><StatusBadge status={a.status} /></dd>
        <dt className="text-muted">Applied</dt><dd>{formatDate(a.applied_at)}</dd>
        <dt className="text-muted">Last change</dt><dd>{formatDate(lastChange(a))}</dd>
      </dl>
      <EventList events={events.get(a.id) ?? []} compact />
    </div>
  )

  return (
    <>
      <ol className="space-y-4">
        {rows.map((r, i) => (
          <li key={`${r.pair.app_a}:${r.pair.app_b}`} className="space-y-3">
            <p className="text-sm"><span className="font-medium tabular-nums">{i + 1}.</span> <span className="text-muted">{r.pair.reason}</span></p>
            <div className="flex flex-col gap-3 sm:flex-row">{side(r.keep, 'Earlier')}{side(r.other, 'Later')}</div>
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => setMerging(r)}>Merge…</Button>
              <Button variant="outline" onClick={() => act(async () => check(await supabase.from('duplicate_pairs')
                .update({ status: 'kept_both' }).eq('app_a', r.pair.app_a).eq('app_b', r.pair.app_b)))}>Keep both</Button>
              {([['earlier', r.keep], ['later', r.other]] as const).map(([which, a]) => (
                <Button key={which} variant="danger" onClick={() => {
                  if (window.confirm(`Delete the ${which} one (${a.company}, ${a.platform}, ${formatDate(a.applied_at)})?\n\nIt goes to Recently deleted, where you can restore it for 30 days.`)) {
                    void act(() => trashApplications([a.id]))
                  }
                }}>Delete {which}</Button>
              ))}
            </div>
          </li>
        ))}
      </ol>
      {merging && <MergeDialog pair={merging} platforms={platforms} onDone={reload} onClose={() => setMerging(null)} />}
    </>
  )
}

function MergeDialog({ pair, platforms, onDone, onClose }: {
  pair: Pair; platforms: Platform[]; onDone: () => Promise<void>; onClose: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current?.showModal() }, [])
  const { keep, other } = pair
  const defaults = mergeDefaults(keep, other)
  const [v, setV] = useState({ ...defaults, applied_day: localDay(defaults.applied_at) })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const set = (k: keyof typeof v) => (value: string) => setV((s) => ({ ...s, [k]: value }))
  const choices = (a: string | null, b: string | null, apply: (x: string) => void) => {
    const opts = [...new Set([a, b].filter((x): x is string => !!x))]
    return opts.length > 1 && (
      <span className="flex flex-wrap gap-1 text-xs">
        {opts.map((o) => <button key={o} type="button" className="rounded border border-line px-1.5 py-0.5 hover:bg-bg" onClick={() => apply(o)}>{o}</button>)}
      </span>
    )
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const platform = v.platform.trim() || 'Other'
      if (isNewPlatform(platforms, platform)) await addPlatform(platform)
      const applied_at = v.applied_day === localDay(defaults.applied_at) ? defaults.applied_at : new Date(`${v.applied_day}T12:00:00`).toISOString()
      // Values equal to the automatic merge are not counted as your edits; changed ones are.
      const fields = { company: v.company.trim(), job_title: v.job_title.trim(), platform, status: v.status, applied_at }
      check(await supabase.rpc('merge_applications', { p_keep: keep.id, p_drop: other.id, p_fields: fields }))
      await onDone()
      ref.current?.close()
    } catch (err) {
      setError(message(err))
      setBusy(false)
    }
  }

  return (
    <dialog ref={ref} onClose={onClose} aria-label="Merge applications" className="w-full max-w-lg rounded-lg border border-line bg-surface p-5 text-ink">
      <form onSubmit={submit} className="space-y-4 text-sm">
        <h2 className="text-lg font-semibold">Merge into one application</h2>
        <p className="text-muted">The history of both is kept. Pick or edit what the merged application shows.</p>
        <Field label="Company">
          <Input required maxLength={200} value={v.company} onChange={(e) => set('company')(e.target.value)} />
        </Field>
        {choices(keep.company, other.company, set('company'))}
        <Field label="Job title">
          <Input maxLength={300} value={v.job_title} onChange={(e) => set('job_title')(e.target.value)} />
        </Field>
        {choices(keep.job_title, other.job_title, set('job_title'))}
        <div className="space-y-1">
          <span className="text-muted">Applied through</span>
          <PlatformSelect platforms={platforms} value={v.platform} onChange={set('platform')} />
          {choices(keep.platform, other.platform, set('platform'))}
        </div>
        <Field label="Status (default: the latest)">
          <Select value={v.status} onChange={(e) => set('status')(e.target.value)}>
            {STATUSES.map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}
          </Select>
        </Field>
        <Field label="Applied on (default: the earlier date)">
          <Input type="date" required value={v.applied_day} onChange={(e) => set('applied_day')(e.target.value)} />
        </Field>
        {error && <Alert>{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => ref.current?.close()}>Cancel</Button>
          <Button type="submit" disabled={busy}>{busy ? 'Merging…' : 'Merge'}</Button>
        </div>
      </form>
    </dialog>
  )
}
