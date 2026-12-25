import { z } from 'zod'
import { AiError, buildInput, getAdapter } from '../_shared/ai.ts'
import { encrypt } from '../_shared/crypto.ts'
import { parseAiOutput } from '../_shared/extraction.ts'
import { env, HttpError, must, serveUser } from '../_shared/http.ts'
import { isAllowedModel, PROVIDERS, suggestModel } from '../_shared/providers.ts'

const Key = { provider: z.enum(PROVIDERS), key: z.string().trim().regex(/^[\x21-\x7e]{20,400}$/) }
const Body = z.discriminatedUnion('action', [
  z.object({ action: z.literal('models'), ...Key }),
  z.object({ action: z.literal('save'), ...Key, model: z.string().regex(/^[\w.:/~-]{1,100}$/) }),
  z.object({ action: z.literal('delete') }),
])

// Made-up email used to check that the key, the model and JSON output really work together.
const SAMPLE = {
  from: 'Example Corp <jobs@example.com>',
  subject: 'Application received',
  text: 'Hello, we received your application for the Data Analyst position at Example Corp.',
  links: [],
}

serveUser(async ({ admin, userId, body }) => {
  const parsed = Body.safeParse(body)
  if (!parsed.success) throw new HttpError(400, 'Check the provider, API key and model.')
  const input = parsed.data

  if (input.action === 'delete') {
    must(await admin.from('ai_credentials').delete().eq('user_id', userId))
    return { ok: true }
  }
  const adapter = getAdapter(input.provider)
  try {
    if (input.action === 'models') {
      const models = await adapter.listModels(input.key)
      return { models, suggested: suggestModel(input.provider, models) }
    }
    if (!isAllowedModel(input.provider, input.model)) throw new HttpError(400, 'Choose one of the free models.')

    const output = await adapter.generate(input.key, input.model, buildInput(SAMPLE, new Date()))
    if (parseAiOutput(output, SAMPLE).kind !== 'match') {
      throw new HttpError(400, 'This model did not return usable results. Choose another model.')
    }
  } catch (e) {
    if (e instanceof AiError) throw new HttpError(400, e.message)
    throw e
  }
  must(await admin.from('ai_credentials').upsert({
    user_id: userId,
    provider: input.provider,
    api_key_enc: await encrypt(input.key, env('TOKEN_ENCRYPTION_KEY'), userId, `ai:${input.provider}`),
    last4: input.key.slice(-4),
    model: input.model,
    validated_at: new Date().toISOString(),
  }))
  // Emails the rules couldn't read get another chance with AI on the next sync. They stay visible in Needs review.
  must(await admin.from('processed_messages').update({ review_reason: 'not_checked' })
    .eq('user_id', userId).eq('result', 'needs_review').neq('review_reason', 'restored'))
  must(await admin.from('processed_messages').update({ result: 'pending', attempts: 0 })
    .eq('user_id', userId).eq('result', 'needs_review'))
  // "Also fill gaps": a new model may find what the last one didn't.
  must(await admin.from('processed_messages').update({ ai_read: false }).eq('user_id', userId).eq('ai_read', true))
  return { ok: true }
})
