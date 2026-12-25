import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDemoClient } from '../src/lib/demo'
import { findDeadlines } from '../supabase/functions/_shared/deadlines.ts'

type App = { id: string; company: string; status: string; status_at: string; applied_at: string }

describe('demo client', () => {
  it('lists sample applications newest first, with paging', async () => {
    const db = createDemoClient()
    const { data } = await db.from('applications').select('*').order('applied_at', { ascending: false }).range(0, 4)
    const rows = data as App[]
    expect(rows).toHaveLength(5)
    expect(rows[0].applied_at >= rows[1].applied_at).toBe(true)
  })

  it('inserts, updates and deletes in memory', async () => {
    const db = createDemoClient()
    const { data: created } = await db.from('applications').insert({ company: 'Test Co', status: 'applied' }).select('*').single()
    const id = (created as App).id
    const { data: updated } = await db.from('applications').update({ status: 'interview' }).eq('id', id).select('*').single()
    expect((updated as App).status).toBe('interview')
    await db.from('applications').delete().eq('id', id)
    const { data: gone } = await db.from('applications').select('*').eq('id', id).maybeSingle()
    expect(gone).toBeNull()
  })

  it('keeps each client separate and returns copies', async () => {
    const a = createDemoClient()
    const { data } = await a.from('applications').select('*')
    ;(data as App[])[0].company = 'changed'
    const { data: again } = await a.from('applications').select('*')
    expect((again as App[]).some((r) => r.company === 'changed')).toBe(false)
  })

  it('suggested changes: accept applies, reject does not', async () => {
    const db = createDemoClient()
    const open = async () => (await db.from('ai_suggestions').select('*').eq('status', 'open')).data as Record<string, string>[]
    const [a, b] = await open()
    await db.rpc('resolve_suggestions', { p_ids: [a.id], p_accept: true })
    await db.rpc('resolve_suggestions', { p_ids: [b.id], p_accept: false })
    const app = (await db.from('applications').select('*').eq('id', a.application_id).single()).data as Record<string, string>
    expect(app[a.field]).toBe(a.suggested_value)
    expect(app[b.field]).not.toBe(b.suggested_value)
    expect(await open()).toHaveLength(1)
  })

  it('shows a normal finished sync, and nothing waiting for AI', async () => {
    const db = createDemoClient()
    const runs = (await db.from('sync_runs').select('*').order('started_at', { ascending: false })).data as { status: string; error_message: null; summary: Record<string, number> }[]
    expect(runs[0]).toMatchObject({ status: 'success', error_message: null, summary: { waiting_ai: 0, remaining: 0 } })
    const mails = (await db.from('processed_messages').select('*')).data as { result: string }[]
    expect(mails.map((m) => m.result)).not.toContain('pending_ai')
  })

  it('refuses Gmail actions with a readable error', async () => {
    const { error } = await createDemoClient().functions.invoke('google-oauth', { body: { action: 'start' } })
    const body = await (error as unknown as { context: Response }).context.json()
    expect(body.error).toMatch(/demo/i)
  })
})

describe('demo deadlines', () => {
  const TZ = process.env.TZ
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetModules(); if (TZ === undefined) delete process.env.TZ; else process.env.TZ = TZ })
  type Line = Record<string, string>

  // Every hour of a week, so every weekday and both sides of midnight in India and elsewhere.
  it.each(['Asia/Kolkata', 'America/Los_Angeles', 'Pacific/Kiritimati', 'UTC'])('match their quoted text for a visitor in %s', async (zone) => {
    process.env.TZ = zone
    vi.stubGlobal('window', { location: { search: '?demo' } })
    vi.stubGlobal('sessionStorage', { getItem: () => '1', setItem() {} })
    vi.resetModules()
    const { formatDateTime } = await import('../src/lib/data')
    const { calendarLink } = await import('../src/lib/deadlines')
    vi.useFakeTimers({ toFake: ['Date'] })
    for (let h = 0; h < 168; h++) {
      const now = Date.UTC(2026, 11, 28, h, 29, 30)
      vi.setSystemTime(now)
      const db = createDemoClient()
      const deadlines = (await db.from('deadlines').select('*')).data as Line[]
      const events = (await db.from('application_events').select('*')).data as Line[]
      expect(deadlines.map((d) => Date.parse(d.due_at) > now)).toEqual([true, true, false])
      for (const d of deadlines) {
        // Read by the app itself, an email with these words gives this very time.
        const sent = new Date(events.find((e) => e.gmail_message_id === d.gmail_message_id)!.event_at)
        expect(sent.getTime()).toBeLessThan(now)
        const text = d.kind === 'interview' ? `Your interview is ${d.phrase}.` : `Please complete the assessment ${d.phrase}.`
        const found = findDeadlines({ from: 'a@example.com', subject: 'Next step', text, links: [] }, sent, d.kind as 'interview')
        expect(found.map((f) => f.due.toISOString()), `${text} sent ${sent.toISOString()}`).toEqual([d.due_at])
        const named = /(\w{3})\w*day, (\d+:00) (PM) IST/.exec(d.phrase)
        if (named) expect(formatDateTime(d.due_at)).toMatch(new RegExp(`^${named[1]}.*${named[2]}\\s${named[3]}\\sIST$`, 'i'))
      }
      expect(calendarLink(deadlines[0] as never, 'X', 'demo@example.com')).not.toMatch(/mail\.google|authuser/)
    }
  })
})
