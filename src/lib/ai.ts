import { estimate, plural } from '../../supabase/functions/_shared/providers.ts'
import { check, updateMessages, type Integrations } from './data'
import { callFunction, supabase } from './supabase'

export type AiMode = 'unclear' | 'fill' | 'check'
export const AI_MODES: { id: AiMode; label: string; text: string }[] = [
  { id: 'unclear', label: 'Only unclear emails', text: "Only emails the built-in rules can't read are sent to the AI. The least data and the fewest requests." },
  { id: 'fill', label: 'Also fill gaps', text: 'Also sends the emails of applications with a missing job title or platform, or an unclear result. Fills only what is empty or unclear, never anything you typed.' },
  { id: 'check', label: 'Check everything (suggestions)', text: 'Lets the AI re-read the emails behind all applications when you start it. Where it disagrees you get a suggested change to accept or reject; nothing changes by itself.' },
]

/** Sends emails in Needs review to the AI again. They stay listed until it has answered. */
export async function askAgain(ids: string[], onSlice: () => Promise<void>) {
  await updateMessages(ids, 'pending')
  for (;;) {
    const r = await callFunction<SyncResult>('sync', {})
    await onSlice()
    if (r.needsReconnect) throw new Error('Reconnect Gmail to continue.')
    if (r.warning) throw new Error(r.warning)
    if (r.remaining === 0 || r.processed === 0) return
  }
}

export interface SyncResult {
  processed: number
  matched: number
  remaining: number
  filled: number
  suggested: number
  needsReconnect: boolean
  warning: string | null
}

export const loadCheckSize = async () => check(await supabase.rpc('ai_check_size')) as number

/** Emails still waiting in a running "check everything", and how many it started with. */
export async function loadCheckProgress() {
  const [left, profile] = await Promise.all([
    supabase.from('processed_messages').select('gmail_message_id', { count: 'exact', head: true }).eq('ai_task', 'check'),
    supabase.from('profiles').select('ai_check_total').single(),
  ])
  check(left)
  const total = (check(profile) as { ai_check_total: number | null }).ai_check_total ?? 0
  return { left: left.count ?? 0, total: Math.max(total, left.count ?? 0) }
}

/** Asks first, with the estimate. False: nothing to do or the user said no. */
export async function confirmCheck(ai: NonNullable<Integrations['ai']>) {
  const n = await loadCheckSize()
  if (!n) throw new Error('There are no emails to check yet. Sync Gmail first.')
  return window.confirm(`${estimate(n, ai.provider)}\n\nNothing changes by itself: you get suggestions to accept or reject.`)
}

/** Runs "check everything" slice by slice until done or paused. The queue is stored, so later syncs continue it. */
export async function runCheck(start: boolean, onSlice: () => Promise<void>): Promise<{ tone: 'ok' | 'warn'; text: string }> {
  let suggested = 0
  for (let first = start; ; first = false) {
    const r = await callFunction<SyncResult>('sync', { mode: 'check', start: first })
    suggested += r.suggested
    await onSlice()
    const { left } = await loadCheckProgress()
    const found = `${plural(suggested, 'suggested change')} found.`
    if (r.needsReconnect || r.warning) return { tone: 'warn', text: `${found} ${r.warning ?? 'Reconnect Gmail to continue.'}` }
    if (!left) return { tone: 'ok', text: `All emails checked. ${found}` }
    if (!r.processed) return { tone: 'warn', text: `${found} ${plural(left, 'email')} left; the check continues on the next sync.` }
  }
}
