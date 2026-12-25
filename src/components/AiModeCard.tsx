import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { AI_MODES, confirmCheck, loadCheckProgress, runCheck, type AiMode } from '../lib/ai'
import { check, type Integrations } from '../lib/data'
import { refresh, useCounts, withCount } from '../lib/store'
import { supabase } from '../lib/supabase'
import type { Act } from './AiCard'
import { Button, Card } from './ui'

/** "What should AI do?", and for "Check everything" the button and its progress. */
export default function AiModeCard({ ai, mode, setMode, userId, busy, act }: {
  ai: Integrations['ai']; mode: AiMode; setMode: (m: AiMode) => void; userId?: string; busy: boolean; act: Act
}) {
  const { suggestions } = useCounts()
  const [progress, setProgress] = useState({ left: 0, total: 0 })
  const reload = useCallback(async () => {
    setProgress(await loadCheckProgress())
    void refresh('suggestions', 'counts', 'reports')
  }, [])
  // busy: also after a re-scan that ended with a check
  useEffect(() => { if (mode === 'check' && !busy) loadCheckProgress().then(setProgress, () => {}) }, [mode, busy])

  const choose = (m: AiMode) => act(async () => {
    check(await supabase.from('profiles').update({ ai_mode: m }).eq('user_id', userId ?? ''))
    setMode(m)
  })
  const start = (fresh: boolean) => act(async () => {
    if (fresh && !(await confirmCheck(ai!))) return
    return runCheck(fresh, reload)
  })
  const { left, total } = progress

  return (
    <Card title="What should AI do?">
      <div className="space-y-4 text-sm">
        {!ai && <p className="text-muted">Used once you add an AI key. Without one, JobTrail works with its built-in rules only.</p>}
        <fieldset className="space-y-3" disabled={busy || !userId}>
          <legend className="sr-only">What should AI do?</legend>
          {AI_MODES.map((m) => (
            <label key={m.id} className="flex items-start gap-3">
              <input type="radio" name="ai-mode" className="mt-1" checked={mode === m.id} onChange={() => choose(m.id)} />
              <span><span className="font-medium">{m.label}</span><span className="block text-muted">{m.text}</span></span>
            </label>
          ))}
        </fieldset>
        {mode === 'check' && ai && (
          <div className="space-y-3 border-t border-line pt-4">
            {left > 0 && (
              <div className="space-y-1">
                <label htmlFor="ai-check">{total - left} of {total} emails checked</label>
                <progress id="ai-check" className="block w-full" value={total - left} max={total} />
                <p className="text-muted">Every sync continues the check, also the automatic ones. You can leave this page. Choosing another option above stops it.</p>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-3">
              {left > 0
                ? <Button disabled={busy} onClick={() => start(false)}>{busy ? 'Please wait…' : 'Continue now'}</Button>
                : <Button disabled={busy} onClick={() => start(true)}>{busy ? 'Please wait…' : 'Check all applications with AI'}</Button>}
              <Link to="/suggestions" className="underline">{withCount('Suggested changes', suggestions)}</Link>
            </div>
          </div>
        )}
      </div>
    </Card>
  )
}
