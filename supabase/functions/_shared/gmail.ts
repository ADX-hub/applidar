import type { Email } from './extraction.ts'
import type { IgnoreRule } from './ignore.ts'

const API = 'https://gmail.googleapis.com/gmail/v1/users/me'

/** Google access is gone (expired, revoked): the user has to reconnect. */
export class ReconnectNeeded extends Error {}

// Narrow on purpose: only mail matching this is ever opened. {} means OR in Gmail search.
const SENDERS = [
  'jobs-noreply@linkedin.com', 'naukri.com', 'indeed.com', 'indeedemail.com', 'wellfound.com', 'angel.co',
  'instahyre.com', 'foundit.in', 'greenhouse.io', 'greenhouse-mail.io', 'lever.co', 'myworkday.com',
  'smartrecruiters.com', 'ashbyhq.com', 'iimjobs.com', 'hirist.com', 'workablemail.com', 'ats.rippling.com',
  'kekamail.com', 'icims.com', 'taleo.net',
]
// Job-alert senders under the domains above: never an application, so never opened.
const EXCLUDED = ['jobalert.indeed.com', 'match.indeed.com', 'jobalerts-noreply@linkedin.com', 'ambitionbox.com', 'topresume.com']
const SUBJECTS = [
  '"your application"', '"thank you for applying"', '"thanks for applying"', '"application received"',
  '"application for"', '"application to"', '"application status"', 'interview', 'assessment', '"coding test"',
  '"coding challenge"', 'shortlisted', '"offer letter"', '"job offer"', '"offer of employment"', 'candidature',
]

/**
 * Gmail's list API skips Trash and Spam unless asked, so new mail is never pulled from there.
 * Senders the user always ignores are left out here, so their mail is never opened. Rules with a
 * subject are checked after fetching (see ignore.ts). Rule values are restricted by the database.
 */
export const buildQuery = (after: Date, rules: IgnoreRule[] = []) => {
  const senders = [...EXCLUDED, ...rules.filter((r) => !r.subject_contains).map((r) => r.sender)]
    .filter((s) => /^[a-z0-9._%+@-]+$/.test(s))
  return `{${SENDERS.map((s) => `from:${s}`).join(' ')} ${SUBJECTS.map((s) => `subject:${s}`).join(' ')}} -from:me ${senders.map((s) => `-from:${s}`).join(' ')} after:${Math.floor(after.getTime() / 1000)}`
}

/** GET with backoff. Returns null for 404 (message deleted since it was listed). */
export async function gmailGet<T>(token: string, path: string): Promise<T | null> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${API}${path}`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(20_000),
    })
    if (res.ok) return await res.json()
    if (res.status === 404) return null
    if (res.status === 401) throw new ReconnectNeeded()
    if ((res.status === 403 || res.status === 429 || res.status >= 500) && attempt < 3) {
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt + Math.random() * 500))
      continue
    }
    throw new Error(`Gmail API returned ${res.status}`)
  }
}

interface Part {
  mimeType?: string
  filename?: string
  body?: { data?: string }
  parts?: Part[]
  headers?: { name: string; value: string }[]
}
export interface GmailMessage {
  id: string
  threadId: string
  internalDate: string
  payload: Part
}

const decode = (s: string) =>
  new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)))

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', ndash: '–', mdash: '—', middot: '·',
}
const codePoint = (n: number) => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '')
const entities = (s: string) =>
  s.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (m, hex, dec, name) =>
    hex ? codePoint(parseInt(hex, 16)) : dec ? codePoint(Number(dec)) : (ENTITIES[name.toLowerCase()] ?? m))

/** Plain text for pattern matching only. The result is never rendered as HTML. */
export function htmlToText(html: string) {
  return entities(
    html
      .replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/<(br|\/p|\/div|\/tr|\/h\d|\/li|\/table)\b[^>]*>/gi, '\n')
      .replace(/<[^>]*>/g, ' '),
  )
}

const INVISIBLE = /​|‌|‍|‎|‏|⁠|﻿|­|͏/g
const tidy = (s: string) =>
  s.replace(/\r/g, '').replace(INVISIBLE, '')
    .split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).join('\n')
    .replace(/\n{3,}/g, '\n\n').trim()

export function toEmail(msg: GmailMessage): Email {
  const found: Record<string, string> = {}
  const walk = (p: Part) => {
    if (p.body?.data && !p.filename && p.mimeType && !(p.mimeType in found)) found[p.mimeType] = decode(p.body.data)
    p.parts?.forEach(walk)
  }
  walk(msg.payload)
  const header = (n: string) => msg.payload.headers?.find((h) => h.name.toLowerCase() === n)?.value ?? ''
  const html = found['text/html'] ?? ''
  const plain = tidy(found['text/plain'] ?? '')
  const links = [...html.matchAll(/href\s*=\s*["'](https?:[^"']+)["']/gi)]
    .map((m) => entities(m[1]))
    .concat(plain.match(/https?:\/\/[^\s<>)]+/g) ?? [])
  return {
    from: header('from'),
    subject: header('subject'),
    text: (plain.length > 40 || !html ? plain : tidy(htmlToText(html))).slice(0, 20_000),
    links: links.slice(0, 100),
    messageId: header('message-id').replace(/^\s*<|>\s*$/g, '').slice(0, 998) || undefined,
  }
}
