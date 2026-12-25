import type { PGlite } from '@electric-sql/pglite'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { createDemoClient } from '../src/lib/demo'
import type { Application, ReviewMessage } from '../src/lib/data'
import { A, as, B, createDb } from './db.ts'

// Speed: one request for all counts, and changes that show at once and are undone when saving fails. Invented names.

vi.mock('../src/lib/supabase', () => ({ supabase: createDemoClient(), demo: true }))
const store = await import('../src/lib/store')
const { queryClient, Q, change, saveApps, patchApps, trashApps } = store
const { supabase } = await import('../src/lib/supabase')

describe('my_counts', () => {
  let db: PGlite
  beforeEach(async () => { db = await createDb() })
  const counts = async (user: string) =>
    ((await as(db, 'authenticated', user, 'select public.my_counts() as c'))[0] as { c: Record<string, number> }).c

  test('counts only the rows of the caller, without deleted ones', async () => {
    await db.query(`insert into applications (user_id, company, starred, needs_review, deleted_at) values
      ($1, 'Juniper Works', true, false, null), ($1, 'Otter Labs', false, true, null), ($1, 'Gone Ltd', true, true, now()), ($2, 'Other User Co', true, true, null)`, [A, B])
    await db.query(`insert into processed_messages (user_id, gmail_message_id, result, review_reason, ai_ignored) values
      ($1, 'a', 'needs_review', 'ai_no_status', false), ($1, 'b', 'pending_ai', 'ai_limit_day', false), ($1, 'c', 'ignored', null, true),
      ($1, 'd', 'ignored', null, false), ($2, 'e', 'needs_review', 'ai_no_status', false)`, [A, B])
    expect(await counts(A)).toEqual({ applications: 2, flagged: 1, starred: 1, emails: 2, ignored: 1, duplicates: 0, suggestions: 0 })
    expect(await counts(B)).toMatchObject({ applications: 1, emails: 1, ignored: 0 })
  })

  test('is closed without a login', async () => {
    await expect(as(db, 'anon', null, 'select public.my_counts()')).rejects.toThrow(/permission denied/)
  })
})

describe('changes on screen', () => {
  const apps = () => queryClient.getQueryData(Q.apps.queryKey)!
  const one = (id: string) => apps().find((a) => a.id === id)
  const failing = () => Promise.reject(new Error('Could not save.'))
  let first: Application
  beforeEach(async () => {
    queryClient.clear()
    store.setNotice(null)
    await Promise.all([queryClient.fetchQuery(Q.apps), queryClient.fetchQuery(Q.pairs), queryClient.fetchQuery(Q.review)])
    first = apps()[0]
  })

  test('a star shows before it is saved, and is saved', async () => {
    const saved = saveApps([first.id], { starred: !first.starred })
    expect(one(first.id)!.starred).toBe(!first.starred)
    expect(await saved).toBe(true)
    const { data } = await supabase.from('applications').select('*').eq('id', first.id).single()
    expect((data as Application).starred).toBe(!first.starred)
  })

  test('a failed save brings the old state back', async () => {
    const before = structuredClone(apps())
    const result = change(() => patchApps([first.id], { status: 'offer', notes: 'x' }), failing, ['apps'])
    expect(one(first.id)).toMatchObject({ status: 'offer', status_manual: true })
    expect(await result).toBe(false)
    expect(apps()).toEqual(before)
  })

  test('when one of two changes fails, the other one stays', async () => {
    const [x, y] = apps()
    let fail!: () => void
    const bad = change(() => patchApps([x.id], { platform: 'Nowhere' }), () => new Promise((_ok, no) => { fail = () => no(new Error('no')) }))
    const good = saveApps([y.id], { platform: 'Referral' })
    fail()
    await Promise.all([bad, good])
    await vi.waitFor(async () => {
      const list = await queryClient.fetchQuery(Q.apps)
      expect(list.find((a) => a.id === x.id)!.platform).toBe(x.platform)
      expect(list.find((a) => a.id === y.id)!.platform).toBe('Referral')
    })
  })

  test('a load that began before the change does not bring the old state back', async () => {
    const slow = queryClient.fetchQuery({ ...Q.apps, staleTime: 0 }).catch(() => {})
    const saved = saveApps([first.id], { starred: !first.starred })
    await Promise.all([slow, saved])
    expect(one(first.id)!.starred).toBe(!first.starred)
  })

  test('a deleted application leaves the list and its duplicate pair', async () => {
    const pair = queryClient.getQueryData(Q.pairs.queryKey)![0]
    const done = trashApps([pair.app_a])
    expect(one(pair.app_a)).toBeUndefined()
    expect(queryClient.getQueryData(Q.pairs.queryKey)).toEqual([])
    await done
  })

  test('handled emails leave Needs review', () => {
    const id = queryClient.getQueryData<ReviewMessage[]>(Q.review.queryKey)![0].gmail_message_id
    store.dropEmails([id])
    expect(queryClient.getQueryData<ReviewMessage[]>(Q.review.queryKey)!.some((m) => m.gmail_message_id === id)).toBe(false)
  })
})
