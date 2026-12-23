import { CHECKED, PROVIDER_INFO, PROVIDERS } from '../../supabase/functions/_shared/providers.ts'
import { formatDate } from '../lib/data'
import { GUIDES } from '../lib/guides'
import { ProviderFacts } from './AiCard'
import { Alert, Card } from './ui'

const bold = (s: string) => s.split('**').map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : part))

/** One expandable guide per provider, free ones first. */
export default function KeyGuides() {
  return (
    <Card title="How to get an API key">
      <div className="divide-y divide-line text-sm">
        {PROVIDERS.map((id) => {
          const p = PROVIDER_INFO[id]
          const g = GUIDES[id]
          return (
            <details key={id} className="py-3 first:pt-0 last:pb-0">
              <summary className="cursor-pointer select-none"><span className="font-medium">{p.label}</span> <span className="text-muted">{p.badge}</span></summary>
              <div className="mt-3 space-y-3">
                <ProviderFacts provider={id} />
                {g.note && <p>{g.note}</p>}
                <ol className="list-decimal space-y-1.5 pl-5">
                  {g.steps.map((s) => <li key={s}>{bold(s)}</li>)}
                  <li>In JobTrail: <strong>Settings → AI → Provider: {p.label}</strong>, paste the key and click <strong>Check key</strong>.</li>
                </ol>
                <Alert tone="warn">Copy the key only into JobTrail. Never share it in chats, emails or screenshots. Most sites show it only once.</Alert>
                <a href={g.keyPage} target="_blank" rel="noreferrer" className="inline-block rounded-md bg-accent px-3 py-2 font-medium text-white hover:opacity-90">
                  Open {p.label} key page
                </a>
                <p className="text-muted">
                  Last checked: {formatDate(CHECKED)} · <a href={g.docs} target="_blank" rel="noreferrer" className="underline">Official docs</a>. Menus can change; if a step doesn't match, follow the docs.
                </p>
              </div>
            </details>
          )
        })}
      </div>
    </Card>
  )
}
