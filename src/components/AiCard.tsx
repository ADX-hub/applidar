import { useState, type FormEvent } from 'react'
import { PROVIDER_INFO, PROVIDERS, type ProviderName } from '../../supabase/functions/_shared/providers.ts'
import type { Integrations } from '../lib/data'
import { callFunction } from '../lib/supabase'
import { Alert, Button, Card, Field, Input, Select } from './ui'

export type Note = { tone: 'ok' | 'warn' | 'error'; text: string }
export type Act = (fn: () => Promise<Note | void>) => Promise<void>

const Source = ({ href }: { href: string }) => (
  <a href={href} target="_blank" rel="noreferrer" className="underline">Source</a>
)

/** The badge, what happens to the emails, and the limits, each with a link to the provider's own page. */
export function ProviderFacts({ provider }: { provider: ProviderName }) {
  const p = PROVIDER_INFO[provider]
  return (
    <Alert tone={p.tone}>
      <p className="font-medium">{p.badge}</p>
      <p className="mt-1">{p.privacy} <Source href={p.source} /></p>
      <p className="mt-1">{p.limits} <Source href={p.limitsSource} /></p>
    </Alert>
  )
}

/** The user's own AI key: provider, key, model. */
export default function AiCard({ ai, busy, act, reload }: { ai: Integrations['ai']; busy: boolean; act: Act; reload: () => Promise<void> }) {
  const [provider, setProvider] = useState<ProviderName>('groq')
  const [key, setKey] = useState('')
  const [models, setModels] = useState<string[]>([])
  const [model, setModel] = useState('')
  const resetKey = () => { setKey(''); setModels([]); setModel('') }

  const submitKey = (e: FormEvent) => {
    e.preventDefault()
    void act(async () => {
      if (!models.length) {
        const r = await callFunction<{ models: string[]; suggested: string }>('ai-key', { action: 'models', provider, key })
        if (!r.models.length) throw new Error('This key has no usable models.')
        setModels(r.models)
        setModel(r.suggested)
        return { tone: 'ok', text: `Key works. JobTrail will use ${r.suggested}. Click "Test and save" to finish.` }
      }
      await callFunction('ai-key', { action: 'save', provider, key, model })
      resetKey()
      await reload()
      return { tone: 'ok', text: 'AI key tested, encrypted and saved. Emails waiting for review will be retried on the next sync.' }
    })
  }

  return (
    <Card title="AI (optional)">
      <div className="space-y-4 text-sm">
        <p className="text-muted">Reads job emails the built-in rules can't. Without AI, those go to "Needs review" and everything else works the same.</p>
        {ai ? (
          <div className="flex flex-wrap items-center gap-3">
            <span>{PROVIDER_INFO[ai.provider].label} · {ai.model} · key ending in {ai.last4}</span>
            <Button variant="danger" disabled={busy} onClick={() => act(async () => {
              await callFunction('ai-key', { action: 'delete' })
              await reload()
              return { tone: 'ok', text: 'AI key deleted.' }
            })}>Delete key</Button>
          </div>
        ) : <p>Current choice: <strong>None</strong></p>}
        <form onSubmit={submitKey} className="space-y-3 border-t border-line pt-4" autoComplete="off">
          <Field label={ai ? 'Replace with' : 'Provider'}>
            <Select value={provider} onChange={(e) => { setProvider(e.target.value as ProviderName); resetKey() }}>
              {(['Free', 'Paid'] as const).map((group) => (
                <optgroup key={group} label={group}>
                  {PROVIDERS.filter((id) => PROVIDER_INFO[id].group === group)
                    .map((id) => <option key={id} value={id}>{PROVIDER_INFO[id].label}</option>)}
                </optgroup>
              ))}
            </Select>
          </Field>
          <ProviderFacts provider={provider} />
          <Field label="API key">
            <Input type="password" required minLength={20} autoComplete="off" value={key}
              onChange={(e) => { setKey(e.target.value); setModels([]); setModel('') }} />
          </Field>
          {models.length > 0 && (
            <details>
              <summary className="cursor-pointer select-none">Advanced: model ({model})</summary>
              <div className="mt-2">
                <Field label="Small, cheap models are usually enough for reading short emails">
                  <Select required value={model} onChange={(e) => setModel(e.target.value)}>
                    {models.map((m) => <option key={m}>{m}</option>)}
                  </Select>
                </Field>
              </div>
            </details>
          )}
          <Button type="submit" disabled={busy}>{busy ? 'Please wait…' : models.length ? 'Test and save' : 'Check key'}</Button>
        </form>
      </div>
    </Card>
  )
}
