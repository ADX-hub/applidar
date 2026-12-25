import { useQuery } from '@tanstack/react-query'
import { useCallback, useState } from 'react'
import AiCard, { type Note } from '../components/AiCard'
import AiModeCard from '../components/AiModeCard'
import KeyGuides from '../components/KeyGuides'
import SyncSummary from '../components/SyncSummary'
import { PlatformsCard, RecentlyDeletedCard, TrackingCard } from '../components/SettingsSections'
import { Alert, Button, Card, Field, ListSkeleton, Select } from '../components/ui'
import { confirmCheck, runCheck, type SyncResult } from '../lib/ai'
import { check, message } from '../lib/data'
import { connectGmail } from '../lib/google'
import { Q, queryClient, refresh, type Profile } from '../lib/store'
import { callFunction, supabase } from '../lib/supabase'

export default function Settings() {
  const integrations = useQuery(Q.integrations)
  const profile = useQuery(Q.profile)
  const data = integrations.data
  const days = profile.data?.initial_sync_days ?? 90
  const mode = profile.data?.ai_mode ?? 'unclear'
  const setProfile = (patch: Partial<Profile>) => queryClient.setQueryData(Q.profile.queryKey, (p) => p && { ...p, ...patch })
  const [thenCheck, setThenCheck] = useState(false)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<Note | null>(null)

  const act = useCallback(async (fn: () => Promise<Note | void>) => {
    setBusy(true)
    setNote(null)
    try { setNote((await fn()) ?? null) } catch (e) { setNote({ tone: 'error', text: message(e) }) }
    setBusy(false)
  }, [])

  const canCheck = mode === 'check' && !!data?.ai
  const rescan = () => act(async () => {
    const withCheck = canCheck && thenCheck
    if (withCheck && !(await confirmCheck(data!.ai!))) return
    let processed = 0
    let matched = 0
    for (let first = true; ; first = false) {
      const r = await callFunction<SyncResult>('sync', { mode: 'rescan', start: first })
      void refresh()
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
    await refresh('integrations')
    return revoked ? { tone: 'ok', text: 'Gmail disconnected and access revoked.' }
      : { tone: 'warn', text: 'Gmail disconnected here, but Google did not confirm. Remove JobTrail at myaccount.google.com/permissions too.' }
  })

  const failed = integrations.error ?? profile.error
  if (!data) {
    return failed ? <Alert>{message(failed)}</Alert> : (
      <div className="max-w-2xl space-y-5">
        <h1 className="text-xl font-semibold">Settings</h1>
        <Card title="Gmail"><ListSkeleton rows={4} /></Card>
        <Card title="AI (optional)"><ListSkeleton rows={6} /></Card>
      </div>
    )
  }
  return (
    <div className="max-w-2xl space-y-5">
      <h1 className="text-xl font-semibold">Settings</h1>
      {note && <Alert tone={note.tone}>{note.text}</Alert>}
      <SyncSummary />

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
              <Select value={days} disabled={busy || !profile.data} onChange={(e) => {
                const n = Number(e.target.value)
                void act(async () => {
                  check(await supabase.from('profiles').update({ initial_sync_days: n }).eq('user_id', profile.data?.user_id ?? ''))
                  setProfile({ initial_sync_days: n })
                })
              }}>
                {[30, 90, 180, 365].map((d) => <option key={d} value={d}>{d} days</option>)}
              </Select>
            </Field>
          )}
        </div>
      </Card>

      <AiCard ai={data.ai} busy={busy} act={act} reload={() => refresh('integrations')} />
      <KeyGuides />
      <AiModeCard ai={data.ai} mode={mode} setMode={(m) => setProfile({ ai_mode: m })} userId={profile.data?.user_id} busy={busy} act={act} />

      <TrackingCard />
      <PlatformsCard />
      <RecentlyDeletedCard />
    </div>
  )
}
