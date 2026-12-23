import type { ProviderName } from '../../supabase/functions/_shared/providers.ts'

/** "How to get an API key". Checked against each provider's own docs on CHECKED (providers.ts). **bold** marks what to click. */
export interface Guide { note?: string; steps: string[]; keyPage: string; docs: string }

export const GUIDES: Record<ProviderName, Guide> = {
  groq: {
    steps: [
      'Open console.groq.com/keys and sign in, or create an account.',
      'Create an API key there and give it a name such as "JobTrail".',
      'Copy the key.',
      'Optional, for more privacy: open **Settings → Data Controls** (console.groq.com/settings/data-controls) and switch on **Zero Data Retention**.',
    ],
    keyPage: 'https://console.groq.com/keys',
    docs: 'https://console.groq.com/docs/quickstart',
  },
  gemini: {
    steps: [
      'Open aistudio.google.com/apikey, sign in with your Google account and accept the terms.',
      'New users get a project and a key automatically: it is already in the list. Otherwise click **Create API key** and choose a project. An existing Google Cloud project has to be imported first: **Dashboard → Projects → Import projects**.',
      'Copy the key. A new key can take about a minute to start working.',
      'If JobTrail says the project must be verified: open aistudio.google.com/projects, choose **Verify project** and scan the QR code with your phone. A new key in the same project does not get around this.',
    ],
    keyPage: 'https://aistudio.google.com/apikey',
    docs: 'https://ai.google.dev/gemini-api/docs/api-key',
  },
  openrouter: {
    steps: [
      'Open openrouter.ai and sign in.',
      'Open **Settings → Privacy** (openrouter.ai/settings/privacy) and switch off the options that allow training on your prompts. Free and paid models have separate options.',
      'Open openrouter.ai/keys, create a key and give it a name such as "JobTrail". You can set a credit limit; JobTrail uses only free models.',
      'Copy the key.',
    ],
    keyPage: 'https://openrouter.ai/keys',
    docs: 'https://openrouter.ai/docs/api_reference/authentication',
  },
  mistral: {
    note: 'The free mode lets you create a key, but requests with it fail until you add credits or have a plan that includes the API.',
    steps: [
      'Open console.mistral.ai and sign in, or create an account.',
      'In the Admin panel (admin.mistral.ai), add credits under **Billing → Billing**, then switch on pay-as-you-go under **Billing → Subscription**.',
      'In the Admin panel, open **Privacy** and switch off **Anonymous improvement data** for the API.',
      'Open **API Keys** (console.mistral.ai/api-keys) and click **New key**. Enter a name, an expiration date, and **Shared connectors only**.',
      'Create the key and copy it.',
    ],
    keyPage: 'https://console.mistral.ai/api-keys',
    docs: 'https://docs.mistral.ai/getting-started/quickstarts/studio/activate-and-generate-api-key',
  },
  anthropic: {
    note: 'Claude Free and Pro do not include API use. Max, Ultra and Team include monthly API credits that you claim by linking a Console organization.',
    steps: [
      'Open platform.claude.com and sign in, or create an account.',
      'Open **Billing** (platform.claude.com/spending/billing), add a card and click **Buy credits**. Indian cards may need international payments switched on at your bank.',
      'Open **API keys** (platform.claude.com/keys/api-keys) and click **Create key**. If it first offers other ways to connect, click **Somewhere else**.',
      'Name the key, choose when it expires, choose your own name as **Linked account** and a workspace as **Scope** (not "Organization").',
      'Copy the key.',
      'Recommended: set your own monthly spend limit in the Console.',
    ],
    keyPage: 'https://platform.claude.com/keys/api-keys',
    docs: 'https://platform.claude.com/docs/en/get-api-key',
  },
  openai: {
    note: 'ChatGPT Free and Plus do not include API use. ChatGPT Pro and Business include monthly API credits that you have to claim.',
    steps: [
      'Open platform.openai.com and sign in, or create an account. Your first key needs a phone number for verification.',
      'Open **Settings → Billing** (platform.openai.com/settings/organization/billing/overview) and add credits (minimum $5). Automatic reload is on by default: switch it off if you don\'t want to be charged again.',
      'Open **API keys** (platform.openai.com/api-keys), create a new secret key and name it "JobTrail".',
      'Copy the key.',
      'Recommended: set a monthly spend limit under **Settings → Limits**.',
    ],
    keyPage: 'https://platform.openai.com/api-keys',
    docs: 'https://developers.openai.com/api/docs/quickstart',
  },
}
