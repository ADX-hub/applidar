import type { Email, EventType } from './extraction.ts'

// Finds the time by which the user has to act ("within 48 hours", "by tomorrow 5 PM", "before 28 Dec, 11:59 PM IST"),
// and the time of a scheduled interview. Fixed rules only. A time the *employer* gives itself ("we will reply within
// 48 hours") or that runs only once a test has started is not a deadline. When in doubt: nothing.

export type DeadlineKind = 'assessment' | 'interview' | 'reply'
export interface Deadline {
  kind: DeadlineKind
  due: Date
  /** The words it was read from. */
  phrase: string
}

const HOUR = 3_600_000
const DAY = 24 * HOUR
const MAX_AHEAD = 90 * DAY
export const DEFAULT_ZONE = 'Asia/Kolkata'

// ---------------------------------------------------------------- time zones

type Zone = string | number // an IANA name, or minutes east of UTC
const ZONES: Record<string, Zone> = {
  ist: 330, utc: 0, gmt: 0, z: 0, sgt: 480, hkt: 480, gst: 240, pkt: 300, jst: 540,
  et: 'America/New_York', est: 'America/New_York', edt: 'America/New_York', ct: 'America/Chicago', cst: 'America/Chicago', cdt: 'America/Chicago',
  mt: 'America/Denver', mst: 'America/Denver', mdt: 'America/Denver', pt: 'America/Los_Angeles', pst: 'America/Los_Angeles', pdt: 'America/Los_Angeles',
  bst: 'Europe/London', cet: 'Europe/Paris', cest: 'Europe/Paris', aest: 'Australia/Sydney', aedt: 'Australia/Sydney',
}
const ZONE = String.raw`(?:(?:utc|gmt)\s*([+-])\s*(\d{1,2})(?::?(\d\d))?|(${Object.keys(ZONES).filter((z) => z !== 'z').join('|')})\b)`

function offsetMinutes(at: number, zone: Zone) {
  if (typeof zone === 'number') return zone
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(at).map((x) => [x.type, Number(x.value)]))
  return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(at / 1000) * 1000) / 60_000)
}
interface Day { y: number; m: number; d: number }
/** The calendar day in that zone. */
function dayIn(at: Date, zone: Zone): Day {
  const t = new Date(at.getTime() + offsetMinutes(at.getTime(), zone) * 60_000)
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() }
}
function toUtc(day: Day, h: number, min: number, zone: Zone) {
  const wall = Date.UTC(day.y, day.m - 1, day.d, h, min)
  const first = wall - offsetMinutes(wall, zone) * 60_000
  return new Date(wall - offsetMinutes(first, zone) * 60_000) // again, in case the clocks change in between
}
const plusDays = (day: Day, n: number): Day => {
  const t = new Date(Date.UTC(day.y, day.m - 1, day.d + n))
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() }
}
const weekday = (day: Day) => new Date(Date.UTC(day.y, day.m - 1, day.d)).getUTCDay()
const real = (day: Day) => {
  const back = plusDays(day, 0)
  return back.m === day.m && back.d === day.d
}

// ---------------------------------------------------------------- dates and times in text

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\b\\.?'
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const DATES: [RegExp, (m: RegExpExecArray, sent: Day) => Day | null][] = [
  [/\b(20\d\d)-(\d\d)-(\d\d)(?!\d)/, (m) => ({ y: +m[1], m: +m[2], d: +m[3] })],
  [new RegExp(String.raw`\b(\d{1,2})(?:st|nd|rd|th)?(?: of)?[ -]*${MONTH},?(?:[ -]*(20\d\d))?`, 'i'), (m, sent) => named(+m[1], m[2], m[3], sent)],
  [new RegExp(String.raw`\b${MONTH} *(\d{1,2})(?:st|nd|rd|th)?\b(?!:)(?:,? *(20\d\d))?`, 'i'), (m, sent) => named(+m[2], m[1], m[3], sent)],
  // Day first, as in India and Europe, unless only month first is possible.
  [/\b(\d{1,2})[/.-](\d{1,2})[/.-]((?:20)?\d\d)\b/, (m) => {
    const y = m[3].length === 2 ? 2000 + +m[3] : +m[3]
    return +m[2] > 12 ? { y, m: +m[1], d: +m[2] } : { y, m: +m[2], d: +m[1] }
  }],
  [/\b(?:today|tonight)\b/i, (_m, sent) => sent],
  [/\btomorrow\b/i, (_m, sent) => plusDays(sent, 1)],
  [new RegExp(String.raw`\b(${WEEKDAYS.join('|')})\b`, 'i'), (m, sent) => plusDays(sent, (WEEKDAYS.indexOf(m[1].toLowerCase()) - weekday(sent) + 7) % 7)],
]
function named(d: number, month: string, year: string | undefined, sent: Day): Day {
  const m = MONTHS.indexOf(month.slice(0, 3).toLowerCase()) + 1
  // No year: the next such day after the email.
  const y = year ? +year : Date.UTC(sent.y, m - 1, d) < Date.UTC(sent.y, sent.m - 1, sent.d - 1) ? sent.y + 1 : sent.y
  return { y, m, d }
}
const TIME = new RegExp(String.raw`\b(?:(\d{1,2})(?:[:.](\d\d))?(?::\d\d)? *(am|pm)\b|([01]?\d|2[0-3]):([0-5]\d)(?::\d\d)?\b(?: *(?:hrs|hours)\b)?|(noon|midnight)\b|(end of (?:the )?day|eod|cob|close of business)\b)(?: *\(?${ZONE}\)?)?`, 'i')

interface Found { due: Date; exact: boolean; end: number }
/** A date and/or time at the start of the text (a few words such as "on Friday," may come before). */
function readMoment(text: string, sentAt: Date, home: string, needTime = false): Found | null {
  const window = text.slice(0, 80)
  const t = TIME.exec(window)
  const time = t && t.index <= 45 ? t : null
  const zone: Zone = !time ? home
    : time[8] ? (time[8] === '-' ? -1 : 1) * (+time[9] * 60 + +(time[10] ?? 0)) : time[11] ? ZONES[time[11].toLowerCase()] : home
  const sent = dayIn(sentAt, zone)
  let day: Day | null = null
  let end = time ? time.index + time[0].length : 0
  for (const [re, read] of DATES) {
    const m = re.exec(window)
    if (!m || m.index > 45 || (m[0].toLowerCase() === 'may' && m[0] !== 'May')) continue
    day = read(m, sent)
    end = Math.max(end, m.index + m[0].length)
    break
  }
  if (day && !real(day)) return null
  if (!day && (!time || needTime || time.index > 12)) return null
  day ??= sent
  let h = 23
  let min = 59
  const exact = !!time && !time[7]
  if (time?.[1]) {
    if (+time[1] > 12 || +(time[2] ?? 0) > 59) return null
    h = (+time[1] % 12) + (time[3].toLowerCase() === 'pm' ? 12 : 0)
    min = +(time[2] ?? 0)
  } else if (time?.[4]) [h, min] = [+time[4], +time[5]]
  else if (time?.[6]) {
    if (time[6].toLowerCase() === 'noon') [h, min] = [12, 0] // "midnight" means the end of that day
  }
  if (needTime && !exact) return null
  return { due: toUtc(day, h, min, zone), exact, end }
}

// ---------------------------------------------------------------- what counts as a deadline

const WORDS: Record<string, number> = {
  one: 1, a: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, ten: 10, twelve: 12, fifteen: 15, 'twenty-four': 24, 'twenty four': 24,
  'forty-eight': 48, 'forty eight': 48, 'seventy-two': 72, 'seventy two': 72,
}
const SPAN = String.raw`(\d{1,3}|${Object.keys(WORDS).join('|')})(?: *\([^)]{1,20}\))?[ -]*(business |working |calendar )?(hours?|hrs?|days?|weeks?)\b`
// [pattern, may be short: a small number of hours is then not the length of a test]
const RELATIVE: [RegExp, boolean][] = [
  [new RegExp(String.raw`\bwithin (?:the )?(?:next )?${SPAN}`, 'gi'), false],
  [new RegExp(String.raw`\bin the next ${SPAN}`, 'gi'), true],
  [new RegExp(String.raw`\b(?:expir\w+|due|clos\w+|ends?|valid)(?: only)? (?:in|for|within) (?:the )?(?:next )?${SPAN}`, 'gi'), true],
  [new RegExp(String.raw`\b${SPAN}(?= (?:left|remaining|to go)\b)`, 'gi'), true],
  [new RegExp(String.raw`\b${SPAN}(?= to (?:complete|finish|submit|take|attempt|respond|reply|accept)\b)`, 'gi'), false],
]
const CUE = /\b(?:(?:on or )?before|by|until|till|(?:no|not) later than|latest by|deadline|due(?: date)?|expir(?:es?|ing|y)(?: date)?|valid (?:until|till|up ?to)|last (?:date|day)|clos(?:es?|ing)(?: date)?|ends?)\b/gi
const SCHEDULED = /\b(?:scheduled|confirmed|booked|rescheduled|fixed)\b(?: \w+){0,4}? (?:for|on|at|to)\b|\b(?:date|when|date (?:and|&) time)\s*[:–-]/gi

const ACTION = /\b(?:complet\w*|submit\w*|finish\w*|take|attempt\w*|upload\w*|respond\w*|reply|replying|confirm\w*|schedul(?:e|ing)|book|choos\w+|pick|select|accept\w*|fill|start|return|send|share|provide|sign|deadline|due|expir\w+|clos(?:es?|ing)|valid|last (?:date|day))\b/gi
const EMPLOYER = /\b(?:(?:we|they|our [\w ]{2,25}?|(?:the |a |your )?(?:recruit\w+|hiring team|team|hr))\s+(?:will|shall|aim|try|typically|usually|may|are|is)\b(?: \w+){0,3}|we'll(?: \w+){0,3}|hear(?:ing)? (?:back )?from (?:us|our)|get back to you|you (?:will|should|can|may) (?:receive|expect|hear|get)\b)/gi
const RUNS_ONCE_STARTED = /\bonce (?:you |the |it |test )*(?:\w+ )?(?:start|begin|open)|\bafter (?:you )?(?:start|begin|open)|\b(?:time|moment) you (?:start|begin)|\bduration\b|\bin one (?:sitting|go)\b|\btime limit\b/i
const TEST_WORDS = /\b(?:assessments?|assignment|test|challenge|questionnaire|quiz|exercise|hackerrank|codility)\b/i
const FORM_WORDS = /\b(?:form|documents?|availability|slot|offer|details)\b/i

const lastEnd = (re: RegExp, text: string) => {
  let last = { start: -1, end: -1 }
  for (const m of text.matchAll(re)) last = { start: m.index, end: m.index + m[0].length }
  return last
}
/** The user has to act by then, not the employer. */
function forUser(sentence: string, start: number, end: number) {
  const before = sentence.slice(0, start)
  const employer = lastEnd(EMPLOYER, before)
  const action = lastEnd(ACTION, before)
  if (employer.end >= 0) return action.start >= employer.end
  if (new RegExp(EMPLOYER.source, 'i').test(sentence.slice(end, end + 60)) && action.start < 0) return false
  return [...sentence.matchAll(ACTION)].length > 0
}

/** Sentences of what this email itself says: no quoted earlier mail, wrapped lines joined. */
function sentences(email: Email) {
  const body = email.text.split(/^\s*(?:On .{5,200}wrote:|-{2,} ?(?:Original|Forwarded) message.*)\s*$/im)[0].replace(/^\s*>.*$/gm, '')
  return [email.subject, ...body.split(/\n\s*\n/)].flatMap((part) => part
    .replace(/\s+/g, ' ').replace(/\b([ap])\. ?m\b\.?/gi, '$1m')
    .split(/(?<=[.!?;]) +(?=[A-Z•])/)).map((s) => s.trim()).filter(Boolean)
}

interface Candidate extends Found { phrase: string; test: boolean; sentence: string }

export function findDeadlines(email: Email, sentAt: Date, type: EventType, home: string = DEFAULT_ZONE): Deadline[] {
  if (type === 'rejected' || type === 'position_closed') return []
  try {
    offsetMinutes(0, home)
  } catch {
    home = DEFAULT_ZONE
  }
  const found: Candidate[] = []
  const meetings: Candidate[] = []
  const add = (list: Candidate[], sentence: string, start: number, end: number, due: Date, exact: boolean) => {
    const ahead = due.getTime() - sentAt.getTime()
    if (ahead <= 0 || ahead > MAX_AHEAD) return
    list.push({ due, exact, end, sentence, test: TEST_WORDS.test(sentence), phrase: sentence.slice(start, end).trim().slice(0, 120) })
  }

  for (const s of sentences(email)) {
    if (!RUNS_ONCE_STARTED.test(s)) {
      for (const [re, short] of RELATIVE) {
        for (const m of s.matchAll(re)) {
          const n = WORDS[m[1].toLowerCase()] ?? Number(m[1])
          const unit = m[3].toLowerCase()[0]
          const end = m.index + m[0].length
          if (!n || (unit === 'h' && n < 12 && !short) || !forUser(s, m.index, end)) continue
          // "within 48 hours of the interview" counts from something else than this email.
          if (/^ (?:of|after|from|before|prior to|following) (?!(?:the )?(?:receiv|receipt|this|date|time|email|mail|invitation|today|now|getting))/i.test(s.slice(end))) continue
          let due = new Date(sentAt.getTime() + n * (unit === 'h' ? HOUR : unit === 'd' ? DAY : 7 * DAY))
          if (/business|working/i.test(m[2] ?? '') && unit === 'd') {
            due = sentAt
            for (let left = n; left > 0;) {
              due = new Date(due.getTime() + DAY)
              if (![0, 6].includes(weekday(dayIn(due, home)))) left--
            }
          }
          add(found, s, m.index, end, due, false)
        }
      }
    }
    for (const m of s.matchAll(CUE)) {
      const from = m.index + m[0].length
      const at = readMoment(s.slice(from), sentAt, home)
      if (at && forUser(s, m.index, from + at.end)) add(found, s, m.index, from + at.end, at.due, at.exact)
    }
    // "Please complete the test tomorrow."
    const tomorrow = /\b(?:complete|submit|finish|take)\b[^.]{0,60}?\btomorrow\b/i.exec(s)
    if (tomorrow && forUser(s, tomorrow.index + 1, tomorrow.index + tomorrow[0].length)) {
      const at = readMoment(s.slice(tomorrow.index + tomorrow[0].length - 8), sentAt, home)
      if (at) add(found, s, tomorrow.index, tomorrow.index + tomorrow[0].length - 8 + at.end, at.due, at.exact)
    }
    if (type === 'interview') {
      for (const m of s.matchAll(SCHEDULED)) {
        const from = m.index + m[0].length
        const at = readMoment(s.slice(from), sentAt, home, true)
        if (at) add(meetings, s, m.index, from + at.end, at.due, true)
      }
    }
  }

  // Application confirmations rarely ask for anything: only a test or a form counts there.
  const usable = type === 'applied' || type === 'acknowledged' ? found.filter((c) => c.test || FORM_WORDS.test(c.sentence)) : found
  const earliest = (list: Candidate[]) => {
    const first = list.reduce<Candidate | null>((a, b) => (a && a.due <= b.due ? a : b), null)
    if (!first || first.exact) return first
    // "24 hours left" and "by 28 Dec, 11:59 PM" in one email are the same deadline: the written time is the precise one.
    return list.find((c) => c.exact && Math.abs(c.due.getTime() - first.due.getTime()) <= DAY) ?? first
  }
  const out: Deadline[] = []
  const act = earliest(usable)
  if (act) out.push({ kind: type === 'assessment' || act.test ? 'assessment' : 'reply', due: act.due, phrase: act.phrase })
  const meet = earliest(meetings)
  if (meet) out.push({ kind: 'interview', due: meet.due, phrase: meet.phrase })
  return out
}

// ---------------------------------------------------------------- "we received your assessment"

const HOW = String.raw`(?:(?:video|online|coding|technical|recorded|pre-?recorded|one-?\s?way|take-?home|written|aptitude|skills?|virtual|screening|first|second|final|completed|recent) ){0,3}`
const NOT_IT = String.raw`(?! (?:request|invit|slot|link|schedul|feedback|availab|booking|details|dates?\b|preference|form\b|question|prep|tips|guide|course))`
const WORK = String.raw`${HOW}(assessments?|assignment|test|challenge|quiz|questionnaire|exercise|case study|interview)\b${NOT_IT}`
const SUBMITTED = [
  String.raw`\byour ${WORK}[^.!?]{0,80}? (?:has|have|was|were|is) (?:(?:now|been|successfully|also) ){0,3}(?:submitted|received|completed|recorded)\b`,
  String.raw`\b(?:received|recorded) your ${WORK}`,
  String.raw`\bthank(?:s| you)(?: so much| very much)? for (?:successfully )?(?:completing|submitting|taking|finishing|recording|attending) (?:the |your |our |an? )?${WORK}`,
  String.raw`\byou(?:'ve|’ve| have)? (?:now )?(?:successfully )?(?:completed|submitted|finished) (?:the|your|our|an?) ${WORK}`,
  String.raw`^(?:re: )?(?:your )?${WORK} (?:successfully )?(?:submitted|received|completed)\b`,
].map((p) => new RegExp(p, 'i'))
/** "Once your test has been submitted", "we have not received your test": nothing was handed in yet. */
const NOT_YET = /\b(?:if|once|when|after|until|till|unless|before|whether|as soon as|should|must|please|ensure|make sure|not|never|yet|reminder|will)\b|n['’]t\b/i

/** The email confirms that the user handed in an assessment, or did an interview. Null when it says anything less clear. */
export function findSubmission(email: Email): { kind: 'assessment' | 'interview'; phrase: string } | null {
  for (const s of sentences(email)) {
    for (const re of SUBMITTED) {
      const m = re.exec(s)
      if (m && !NOT_YET.test(s.slice(0, m.index + m[0].length))) {
        return { kind: m[1].toLowerCase() === 'interview' ? 'interview' : 'assessment', phrase: m[0].trim() }
      }
    }
  }
  return null
}
