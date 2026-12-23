import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { PlatformsCard, RecentlyDeletedCard, TrackingCard } from '../components/SettingsSections'
import { Alert, Button, Card, Field, Input, Select } from '../components/ui'
import { check, loadIntegrations, message, type Integrations } from '../lib/data'
import { connectGmail } from '../lib/google'
import { callFunction, supabase } from '../lib/supabase'

const PROVIDERS: Record<string, string> = { gemini: 'Google Gemini', anthropic: 'Anthropic Claude', openai: 'OpenAI' }
const NOTES: Record<string, string> = {
  gemini: 'On the free tier, Google may use what you send to improve its products. That would include the text of your unclear job emails. The paid tier does not do this.',
  anthropic: 'Pay-as-you-go. A Claude Pro subscription does not include API access; the API key is separate.',
  openai: 'Pay-as-you-go. ChatGPT Free or Plus does not include API access; the API key is separate.',
}

export default function Settings() {
  const [data, setData] = useState<Integrations | null>(null)
  const [days, setDays] = useState(90)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ tone: 'ok' | 'error' | 'warn'; text: string } | null>(null)
  const [provider, setProvider] = useState('gemini')
  const [key, setKey] = useState('')
  const [models, setModels] = useState<string[]>([])
  const [model, setModel] = useState('')

  const load = useCallback(async () => {
    const [i, p] = await Promise.all([loadIntegrations(), supabase.from('profiles').select('initial_sync_days').single()])
    setData(i)
    setDays((check(p) as { initial_sync_days: number }).initial_sync_days)
  }, [])
  const act = useCallback(async (fn: () => Promise<{ tone: 'ok' | 'warn'; text: string } | void>) => {
    setBusy(true)
    setNote(null)
    try { setNote((await fn()) ?? null) } catch (e) { setNote({ tone: 'error', text: message(e) }) }
    setBusy(false)
  }, [])
  useEffect(() => { void act(load) }, [act, load])

  const rescan = () => act(async () => {
    let processed = 0
    let matched = 0
    for (let first = true; ; first = false) {
      const r = await callFunction<{ processed: number; matched: number; remaining: number; warning: string | null; needsReconnect: boolean }>(
        'sync', { mode: 'rescan', start: first })
      processed += r.processed
      matched += r.matched
      const summary = `Re-scan: ${processed} emails read again, ${matched} applications updated.`
      if (r.needsReconnect || r.warning) return { tone: 'warn', text: `${summary} ${r.warning ?? ''}` }
      if (r.remaining === 0 || r.processed === 0) {
        return { tone: 'ok', text: `${summary} Anything that no longer looks like an application is marked "Needs review"; nothing was deleted.` }
      }
      setNote({ tone: 'ok', text: `${summary} ${r.remaining} to go…` })
    }
  })

  const resetKey = () => { setKey(''); setModels([]); setModel('') }
  const disconnect = () => act(async () => {
    const { revoked } = await callFunction<{ revoked: boolean }>('google-oauth', { action: 'disconnect' })
    await load()
    return revoked ? { tone: 'ok', text: 'Gmail disconnected and access revoked.' }
      : { tone: 'warn', text: 'Gmail disconnected here, but Google did not confirm. Remove JobTrail at myaccount.google.com/permissions too.' }
  })
  const submitKey = (e: FormEvent) => {
    e.preventDefault()
    void act(async () => {
      if (!models.length) {
        const r = await callFunction<{ models: string[] }>('ai-key', { action: 'models', provider, key })
        if (!r.models.length) throw new Error('This key has no usable models.')
        setModels(r.models)
        return { tone: 'ok', text: 'Key works. Now choose a model.' }
      }
      await callFunction('ai-key', { action: 'save', provider, key, model })
      resetKey()
      await load()
      return { tone: 'ok', text: 'AI key tested, encrypted and saved. Emails waiting for review will be retried on the next sync.' }
    })
  }

  if (!data) return note ? <Alert tone={note.tone}>{note.text}</Alert> : <p className="text-muted">Loading…</p>
  return (
    <div className="max-w-2xl space-y-5">
      <h1 className="text-xl font-semibold">Settings</h1>
      {note && <Alert tone={note.tone}>{note.text}</Alert>}

      <Card title="Gmail">
        <div className="space-y-3 text-sm">
          <p className="text-muted">Read-only access. JobTrail opens only emails that look job-related and never stores their text.</p>
          {data.google ? (
            <div className="flex flex-wrap items-center gap-3">
              <span>{data.google.email} · {data.google.status === 'active' ? 'connected' : 'access expired'}</span>
              {data.google.status !== 'active' && <Button disabled={busy} onClick={() => act(connectGmail)}>Reconnect Gmail</Button>}
              <Button variant="danger" disabled={busy} onClick={disconnect}>Disconnect</Button>
            </div>
          ) : <Button disabled={busy} onClick={() => act(connectGmail)}>Connect Gmail</Button>}
          {data.google?.status === 'active' && data.google.last_synced_at && (
            <div className="space-y-2 border-t border-line pt-3">
              <p className="text-muted">
                Read the emails already imported again with the latest rules (and AI, if set up). Only fields you haven't
                edited are corrected. Nothing is duplicated or deleted, and emails you've deleted in Gmail are skipped.
              </p>
              <Button variant="outline" disabled={busy} onClick={rescan}>{busy ? 'Please wait…' : 'Re-scan with latest rules'}</Button>
            </div>
          )}
          {!data.google?.last_synced_at && (
            <Field label="How far back should the first sync look?">
              <Select value={days} disabled={busy} onChange={(e) => {
                const n = Number(e.target.value)
                void act(async () => {
                  const { data: auth } = await supabase.auth.getSession()
                  check(await supabase.from('profiles').update({ initial_sync_days: n }).eq('user_id', auth.session?.user.id ?? ''))
                  setDays(n)
                })
              }}>
                {[30, 90, 180, 365].map((d) => <option key={d} value={d}>{d} days</option>)}
              </Select>
            </Field>
          )}
        </div>
      </Card>

      <Card title="AI (optional)">
        <div className="space-y-4 text-sm">
          <p className="text-muted">Used only for emails the built-in rules can't read. Without AI, those go to "Needs review".</p>
          {data.ai ? (
            <div className="flex flex-wrap items-center gap-3">
              <span>{PROVIDERS[data.ai.provider]} · {data.ai.model} · key ending in {data.ai.last4}</span>
              <Button variant="danger" disabled={busy} onClick={() => act(async () => {
                await callFunction('ai-key', { action: 'delete' })
                await load()
                return { tone: 'ok', text: 'AI key deleted.' }
              })}>Delete key</Button>
            </div>
          ) : <p>Current choice: <strong>None</strong></p>}
          <form onSubmit={submitKey} className="space-y-3 border-t border-line pt-4" autoComplete="off">
            <Field label={data.ai ? 'Replace with' : 'Provider'}>
              <Select value={provider} onChange={(e) => { setProvider(e.target.value); resetKey() }}>
                {Object.entries(PROVIDERS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </Select>
            </Field>
            <Alert tone={provider === 'gemini' ? 'warn' : 'ok'}>{NOTES[provider]}</Alert>
            <Field label="API key">
              <Input type="password" required minLength={20} autoComplete="off" value={key}
                onChange={(e) => { setKey(e.target.value); setModels([]); setModel('') }} />
            </Field>
            {models.length > 0 && (
              <Field label="Model (small, cheap ones such as Flash, Haiku or mini are usually enough)">
                <Select required value={model} onChange={(e) => setModel(e.target.value)}>
                  <option value="">Choose a model…</option>{models.map((m) => <option key={m}>{m}</option>)}
                </Select>
              </Field>
            )}
            <Button type="submit" disabled={busy}>{busy ? 'Please wait…' : models.length ? 'Test and save' : 'Check key'}</Button>
          </form>
        </div>
      </Card>

      <TrackingCard />
      <PlatformsCard />
      <RecentlyDeletedCard />
    </div>
  )
}
