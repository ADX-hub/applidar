import type { ReactNode } from 'react'
import { gmailLink, GMAIL_LINK_TITLE, SAMPLE_EMAIL } from '../lib/data'
import { setNotice } from '../lib/store'
import { demo } from '../lib/supabase'

/** Opens an email in Gmail. The demo's emails don't exist, so there it only says so. */
export default function EmailLink({ mail, email, className, label, children }: {
  mail: Parameters<typeof gmailLink>[0]; email?: string; className?: string; label?: string; children: ReactNode
}) {
  if (demo) return <button type="button" className={className} aria-label={label} title={SAMPLE_EMAIL} onClick={() => setNotice(SAMPLE_EMAIL, 'ok')}>{children}</button>
  return <a className={className} href={gmailLink(mail, email)} target="_blank" rel="noreferrer" title={GMAIL_LINK_TITLE} aria-label={label}>{children}</a>
}
