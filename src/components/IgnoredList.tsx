import { formatDate, gmailLink, GMAIL_LINK_TITLE, updateMessages, type ReviewMessage } from '../lib/data'
import { change, dropIgnored, fadeRows } from '../lib/store'
import { Button } from './ui'

/** Emails the AI took for "not about an application". Restoring puts them back in Needs review for good. */
export default function IgnoredList({ emails, gmailEmail }: {
  emails: ReviewMessage[]; gmailEmail?: string
}) {
  const restore = async (list: ReviewMessage[]) => {
    const ids = list.map((m) => m.gmail_message_id)
    await fadeRows(ids)
    await change(() => dropIgnored(ids), () => updateMessages(ids, 'needs_review'), ['ignored', 'review', 'counts'])
  }
  if (!emails.length) return <p className="py-6 text-center text-muted">The AI hasn't ignored any emails.</p>
  return (
    <div className="space-y-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-muted">The AI read these and answered that they aren't about an application you made. Restored emails go to Needs review and are never ignored automatically again.</p>
        <Button variant="outline" className="ml-auto" onClick={() => restore(emails)}>Restore all ({emails.length})</Button>
      </div>
      <ol className="divide-y divide-line">
        {emails.map((m, i) => (
          <li key={m.gmail_message_id} data-row={m.gmail_message_id} className="flex flex-wrap items-center gap-2 py-2">
            <span className="w-6 text-muted tabular-nums">{i + 1}</span>
            <span className="font-medium">{m.sender_domain ?? 'Unknown sender'}</span>
            <span className="text-muted">{formatDate(m.received_at)}</span>
            <span className="ml-auto flex items-center gap-2">
              <a className="px-2 underline" target="_blank" rel="noreferrer" title={GMAIL_LINK_TITLE} href={gmailLink(m, gmailEmail)}>Open in Gmail</a>
              <Button variant="outline" onClick={() => restore([m])}>Restore</Button>
            </span>
          </li>
        ))}
      </ol>
    </div>
  )
}
