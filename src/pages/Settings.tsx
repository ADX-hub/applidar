import { useCallback, useEffect, useState } from 'react'
import AiCard, { type Note } from '../components/AiCard'
import AiModeCard from '../components/AiModeCard'
import KeyGuides from '../components/KeyGuides'
import SyncSummary from '../components/SyncSummary'
import { PlatformsCard, RecentlyDeletedCard, TrackingCard } from '../components/SettingsSections'
import { Alert, Button, Card, Field, Select } from '../components/ui'
import { confirmCheck, runCheck, type AiMode, type SyncResult } from '../lib/ai'
import { check, loadIntegrations, message, type Integrations } from '../lib/data'
import { connectGmail } from '../lib/google'
import { callFunction, supabase } from '../lib/supabase'

export default function Settings() {
  const [data, setData] = useState<Integrations | null>(null)
  const [days, setDays] = useState(90)
  const [mode, setMode] = useState<AiMode>('unclear')
  const [thenCheck, setThenCheck] = useState(false)
  const [busy, setBusy] = useState(false)
  const [slices, setSlices] = useState(0)
  const [note, setNote] = useState<Note | null>(null)

  const load = useCallback(async () => {
    const [i, p] = await Promise.all([loadIntegrations(), supabase.from('profiles').select('initial_sync_days, ai_mode').single()])
    setData(i)
    const profile = check(p) as { initial_sync_days: number; ai_mode: AiMode }
    setDays(profile.initial_sync_days)
    setMode(profile.ai_mode)
  }, [])
  const act = useCallback(async (fn: () => Promise<Note | void>) => {
    setBusy(true)
    setNote(null)
    try { setNote((await fn()) ?? null) } catch (e) { setNote({ tone: 'error', text: message(e) }) }
    setBusy(false)
  }, [])
  useEffect(() => { void act(load) }, [act, load])

  const canCheck = mode === 'check' && !!data?.ai
  const rescan = () => act(async () => {
    const withCheck = canCheck && thenCheck
    if (withCheck && !(await confirmCheck(data!.ai!))) return
    let processed = 0
    let matched = 0
    for (let first = true; ; first = false) {
      const r = await callFunction<SyncResult>('sync', { mode: 'rescan', start: first })
      setSlices((n) => n + 1)
      processed += r.processed
      matched += r.matched
      const summary = `Re-scan: ${processed} emails read again, ${matched} applications updated.`
      if (r.needsReconnect || r.warning) return { tone: 'warn', text: `${summary} ${r.warning ?? ''}` }
      if (r.remaining === 0 || r.processed === 0) {
        if (withCheck) {
          setNote({ tone: 'ok', text: `${summary} Now checking with AI…` })
          const checked = await runCheck(true, async () => {})
          return { ...checked, text: `${summary} ${checked.text}` }
        }
        return { tone: 'ok', text: `${summary} Anything that no longer looks like an application is marked "Needs review"; nothing was deleted.` }
      }
      setNote({ tone: 'ok', text: `${summary} ${r.remaining} to go…` })
    }
  })

  const disconnect = () => act(async () => {
    const { revoked } = await callFunction<{ revoked: boolean }>('google-oauth', { action: 'disconnect' })
    await load()
    return revoked ? { tone: 'ok', text: 'Gmail disconnected and access revoked.' }
      : { tone: 'warn', text: 'Gmail disconnected here, but Google did not confirm. Remove JobTrail at myaccount.google.com/permissions too.' }
  })

  if (!data) return note ? <Alert tone={note.tone}>{note.text}</Alert> : <p className="text-muted">Loading…</p>
  return (
    <div className="max-w-2xl space-y-5">
      <h1 className="text-xl font-semibold">Settings</h1>
      {note && <Alert tone={note.tone}>{note.text}</Alert>}
      <SyncSummary version={`${slices} ${busy}`} />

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
              {canCheck && (
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={thenCheck} disabled={busy} onChange={(e) => setThenCheck(e.target.checked)} />
                  Then check everything with AI (suggestions only)
                </label>
              )}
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

      <AiCard ai={data.ai} busy={busy} act={act} reload={load} />
      <KeyGuides />
      <AiModeCard ai={data.ai} mode={mode} setMode={setMode} busy={busy} act={act} />

      <TrackingCard />
      <PlatformsCard />
      <RecentlyDeletedCard />
    </div>
  )
}
