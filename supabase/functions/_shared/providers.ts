// Facts about the AI providers, shared by the Edge Functions and the settings page. No secrets here.
// Everything below was checked on the provider's own site on the date in CHECKED; `source` links the page.

export const PROVIDERS = ['groq', 'gemini', 'openrouter', 'mistral', 'anthropic', 'openai'] as const
export type ProviderName = (typeof PROVIDERS)[number]

export const CHECKED = '2026-12-23'

export interface ProviderInfo {
  label: string
  group: 'Free' | 'Paid'
  badge: string
  /** One plain sentence about what happens to the emails sent. */
  privacy: string
  /** 'warn' when the provider may train on, or have people read, what is sent. */
  tone: 'ok' | 'warn'
  source: string
  limits: string
  limitsSource: string
  /** Emails a day on the free tier (one AI request each). null: paid, or the provider doesn't publish it. */
  emailsPerDay: number | null
  /** Preselected model: the first of these the key can use. Cheap or free, and enough for short extraction. */
  defaultModels: string[]
}

export const PROVIDER_INFO: Record<ProviderName, ProviderInfo> = {
  groq: {
    label: 'Groq',
    group: 'Free',
    badge: '🟢 Free · private',
    privacy: 'Groq uses your emails only to run the service and does not keep them by default. It may log some for up to 30 days to investigate errors or abuse; you can switch that off in its Data Controls.',
    tone: 'ok',
    source: 'https://console.groq.com/docs/your-data',
    limits: 'The free tier allows about 100 requests and 200,000 tokens a day per model, which is roughly 65 emails.',
    limitsSource: 'https://console.groq.com/docs/rate-limits',
    emailsPerDay: 65, // 200,000 tokens a day at about 3,000 per email; reached before the 100 requests
    defaultModels: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'],
  },
  gemini: {
    label: 'Google Gemini',
    group: 'Free',
    badge: '🟡 Free · may train on your emails',
    privacy: 'On the free tier, Google may use what you send to improve its products, and people may read it. That would include the text of your job emails. Google asks you not to send personal or confidential information there. The paid tier does not do this.',
    tone: 'warn',
    source: 'https://ai.google.dev/gemini-api/terms#data-use-unpaid',
    limits: 'Google shows your daily limit only in AI Studio; it depends on your account and the model.',
    limitsSource: 'https://ai.google.dev/gemini-api/docs/rate-limits',
    emailsPerDay: null,
    defaultModels: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'],
  },
  openrouter: {
    label: 'OpenRouter',
    group: 'Free',
    badge: '🟡 Free · check privacy settings',
    privacy: 'OpenRouter passes your emails to other companies that run the models. JobTrail asks it to use only hosts that do not keep or train on your data, based on what those hosts state. Switch training off in your OpenRouter privacy settings too.',
    tone: 'warn',
    source: 'https://openrouter.ai/docs/guides/privacy/provider-logging',
    limits: 'Free models allow 50 requests a day in total, or 1,000 a day once you have ever bought 10 credits ($10).',
    limitsSource: 'https://openrouter.ai/docs/api_reference/limits',
    emailsPerDay: 50,
    defaultModels: ['openrouter/free'],
  },
  mistral: {
    label: 'Mistral',
    group: 'Paid',
    badge: '🟡 Paid · switch off training',
    privacy: 'Mistral may use API data to improve its services until you switch that off in its Admin panel, under Privacy. Do that before you add the key here.',
    tone: 'warn',
    source: 'https://help.mistral.ai/en/articles/455207-can-i-opt-out-of-my-input-or-output-data-being-used-for-training',
    limits: "Mistral's free mode no longer includes API use: requests fail until you buy credits or a plan that includes the API.",
    limitsSource: 'https://docs.mistral.ai/admin/billing-usage/usage-limits',
    emailsPerDay: null,
    defaultModels: ['mistral-small-latest'],
  },
  anthropic: {
    label: 'Anthropic Claude',
    group: 'Paid',
    badge: '🔵 Paid · private',
    privacy: 'Anthropic does not train on API data by default.',
    tone: 'ok',
    source: 'https://privacy.claude.com/en/articles/7996868-is-my-data-used-for-model-training',
    limits: 'Prepaid credits. Claude Free and Pro do not include API use. Max, Ultra and Team include monthly API credits that you have to claim.',
    limitsSource: 'https://support.claude.com/en/articles/8977456-how-do-i-pay-for-my-claude-api-usage',
    emailsPerDay: null,
    defaultModels: ['claude-haiku-5-5'],
  },
  openai: {
    label: 'OpenAI',
    group: 'Paid',
    badge: '🔵 Paid · private',
    privacy: 'OpenAI does not train on API data unless you opt in. It keeps logs for up to 30 days to detect abuse.',
    tone: 'ok',
    source: 'https://developers.openai.com/api/docs/guides/your-data',
    limits: 'Prepaid credits. ChatGPT Free and Plus do not include API use. ChatGPT Pro and Business include monthly API credits that you have to claim.',
    limitsSource: 'https://help.openai.com/en/articles/8264644-setting-up-and-managing-prepaid-api-billing',
    emailsPerDay: null,
    defaultModels: ['gpt-6-luna'],
  },
}

/** The model to preselect from those the key can use. */
export const suggestModel = (provider: ProviderName, models: string[]) =>
  PROVIDER_INFO[provider].defaultModels.find((m) => models.includes(m)) ?? models[0] ?? ''

/** With OpenRouter only free models are offered and accepted, so JobTrail can never spend credits there. */
export const isAllowedModel = (provider: ProviderName, model: string) =>
  provider !== 'openrouter' || model === 'openrouter/free' || model.endsWith(':free')

export const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`

/** Shown before "check everything" starts. One email is one request. */
export function estimate(emails: number, provider: ProviderName) {
  const p = PROVIDER_INFO[provider]
  const base = `This will send about ${plural(emails, 'email')} to ${p.label}.`
  if (p.group === 'Paid') return `${base} It uses your paid credits there.`
  if (!p.emailsPerDay) return `${base} The free tier has a daily limit that depends on your account. If it is reached, the check continues on the next sync.`
  const days = Math.max(1, Math.ceil(emails / p.emailsPerDay))
  return `${base} On the free tier that may take ${plural(days, 'day')} at the daily limit (about ${p.emailsPerDay} emails a day).`
}
