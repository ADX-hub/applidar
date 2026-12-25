import { findSubmission } from './deadlines.ts'
import type { Email, EventType, Extraction } from './extraction.ts'
import { sameCompanyName } from './match.ts'

// Pattern parsers for templated job emails. They never claim an offer: that always goes to AI or the user.
// An email counts only if it confirms an application or updates one. Alerts, recommendations,
// profile-view and marketing mail are noise.

const PLATFORMS: [RegExp, string, 'board' | 'ats'][] = [
  [/(^|\.)linkedin\.com$/, 'LinkedIn', 'board'],
  [/(^|\.)naukri\.com$/, 'Naukri', 'board'],
  [/(^|\.)indeed(email)?\.com$/, 'Indeed', 'board'],
  [/(^|\.)(wellfound\.com|angel\.co)$/, 'Wellfound', 'board'],
  [/(^|\.)instahyre\.com$/, 'Instahyre', 'board'],
  [/(^|\.)(foundit\.(in|com)|monsterindia\.com)$/, 'Foundit', 'board'],
  [/(^|\.)hirist\.(com|tech)$/, 'HiRist', 'board'],
  [/(^|\.)iimjobs\.com$/, 'iimjobs', 'board'],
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
// Senders that only ever send content or marketing, never an application update.
const NOISE_SENDERS = /(^|\.)(ambitionbox\.com|topresume\.com|codingninjas\.com)$/

export function parseSender(from: string) {
  const address = (/<([^<>]+)>\s*$/.exec(from)?.[1] ?? from).trim().toLowerCase()
  const name = /^\s*"?([^"<]*?)"?\s*</.exec(from)?.[1].trim() ?? ''
  const at = address.lastIndexOf('@')
  return { name, local: address.slice(0, Math.max(at, 0)), domain: address.slice(at + 1), address }
}

export function platformOf(from: string) {
  const { domain } = parseSender(from)
  const hit = PLATFORMS.find(([re]) => re.test(domain))
  return hit ? { name: hit[1], kind: hit[2] } : null
}

/**
 * "Platform" is where the user applied. A tracking system (Lever, Workday…) on a company's careers page
 * is not a platform: the platform is the careers site, and the tracking system is kept separately.
 */
export function sourceOf(email: Pick<Email, 'from' | 'links'>, mine: OwnPlatform[] = []): { platform: string; ats: string | null; board: boolean } {
  const p = platformOf(email.from)
  if (p?.kind === 'board') return { platform: p.name, ats: null, board: true }
  return { platform: ownPlatform(email, mine)?.name ?? 'Company website', ats: p?.name ?? null, board: false }
}

/** One entry of the user's own platform list. Aliases are its earlier names. */
export interface OwnPlatform { name: string; aliases: string[] }
const NOT_A_SENDER = /^(company website|referral|other)$/i

/**
 * Some platforms write through a tracking system. The user's own list says which: the sender's name, or the
 * page on the tracking system that the email links to, must be exactly a name on that list.
 */
function ownPlatform(email: Pick<Email, 'from' | 'links'>, mine: OwnPlatform[]) {
  const pages = email.links.flatMap((l) => {
    const url = URL.canParse(l) ? new URL(l) : null
    return url && PLATFORMS.some(([re, , kind]) => kind === 'ats' && re.test(url.hostname)) ? [squash(url.pathname.split('/')[1] ?? '')] : []
  })
  const seen = [squash(parseSender(email.from).name), ...pages].filter((s) => s.length >= 4)
  return mine.find((p) => !NOT_A_SENDER.test(p.name) && !PLATFORMS.some(([, name]) => name === p.name)
    && [p.name, ...p.aliases].some((n) => seen.includes(squash(n))))
}

/** A platform can hire under a brand that shares the start of its name ("Tavo Data" of TavoLingo). Named twice or more, it is the employer. */
function brandOf(platform: string, text: string) {
  const count = new Map<string, number>()
  for (const [, first, second] of text.matchAll(/\b(\p{Lu}\p{L}{3,})(?=\s(\p{Lu}\p{L}+))/gu)) {
    if (first.length < platform.length && squash(platform).startsWith(first.toLowerCase())) {
      count.set(`${first} ${second}`, (count.get(`${first} ${second}`) ?? 0) + 1)
    }
  }
  const [brand, times] = [...count].sort((a, b) => b[1] - a[1])[0] ?? ['', 0]
  return times > 1 ? brand : null
}

const NOISE =
  /job alerts?\b|jobs? (you may|for you|matching|based on|similar)|recommended (jobs?|for you)|new jobs?\b|\d+\+? (new )?(jobs?|openings)|\bis hiring\b|\bare hiring\b|newsletter|digest|verify your|verification code|\botp\b|password|people you may know|(viewed|views of|viewing|checking) your profile|profile (views?|strength|update|was viewed|has been viewed)|wants to connect|webinar|invit(ed|ation|es you) to apply|apply to these|jobs? (to apply|you can apply)|top jobs|pick (your )?jobs|(hand-?)?picked (jobs|for you)|curated jobs|interview (questions|tips|experiences?)|salary (insights|report)/i
// "You applied to 4 jobs", "Applications sent": one summary for many jobs, never imported.
const SUMMARY =
  /\b(applied (to|for) \d+ (jobs?|positions?|roles?|companies|company)\b|\d+ (applications|jobs) (were |have been )?(sent|submitted|applied)|applications sent\b|application (summary|report)\b)/i
// "Don't forget to complete your application": it was started, or only suggested, but never sent.
const UNFINISHED = /\b(complete|finish|continue|resume|submit) your (job )?application\b/i
// Walk-ins and hiring drives the user may never have applied to: kept only if they continue a known thread.
const WALK_IN = /walk-?\s?in|hiring drive|recruitment drive|mega drive|virtual drive|campus drive/i

const CONFIRM_SUBJECT =
  /thank(s| you) for (applying|your (job )?application|your interest)|application (was |has been |is )?(successfully )?(sent|received|submitted|confirmation|acknowledg\w*)|^indeed application:|\byou(('ve| have)? successfully)? applied|we('ve| have)? received your application|confirming (the )?receipt/i
const ACK =
  /thank(s| you) for (applying|your application|submitting your application|your interest in)|received your (job )?application|application (was |has been |is )?(successfully )?(received|submitted|sent)|items were sent to|\byou(('ve| have)? successfully| have)? applied (to|for)\b|\byou(('ve| have)? successfully| have) applied|application was viewed|confirm(ing)? (the )?receipt of your|added (you |your (profile|application|cv|resume) )?to (our|the) (talent |candidate |hiring )?pipeline/i
// Clear rejections. The weak ones below can appear in other mail ("you compete with other candidates"), so
// on their own they put the email in Needs review instead of changing the status.
const REJECT =
  /\bnot (be )?(moving|proceeding|progressing|move|proceed|progress) (forward|ahead|further|with)|decided (not to (move|proceed|progress|pursue|continue)|to (move|go|proceed) (forward|ahead) with (other|another))|not been (selected|shortlisted|successful)|(was|were) not (selected|shortlisted|successful)|no longer (under|in|being) consider|regret to inform|unable to (offer you|move forward|progress)|\b(do|does|did)( not|n['’]t) (\w+ )?(match|meet|fit|align with)\b[^.\n]{0,60}\b(requirements?|criteria|needs|qualifications|role|position|looking for)\b|\bnot (a|the right|the best|a good|a close) (match|fit) for\b/i
const REJECT_WEAK = /with (other|another) (candidate|applicant)s?|decided not to/i
/** Safety net for refusals worded in a new way: "unfortunately" with a "not". Never about replies or feedback. */
const refusalHint = (text: string) => text.split(/(?<=[.!?])\s+|\n{2,}/).find((s) =>
  /\bunfortunately\b|\bsorry to (say|inform|tell)\b/i.test(s) && /\b(not|no longer|unable|cannot|another|other)\b|n['’]t\b/i.test(s)
  && /\b(application|profile|experience|background|skills|candidature|role|position|you)\b/i.test(s)
  && !/\b(reply|replies|respond|response|feedback|contact|everyone|mailbox|if)\b/i.test(s))?.match(/\b(unfortunately|sorry to \w+)\b.*/is)?.[0] ?? null
// The employer filled or removed the job, or let the application expire: not a rejection of the user.
const CLOSED =
  /position (has been |was |is )?(already )?(filled|closed)|(job|position|posting|role|opening|requisition|vacancy) (you applied (to|for) )?(is |has been |was )?(now )?(no longer (available|open|active)|filled|closed|cancelled|canceled|withdrawn|removed|put on hold)|(recruiter|employer|company|hiring team) (has )?(removed|closed|withdrawn) (this|the) (job|position|posting|opening)|no longer accepting applications|your applications?(?: (?:to|for|at|with) (?:(?!\bnot\b|\blink\b|\bsession\b)[^\n]){1,120}?)? (?:(?:has|have|is|was) )?(?:now |already )?expired\b/i
const INTERVIEW =
  /invit(e|ing|ation)\b[^.\n]{0,40}\binterview\b|schedule (an|your|the) (\w+ ){0,3}interview|interview (has been |is )?(scheduled|confirmed|invitation)|complete (your|the) (\w+ ){0,2}interview/i
const ASSESS =
  /(complete|take|start|submit|attempt|invited? (you )?to)\b[^.\n]{0,60}\b(assessment|assignment|coding (test|challenge)|online test|hackerrank|codility|hackerearth|take-home)\b|(assessment|coding (test|challenge)|online test) (invitation|invite|link)|assessment (will be |has been |is )?assigned|assigned (you )?(an|the|your) assessment/i
// A test platform link means a real test, even when the email also talks about screening.
const TEST_LINK = /^https:\/\/([\w-]+\.)*(hackerrank|codility|hackerearth|mettl|testgorilla|imocha|codesignal|testdome|glider)\.(com|ai|io)\//i
// Invited to screening is the next round, not an assessment.
const SCREENING =
  /\b(invit\w*|selected|shortlisted|moved|progress\w*|advanc\w*|congratulations)\b[^.\n]{0,60}\bscreening\b|\bscreening (call|round|stage|step|interview)\b/i
const SHORTLIST =
  /\bshortlisted\b|moved (you |your (profile|application) )?(forward |ahead )?to the next (round|stage|step)(?! in their\b)|(selected|chosen|cleared|qualified) for the next (round|stage|step)|\bnext round\b/i
const JOB_SIGNAL =
  /\b(application|applied|applying|applicant|candidate|candidature|recruit\w*|hiring|interview\w*|assessment|shortlist\w*|job offer|offer letter|requisition|position|vacancy)\b/i

/** The phrase matching the pattern outside a conditional sentence ("if you are selected, we will schedule an interview"). */
function stated(re: RegExp, text: string): string | null {
  for (const sentence of text.split(/(?<=[.!?])\s+|\n{2,}/)) {
    const m = re.exec(sentence)
    if (m && !/\b(if|should you|whether|in case)\b/i.test(sentence.slice(0, m.index + m[0].length))) return m[0]
  }
  return null
}

/** "Why?" for an event: which rule, and the few words that triggered it. Never more of the email. */
const reasonOf = (rule: string, phrase: string, weak = false) =>
  `${weak ? 'Unclear, so not applied: rule' : 'Rule'} "${rule}": "${phrase.replace(/\s+/g, ' ').trim().slice(0, 60)}"`

const ROLE =
  /\b(engineer|developer|analyst|manager|intern|internship|designer|scientist|consultant|associate|lead|specialist|architect|administrator|executive|trainee|officer|tester|programmer|sde|head|director|representative|raters?|trainers?|transcriptionist|annotator|professionals?|advocate|coordinator|strategist|technician|translator|evaluator|researcher|writer|editor|accountant|generalist)\b/i
const TEAM_WORDS = '(hiring|recruiting|recruitment|resourcing|talent( acquisition| attraction( and acquisition)?)?|careers?|hr|people|jobs) team'
const NOT_A_COMPANY = new RegExp(`^(us|you|this|that|a|an|your|we|be|it|any|all|other|another|has|have|is|was|were|been|will|following)\\b|^the following\\b|^[a-z]{0,4}[-_]?\\d+$|^${TEAM_WORDS}$`, 'i')

/** Words that start the rest of the sentence after a name: "Acme and the effort you've put into…". */
const REST = /\s+(?:and (?:for|the|your|our|will|we|are|have|appreciate|while|would)|(?:through|via) (?:our|the)|(?:has|have|was|is|will)(?: been| be| now)?|as an employer|received)(?=\s|[.,;:!]|$).*$/is
const JOB_ID = '[A-Z]{0,4}[-_]?\\d{4,12}'

/** A name cut from text. A " - " or comma ends a company ("Acme - Pune"), but both can be part of a job title. */
function clean(s: string | undefined, max: number, title = false) {
  const v = s
    ?.replace(/\*+/g, ' ').replace(/\s+/g, ' ').replace(/^[\s:|,–—-]+/, '')
    .replace(REST, '')
    .split(title ? /[!|]|[.;:](?=\s|$)/ : /[!|]|[.,;:](?=\s|$)|\s,|\s[-–—]\s/)[0]
    .replace(/^(the|our)\s+/i, '')
    .replace(/^((job )?(role|position|post|opening|title|vacancy) (of|for|as)|(role|position)\s*:)\s*:?\s*(the\s+)?/i, '')
    .replace(title ? /\s+(role|position|job|opening|opportunity)\s+(at|with|in|on|through)\s.*$/i : /$^/, '')
    .replace(/[\s,–-]+(position|role|job|opening|opportunity|vacancy|received)$/i, '')
    .replace(new RegExp(`\\s+${TEAM_WORDS}$`, 'i'), '') // "Acme Hiring team" -> "Acme"
    .replace(/^["'“”‘’\s]+|["'“”‘’,\s]+$/g, '')
    .replace(/․/g, '.')
  return v && v.length > 1 && v.length <= max ? v : null
}

/** "20417 - Associate Analyst", "Analyst (20417)": the number is the job ID, not part of the title. */
function splitJobId(title: string): { title: string; id: string | null } {
  const front = new RegExp(`^(${JOB_ID})\\s*[-–:]?\\s+(?=\\p{L})(.+)$`, 'u').exec(title)
  if (front) return { title: front[2], id: front[1] }
  const back = new RegExp(`^(.+?)\\s*(?:\\(\\s*(${JOB_ID})\\s*\\)|,\\s*(${JOB_ID}))$`).exec(title)
  return back ? { title: back[1], id: back[2] ?? back[3] } : { title, id: null }
}

const SENTENCE = /\b(will|have|has|had|be) (be|been|not|now|carefully|review\w*|received|decided|moved|submitted)\b|\b(your|you|we|our|you['’]ve|we['’]ve)\b|\breview your\b/i
const GENERIC = /^(sr|jr|senior|junior|posting|job|jobs|work|working|role|position|post|opening|vacancy|title|team|company|employer|client|application|applications|update|career|careers|hiring|recruiter|recruitment|recruiting|candidate|interview|assessment|register|join|open|new|next steps?|\d+ \w+( on .*)?)$/i
/** Not a sentence, not one general word, and not longer than a name is. */
export const plausibleCompany = (s: string) =>
  !SENTENCE.test(s) && !GENERIC.test(s) && !NOT_A_COMPANY.test(s) && s.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length <= 6
const plausibleTitle = (s: string) => !/^(exploring|joining|working|pursuing|a|an)\b/i.test(s) && !SENTENCE.test(s) && !GENERIC.test(s) && !NOT_A_COMPANY.test(s)

const ROLE_WORD = '(?:position|role|job|opening)'
// Title + company in one phrase.
const PAIRS = [
  new RegExp(`(?:application|applied|applying|apply|interest)\\s+(?:to|for|in)\\s+(?:the |our )?(?=([^.!\\n]{3,120}?)(?:\\s+${ROLE_WORD}(?:\\s*\\([^)]*\\))?)?\\s+(?:at|with)\\s+([^\\n]{2,160}))`, 'gi'),
  /application (?:received|submitted|confirmation)\s*[:–-]\s*([^\n]{3,120}?)\s+(?:at|with|[-–|])\s+([^\n]{2,160})/gi,
  /position (?:filled|closed)\s*[:–-]\s*([^\n]{3,120}?)\s+(?:at|with)\s+([^\n]{2,160})/gi,
  /interview(?: invitation| scheduled| confirmed)?\s*(?:for|[:–-])\s*(?:the )?([^.!\n]{3,120}?)\s+(?:at|with)\s+([^\n]{2,160})/gi,
]
// Company first: "Thank you for applying to Acme for the role of Analyst".
const COMPANY_FIRST = [
  /\b(?:application|applied|applying|apply) (?:to|at|with) ([^.!\n]{2,80}?) for the (?:role|position|post) of ([^\n]{2,160})/i,
  /\binterest in ([^.!\n]{2,80}?) and (?:for )?the ([^.!\n]{3,160}?) (?:role|position)\b/i,
]
// Always a job title.
const SUBMITTED_TITLE = /\bapplication for (?:the )?([^.!\n]{3,120}?) (?:job|position|role) (?:was|has been) (?:submitted|received)/i
const INDEED_TITLE = /^indeed application: ([^\n]{2,120})/i
// Usually a job title, sometimes the company.
const TITLE_SINGLES = [/^application (?:received|submitted|confirmation)\s*[:–-]\s*([^\n]{2,120})/i]
// Only in the body, and only when it holds a word like "engineer": "our interview process for the Analyst role".
const BODY_TITLES = [
  /\bfor (?:the |our )((?:(?!\n\n)[^.!]){3,120}?)\s+(?:role|position|opening|opportunity)\b/gi,
  /\((?:position|role)\s*:\s*([^)\n]{3,120})\)/gi,
]
// One name, which may turn out to be a title or a company. Each is tried at every place it occurs.
const SINGLES = [
  /application was (?:sent to|viewed by) (?=([^\n]{2,160}))/gi,
  /items were sent to (?=([^\n]{2,160}))/gi,
  /your update from (?=([^\n]{2,160}))/gi,
  /(?:application|applying|applied)(?: to| at| with| for) (?=([^\n]{2,160}))/gi,
  /interview (?:with|at) (?=([^\n]{2,160}))/gi,
  /interest in (?:(?:exploring )?a (?:\w+ )?career (?:at|with) |joining |working at |opportunities at )?(?=([^\n]{2,160}))/gi,
]

/** Full stops that don't end a sentence are masked ("Sr."); missing spaces after one that does are added ("Acme.We"). */
const sentences = (s: string) => s
  .replace(/(?<=[\p{L}\p{N})]{2})([.!?])(?=(?!(?:Com|Ai|Io|Net|Org)\b)\p{Lu}[\p{Ll}’']*[\s,])/gu, '$1 ')
  .replace(/\b(Sr|Jr|Asst|Assoc|Mgr|Exec|Engg?)\.(?=\s)/gi, '$1․')

function findNames(email: Email) {
  let title: string | null = null
  let company: string | null = null
  const setTitle = (v: string | null) => { if (v && plausibleTitle(v)) title ??= v }
  /** The email's sender confirms this name. */
  const isSender = (v: string) => fromOwnDomain(v, email.from) || sameCompanyName(v, companyFromSiteSender(email.from) ?? '')
  const subject = sentences(email.subject)
  for (const source of [subject, sentences(email.text.slice(0, 2500))]) {
    const inBody = source !== subject
    for (const re of COMPANY_FIRST) {
      const m = re.exec(source)
      const c = clean(m?.[1], 80)
      const t = clean(m?.[2], 150, true)
      if (!c || !t || !ROLE.test(t) || ROLE.test(c) || !plausibleCompany(c)) continue
      setTitle(t)
      company ??= c
    }
    for (const re of PAIRS) {
      for (const m of [...source.matchAll(re)].slice(0, 6)) {
        const t = clean(m[1], 150, true) // "Data Engineer - Search Tools at Acme": the dash is part of the title
        const c = clean(m[2], 80)
        if (!t || !c || ROLE.test(c) || !plausibleTitle(t) || !plausibleCompany(c) || sameCompanyName(t, c)) continue
        setTitle(t)
        company ??= c
        break
      }
    }
    setTitle(clean(SUBMITTED_TITLE.exec(source)?.[1], 120, true))
    setTitle(clean(INDEED_TITLE.exec(source)?.[1], 120, true))
    for (const re of TITLE_SINGLES) {
      const raw = re.exec(source)?.[1]
      const c = clean(raw, 80)
      if (c && !ROLE.test(c) && plausibleCompany(c) && isSender(c)) company ??= c
      else setTitle(clean(raw, 120, true))
    }
    for (const re of SINGLES) {
      for (const m of [...source.matchAll(re)].slice(0, 6)) {
        const c = clean(m[1], 80)
        const t = clean(m[1]?.split(/,\s/)[0], 120, true)
        if (t && ROLE.test(t)) {
          // "Acme - Analyst": a sender called Acme means the first part is the company.
          const [first, ...rest] = t.split(/\s[-–—]\s/)
          if (rest.length && !ROLE.test(first) && plausibleCompany(first) && isSender(first)) {
            company ??= first
            setTitle(rest.join(' - '))
          } else setTitle(t)
        } else if (c && !ROLE.test(c) && plausibleCompany(c)) company ??= c
      }
    }
    if (inBody) {
      for (const re of BODY_TITLES) {
        for (const m of source.matchAll(re)) {
          const t = clean(m[1], 120, true)
          if (t && ROLE.test(t)) setTitle(t)
        }
      }
    }
    if (title && company) break
  }
  return { title: title as string | null, company: company as string | null }
}

/** Job boards repeat a "title / company / location" block. Read the line above the company. */
function titleFromBlock(text: string, company: string) {
  const lines = text.split('\n').map((l) => l.trim()).filter((l) => l && !/^<?https?:\S*$/.test(l)) // links stand between them
  const i = lines.findIndex((l, n) =>
    n > 0 && (l === company || clean(l, 80) === company || l.startsWith(`${company} · `) || l.startsWith(`${company} - `)))
  const t = i > 0 ? lines[i - 1] : ''
  return t && t.length <= 120 && !/[.!?:]$|application|^(hi|hello|dear)\b/i.test(t) ? t : null
}

/** "Job title: X" lines, or a list after "the following positions". Two or more distinct roles = several applications. */
export function findRoles(text: string): string[] {
  const roles: string[] = []
  const add = (raw: string) => {
    const v = clean(raw.replace(/^[\s•*·▪◦-]+|^\d+[.)]\s*/g, '').replace(/\s*\([^)]*\)\s*$/, ''), 120)
    if (v && ROLE.test(v) && !roles.some((r) => r.toLowerCase() === v.toLowerCase())) roles.push(v)
  }
  for (const m of text.matchAll(/^\s*(?:job title|position(?: title)?|role|requisition title|job)\s*[:–-]\s*(.{3,120})$/gim)) add(m[1])
  const list = /following (?:positions?|roles?|jobs?|requisitions?|opportunities|openings)[^\n]*\n([\s\S]{0,1500})/i.exec(text)
  if (list) {
    let found = 0
    for (const line of list[1].split('\n')) {
      if (!line.trim()) continue
      const before = roles.length
      add(line)
      if (roles.length > before) found++
      else if (found > 0 || line.length > 120) break
    }
  }
  return roles.length >= 2 ? roles.slice(0, 20) : []
}

const titleCase = (s: string) => s.replace(/[-_.]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
const USELESS_NAME = /no-?reply|do.?not.?reply|notifications?|^(workday|greenhouse|lever|workable|smartrecruiters|ashby|rippling|keka|icims|taleo)$|[_@]/i

/** "workday acme", "Hiring Team | Acme", "Acme Hiring Team (via Tool)" -> the company in a sender's name. */
function companyInSenderName(name: string, words: RegExp) {
  const v = clean(name.replace(/\s*\(?\bvia [^)]*\)?\s*$/i, '').replace(words, ' ').replace(/\s+/g, ' ').replace(/^[\s|,–-]+/, '').replace(/\s+team$/i, '').trim(), 80)
  if (!v || USELESS_NAME.test(v) || !plausibleCompany(v)) return null
  return v === v.toLowerCase() && !v.includes('.') ? titleCase(v) : v
}

/** The company behind a tracking-system email: the sender name, or the Workday tenant ("acme@myworkday.com"). */
function companyFromAtsSender(from: string) {
  const { name, local, domain } = parseSender(from)
  const fromName = companyInSenderName(name, /\b(recruiting|recruitment|careers?|talent( acquisition)?|hiring|team|hr|jobs|no-?reply|notifications?)\b|\bworkday\b(?=\s*\S)|(?<=\S\s)\bworkday\b/gi)
  if (fromName) return fromName
  if (/myworkday/.test(domain) && !/no-?reply|workday|notification/.test(local)) return clean(titleCase(local), 80)
  return null
}

/** The registrable part of a domain: "jobs.acme.co.in" -> "acme". */
function domainLabel(domain: string) {
  const parts = domain.split('.')
  const i = parts.length >= 3 && /^(co|com|ac|org|net|gov)$/.test(parts[parts.length - 2]) ? parts.length - 3 : parts.length - 2
  return parts[Math.max(i, 0)] ?? ''
}

/** A company emailing from its own domain: the sender name if it says something, else the domain. */
function companyFromSiteSender(from: string) {
  const { name, domain } = parseSender(from)
  const fromName = companyInSenderName(name, new RegExp(`\\b${TEAM_WORDS}\\b|\\b(talent( acquisition| attraction( and acquisition)?)?|recruiting|recruitment|careers?|interviews?|no-?reply)\\b`, 'gi'))
  if (fromName) return fromName
  const label = domainLabel(domain)
  return label.length >= 2 ? titleCase(label) : null
}

const squash = (s: string) => s.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
/** The email comes from the company's own domain, so the company name can be trusted. */
function fromOwnDomain(company: string, from: string) {
  const label = squash(domainLabel(parseSender(from).domain))
  const c = squash(company)
  const first = squash(company.split(/\s+/)[0] ?? '')
  return label.length >= 2 && (c === label || c.startsWith(label) || (first.length >= 3 && label.includes(first)))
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

// Indeed sends one email per application; alerts and "jobs for you" are already filtered out above.
const INDEED_APPLIED = /help you get started|your application|next steps|application (submitted|sent)|you applied/i
const INDEED_TITLES = [
  /^indeed application:\s*(.{2,120})/i,
  /\byour (.{3,100}?) application\b/i,
  /\b(?:application|applied) (?:for|to) (.{3,100}?)(?:\s+(?:at|with)\s+.*)?$/i,
]
/** The role in an Indeed subject, if it names one. */
function indeedTitle(subject: string) {
  for (const re of INDEED_TITLES) {
    const t = clean(re.exec(subject)?.[1], 120, true)
    if (t && ROLE.test(t) && !/\bindeed\b/i.test(t)) return t
  }
  return null
}
/** Indeed shows the role on one line and "Company - City" on the next. */
function companyBelowTitle(text: string, title: string) {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
  const i = lines.findIndex((l) => l.toLowerCase() === title.toLowerCase() || clean(l, 120, true)?.toLowerCase() === title.toLowerCase())
  const c = i >= 0 ? clean(lines[i + 1]?.split(/\s[-–·]\s/)[0], 80) : null
  return c && !NOT_A_COMPANY.test(c) && !ROLE.test(c) && !/application|submitted|indeed/i.test(c) ? c : null
}

export type RulesResult =
  | { kind: 'match'; data: Extraction }
  | { kind: 'ignore'; unlessKnownThread?: boolean; noSignal?: boolean }
  /** `title`: an application for this role was sent, but the email doesn't name the employer. */
  | { kind: 'unknown'; company: string | null; title?: string; advert?: boolean }

// Adverts for courses and interview preparation: something to learn, and words that sell it.
const STUDY =
  /\b(courses?|boot ?camps?|master ?class(es)?|workshops?|webinars?|certifications?|cohorts?|curriculum|syllabus|mock interviews?|interview[- ](prep\w*|training|coaching|kit|course|bootcamp)|(placement|training|learning|upskilling|mentorship|certificate) program(me)?s?|(demo|trial|live|free) class(es)?)\b/i
const SELL =
  /\benrol(l|ls|led|ling|ment)?\b|\bregister (now|today|here|for free)\b|\b(book|reserve|claim|grab|save) (your|a) (free )?(seat|spot|demo|trial|discount)\b|\b(limited|few|only \d+) (seats|spots)\b|\bseats (are )?(left|filling|limited)\b|\b\d+ ?% (off|discount)|\bdiscount(ed)?\b|\bearly[- ]bird\b|\bcoupon\b|\bfree (trial|demo|class|masterclass|webinar|workshop|counsell?ing)\b|\b(no[- ]cost )?emi\b|\bupskill\w*|\bjob[- ]ready\b|\bplacement (guarantee|assistance|support)\b|\b(crack|ace|clear|nail) (\w+ ){0,5}interviews?\b|\bbuild the skills\b|\bstart learning\b|\b(next|new) (batch|cohort) (starts|begins)\b/i
const APPLIED_FOR_ROLE = /\b(your application (for|to)|applying (for|to)|applied (for|to)) (the )?[^.\n]{3,80}? (position|role|job)\b|\bfor the (position|role|post) of\b/i
const countOf = (re: RegExp, s: string) => new Set([...s.matchAll(new RegExp(re.source, 'gi'))].map((m) => m[0].toLowerCase())).size

/** 'advert': for a course or interview preparation. 'unsure': also talks about an application, so the user decides. */
function courseAdvert(email: Email): 'advert' | 'unsure' | null {
  const platform = platformOf(email.from)
  if (platform?.kind === 'ats') return null // only employers write through these
  const { subject } = email
  const body = `${email.text}\n\n${email.htmlText ?? ''}`.slice(0, 12_000)
  const pitch = STUDY.test(body) && SELL.test(body)
  const inSubject = (STUDY.test(subject) && SELL.test(subject)) || ((STUDY.test(subject) || SELL.test(subject)) && pitch)
  // Job boards add adverts below real confirmations, so there only the subject tells.
  if (!inSubject && (platform || !pitch || countOf(SELL, body) < 2)) return null
  const genuine = CONFIRM_SUBJECT.test(subject) || APPLIED_FOR_ROLE.test(body) || stated(ACK, body)
  return genuine ? 'unsure' : 'advert'
}

export function parseWithRules(email: Email, mine: OwnPlatform[] = []): RulesResult {
  const { domain } = parseSender(email.from)
  const platform = platformOf(email.from)
  const source = sourceOf(email, mine)
  const body = email.text.slice(0, 6000)
  const all = `${email.subject}\n\n${body}`
  const confirm = CONFIRM_SUBJECT.test(email.subject)
  if (NOISE_SENDERS.test(domain)) return { kind: 'ignore' }
  if (SUMMARY.test(email.subject)) return { kind: 'ignore' }
  if (!confirm && NOISE.test(email.subject)) return { kind: 'ignore' }
  if (UNFINISHED.test(email.subject) && !stated(INTERVIEW, email.subject) && !stated(ASSESS, email.subject)) return { kind: 'ignore' }
  const advert = courseAdvert(email)
  if (advert) return advert === 'advert' ? { kind: 'ignore' } : { kind: 'unknown', company: null, advert: true }
  if (!JOB_SIGNAL.test(all)) return { kind: 'ignore', noSignal: true }
  if (!confirm && WALK_IN.test(email.subject)) return { kind: 'ignore', unlessKnownThread: true }

  // Decide the status, remembering the rule and phrase for "Why?".
  let type = null as EventType | null // set inside set() below, so not narrowed
  let reason = ''
  let weak = false
  const set = (t: EventType, rule: string, phrase: string | null) => {
    if (type || !phrase) return
    type = t
    reason = reasonOf(rule, phrase)
  }
  const positive = () => [SCREENING, INTERVIEW, ASSESS, SHORTLIST].some((re) => stated(re, all))
  const reject = stated(REJECT, all)
  const weakReject = reject ? null : stated(REJECT_WEAK, all) ?? refusalHint(all)
  if (reject || weakReject) {
    set('rejected', 'rejection', reject ?? weakReject)
    // A weak phrase, or a rejection next to an invitation: let the user decide.
    weak = !reject || positive()
    if (weak) reason = reasonOf('rejection', reject ?? weakReject!, true)
  }
  set('position_closed', 'position closed', stated(CLOSED, all))
  if (!confirm) {
    if (email.links.some((l) => TEST_LINK.test(l))) set('assessment', 'assessment', stated(ASSESS, all))
    set('shortlisted', 'screening / next round', stated(SCREENING, all))
    set('interview', 'interview invitation', stated(INTERVIEW, all))
    set('assessment', 'assessment', stated(ASSESS, all))
    set('shortlisted', 'shortlisted', stated(SHORTLIST, all))
  }
  set('acknowledged', 'submission received', findSubmission(email)?.phrase ?? null)
  const ack = confirm ? CONFIRM_SUBJECT.exec(email.subject)?.[0] ?? null : stated(ACK, all)
  set(platform?.kind === 'board' && !/viewed/i.test(email.subject) ? 'applied' : 'acknowledged', 'application confirmation', ack)

  const names = findNames(email)
  const sender = platform?.kind === 'ats' ? companyFromAtsSender(email.from) : platform ? null : companyFromSiteSender(email.from)
  // Keka and Workday put the employer in the sender's name, which is safer than a name cut from a sentence.
  const senderFirst = sender && /^(Keka|Workday)$/.test(platform?.name ?? '') && parseSender(email.from).name
    && !USELESS_NAME.test(parseSender(email.from).name)
  let company = names.company && !(senderFirst && !sameCompanyName(names.company, sender)) ? names.company : sender
  let title = names.title
  if (platform?.name === 'Wellfound') {
    // One email can list several expired applications: the user decides.
    if ((body.match(/^\s*expired, applied/gim)?.length ?? 0) > 1) return { kind: 'unknown', company: null }
    company = clean(/^an update from ([^\n]{2,80})/i.exec(email.subject)?.[1], 80) ?? company
  }

  if (platform?.name === 'HiRist') {
    const m = /^unpublished job notification\s*[-–]\s*(.+?)\s+[-–]\s+(.+)$/i.exec(email.subject)
    if (m) [company, title] = [clean(m[1], 80) ?? company, clean(m[2], 120, true) ?? title]
  }
  const own = platform?.kind === 'board' ? undefined : ownPlatform(email, mine)
  if (own) {
    company = brandOf(own.name, all) ?? company
    // "Project name - Role"
    const [project, ...role] = title?.split(/\s[-–—]\s/) ?? []
    if (role.length && !ROLE.test(project) && ROLE.test(role.join(' - '))) title = role.join(' - ')
  }

  // Indeed: an email about one named role is an application, unless it is an alert (filtered above).
  if (platform?.name === 'Indeed' && (type === null || type === 'applied' || type === 'acknowledged')) {
    const phrase = INDEED_APPLIED.exec(all)?.[0]
    title ??= indeedTitle(email.subject)
    if (phrase && title) {
      company ??= companyBelowTitle(body, title)
      if (!company) return { kind: 'unknown', company: null, title } // a role but no employer
      type = 'applied'
      reason = reasonOf('Indeed application', phrase)
    }
  }

  // From an unknown sender trust confirmations, rejections and closures, or a company writing from its own domain.
  const trusted = platform !== null || confirm || type === 'rejected' || type === 'position_closed' ||
    (company !== null && fromOwnDomain(company, email.from))
  if (!type || !company || !trusted) return { kind: 'unknown', company }

  const roles = findRoles(body)
  const cut = title && splitJobId(title)
  if (cut) {
    // "Analyst - Acme": the company is not part of the title.
    const parts = cut.title.split(/\s[-–—]\s/)
    if (parts.length > 1 && parts[parts.length - 1].length >= 3 && sameCompanyName(parts[parts.length - 1], company)) parts.pop()
    title = parts.length > 1 ? cut.title.slice(0, cut.title.lastIndexOf(parts[parts.length - 1]) + parts[parts.length - 1].length) : parts[0]
    if (sameCompanyName(title, company)) title = null
  }
  return {
    kind: 'match',
    data: {
      event_type: type,
      company,
      job_title: roles[0] ?? title ?? (platform?.kind === 'board' ? titleFromBlock(body, company) : null),
      location: null,
      work_mode: null,
      // One ID for several roles would merge them again when matching, so it is dropped then.
      requisition_id: roles.length > 1 ? null :
        /\b(?:req(?:uisition)?|job)\s*(?:id|no\.?|number|#)\s*[:#]?\s*([A-Z]{0,4}[-_]?\d{3,12})\b/i.exec(all)?.[1] ?? (cut && cut.id) ?? null,
      recruiter_name: null,
      recruiter_email: null,
      job_url: jobUrl(email.links),
      platform: source.platform,
      ats: source.ats,
      // Below 0.7 the event is saved but the status is left alone (needsHold).
      confidence: weak ? 0.6 : platform ? 0.9 : 0.75,
      reason,
      ...(roles.length > 1 && { roles }),
    },
  }
}

/**
 * Reads the plain-text part, and the HTML part too when the plain one lacks the company or the role (Indeed names
 * the employer only in the HTML). Returns the rules' result and the version of the email the AI should get, if any.
 */
export function readEmail(email: Email, mine: OwnPlatform[] = []): { rules: RulesResult; email: Email } {
  const rules = parseWithRules(email, mine)
  if (!email.htmlText || (rules.kind === 'match' && rules.data.job_title)) return { rules, email }
  const html: Email = { ...email, text: email.htmlText }
  const second = parseWithRules(html, mine)
  if (rules.kind === 'ignore') {
    // "Please view this email in a browser": only a clear result from the HTML counts.
    return rules.noSignal && second.kind === 'match' ? { rules: second, email: html } : { rules, email }
  }
  const richer = html.text.length > email.text.length ? html : email
  if (rules.kind === 'unknown' && rules.advert) return { rules, email }
  if (rules.kind === 'unknown') return second.kind === 'match' ? { rules: second, email: html } : { rules, email: richer }
  // The plain text gave everything but the role: take only that, and only for the same company.
  const inBody = findNames({ ...html, subject: '' }) // the subject alone may have named the company
  const found = second.kind === 'match' && second.data.job_title && !second.data.roles
    ? { title: second.data.job_title, company: second.data.company } : inBody
  if (found.title && found.company && !rules.data.roles && squash(found.company) === squash(rules.data.company)) {
    return { rules: { kind: 'match', data: { ...rules.data, job_title: found.title } }, email: html }
  }
  return { rules, email: richer }
}
