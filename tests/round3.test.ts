import type { PGlite } from '@electric-sql/pglite'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { AiError, buildInput, getAdapter, retryDelay } from '../supabase/functions/_shared/ai.ts'
import { encrypt } from '../supabase/functions/_shared/crypto.ts'
import { parseAiOutput, type Email } from '../supabase/functions/_shared/extraction.ts'
import { isAllowedModel, PROVIDER_INFO, PROVIDERS, suggestModel, type ProviderName } from '../supabase/functions/_shared/providers.ts'
import { syncUser } from '../supabase/functions/_shared/sync.ts'
import { fakeAdmin } from './admin.ts'
import { A, createDb } from './db.ts'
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
