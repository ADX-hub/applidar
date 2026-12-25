import { useQuery } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import {
  addPlatform, check, formatDate, message, restoreApplications, type Application, type Platform,
} from '../lib/data'
import { Q, refresh, type Profile } from '../lib/store'
import { supabase } from '../lib/supabase'
import { Alert, Button, Card, Field, Input, ListSkeleton, Select } from './ui'

type Note = { tone: 'ok' | 'error'; text: string } | null
const DAY = 86_400_000
/** This computer's time zone. Browsers still use the old name for India. */
const HERE = Intl.DateTimeFormat().resolvedOptions().timeZone.replace('Asia/Calcutta', 'Asia/Kolkata')

/** Runs a change, reloads what it touched, and shows the outcome in the card. */
function useAction(after: () => Promise<void>) {
  const [note, setNote] = useState<Note>(null)
  const [busy, setBusy] = useState(false)
  const run = async (fn: () => Promise<string | void>) => {
    setBusy(true)
    setNote(null)
    try {
      const text = await fn()
      await after()
      if (text) setNote({ tone: 'ok', text })
    } catch (e) { setNote({ tone: 'error', text: message(e) }) }
    setBusy(false)
  }
  return { note, busy, run }
}

/** Add, rename, hide and delete the platforms offered under "Applied through". */
export function PlatformsCard() {
  const platforms = useQuery(Q.platforms).data ?? []
  const usage = new Map<string, number>()
  for (const a of useQuery(Q.apps).data ?? []) usage.set(a.platform.toLowerCase(), (usage.get(a.platform.toLowerCase()) ?? 0) + 1)
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null)
  const [deleting, setDeleting] = useState<{ platform: Platform; to: string } | null>(null)
  const { note, busy, run } = useAction(() => refresh('platforms', 'apps', 'app', 'pairs', 'counts'))

  const add = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const form = e.currentTarget
    const name = String(new FormData(form).get('name')).trim()
    if (!name) return
    void run(async () => {
      if (platforms.some((p) => p.name.toLowerCase() === name.toLowerCase())) throw new Error(`${name} is already in the list.`)
      await addPlatform(name)
      form.reset()
      return `${name} added.`
    })
  }
  const used = (p: Platform) => usage.get(p.name.toLowerCase()) ?? 0
  const isOther = (p: Platform) => p.name.toLowerCase() === 'other'

  return (
    <Card title="Platforms">
      <div className="space-y-3 text-sm">
        <p className="text-muted">
          The list under "Applied through". Renaming changes every application that uses the name, and emails found
          under the old name get the new one. Platforms found in emails that aren't in your list are added and marked new.
        </p>
        {note && <Alert tone={note.tone}>{note.text}</Alert>}
        <ul className="divide-y divide-line">
          {platforms.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-2 py-2">
              {renaming?.id === p.id ? (
                <form className="flex flex-1 gap-2" onSubmit={(e) => {
                  e.preventDefault()
                  const name = renaming.name.trim()
                  if (!name || name === p.name) return setRenaming(null)
                  void run(async () => {
                    if (platforms.some((o) => o.id !== p.id && o.name.toLowerCase() === name.toLowerCase())) {
                      throw new Error(`${name} already exists. Delete ${p.name} and move its applications there instead.`)
                    }
                    check(await supabase.rpc('rename_platform', { p_id: p.id, p_name: name }))
                    setRenaming(null)
                    return `Renamed to ${name}.`
                  })
                }}>
                  <Input aria-label={`New name for ${p.name}`} required maxLength={50} autoFocus value={renaming.name}
                    onChange={(e) => setRenaming({ id: p.id, name: e.target.value })} />
                  <Button type="submit" disabled={busy}>Save</Button>
                  <Button variant="outline" onClick={() => setRenaming(null)}>Cancel</Button>
                </form>
              ) : (
                <>
                  <span className={p.hidden ? 'text-muted line-through' : 'font-medium'}>{p.name}</span>
                  {p.is_new && <span className="rounded-full bg-accent px-2 py-0.5 text-xs text-white">new</span>}
                  <span className="text-muted">{used(p)} application{used(p) === 1 ? '' : 's'}</span>
                  <span className="ml-auto flex flex-wrap gap-2">
                    {p.is_new && <Button variant="outline" disabled={busy} onClick={() => run(async () => {
                      check(await supabase.from('platforms').update({ is_new: false }).eq('id', p.id))
                    })}>Keep</Button>}
                    {!isOther(p) && <Button variant="outline" disabled={busy} onClick={() => setRenaming({ id: p.id, name: p.name })}>Rename</Button>}
                    <Button variant="outline" disabled={busy} onClick={() => run(async () => {
                      check(await supabase.from('platforms').update({ hidden: !p.hidden }).eq('id', p.id))
                    })}>{p.hidden ? 'Show' : 'Hide'}</Button>
                    {!isOther(p) && <Button variant="danger" disabled={busy} onClick={() => setDeleting({ platform: p, to: 'Other' })}>Delete</Button>}
                  </span>
                </>
              )}
              {deleting?.platform.id === p.id && (
                <div className="flex w-full flex-wrap items-end gap-2 rounded-md border border-red-600 p-2">
                  {used(p) > 0 ? (
                    <Field label={`Move its ${used(p)} application${used(p) === 1 ? '' : 's'} to`}>
                      <Select value={deleting.to} onChange={(e) => setDeleting({ platform: p, to: e.target.value })}>
                        {platforms.filter((o) => o.id !== p.id).map((o) => <option key={o.id}>{o.name}</option>)}
                      </Select>
                    </Field>
                  ) : <span>No application uses {p.name}.</span>}
                  <Button variant="danger" disabled={busy} onClick={() => run(async () => {
                    check(await supabase.rpc('delete_platform', { p_id: p.id, p_move_to: deleting.to }))
                    setDeleting(null)
                    return used(p) ? `${p.name} deleted; its applications now use ${deleting.to}.` : `${p.name} deleted.`
                  })}>Delete {p.name}</Button>
                  <Button variant="outline" onClick={() => setDeleting(null)}>Cancel</Button>
                </div>
              )}
            </li>
          ))}
        </ul>
        <form onSubmit={add} className="flex gap-2 border-t border-line pt-3">
          <Input name="name" aria-label="New platform" placeholder="Add a platform…" maxLength={50} />
          <Button type="submit" variant="outline" disabled={busy}>Add</Button>
        </form>
      </div>
    </Card>
  )
}

/** Auto-merge of exact duplicates and the number of days before "No response". */
export function TrackingCard() {
  const values = useQuery(Q.profile).data
  const [typed, setDays] = useState<string | null>(null)
  const days = typed ?? String(values?.no_response_days ?? 30)
  const { note, busy, run } = useAction(() => refresh('profile'))
  const save = (patch: Partial<Profile>) => run(async () => {
    check(await supabase.from('profiles').update(patch).eq('user_id', values!.user_id))
    if (patch.auto_merge) {
      const merged = check(await supabase.rpc('check_duplicates')) as number
      void refresh()
      return `Saved. ${merged} exact duplicate${merged === 1 ? '' : 's'} merged.`
    }
    return 'Saved.'
  })
  if (!values) return <Card title="Duplicates, follow-ups and times"><ListSkeleton rows={4} /></Card>
  return (
    <Card title="Duplicates, follow-ups and times">
      <div className="space-y-4 text-sm">
        {note && <Alert tone={note.tone}>{note.text}</Alert>}
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-1" checked={values.auto_merge} disabled={busy}
            onChange={(e) => save({ auto_merge: e.target.checked })} />
          <span>
            <span className="font-medium">Auto-merge exact matches</span><br />
            <span className="text-muted">Same company, job title and platform (or one platform unknown) become one application
              automatically. When off, they go to <Link to="/duplicates" className="underline">Possible duplicates</Link> too.</span>
          </span>
        </label>
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => {
          e.preventDefault()
          const n = Number(days)
          if (!Number.isInteger(n) || n < 7 || n > 365) return
          void save({ no_response_days: n })
        }}>
          <Field label='Mark "No response" after this many days without an email (7 to 365)'>
            <Input type="number" min={7} max={365} required className="w-28!" value={days} onChange={(e) => setDays(e.target.value)} />
          </Field>
          <Button type="submit" variant="outline" disabled={busy || Number(days) === values.no_response_days}>Save</Button>
        </form>
        <p className="text-muted">Checked after every sync and once a day. Only applications still at Applied, whose status you didn't set yourself.</p>
        <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
          <p className="flex-1 basis-60"><span className="font-medium">Time zone: {values.time_zone}</span><br />
            <span className="text-muted">Used for deadlines in emails that don't name a time zone.</span></p>
          {values.time_zone !== HERE && <Button variant="outline" disabled={busy} onClick={() => save({ time_zone: HERE })}>Use {HERE}</Button>}
        </div>
      </div>
    </Card>
  )
}

/** Deleted applications, restorable for 30 days. */
export function RecentlyDeletedCard() {
  const apps = useQuery(Q.deleted).data
  const { note, busy, run } = useAction(() => refresh('deleted', 'apps', 'app', 'pairs', 'counts'))
  const left = (a: Application) => Math.max(0, 30 - Math.floor((Date.now() - Date.parse(a.deleted_at!)) / DAY))
  return (
    <Card title="Recently deleted">
      <div className="space-y-3 text-sm">
        <p className="text-muted">Deleted applications stay here for 30 days, then are removed for good. Their emails are never imported again, also not by a re-scan.</p>
        {note && <Alert tone={note.tone}>{note.text}</Alert>}
        {!apps ? <ListSkeleton rows={2} /> : apps.length === 0 ? <p className="text-muted">Nothing here.</p> : (
          <>
            <Button variant="outline" disabled={busy} onClick={() => run(async () => {
              await restoreApplications(apps.map((a) => a.id))
              return `${apps.length} restored.`
            })}>Restore all ({apps.length})</Button>
            <ol className="divide-y divide-line">
              {apps.map((a, i) => (
                <li key={a.id} className="flex flex-wrap items-center gap-2 py-2">
                  <span className="w-6 text-muted tabular-nums">{i + 1}</span>
                  <Link to={`/applications/${a.id}`} className="font-medium underline">{a.company}</Link>
                  <span className="text-muted">{a.job_title ?? 'Unknown title'} · {a.platform} · deleted {formatDate(a.deleted_at)} · {left(a)} days left</span>
                  <Button variant="outline" className="ml-auto" disabled={busy} onClick={() => run(async () => {
                    await restoreApplications([a.id])
                    return `${a.company} restored.`
                  })}>Restore</Button>
                </li>
              ))}
            </ol>
          </>
        )}
      </div>
    </Card>
  )
}
