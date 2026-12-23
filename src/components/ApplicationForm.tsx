import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { addPlatform, APP_COLUMNS, check, formatDate, message, STATUSES, statusLabel, type Application, type Platform } from '../lib/data'
import { findSameJob } from '../lib/merge'
import { supabase } from '../lib/supabase'
import PlatformSelect, { isNewPlatform } from './PlatformSelect'
import { Alert, Button, Field, Input, Select, Textarea } from './ui'

const localDay = (iso?: string | null) => {
  const d = iso ? new Date(iso) : new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export default function ApplicationForm({ initial, platforms, existing = [], fromEmail = false, onSaved, onClose }: {
  initial: Partial<Application>
  platforms: Platform[]
  /** When adding: the applications already there, to warn about the same job. */
  existing?: Application[]
  /** Adding from an email in Needs review. */
  fromEmail?: boolean
  onSaved: (app: Application) => Promise<void> | void
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [platform, setPlatform] = useState(initial.platform ?? 'Other')
  const [same, setSame] = useState<Application[]>([])
  const addAnyway = useRef(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { dialog.current?.showModal() }, [])

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const get = (name: string) => String(form.get(name) ?? '').trim() || null
    const url = get('job_url')
    if (url && !/^https?:\/\//i.test(url)) return setError('The job link must start with http:// or https://')
    const day = get('applied_at')!
    const values = {
      company: get('company'), job_title: get('job_title'), platform: platform.trim() || 'Other', status: get('status'),
      // Keep the exact original time unless the day was changed.
      applied_at: initial.applied_at && day === localDay(initial.applied_at) ? initial.applied_at : new Date(`${day}T12:00:00`).toISOString(),
      location: get('location'), work_mode: get('work_mode'), job_url: url, requisition_id: get('requisition_id'),
      recruiter_name: get('recruiter_name'), recruiter_email: get('recruiter_email'),
      next_action_date: get('next_action_date'), notes: get('notes'), needs_review: false,
    }
    const matches = initial.id ? [] : findSameJob(existing, values.company ?? '', values.job_title)
    const separate = addAnyway.current
    addAnyway.current = false
    if (matches.length && !separate) return setSame(matches)
    setBusy(true)
    setError('')
    try {
      if (isNewPlatform(platforms, values.platform)) await addPlatform(values.platform)
      const table = supabase.from('applications')
      const query = initial.id ? table.update(values).eq('id', initial.id) : table.insert(values)
      const app = check(await query.select(APP_COLUMNS).single()) as Application
      if (matches.length) {
        // "Add anyway" means keep both. Before onSaved, which checks for duplicates and would merge them.
        const { error: failed } = await supabase.rpc('keep_both', { p_app: app.id, p_others: matches.map((m) => m.id) })
        if (failed) {
          await supabase.from('applications').delete().eq('id', app.id) // so trying again doesn't add it twice
          throw new Error('Could not add it as a separate application. Please try again.')
        }
      }
      await onSaved(app)
      onClose()
    } catch (err) {
      setError(message(err))
      setBusy(false)
    }
  }

  return (
    <dialog ref={dialog} onClose={onClose} aria-labelledby="form-title"
      className="w-full max-w-2xl rounded-lg border border-line bg-surface p-5 text-ink">
      <form onSubmit={submit} onChange={() => { setSame([]); addAnyway.current = false }} className="space-y-4">
        <h2 id="form-title" className="text-lg font-semibold">{initial.id ? 'Edit application' : 'Add application'}</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Company *"><Input name="company" required maxLength={200} defaultValue={initial.company ?? ''} /></Field>
          <Field label="Job title"><Input name="job_title" maxLength={300} defaultValue={initial.job_title ?? ''} /></Field>
          <Field label="Applied through">
            <PlatformSelect platforms={platforms} value={platform} onChange={setPlatform} />
          </Field>
          <Field label="Status">
            <Select name="status" defaultValue={initial.status ?? 'applied'}>
              {STATUSES.map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}
            </Select>
          </Field>
          <Field label="Applied on *"><Input name="applied_at" type="date" required defaultValue={localDay(initial.applied_at)} /></Field>
          <Field label="Next action date"><Input name="next_action_date" type="date" defaultValue={initial.next_action_date ?? ''} /></Field>
          <Field label="Location"><Input name="location" maxLength={200} defaultValue={initial.location ?? ''} /></Field>
          <Field label="Work mode">
            <Select name="work_mode" defaultValue={initial.work_mode ?? ''}>
              <option value="">Unknown</option><option value="remote">Remote</option>
              <option value="hybrid">Hybrid</option><option value="onsite">On-site</option>
            </Select>
          </Field>
          <Field label="Job link"><Input name="job_url" type="url" maxLength={2000} defaultValue={initial.job_url ?? ''} /></Field>
          <Field label="Requisition ID"><Input name="requisition_id" maxLength={100} defaultValue={initial.requisition_id ?? ''} /></Field>
          <Field label="Recruiter name"><Input name="recruiter_name" maxLength={200} defaultValue={initial.recruiter_name ?? ''} /></Field>
          <Field label="Recruiter email"><Input name="recruiter_email" type="email" maxLength={320} defaultValue={initial.recruiter_email ?? ''} /></Field>
        </div>
        <Field label="Notes"><Textarea name="notes" rows={3} maxLength={10000} defaultValue={initial.notes ?? ''} /></Field>
        {error && <Alert>{error}</Alert>}
        {same.length > 0 && (
          <Alert tone="warn">
            <p className="font-medium">You already have {same.length === 1 ? 'an application' : `${same.length} applications`} for this job:</p>
            <ul className="my-2 space-y-1">
              {same.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center gap-2">
                  <span>{a.company} · {a.job_title ?? 'Unknown title'} · {a.platform} · {statusLabel(a.status)} · applied {formatDate(a.applied_at)}</span>
                  <Link to={`/applications/${a.id}`} className="font-medium underline">Open this one</Link>
                </li>
              ))}
            </ul>
            <p className="mb-2">
              {fromEmail && 'To add this email to it, cancel and use "Attach to existing". '}
              If you add it anyway, both are kept as separate applications, and you won't be asked about them again.
            </p>
            <Button variant="outline" onClick={(e) => { addAnyway.current = true; e.currentTarget.form?.requestSubmit() }}>Add anyway</Button>
          </Alert>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => dialog.current?.close()}>Cancel</Button>
          <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button>
        </div>
      </form>
    </dialog>
  )
}
