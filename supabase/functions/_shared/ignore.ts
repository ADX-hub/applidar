import type { Email } from './extraction.ts'
import { parseSender } from './rules.ts'

/** "Always ignore emails like this": a sender (address or domain) and optionally text in the subject. */
export interface IgnoreRule {
  sender: string
  subject_contains: string | null
}

export function isIgnoredByUser(email: Pick<Email, 'from' | 'subject'>, rules: IgnoreRule[]) {
  const { address, domain } = parseSender(email.from)
  const subject = email.subject.toLowerCase()
  return rules.some((r) => {
    const sender = r.sender.toLowerCase()
    const senderOk = sender.includes('@') ? address === sender : domain === sender || domain.endsWith(`.${sender}`)
    return senderOk && (!r.subject_contains || subject.includes(r.subject_contains.trim().toLowerCase()))
  })
}
