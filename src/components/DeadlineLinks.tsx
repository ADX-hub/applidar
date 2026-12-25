import { gmailLink, GMAIL_LINK_TITLE, type Deadline } from '../lib/data'
import { calendarLink } from '../lib/deadlines'

const LINK = 'rounded-md border border-line px-3 py-2 text-sm font-medium transition duration-150 hover:bg-bg active:scale-[0.97]'

/** Opens the email a deadline was read from, or a filled-in Google Calendar event. Both are plain links. */
export default function DeadlineLinks({ deadline, company, email }: { deadline: Deadline; company: string; email?: string }) {
  return (
    <>
      <a className={LINK} href={gmailLink(deadline, email)} target="_blank" rel="noreferrer" title={GMAIL_LINK_TITLE}>Open email</a>
      <a className={LINK} href={calendarLink(deadline, company, email)} target="_blank" rel="noreferrer"
        title="Opens Google Calendar with the event filled in. You save it there.">Add to Google Calendar</a>
    </>
  )
}
