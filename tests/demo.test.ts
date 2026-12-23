import { describe, expect, it } from 'vitest'
import { createDemoClient } from '../src/lib/demo'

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

  it('refuses Gmail actions with a readable error', async () => {
    const { error } = await createDemoClient().functions.invoke('google-oauth', { body: { action: 'start' } })
    const body = await (error as unknown as { context: Response }).context.json()
    expect(body.error).toMatch(/demo/i)
  })
})
