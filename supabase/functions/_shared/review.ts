/** Why an email or application is in Needs review. Codes are stored; the text lives only here. */
export const REVIEW_REASONS = {
  // Emails
  not_checked: 'Not checked by AI yet',
  ai_limit_day: 'Waiting for AI: daily limit reached',
  ai_limit_minute: 'Waiting for AI: too many emails this minute',
  ai_waiting: "Waiting for AI: the provider couldn't be used",
  ai_unusable: "AI read it but didn't give a usable answer",
  ai_no_company: 'AI found no company name in the email',
  ai_unsure_company: "AI wasn't sure about the company: the name it gave isn't in the email, or isn't a name",
  ai_no_status: "AI couldn't tell what the email means for your application",
  failed: 'Could not be read after several tries',
  restored: 'You restored it from Ignored by AI',
  unclear: "The built-in rules couldn't read it",
  advert: 'Looks like an advert for a course, but mentions an application',
  // Applications
  two_matches: 'Could match two applications',
  offer: 'Looks like an offer: please confirm',
  ai_unsure: "AI wasn't sure about the company or the status",
  rules_unsure: "The built-in rules weren't sure about the status",
  contradicts: 'A new email contradicts the closed status',
  stale: 'Its email no longer looks like an application',
} as const
export type ReviewReason = keyof typeof REVIEW_REASONS

export const reviewText = (code: string | null) => REVIEW_REASONS[code as ReviewReason] ?? 'Please check'

/** The AI hasn't read these, or couldn't finish, so asking again can help. */
const ASK: string[] = ['not_checked', 'ai_limit_day', 'ai_limit_minute', 'ai_waiting', 'ai_unusable', 'failed', 'unclear'] satisfies ReviewReason[]
export const canAskAi = (code: string | null) => ASK.includes(code ?? 'unclear')

/** Every state an email shown in Needs review can be in, as long as it has a reason. */
export const REVIEW_RESULTS = ['needs_review', 'pending_ai', 'pending', 'failed']

/** What one sync, or one slice of it, did. Counts only. */
export interface Summary {
  added: number      // new applications
  updated: number    // existing ones an email changed or was added to
  unchanged: number  // read again, already up to date
  ignored: number    // by the rules, your own rules, or deleted in Gmail
  ignored_ai: number
  review: number     // emails and applications sent to, or still in, Needs review
  waiting_ai: number // still waiting when it ended
  read_rules: number
  sent_ai: number
  filled: number
  suggested: number
  remaining: number
}
export const emptySummary = (): Summary => ({
  added: 0, updated: 0, unchanged: 0, ignored: 0, ignored_ai: 0, review: 0, waiting_ai: 0,
  read_rules: 0, sent_ai: 0, filled: 0, suggested: 0, remaining: 0,
})
/** Adds up slices, oldest first. The two "still open" numbers come from the last one. */
export function addSummaries(list: Partial<Summary>[]): Summary {
  const sum = emptySummary()
  for (const s of list) {
    for (const k of Object.keys(sum) as (keyof Summary)[]) sum[k] = k === 'waiting_ai' || k === 'remaining' ? s[k] ?? 0 : sum[k] + (s[k] ?? 0)
  }
  return sum
}
