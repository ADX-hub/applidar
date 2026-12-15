import { AI_JSON_SCHEMA, SYSTEM_PROMPT, type Email } from './extraction.ts'

export const PROVIDERS = ['anthropic', 'gemini', 'openai'] as const
export type ProviderName = (typeof PROVIDERS)[number]

const MESSAGES = {
  auth: 'The AI provider rejected your API key.',
  rate_limit: 'Your AI provider limit was reached. Remaining emails will be retried on a later sync.',
  rejected: 'The AI provider refused the request. Check your billing credit and chosen model.',
  transient: 'The AI provider is temporarily unavailable. Remaining emails will be retried on a later sync.',
}

export class AiError extends Error {
  kind: keyof typeof MESSAGES
  constructor(kind: keyof typeof MESSAGES) {
    super(MESSAGES[kind])
    this.kind = kind
  }
}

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
  if (res.status === 401 || res.status === 403 || detail.includes('API_KEY_INVALID')) throw new AiError('auth')
  if (res.status === 429) throw new AiError('rate_limit')
  throw new AiError(res.status >= 500 || res.status === 408 ? 'transient' : 'rejected')
}

interface Adapter {
  listModels(key: string): Promise<string[]>
  /** Returns raw model text. No tools are ever offered to the model. */
  generate(key: string, model: string, input: string): Promise<string>
}

const anthropicHeaders = (key: string) => ({ 'x-api-key': key, 'anthropic-version': '2026-10-21' })
const openaiHeaders = (key: string) => ({ authorization: `Bearer ${key}` })
const geminiHeaders = (key: string) => ({ 'x-goog-api-key': key })
const GEMINI = 'https://generativelanguage.googleapis.com/v1beta'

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
      if (r.stop_reason !== 'end_turn') return '' // refusal or cut off: fails validation, goes to review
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
        .filter((id) => id.startsWith('gemini') && !/image|tts|audio|live|embedding|robotics|computer/.test(id))
    },
    async generate(key, model, input) {
      const r = await request(`${GEMINI}/models/${encodeURIComponent(model)}:generateContent`, geminiHeaders(key), {
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents: [{ role: 'user', parts: [{ text: input }] }],
        generationConfig: { responseMimeType: 'application/json', responseJsonSchema: AI_JSON_SCHEMA },
      })
      const parts: { text?: string; thought?: boolean }[] = r.candidates?.[0]?.content?.parts ?? []
      return parts.filter((p) => !p.thought).map((p) => p.text ?? '').join('')
    },
  },
  openai: {
    async listModels(key) {
      const r = await request('https://api.openai.com/v1/models', openaiHeaders(key))
      return (r.data as { id: string }[])
        .map((m) => m.id)
        .filter((id) => /^(gpt-|o\d)/.test(id) && !/audio|realtime|image|tts|transcribe|search|codex|instruct|live/.test(id))
        .sort().reverse()
    },
    async generate(key, model, input) {
      const r = await request('https://api.openai.com/v1/responses', openaiHeaders(key), {
        model,
        store: false, // don't keep job emails in the user's OpenAI response history
        max_output_tokens: 8000,
        input: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: input }],
        text: { format: { type: 'json_schema', name: 'job_email', strict: true, schema: AI_JSON_SCHEMA } },
      })
      type Item = { content?: { type: string; text?: string }[] }
      return (r.output as Item[]).flatMap((o) => o.content ?? [])
        .filter((c) => c.type === 'output_text').map((c) => c.text).join('')
    },
  },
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
