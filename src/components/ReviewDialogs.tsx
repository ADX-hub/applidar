import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { check, message, setMessageResult, STATUSES, statusLabel, type Application, type ReviewMessage } from '../lib/data'
import { change, dropEmails, patchApps } from '../lib/store'
import { supabase } from '../lib/supabase'
import { Alert, Button, Field, Input, Select } from './ui'

function Dialog({ title, children, onClose }: { title: string; children: (close: () => void) => ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current?.showModal() }, [])
  return (
    <dialog ref={ref} onClose={onClose} aria-label={title} className="w-full max-w-lg rounded-lg border border-line bg-surface p-5 text-ink">
      <h2 className="mb-4 text-lg font-semibold">{title}</h2>
      {children(() => ref.current?.close())}
    </dialog>
  )
}

/** Links a reviewed email to an application the user already has, optionally setting its new status. */
export function AttachDialog({ email, apps, onClose }: {
  email: ReviewMessage; apps: Application[]; onClose: () => void
}) {
  const guess = email.company_guess?.toLowerCase()
  const sorted = [...apps].sort((a, b) =>
    Number(b.company.toLowerCase() === guess) - Number(a.company.toLowerCase() === guess) || a.company.localeCompare(b.company))

  function submit(e: FormEvent<HTMLFormElement>, close: () => void) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const appId = String(form.get('application'))
    const status = String(form.get('status'))
    close()
    void change(() => {
      dropEmails([email.gmail_message_id])
      if (status) patchApps([appId], { status: status as Application['status'], needs_review: false })
    }, async () => {
      check(await supabase.from('application_events').insert({
        application_id: appId, event_type: 'note', details: 'Email attached by you from Needs review',
        event_at: email.received_at ?? undefined, gmail_message_id: email.gmail_message_id,
        gmail_thread_id: email.gmail_thread_id, rfc822_message_id: email.rfc822_message_id,
      }))
      if (status) check(await supabase.from('applications').update({ status, needs_review: false }).eq('id', appId))
      await setMessageResult(email.gmail_message_id, 'job_related')
    }, ['apps', 'app', 'events', 'latest', 'review', 'counts'])
  }

  return (
    <Dialog title="Attach to an existing application" onClose={onClose}>
      {(close) => (
        <form onSubmit={(e) => submit(e, close)} className="space-y-4">
          <Field label="Application">
            <Select name="application" required>
              {sorted.map((a) => <option key={a.id} value={a.id}>{a.company}{a.job_title ? ` · ${a.job_title}` : ''}</option>)}
            </Select>
          </Field>
          <Field label="This email means">
            <Select name="status" defaultValue="">
              <option value="">No status change, just keep it in the history</option>
              {STATUSES.map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}
            </Select>
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={close}>Cancel</Button>
            <Button type="submit" disabled={!apps.length}>Attach</Button>
          </div>
        </form>
      )}
    </Dialog>
  )
}

const SENDER = /^[a-z0-9._%+-]+(@[a-z0-9.-]+)?$/

/** Ignores one email, and optionally every future email from this sender (with this text in the subject). */
export function IgnoreDialog({ email, onClose }: { email: ReviewMessage; onClose: () => void }) {
  const [always, setAlways] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent<HTMLFormElement>, close: () => void) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    setBusy(true)
    setError('')
    try {
      if (always) {
        const sender = String(form.get('sender')).trim().toLowerCase()
        const subject = String(form.get('subject')).trim()
        if (!SENDER.test(sender)) throw new Error('Enter a sender address (name@example.com) or a domain (example.com).')
        if (/["\\]/.test(subject)) throw new Error('The subject text cannot contain quotes or backslashes.')
        check(await supabase.from('ignore_rules').insert({ sender, subject_contains: subject || null }))
      }
      close()
      void change(() => dropEmails([email.gmail_message_id]), () => setMessageResult(email.gmail_message_id, 'ignored'), ['review', 'counts'])
    } catch (err) {
      setError(message(err))
      setBusy(false)
    }
  }

  return (
    <Dialog title="Ignore this email" onClose={onClose}>
      {(close) => (
        <form onSubmit={(e) => submit(e, close)} className="space-y-4 text-sm">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={always} onChange={(e) => setAlways(e.target.checked)} />
            Always ignore emails like this
          </label>
          {always && (
            <>
              <Field label="From (address or domain)">
                <Input name="sender" required defaultValue={email.sender_domain ?? ''} maxLength={320} />
              </Field>
              <Field label="Subject contains (optional, check it with Open in Gmail)">
                <Input name="subject" maxLength={200} placeholder="for example: jobs for you" />
              </Field>
              <p className="text-muted">
                Without subject text, every email from this sender is ignored, including real application updates.
                Job boards send both, so add subject text for them.
              </p>
            </>
          )}
          {error && <Alert>{error}</Alert>}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={close}>Cancel</Button>
            <Button type="submit" disabled={busy}>Ignore</Button>
          </div>
        </form>
      )}
    </Dialog>
  )
}
