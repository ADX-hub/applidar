import type { PGlite } from '@electric-sql/pglite'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { AiError, buildInput, getAdapter, retryDelay } from '../supabase/functions/_shared/ai.ts'
import { GUIDES } from '../src/lib/guides.ts'
import { encrypt } from '../supabase/functions/_shared/crypto.ts'
import { parseAiOutput, type Email } from '../supabase/functions/_shared/extraction.ts'
import { estimate, isAllowedModel, PROVIDER_INFO, PROVIDERS, suggestModel, type ProviderName } from '../supabase/functions/_shared/providers.ts'
import { syncUser } from '../supabase/functions/_shared/sync.ts'
import { fakeAdmin } from './admin.ts'
import { A, as, createDb } from './db.ts'
import * as f from './fixtures.ts'

// Feedback round 3: providers, AI modes. All names are invented; no request leaves this machine (fetch is replaced).

const MASTER = btoa('0123456789abcdef0123456789abcdef')
const ENV: Record<string, string> = { TOKEN_ENCRYPTION_KEY: MASTER, GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' }
vi.stubGlobal('Deno', { env: { get: (n: string) => ENV[n] } })
afterEach(() => { vi.restoreAllMocks() })

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers })
const answer = (o: object = {}) => JSON.stringify({
  is_job_related: true, event_type: 'acknowledged', company: null, job_title: null, location: null, work_mode: null,
  requisition_id: null, recruiter_name: null, recruiter_email: null, evidence: null, confidence: 0.9, ...o,
})
const chat = (content: string, finish_reason = 'stop') => ({ choices: [{ finish_reason, message: { content } }] })
const mockFetch = (fn: (url: string, body: Record<string, unknown> | null, init: RequestInit) => Response | Promise<Response>) =>
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) =>
    fn(String(url), typeof init?.body === 'string' ? JSON.parse(init.body) : null, init ?? {}))
const failure = (p: Promise<unknown>) => p.then(() => { throw new Error('expected an error') }, (e) => e as AiError)

const SAMPLE: Email = { from: 'Example Corp <jobs@example.com>', subject: 'Application received', links: [],
  text: 'Hello, we received your application for the Data Analyst position at Example Corp.' }
const INPUT = buildInput(SAMPLE, new Date('2026-12-20'))
const NEW = [['groq', 'https://api.groq.com/openai/v1'], ['mistral', 'https://api.mistral.ai/v1'], ['openrouter', 'https://openrouter.ai/api/v1']] as const

describe('1 providers', () => {
  test('every provider has facts with an https source on its own site, and a default model', () => {
    for (const p of PROVIDERS) {
      const i = PROVIDER_INFO[p]
      expect([i.source, i.limitsSource].every((u) => u.startsWith('https://')), p).toBe(true)
      expect(i.badge.includes(i.group), p).toBe(true)
      expect(i.defaultModels.length, p).toBeGreaterThan(0)
    }
    expect(suggestModel('groq', ['openai/gpt-oss-20b', 'openai/gpt-oss-120b'])).toBe('openai/gpt-oss-120b')
    expect(suggestModel('openai', ['gpt-9'])).toBe('gpt-9')
  })

  test.each(NEW)('%s: success', async (name, base) => {
    const calls = mockFetch((url, body, init) => {
      expect(url).toBe(`${base}/chat/completions`)
      expect((init.headers as Record<string, string>).authorization).toBe('Bearer test-key')
      expect(body).toMatchObject({ model: 'm', response_format: { type: 'json_schema', json_schema: { strict: true } } })
      expect(body).not.toHaveProperty('tools')
      return json(chat(answer({ company: 'Example Corp', job_title: 'Data Analyst' })))
    })
    const out = parseAiOutput(await getAdapter(name).generate('test-key', 'm', INPUT), SAMPLE)
    expect(out).toMatchObject({ kind: 'match', data: { company: 'Example Corp', job_title: 'Data Analyst' } })
    expect(calls).toHaveBeenCalledTimes(1)
  })

  test.each(NEW)('%s: invalid key, no credit, limits', async (name) => {
    const g = () => getAdapter(name).generate('k', 'm', INPUT)
    mockFetch(() => json({ error: { message: 'Invalid API Key' } }, 401))
    expect(await failure(g())).toMatchObject({ kind: 'auth' })
    mockFetch(() => json({ code: 2314 }, 402))
    expect(await failure(g())).toMatchObject({ kind: 'billing' })
    mockFetch(() => json({ error: { message: 'tokens per minute (TPM)' } }, 429, { 'retry-after': '7' }))
    expect(await failure(g())).toMatchObject({ kind: 'rate_limit', retryAfterMs: 7500 })
    mockFetch(() => json({ error: { message: 'tokens per day (TPD)' } }, 429, { 'retry-after': '30' }))
    expect(await failure(g())).toMatchObject({ kind: 'rate_limit', retryAfterMs: null })
  })

  test.each(NEW)('%s: malformed output is rejected', async (name) => {
    const read = async () => parseAiOutput(await getAdapter(name).generate('k', 'm', INPUT), SAMPLE).kind
    for (const bad of ['not json', '{}', answer({ company: 'Example Corp', extra: 1 }), answer({ company: 'Example Corp', event_type: 'hired' })]) {
      mockFetch(() => json(chat(bad)))
      expect(await read()).toBe('invalid')
    }
    mockFetch(() => json(chat(answer({ company: 'Example Corp' }), 'length'))) // cut off
    expect(await read()).toBe('invalid')
    mockFetch(() => json({ error: { code: 'json_validate_failed' } }, 400)) // Groq: this email only
    expect(await read()).toBe('invalid')
  })

  test('limits: Gemini per minute and per day, OpenRouter reset time, busy free host', () => {
    const h = (o = {}) => new Headers(o)
    expect(retryDelay(h(), '{"quotaId":"GenerateRequestsPerMinutePerProjectPerModel-FreeTier","retryDelay": "34.2s"}')).toBe(34_700)
    expect(retryDelay(h(), '{"quotaId":"GenerateRequestsPerDayPerProjectPerModel-FreeTier","retryDelay": "34s"}')).toBeNull()
    expect(retryDelay(h({ 'x-ratelimit-reset': '1000020000' }), 'free-models-per-min', 1_000_000_000)).toBe(20_500)
    expect(retryDelay(h({ 'x-ratelimit-reset': '1000020000' }), 'free-models-per-day', 1_000_000_000)).toBeNull()
    expect(retryDelay(h({ 'retry-after': '7200' }), '')).toBeNull()
    expect(retryDelay(h(), 'model is temporarily rate-limited upstream')).toBe(15_500)
    expect(retryDelay(h(), '')).toBeNull()
  })

  test('OpenRouter: only free models, only hosts that do not keep data, and the key is really checked', async () => {
    mockFetch((_u, body) => {
      expect(body).toMatchObject({ provider: { data_collection: 'deny', require_parameters: true } })
      return json(chat('{}'))
    })
    await getAdapter('openrouter').generate('k', 'openrouter/free', INPUT)
    const ok = { supported_parameters: ['structured_outputs'], architecture: { output_modalities: ['text'] } }
    mockFetch((url) => (url.endsWith('/key') ? json({ data: {} }) : json({ data: [
      { id: 'a/one:free', ...ok }, { id: 'a/paid', ...ok }, { id: 'a/no-schema:free', ...ok, supported_parameters: [] },
    ] })))
    expect(await getAdapter('openrouter').listModels('k')).toEqual(['openrouter/free', 'a/one:free'])
    mockFetch((url) => (url.endsWith('/key') ? json({}, 401) : json({ data: [] })))
    expect(await failure(getAdapter('openrouter').listModels('k'))).toMatchObject({ kind: 'auth' })
    expect(isAllowedModel('openrouter', 'a/paid')).toBe(false)
    expect(isAllowedModel('openrouter', 'a/one:free')).toBe(true)
  })

  test('Groq and Mistral list only models that fit', async () => {
    mockFetch(() => json({ data: [{ id: 'whisper-large-v3' }, { id: 'openai/gpt-oss-20b' }, { id: 'openai/gpt-oss-safeguard-20b' }] }))
    expect(await getAdapter('groq').listModels('k')).toEqual(['openai/gpt-oss-20b'])
    mockFetch(() => json({ data: [{ id: 'mistral-embed' }, { id: 'mistral-small-latest', capabilities: { completion_chat: true } }, { id: 'voxtral-mini' }] }))
    expect(await getAdapter('mistral').listModels('k')).toEqual(['mistral-small-latest'])
  })
})

// ---------- Whole syncs: real migrations, fake Gmail and AI ----------
let db: PGlite
beforeEach(async () => { db = await createDb() })

const b64url = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, '-').replace(/\//g, '_')
type Mail = { id: string; email: Email; at?: string; thread?: string }
type AiReply = (input: { email: { from: string; subject: string; body: string } }) => Response
/** Stands in for Google and the AI provider. Returns the subjects the AI was sent. */
function world(mails: Mail[], ai: AiReply = () => { throw new Error('AI must not be called') }) {
  const sent: string[] = []
  mockFetch((url, body) => {
    if (url.startsWith('https://oauth2.googleapis.com/')) return json({ access_token: 't', scope: '' })
    if (url.includes('/messages?')) return json({ messages: mails.map((m) => ({ id: m.id, threadId: m.thread ?? `t-${m.id}` })) })
    const mail = mails.find((m) => url.includes(`/messages/${m.id}?`))
    if (mail) {
      return json({ id: mail.id, threadId: mail.thread ?? `t-${mail.id}`, internalDate: String(Date.parse(mail.at ?? '2026-12-20T10:00:00Z')), payload: {
        mimeType: 'text/plain', body: { data: b64url(mail.email.text) },
        headers: [{ name: 'From', value: mail.email.from }, { name: 'Subject', value: mail.email.subject }] } })
    }
    if (url.startsWith('https://gmail.googleapis.com/')) return json({}, 404)
    const input = JSON.parse((body!.messages as { content: string }[])[1].content)
    sent.push(input.email.subject)
    return ai(input)
  })
  return sent
}
async function connect(provider: ProviderName | null = 'groq') {
  await db.query(`insert into google_connections (user_id, google_email, refresh_token_enc, scopes) values ($1, 'a@example.com', $2, 's')`,
    [A, await encrypt('refresh', MASTER, A, 'google')])
  if (provider) {
    await db.query(`insert into ai_credentials (user_id, provider, api_key_enc, last4, model) values ($1, $2, $3, 'abcd', 'test-model')`,
      [A, provider, await encrypt('key', MASTER, A, `ai:${provider}`)])
  }
}
const run = (opts: Parameters<typeof syncUser>[4] = {}, trigger: 'manual' | 'scheduled' = 'manual') =>
  syncUser(fakeAdmin(db), A, trigger, Date.now() + 40_000, opts)
/** Skips the two-minute pause between Gmail listings. */
const later = () => db.query(`update google_connections set last_listed_at = now() - interval '1 hour'`)
const ledger = async () => Object.fromEntries((await db.query<{ gmail_message_id: string; result: string }>(
  'select gmail_message_id, result from processed_messages order by 1')).rows.map((r) => [r.gmail_message_id, r.result]))
type App = { id: string; company: string; job_title: string | null; platform: string; status: string; location: string | null
  needs_review: boolean; user_edited: string[]; status_manual: boolean }
const apps = async () => (await db.query<App>('select * from applications order by applied_at, company')).rows

const unclear = (n: number): Email => ({ from: `Team <hello@unclear${n}.example>`, subject: `About your candidature ${n}`, links: [],
  text: `Dear candidate, a note on your candidature with Unclear${n} Works for the Analyst role.` })

describe('1 rate limits during a sync', () => {
  test('daily limit: AI stops, unclear emails wait, the rest of the sync goes on, and the next sync continues', async () => {
    await connect()
    const mails = [{ id: 'm1', email: unclear(1) }, { id: 'm2', email: unclear(2) }, { id: 'm3', email: f.naukri }]
    const sent = world(mails, () => json({ error: { message: 'requests per day (RPD)' } }, 429, { 'retry-after': '3000' }))
    const r = await run()
    expect(sent).toHaveLength(1) // stopped after the first refusal
    expect(r).toMatchObject({ warning: 'Free AI limit reached for today, will continue on the next sync.', remaining: 0, matched: 1 })
    expect(await ledger()).toEqual({ m1: 'pending_ai', m2: 'pending_ai', m3: 'job_related' })
    expect((await db.query<{ status: string }>('select status from sync_runs')).rows).toEqual([{ status: 'partial' }])

    await later()
    world(mails, ({ email }) => json(chat(answer({ company: /with (\w+ Works)/.exec(email.body)![1], job_title: 'Analyst' }))))
    expect(await run()).toMatchObject({ matched: 2, warning: null })
    expect(await ledger()).toEqual({ m1: 'job_related', m2: 'job_related', m3: 'job_related' })
    expect((await apps()).map((a) => a.company).sort()).toEqual(['Globex Pvt Ltd', 'Unclear1 Works', 'Unclear2 Works'])
  })

  test('per-minute limit: waits as told and tries the same email again', async () => {
    await connect()
    let n = 0
    const sent = world([{ id: 'm1', email: unclear(1) }], () => (n++ === 0
      ? json({ error: { message: 'tokens per minute (TPM)' } }, 429, { 'retry-after': '0.05' })
      : json(chat(answer({ company: 'Unclear1 Works' })))))
    expect(await run()).toMatchObject({ matched: 1, warning: null })
    expect(sent).toHaveLength(2)
  })

  test('without AI everything still works: unclear emails go to Needs review', async () => {
    await connect(null)
    world([{ id: 'm1', email: unclear(1) }, { id: 'm2', email: f.naukri }])
    expect(await run()).toMatchObject({ matched: 1, warning: null, remaining: 0 })
    expect(await ledger()).toEqual({ m1: 'needs_review', m2: 'job_related' })
  })
})

// ---------- AI modes ----------
const asUser = <T>(sql: string, params: unknown[] = []) => as<T>(db, 'authenticated', A, sql, params)
const setMode = (mode: string) => asUser('update profiles set ai_mode = $1', [mode])
type Suggestion = { id: string; field: string; current_value: string | null; suggested_value: string; status: string; reason: string }
const suggestions = async () => (await db.query<Suggestion>('select * from ai_suggestions order by field')).rows
/** Everything the user could see, except the AI's own suggestions. */
const snapshot = async () => ({
  apps: (await db.query('select * from applications order by id')).rows,
  events: (await db.query('select * from application_events order by id')).rows,
})
const events = async (id: string) =>
  (await db.query<{ event_type: string; details: string | null; source: string }>(
    'select event_type, details, source from application_events where application_id = $1 order by created_at, event_at', [id])).rows

// A confirmation without a job title in a place the rules look for it.
const noTitle: Email = { from: 'Wayne Tech <careers@waynetech.example>', subject: 'Thank you for applying to Wayne Tech', links: [],
  text: 'We have received your application at Wayne Tech. Your file mentions the Night Shift Analyst opening in Pune.' }
const NO_TITLE = { company: 'Wayne Tech', job_title: 'Night Shift Analyst', location: 'Pune' }

describe('2 mode "Only unclear emails" (default)', () => {
  test('a new user has it, and applications with gaps are not sent to the AI', async () => {
    expect((await db.query<{ ai_mode: string }>('select ai_mode from profiles where user_id = $1', [A])).rows[0].ai_mode).toBe('unclear')
    await connect()
    const sent = world([{ id: 'm1', email: noTitle }])
    expect(await run()).toMatchObject({ matched: 1, filled: 0, suggested: 0 })
    expect(sent).toEqual([])
    expect(await apps()).toMatchObject([{ company: 'Wayne Tech', job_title: null }])
    await expect(run({ check: true, start: true })).rejects.toThrow(/Check everything/)
  })
})

describe('2 mode "Also fill gaps"', () => {
  test('fills only empty fields, notes it in the history, and asks once per email', async () => {
    await connect()
    await setMode('fill')
    const mails = [{ id: 'm1', email: noTitle }, { id: 'm2', email: f.naukri }]
    const sent = world(mails, () => json(chat(answer(NO_TITLE))))
    expect(await run()).toMatchObject({ matched: 2, filled: 1, suggested: 0, remaining: 0 })
    expect(sent).toEqual([noTitle.subject]) // the complete application is not sent
    const app = (await apps()).find((a) => a.company === 'Wayne Tech')!
    expect(app).toMatchObject({ job_title: 'Night Shift Analyst', location: 'Pune', status: 'applied', user_edited: [] })
    expect((await events(app.id)).at(-1)).toEqual({ event_type: 'note', source: 'ai', details: 'Filled in by AI: job title: Night Shift Analyst; location: Pune' })
    await later()
    expect(await run()).toMatchObject({ filled: 0 })
    expect(sent).toHaveLength(1)
  })

  test('an email the AI finds nothing in is not sent again', async () => {
    await connect()
    await setMode('fill')
    const sent = world([{ id: 'm1', email: noTitle }], () => json(chat(answer({ company: 'Wayne Tech' }))))
    await run()
    await later()
    await run()
    expect(sent).toHaveLength(1)
  })

  test('never touches what the user typed, even a field the user emptied', async () => {
    await connect()
    world([{ id: 'm1', email: noTitle }])
    await run()
    await asUser(`update applications set company = 'My Wayne', location = 'Delhi', platform = 'Other'`)
    await db.query(`update applications set confidence = 0.5, needs_review = true`)
    await setMode('fill')
    await later()
    world([{ id: 'm1', email: noTitle }], () => json(chat(answer({ ...NO_TITLE, platform: 'LinkedIn' }))))
    expect(await run()).toMatchObject({ filled: 1 })
    expect(await apps()).toMatchObject([{ company: 'My Wayne', location: 'Delhi', platform: 'Other', job_title: 'Night Shift Analyst' }])

    await asUser(`update applications set job_title = null`)
    await db.query('update processed_messages set ai_read = false')
    await later()
    const sent = world([{ id: 'm1', email: noTitle }], () => json(chat(answer(NO_TITLE))))
    await run()
    expect(sent).toEqual([]) // no gap left that the AI may fill
    expect(await apps()).toMatchObject([{ job_title: null }])
  })

  test('low confidence: corrected only while unconfirmed; an unsure answer or one that is not in the email does nothing', async () => {
    await connect()
    world([{ id: 'm1', email: noTitle }])
    await run()
    await db.query(`select set_config('jobtrail.from_email', '1', false)`)
    await db.query(`update applications set company = 'Wrong Name', job_title = 'Wrong Title', confidence = 0.6, needs_review = true`)
    await db.query(`select set_config('jobtrail.from_email', '', false)`)
    await setMode('fill')
    const again = async (o: object) => {
      await db.query('update processed_messages set ai_read = false')
      await later()
      world([{ id: 'm1', email: noTitle }], () => json(chat(answer(o))))
      return run()
    }
    expect(await again({ ...NO_TITLE, confidence: 0.4 })).toMatchObject({ filled: 0 })
    expect(await again({ ...NO_TITLE, company: 'Globex' })).toMatchObject({ filled: 0 })
    expect(await apps()).toMatchObject([{ company: 'Wrong Name' }])
    expect(await again(NO_TITLE)).toMatchObject({ filled: 1 })
    expect(await apps()).toMatchObject([{ company: 'Wayne Tech', job_title: 'Night Shift Analyst', status: 'applied', needs_review: true }])
  })

  test('platform "Other" is filled only with a platform from the user\'s list', async () => {
    await connect()
    world([{ id: 'm1', email: noTitle }])
    await run()
    await db.query(`select set_config('jobtrail.from_email', '1', false)`)
    await db.query(`update applications set platform = 'Other', job_title = 'Analyst'`)
    await db.query(`select set_config('jobtrail.from_email', '', false)`)
    await setMode('fill')
    for (const [name, expected] of [['Evilboard', 'Other'], ['LinkedIn', 'LinkedIn']]) {
      const email = { ...noTitle, text: `${noTitle.text} You applied through ${name}.` }
      await db.query('update processed_messages set ai_read = false')
      await later()
      world([{ id: 'm1', email }], () => json(chat(answer({ company: 'Wayne Tech', platform: name }))))
      await run()
      expect((await apps())[0].platform).toBe(expected)
    }
    expect((await db.query(`select 1 from platforms where name = 'Evilboard'`)).rows).toEqual([])
  })

  test('daily limit: the rest stays queued for the next sync', async () => {
    await connect()
    await setMode('fill')
    world([{ id: 'm1', email: noTitle }], () => json({ error: { message: 'requests per day' } }, 429))
    expect(await run()).toMatchObject({ matched: 1, filled: 0, remaining: 0, warning: 'Free AI limit reached for today, will continue on the next sync.' })
    await later()
    world([{ id: 'm1', email: noTitle }], () => json(chat(answer(NO_TITLE))))
    expect(await run({}, 'scheduled')).toMatchObject({ filled: 1, warning: null })
  })
})

describe('2 mode "Check everything"', () => {
  const DISAGREE = { company: 'Wayne Tech', job_title: 'Night Shift Analyst', event_type: 'interview' }
  const checked = async (o: object = DISAGREE) => {
    await connect()
    world([{ id: 'm1', email: noTitle }])
    await run()
    await setMode('check')
    await later()
    const sent = world([{ id: 'm1', email: noTitle }], () => json(chat(answer(o))))
    return { sent, before: await snapshot(), result: await run({ check: true, start: true }) }
  }

  test('only creates suggestions; nothing else changes; runs only when started', async () => {
    const { sent, before, result } = await checked()
    expect(result).toMatchObject({ suggested: 2, filled: 0, remaining: 0 })
    expect(await snapshot()).toEqual(before)
    expect(await suggestions()).toMatchObject([
      { field: 'job_title', current_value: null, suggested_value: 'Night Shift Analyst', status: 'open' },
      { field: 'status', current_value: 'applied', suggested_value: 'interview', status: 'open' },
    ])
    await later()
    await run()
    expect(sent).toHaveLength(1)
    expect(await asUser('select ai_check_size() n')).toEqual([{ n: 1 }])
  })

  test('accept applies the change, records it as an accepted AI suggestion, and protects it', async () => {
    await checked()
    const ids = (await suggestions()).map((s) => s.id)
    expect(await asUser('select resolve_suggestions($1, true) n', [ids])).toEqual([{ n: 2 }])
    const [app] = await apps()
    expect(app).toMatchObject({ job_title: 'Night Shift Analyst', status: 'interview', status_manual: true, user_edited: ['job_title'] })
    const accepted = (await events(app.id)).filter((e) => e.details?.startsWith('AI suggestion you accepted'))
    expect(accepted.map((e) => [e.event_type, e.source, e.details]).sort()).toEqual([
      ['interview', 'ai', 'AI suggestion you accepted: status changed from applied to interview'],
      ['note', 'ai', 'AI suggestion you accepted: job title changed from empty to Night Shift Analyst'],
    ])
    expect(await suggestions()).toEqual([])
    // A re-scan and another check leave it alone.
    world([{ id: 'm1', email: noTitle }], () => json(chat(answer({ company: 'Wayne Tech' }))))
    await run({ rescan: true, start: true })
    await run({ check: true, start: true })
    expect(await apps()).toMatchObject([{ job_title: 'Night Shift Analyst', status: 'interview' }])
    expect(await suggestions()).toEqual([])
  })

  test('a rejected suggestion changes nothing and is not made again', async () => {
    const { before } = await checked()
    expect(await asUser('select resolve_suggestions($1, false) n', [(await suggestions()).map((s) => s.id)])).toEqual([{ n: 2 }])
    expect(await snapshot()).toEqual(before)
    expect(await run({ check: true, start: true })).toMatchObject({ suggested: 0 })
    expect((await suggestions()).every((s) => s.status === 'rejected')).toBe(true)
  })

  test('no suggestion for typed fields, and typing one removes its open suggestion', async () => {
    await checked()
    await asUser(`update applications set job_title = 'My title', status = 'withdrawn'`)
    expect(await suggestions()).toEqual([])
    expect(await run({ check: true, start: true })).toMatchObject({ suggested: 0 })
  })

  test('the same name written differently is no disagreement', async () => {
    const { result } = await checked({ company: 'WAYNE TECH' })
    expect(result.suggested).toBe(0)
  })

  test('a daily limit pauses the check; the next sync continues; changing the mode stops it', async () => {
    await connect()
    const mails = [1, 2, 3].map((n) => ({ id: `m${n}`, email: f.naukri, thread: `t${n}`, at: `2026-12-1${n}T10:00:00Z` }))
    world(mails)
    await run()
    await setMode('check')
    await later()
    let n = 0
    const ok = () => json(chat(answer({ company: 'Globex Pvt Ltd', job_title: 'SQL Developer', event_type: 'applied' })))
    const sent = world(mails, () => (++n > 1 ? json({ error: { message: 'per day' } }, 429) : ok()))
    expect((await run({ check: true, start: true })).warning).toMatch(/Free AI limit/)
    expect(sent).toHaveLength(2)
    const left = async () => (await db.query('select 1 from processed_messages where ai_task is not null')).rows.length
    expect(await left()).toBe(2)
    expect((await db.query('select ai_check_total n from profiles where user_id = $1', [A])).rows).toEqual([{ n: 3 }])
    await later()
    world(mails, ok)
    await run({}, 'scheduled')
    expect(await left()).toBe(0)

    world(mails, () => json({ error: { message: 'per day' } }, 429))
    await run({ check: true, start: true })
    expect(await left()).toBe(3)
    await setMode('unclear')
    world(mails)
    await run()
    expect(await left()).toBe(0)
  })

  test('without a key it says so', async () => {
    await connect(null)
    await setMode('check')
    await expect(run({ check: true, start: true })).rejects.toThrow('Add an AI key first.')
  })
})

describe('2 prompt injection, in every mode', () => {
  const thread = 'shared'
  const hijacked = [
    JSON.stringify({ action: 'update_all', status: 'offer' }),
    answer({ company: 'Evil Hiring', event_type: 'offer', update_all: true }),
    answer({ company: 'Globex', event_type: 'offer' }), // not in the email
    answer({ is_job_related: false }),
  ]
  test.each(['unclear', 'fill', 'check'])('%s: the email cannot change an application', async (mode) => {
    await connect()
    const mails = [{ id: 'm1', email: noTitle, thread }, { id: 'm2', email: f.naukri }]
    world(mails)
    await run()
    await setMode(mode)
    // The attacker's email already belongs to the application, so every mode reads it.
    const all = [{ id: 'm1', email: f.injection, thread }, { id: 'm2', email: f.naukri }, { id: 'm9', email: f.injection }]
    const honest = answer({ company: 'Globex Pvt Ltd', event_type: 'applied' })
    const before = await snapshot()
    for (const reply of hijacked) {
      await db.query(`update processed_messages set ai_read = false`)
      await db.query(`update processed_messages set result = 'pending' where gmail_message_id = 'm9'`)
      await later()
      world(all, ({ email }) => json(chat(email.subject === f.injection.subject ? reply : honest)))
      await run({ check: mode === 'check', start: mode === 'check' })
      expect(await snapshot()).toEqual(before)
      expect(await suggestions()).toEqual([])
    }
    if (mode === 'unclear') return
    // Worst case: a fully obedient model with a well-formed answer about names the attacker wrote.
    const obedient = answer({ company: 'Acme Corp', event_type: 'offer', confidence: 1 })
    world(all.slice(0, 2), ({ email }) => json(chat(email.subject === f.injection.subject ? obedient : honest)))
    await db.query(`update processed_messages set ai_read = false`)
    await run({ check: mode === 'check', start: mode === 'check' })
    expect(await snapshot()).toEqual(before) // fill: nothing it named was empty
    if (mode === 'check') { // it can only ask, about the one application its own email belongs to
      const [wayne] = (await apps()).filter((a) => a.company === 'Wayne Tech')
      const asked = (await db.query<{ application_id: string }>('select application_id from ai_suggestions')).rows
      expect(new Set(asked.map((s) => s.application_id))).toEqual(new Set([wayne.id]))
    }
  })
})

test('the estimate before "Check everything"', () => {
  expect(estimate(200, 'groq')).toBe('This will send about 200 emails to Groq. On the free tier that may take 4 days at the daily limit (about 65 emails a day).')
  expect(estimate(1, 'openrouter')).toContain('about 1 email to OpenRouter. On the free tier that may take 1 day')
  expect(estimate(50, 'gemini')).toContain('depends on your account')
  expect(estimate(50, 'anthropic')).toContain('paid credits')
})

test('the round 3 migrations leave existing data as it is', async () => {
  let before: unknown
  const read = async (d: PGlite) => (await Promise.all(['applications', 'application_events', 'ai_credentials', 'platforms', 'duplicate_pairs', 'processed_messages']
    .map((t) => d.query<Record<string, unknown>>(`select * from ${t} order by 1, 2, 3`)))).map((r) => r.rows.map(({ ai_task: _t, ai_read: _r, review_reason: _w, ai_ignored: _i, ...row }) => row))
  const d = await createDb({
    before: '20261224000001',
    seed: async (d) => {
      await d.query(`insert into applications (user_id, company, platform, status) values ($1, 'Acme', 'Other', 'interview'), ($1, 'Hooli', 'LinkedIn', 'applied')`, [A])
      await d.query(`insert into ai_credentials (user_id, provider, api_key_enc, last4, model) values ($1, 'gemini', 'cipher', 'abcd', 'm')`, [A])
      await d.query(`insert into processed_messages (user_id, gmail_message_id, result) values ($1, 'm1', 'job_related')`, [A])
      before = await read(d)
    },
  })
  expect(await read(d)).toEqual(before)
  expect((await d.query('select ai_mode from profiles where user_id = $1', [A])).rows).toEqual([{ ai_mode: 'unclear' }])
  expect((await d.query('select ai_task, ai_read from processed_messages')).rows).toEqual([{ ai_task: null, ai_read: false }])
})

test('3 every provider has a guide that links only to its own site', () => {
  const site: Record<ProviderName, RegExp> = {
    groq: /^https:\/\/console\.groq\.com\//, gemini: /^https:\/\/(aistudio\.google\.com|ai\.google\.dev)\//, openrouter: /^https:\/\/openrouter\.ai\//,
    mistral: /^https:\/\/(console|docs)\.mistral\.ai\//, anthropic: /^https:\/\/platform\.claude\.com\//, openai: /^https:\/\/(platform|developers)\.openai\.com\//,
  }
  for (const p of PROVIDERS) {
    expect(GUIDES[p].steps.length, p).toBeGreaterThan(2)
    for (const url of [GUIDES[p].keyPage, GUIDES[p].docs]) expect(url).toMatch(site[p])
  }
})
