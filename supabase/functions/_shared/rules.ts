import type { Email, EventType, Extraction } from './extraction.ts'

// Pattern parsers for templated job emails. They never claim an offer: that always goes to AI or the user.

const PLATFORMS: [RegExp, string, 'board' | 'ats'][] = [
  [/(^|\.)linkedin\.com$/, 'LinkedIn', 'board'],
  [/(^|\.)naukri\.com$/, 'Naukri', 'board'],
  [/(^|\.)indeed(email)?\.com$/, 'Indeed', 'board'],
  [/(^|\.)(wellfound\.com|angel\.co)$/, 'Wellfound', 'board'],
  [/(^|\.)instahyre\.com$/, 'Instahyre', 'board'],
  [/(^|\.)(foundit\.(in|com)|monsterindia\.com)$/, 'Foundit', 'board'],
  [/(^|\.)(greenhouse\.io|greenhouse-mail\.io)$/, 'Greenhouse', 'ats'],
  [/(^|\.)lever\.co$/, 'Lever', 'ats'],
  [/(^|\.)(myworkday\.com|myworkdayjobs\.com|workday\.com)$/, 'Workday', 'ats'],
  [/(^|\.)smartrecruiters\.com$/, 'SmartRecruiters', 'ats'],
  [/(^|\.)ashbyhq\.com$/, 'Ashby', 'ats'],
  [/(^|\.)(workable\.com|workablemail\.com)$/, 'Workable', 'ats'],
  [/(^|\.)rippling\.com$/, 'Rippling', 'ats'],
  [/(^|\.)(keka\.com|kekamail\.com)$/, 'Keka', 'ats'],
  [/(^|\.)icims\.com$/, 'iCIMS', 'ats'],
  [/(^|\.)taleo\.net$/, 'Taleo', 'ats'],
]

export function parseSender(from: string) {
  const address = (/<([^<>]+)>\s*$/.exec(from)?.[1] ?? from).trim().toLowerCase()
  const name = /^\s*"?([^"<]*?)"?\s*</.exec(from)?.[1].trim() ?? ''
  const at = address.lastIndexOf('@')
  return { name, local: address.slice(0, Math.max(at, 0)), domain: address.slice(at + 1) }
}

export function platformOf(from: string) {
  const { domain } = parseSender(from)
  const hit = PLATFORMS.find(([re]) => re.test(domain))
  return hit ? { name: hit[1], kind: hit[2] } : null
}

const NOISE =
  /job alerts?\b|jobs? (you may|for you|matching|based on|similar)|recommended (jobs?|for you)|new jobs?\b|\d+\+? (new )?(jobs?|openings)|\bis hiring\b|\bare hiring\b|newsletter|digest|verify your|verification code|\botp\b|password|people you may know|(viewed|views of) your profile|profile (view|strength|update)|wants to connect|webinar/i
const CONFIRM_SUBJECT =
  /thank(s| you) for (applying|your application|your interest)|application (was |has been |is )?(successfully )?(sent|received|submitted|confirmation)|^indeed application:|\byou(('ve| have)? successfully)? applied|we('ve| have)? received your application/i
const ACK =
  /thank(s| you) for (applying|your application|submitting your application|your interest in)|received your (job )?application|application (was |has been |is )?(successfully )?(received|submitted|sent)|items were sent to|\byou(('ve| have)? successfully| have) applied|application was viewed/i
const REJECT =
  /\bnot (be )?(moving|proceeding|progressing|move|proceed|progress) (forward|ahead|further|with)|with (other|another) (candidate|applicant)s?|decided not to|not been (selected|shortlisted|successful)|(was|were) not (selected|shortlisted|successful)|no longer (under|in|being) consider|position has been filled|regret to inform/i
const INTERVIEW =
  /invit(e|ing|ation)\b[^.\n]{0,40}\binterview\b|schedule (an|your|the) (\w+ ){0,3}interview|interview (has been |is )?(scheduled|confirmed|invitation)/i
const ASSESS =
  /(complete|take|start|invited? (you )?to)\b[^.\n]{0,60}\b(assessment|coding (test|challenge)|online test|hackerrank|codility|hackerearth|take-home)\b|(assessment|coding (test|challenge)|online test) (invitation|invite|link)/i
const JOB_SIGNAL =
  /\b(application|applied|applying|applicant|candidate|candidature|recruit\w*|hiring|interview\w*|assessment|shortlist\w*|job offer|offer letter|requisition)\b/i

/** True if the pattern occurs outside a conditional sentence ("if you are selected, we will schedule an interview"). */
function states(re: RegExp, text: string) {
  return text.split(/(?<=[.!?])\s+|\n{2,}/).some((sentence) => {
    const m = re.exec(sentence)
    return m !== null && !/\b(if|should you|whether|in case)\b/i.test(sentence.slice(0, m.index + m[0].length))
  })
}

const ROLE =
  /\b(engineer|developer|analyst|manager|intern|internship|designer|scientist|consultant|associate|lead|specialist|architect|administrator|executive|trainee|officer|tester|programmer|sde|head|director|representative)\b/i
const NOT_A_COMPANY = /^(us|you|this|that|a|an|your|we|be|it|any|all|other|another)\b|^[a-z]{0,4}[-_]?\d+$/i

function clean(s: string | undefined, max: number) {
  const v = s
    ?.replace(/\s+/g, ' ')
    .replace(/^(the|our)\s+/i, '')
    .split(/[!|]|[.,;:](?=\s|$)|\s[-–—]\s/)[0]
    .replace(/\s+(position|role|job|opening)$/i, '')
    .replace(/^["'“”‘’*\s]+|["'“”‘’*\s]+$/g, '')
  return v && v.length > 1 && v.length <= max ? v : null
}

// Title + company in one phrase.
const PAIRS = [
  /(?:application|applied|applying|apply|interest)\s+(?:to|for|in)\s+(?:the |our )?([^.!\n]{3,120}?)(?:\s+(?:position|role|job|opening))?(?:\s*\([^)]*\))?\s+(?:at|with)\s+([^\n]{2,80})/i,
  /application (?:received|submitted|confirmation)\s*[:–-]\s*([^\n]{3,120}?)\s+(?:at|with|[-–|])\s+([^\n]{2,80})/i,
  /interview(?: invitation| scheduled| confirmed)?\s*(?:for|[:–-])\s*(?:the )?([^.!\n]{3,120}?)\s+(?:at|with)\s+([^\n]{2,80})/i,
]
// One name, which may turn out to be a title or a company.
const SINGLES = [
  /^indeed application: ([^\n]{2,120})/i,
  /application was (?:sent to|viewed by) ([^\n]{2,80})/i,
  /items were sent to ([^\n]{2,80})/i,
  /your update from ([^\n]{2,80})/i,
  /(?:application|applying|applied)(?: to| at| with| for) ([^\n]{2,80})/i,
  /interview (?:with|at) ([^\n]{2,80})/i,
  /interest in (?:joining |working at |a career at |opportunities at )?([^\n]{2,80})/i,
]

function findNames(email: Email) {
  let title: string | null = null
  for (const source of [email.subject, email.text.slice(0, 2500)]) {
    for (const re of PAIRS) {
      const m = re.exec(source)
      const t = clean(m?.[1], 150)
      const c = clean(m?.[2], 80)
      if (t && c && !ROLE.test(c) && !NOT_A_COMPANY.test(c)) return { title: t, company: c }
    }
    for (const [i, re] of SINGLES.entries()) {
      const v = clean(re.exec(source)?.[1], 80)
      if (!v || NOT_A_COMPANY.test(v)) continue
      if (i === 0 || ROLE.test(v)) title ??= v
      else return { title, company: v }
    }
  }
  return { title, company: null }
}

/** Job boards repeat a "title / company / location" block. Read the line above the company. */
function titleFromBlock(text: string, company: string) {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
  const i = lines.findIndex((l, n) =>
    n > 0 && (l === company || l.startsWith(`${company} · `) || l.startsWith(`${company} - `)))
  const t = i > 0 ? lines[i - 1] : ''
  return t && t.length <= 120 && !/[.!?:]$|application|^(hi|hello|dear)\b/i.test(t) ? t : null
}

function companyFromSender(from: string) {
  const { name, local, domain } = parseSender(from)
  if (/myworkday/.test(domain) && !/no-?reply|workday|notification/.test(local)) return clean(local, 80)
  const v = clean(
    name.replace(/\b(recruiting|recruitment|careers?|talent( acquisition)?|hiring|team|hr|jobs|no-?reply|notifications?)\b/gi, '').trim(),
    80,
  )
  return v && !/greenhouse|lever|workday|smartrecruiters|ashby|workable|rippling|keka|icims|taleo|@/i.test(v) ? v : null
}

function jobUrl(links: string[]) {
  for (const link of links) {
    const linkedin = /^https:\/\/www\.linkedin\.com\/(?:comm\/)?jobs\/view\/(?:[\w%-]*-)?(\d+)/.exec(link)
    if (linkedin) return `https://www.linkedin.com/jobs/view/${linkedin[1]}`
    const ats = /^https:\/\/(?:(?:job-)?boards\.greenhouse\.io|jobs\.lever\.co)\/[\w./-]+/.exec(link)
    if (ats) return ats[0]
  }
  return null
}

export type RulesResult =
  | { kind: 'match'; data: Extraction }
  | { kind: 'ignore' }
  | { kind: 'unknown'; company: string | null }

export function parseWithRules(email: Email): RulesResult {
  const platform = platformOf(email.from)
  const body = email.text.slice(0, 6000)
  const all = `${email.subject}\n\n${body}`
  const confirm = CONFIRM_SUBJECT.test(email.subject)
  if (!confirm && NOISE.test(email.subject)) return { kind: 'ignore' }
  if (!JOB_SIGNAL.test(all)) return { kind: 'ignore' }

  let type: EventType | null = null
  if (states(REJECT, all)) type = 'rejected'
  else if (!confirm && states(INTERVIEW, all)) type = 'interview'
  else if (!confirm && states(ASSESS, all)) type = 'assessment'
  else if (confirm || states(ACK, all)) {
    type = platform?.kind === 'board' && !/viewed/i.test(email.subject) ? 'applied' : 'acknowledged'
  }

  const names = findNames(email)
  const company = names.company ?? (platform?.kind === 'ats' ? companyFromSender(email.from) : null)
  // From an unknown sender only trust confirmations and rejections; the rest needs AI or the user.
  const trusted = platform !== null || confirm || type === 'rejected'
  if (!type || !company || !trusted) return { kind: 'unknown', company }

  return {
    kind: 'match',
    data: {
      event_type: type,
      company,
      job_title: names.title ?? (platform?.kind === 'board' ? titleFromBlock(body, company) : null),
      location: null,
      work_mode: null,
      requisition_id:
        /\b(?:req(?:uisition)?|job)\s*(?:id|no\.?|number|#)\s*[:#]?\s*([A-Z]{0,4}[-_]?\d{3,12})\b/i.exec(all)?.[1] ?? null,
      recruiter_name: null,
      recruiter_email: null,
      job_url: jobUrl(email.links),
      platform: platform?.name ?? 'Company website',
      confidence: platform ? 0.9 : 0.75,
    },
  }
}
