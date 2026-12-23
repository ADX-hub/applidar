import { AI_JSON_SCHEMA, SYSTEM_PROMPT, type Email } from './extraction.ts'

import type { ProviderName } from './providers.ts'

const MESSAGES = {
  auth: 'The AI provider rejected your API key. A brand-new key can take a minute to start working.',
  verify: 'Google wants you to verify this project before free use. Open aistudio.google.com/projects, choose "Verify project", then try again.',
  billing: 'The AI provider says there is no credit left, or that this plan does not include API use. Check your billing there.',
  rate_limit: 'Your AI provider limit was reached. The remaining emails will continue on the next sync.',
  model: 'This model is not available for your key, or (on OpenRouter) no host that keeps your data private offers it right now. Choose another model.',
  rejected: 'The AI provider refused the request. Check your account and chosen model there.',
  transient: 'The AI provider is temporarily unavailable. The remaining emails will be retried on a later sync.',
}

export class AiError extends Error {
  kind: keyof typeof MESSAGES
  /** Rate limits only: wait this long and try again. Not set when the limit is a daily one or unknown. */
  retryAfterMs: number | null
  constructor(kind: keyof typeof MESSAGES, retryAfterMs: number | null = null) {
    super(MESSAGES[kind])
    this.kind = kind
    this.retryAfterMs = retryAfterMs
  }
}

const SHORT_WAIT_MS = 65_000 // longer than this is not a per-minute limit
/** How long to wait after a 429, or null for a daily limit or when the provider doesn't say. */
export function retryDelay(headers: Headers, detail: string, now = Date.now()): number | null {
  if (/per[\s_-]?day|\b[RT]PD\b/i.test(detail)) return null
  const reset = Number(headers.get('x-ratelimit-reset')) // OpenRouter: milliseconds since 1970
  const seconds = Number(headers.get('retry-after')) || Number(/"retryDelay":\s*"([\d.]+)s"/.exec(detail)?.[1])
  // A busy free host on OpenRouter names no time: a short pause is enough.
  const ms = seconds > 0 ? seconds * 1000 : reset > now ? reset - now : /rate-limited upstream/i.test(detail) ? 15_000 : 0
  return ms > 0 && ms <= SHORT_WAIT_MS ? Math.ceil(ms) + 500 : null
}

/** Sends one request. Returns null when the provider could not produce valid output for this one email. */
async function request(url: string, headers: Record<string, string>, body?: object) {
  let res: Response
  try {
    res = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', ...headers },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    })
    if (res.ok) return await res.json()
  } catch {
    throw new AiError('transient')
  }
  // The error body is only inspected, never logged: it could echo email text.
  const detail = await res.text().catch(() => '')
  if (body && (res.status === 413 || detail.includes('json_validate_failed'))) return null
  if (detail.includes('FREE_TIER_VERIFICATION_REQUIRED')) throw new AiError('verify')
  if (res.status === 402 || /insufficient_quota|credit_balance|credit balance|spend_limit_exceeded/i.test(detail)) throw new AiError('billing')
  if (res.status === 401 || res.status === 403 || detail.includes('API_KEY_INVALID')) throw new AiError('auth')
  if (res.status === 429) throw new AiError('rate_limit', retryDelay(res.headers, detail))
  if (res.status === 404) throw new AiError('model')
  throw new AiError(res.status >= 500 || res.status === 408 ? 'transient' : 'rejected')
}

interface Adapter {
  listModels(key: string): Promise<string[]>
  /** Returns raw model text. No tools are ever offered to the model. */
  generate(key: string, model: string, input: string): Promise<string>
}

const anthropicHeaders = (key: string) => ({ 'x-api-key': key, 'anthropic-version': '2026-10-21' })
const bearer = (key: string) => ({ authorization: `Bearer ${key}` })
const geminiHeaders = (key: string) => ({ 'x-goog-api-key': key })
const GEMINI = 'https://generativelanguage.googleapis.com/v1beta'

/** Groq, Mistral and OpenRouter share OpenAI's Chat Completions format. */
function chatCompletions(base: string, extra: object, listModels: Adapter['listModels']): Adapter {
  return {
    listModels,
    async generate(key, model, input) {
      const r = await request(`${base}/chat/completions`, bearer(key), {
        model,
        messages: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: input }],
        response_format: { type: 'json_schema', json_schema: { name: 'job_email', strict: true, schema: AI_JSON_SCHEMA } },
        ...extra,
      })
      const choice = r?.choices?.[0]
      if (!choice || choice.finish_reason === 'length') return ''
      // Reasoning models may return a list of parts; only the text ones are the answer.
      const content: string | { type: string; text?: string }[] | null = choice.message?.content
      return Array.isArray(content) ? content.filter((c) => c.type === 'text').map((c) => c.text ?? '').join('') : content ?? ''
    },
  }
}
const GROQ = 'https://api.groq.com/openai/v1'
const MISTRAL = 'https://api.mistral.ai/v1'
const OPENROUTER = 'https://openrouter.ai/api/v1'

const adapters: Record<ProviderName, Adapter> = {
  anthropic: {
    async listModels(key) {
      const r = await request('https://api.anthropic.com/v1/models?limit=100', anthropicHeaders(key))
      return r.data.map((m: { id: string }) => m.id)
    },
    async generate(key, model, input) {
      const r = await request('https://api.anthropic.com/v1/messages', anthropicHeaders(key), {
        model,
        max_tokens: 8000,
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: input }],
        output_config: { format: { type: 'json_schema', schema: AI_JSON_SCHEMA } },
      })
      if (r?.stop_reason !== 'end_turn') return '' // refusal or cut off: fails validation, goes to review
      type Block = { type: string; text?: string }
      return (r.content as Block[]).filter((b) => b.type === 'text').map((b) => b.text).join('')
    },
  },
  gemini: {
    async listModels(key) {
      const r = await request(`${GEMINI}/models?pageSize=1000`, geminiHeaders(key))
      type Model = { name: string; supportedGenerationMethods?: string[] }
      return (r.models as Model[])
        .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
        .map((m) => m.name.replace(/^models\//, ''))
        .filter((id) => id.startsWith('gemini') && !/image|tts|audio|live|embedding|robotics|computer|transcribe|decision/.test(id))
    },
    async generate(key, model, input) {
      const r = await request(`${GEMINI}/models/${encodeURIComponent(model)}:generateContent`, geminiHeaders(key), {
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents: [{ role: 'user', parts: [{ text: input }] }],
        generationConfig: { responseMimeType: 'application/json', responseJsonSchema: AI_JSON_SCHEMA },
      })
      const parts: { text?: string; thought?: boolean }[] = r?.candidates?.[0]?.content?.parts ?? []
      return parts.filter((p) => !p.thought).map((p) => p.text ?? '').join('')
    },
  },
  openai: {
    async listModels(key) {
      const r = await request('https://api.openai.com/v1/models', bearer(key))
      return (r.data as { id: string }[])
        .map((m) => m.id)
        .filter((id) => /^(gpt-|o\d)/.test(id) && !/audio|realtime|image|tts|transcribe|search|codex|instruct|live/.test(id))
        .sort().reverse()
    },
    async generate(key, model, input) {
      const r = await request('https://api.openai.com/v1/responses', bearer(key), {
        model,
        store: false, // don't keep job emails in the user's OpenAI response history
        max_output_tokens: 8000,
        input: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: input }],
        text: { format: { type: 'json_schema', name: 'job_email', strict: true, schema: AI_JSON_SCHEMA } },
      })
      type Item = { content?: { type: string; text?: string }[] }
      return ((r?.output ?? []) as Item[]).flatMap((o) => o.content ?? [])
        .filter((c) => c.type === 'output_text').map((c) => c.text).join('')
    },
  },
  // Only the gpt-oss models guarantee our JSON shape on Groq. The token cap counts towards its small per-minute limit.
  groq: chatCompletions(GROQ, { max_completion_tokens: 3000, reasoning_effort: 'low' }, async (key) => {
    const r = await request(`${GROQ}/models`, bearer(key))
    return (r.data as { id: string }[]).map((m) => m.id).filter((id) => /gpt-oss-\d/.test(id)).sort()
  }),
  mistral: chatCompletions(MISTRAL, { max_tokens: 4000 }, async (key) => {
    const r = await request(`${MISTRAL}/models`, bearer(key))
    type Model = { id: string; capabilities?: { completion_chat?: boolean } }
    const ids = (r.data as Model[]).filter((m) => m.capabilities?.completion_chat !== false).map((m) => m.id)
    return [...new Set(ids)].filter((id) => /^(mistral|ministral)-/.test(id) && !/embed|moderation|ocr/.test(id)).sort()
  }),
  // data_collection 'deny' leaves out hosts that keep or train on the data; require_parameters those without JSON schemas.
  openrouter: chatCompletions(OPENROUTER, {
    max_tokens: 4000, provider: { data_collection: 'deny', require_parameters: true },
  }, async (key) => {
    await request(`${OPENROUTER}/key`, bearer(key)) // the model list is public, so check the key separately
    const r = await request(`${OPENROUTER}/models`, bearer(key))
    type Model = { id: string; supported_parameters?: string[]; architecture?: { output_modalities?: string[] } }
    const free = (r.data as Model[]).filter((m) => m.id.endsWith(':free') && m.supported_parameters?.includes('structured_outputs')
      && m.architecture?.output_modalities?.join() === 'text')
    return ['openrouter/free', ...free.map((m) => m.id).sort()]
  }),
}

export const getAdapter = (p: ProviderName) => adapters[p]

/** Minimum text only: no links, quoted replies or signature, capped length. JSON-encoded so it can't break out. */
export function buildInput(email: Email, receivedAt: Date) {
  const body = email.text
    .split(/\n\s*(?:--\s*\n|On .{5,200} wrote:|-+ ?Original Message ?-+|From: .+\n(?:Sent|Date): )/)[0]
    .split('\n').filter((l) => !l.startsWith('>')).join('\n')
    .replace(/https?:\/\/\S+/g, '')
    .slice(0, 6000)
  return JSON.stringify({
    email: { from: email.from.slice(0, 300), subject: email.subject.slice(0, 300), date: receivedAt.toISOString(), body },
  })
}
