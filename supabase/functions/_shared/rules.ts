import type { Email, EventType, Extraction } from './extraction.ts'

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
// Hiring platforms that run their careers page on someone else's tracking system.
const SITES: [RegExp, string][] = [[/tavolingo|tavo ?data/i, 'TavoLingo']]
// Senders that only ever send content or marketing, never an application update.
const NOISE_SENDERS = /(^|\.)(ambitionbox\.com|topresume\.com)$/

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
export function sourceOf(email: Pick<Email, 'from' | 'links'>): { platform: string; ats: string | null; board: boolean } {
  const p = platformOf(email.from)
  if (p?.kind === 'board') return { platform: p.name, ats: null, board: true }
  const site = SITES.find(([re]) => re.test(email.from) || email.links.some((l) => re.test(l)))
  return { platform: site?.[1] ?? 'Company website', ats: p?.name ?? null, board: false }
}

const NOISE =
  /job alerts?\b|jobs? (you may|for you|matching|based on|similar)|recommended (jobs?|for you)|new jobs?\b|\d+\+? (new )?(jobs?|openings)|\bis hiring\b|\bare hiring\b|newsletter|digest|verify your|verification code|\botp\b|password|people you may know|(viewed|views of|viewing|checking) your profile|profile (views?|strength|update|was viewed|has been viewed)|wants to connect|webinar|invit(ed|ation|es you) to apply|apply to these|jobs? (to apply|you can apply)|top jobs|pick (your )?jobs|(hand-?)?picked (jobs|for you)|curated jobs|interview (questions|tips|experiences?)|salary (insights|report)/i
// "You applied to 4 jobs", "Applications sent": one summary for many jobs, never imported.
const SUMMARY =
  /\b(applied (to|for) \d+ (jobs|positions|roles|companies)|\d+ (applications|jobs) (were |have been )?(sent|submitted|applied)|applications sent\b|application (summary|report)\b)/i
// Walk-ins and hiring drives the user may never have applied to: kept only if they continue a known thread.
const WALK_IN = /walk-?\s?in|hiring drive|recruitment drive|mega drive|virtual drive|campus drive/i

const CONFIRM_SUBJECT =
  /thank(s| you) for (applying|your (job )?application|your interest)|application (was |has been |is )?(successfully )?(sent|received|submitted|confirmation|acknowledg\w*)|^indeed application:|\byou(('ve| have)? successfully)? applied|we('ve| have)? received your application|confirming (the )?receipt/i
const ACK =
  /thank(s| you) for (applying|your application|submitting your application|your interest in)|received your (job )?application|application (was |has been |is )?(successfully )?(received|submitted|sent)|items were sent to|\byou(('ve| have)? successfully| have)? applied (to|for)\b|\byou(('ve| have)? successfully| have) applied|application was viewed|confirm(ing)? (the )?receipt of your|added (you |your (profile|application|cv|resume) )?to (our|the) (talent |candidate |hiring )?pipeline/i
// Clear rejections. The weak ones below can appear in other mail ("you compete with other candidates"), so
// on their own they put the email in Needs review instead of changing the status.
const REJECT =
  /\bnot (be )?(moving|proceeding|progressing|move|proceed|progress) (forward|ahead|further|with)|decided (not to (move|proceed|progress|pursue|continue)|to (move|go|proceed) (forward|ahead) with (other|another))|not been (selected|shortlisted|successful)|(was|were) not (selected|shortlisted|successful)|no longer (under|in|being) consider|regret to inform|unable to (offer you|move forward|progress)/i
const REJECT_WEAK = /with (other|another) (candidate|applicant)s?|decided not to/i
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
  /\bshortlisted\b|moved (you |your (profile|application) )?(forward |ahead )?to the next (round|stage|step)|(selected|chosen|cleared|qualified) for the next (round|stage|step)|\bnext round\b/i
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
  /\b(engineer|developer|analyst|manager|intern|internship|designer|scientist|consultant|associate|lead|specialist|architect|administrator|executive|trainee|officer|tester|programmer|sde|head|director|representative|raters?|trainers?|transcriptionist|annotator|professionals?)\b/i
const TEAM_WORDS = '(hiring|recruiting|recruitment|resourcing|talent( acquisition| attraction( and acquisition)?)?|careers?|hr|people|jobs) team'
const NOT_A_COMPANY = new RegExp(`^(us|you|this|that|a|an|your|we|be|it|any|all|other|another|has|have|is|was|were|been|will|following)\\b|^the following\\b|^[a-z]{0,4}[-_]?\\d+$|^${TEAM_WORDS}$`, 'i')

/** A name cut from text. A " - " ends it ("Acme - Pune"), except inside a title already bounded by "at Company". */
function clean(s: string | undefined, max: number, keepDash = false) {
  const v = s
    ?.replace(/\s+/g, ' ')
    .replace(/^(the|our)\s+/i, '')
    .split(keepDash ? /[!|]|[.,;:](?=\s|$)/ : /[!|]|[.,;:](?=\s|$)|\s[-–—]\s/)[0]
    .replace(/\s+(position|role|job|opening)$/i, '')
    .replace(new RegExp(`\\s+${TEAM_WORDS}$`, 'i'), '') // "Acme Hiring team" -> "Acme"
    .replace(/^["'“”‘’*\s]+|["'“”‘’*\s]+$/g, '')
  return v && v.length > 1 && v.length <= max ? v : null
}

// Title + company in one phrase.
const PAIRS = [
  /(?:application|applied|applying|apply|interest)\s+(?:to|for|in)\s+(?:the |our )?([^.!\n]{3,120}?)(?:\s+(?:position|role|job|opening))?(?:\s*\([^)]*\))?\s+(?:at|with)\s+([^\n]{2,80})/i,
  /application (?:received|submitted|confirmation)\s*[:–-]\s*([^\n]{3,120}?)\s+(?:at|with|[-–|])\s+([^\n]{2,80})/i,
  /interview(?: invitation| scheduled| confirmed)?\s*(?:for|[:–-])\s*(?:the )?([^.!\n]{3,120}?)\s+(?:at|with)\s+([^\n]{2,80})/i,
]
// Always a job title.
const TITLE_SINGLES = [
  /^indeed application: ([^\n]{2,120})/i,
  /^application (?:received|submitted|confirmation)\s*[:–-]\s*([^\n]{2,120})/i,
]
// One name, which may turn out to be a title or a company.
const SINGLES = [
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
      const t = clean(m?.[1], 150, true) // "Data Engineer - Search Tools at Acme": the dash is part of the title
      const c = clean(m?.[2], 80)
      if (t && c && !ROLE.test(c) && !NOT_A_COMPANY.test(c)) return { title: t, company: c }
    }
    for (const re of TITLE_SINGLES) title ??= clean(re.exec(source)?.[1], 120)
    for (const re of SINGLES) {
      const v = clean(re.exec(source)?.[1], 80)
      if (!v || NOT_A_COMPANY.test(v)) continue
      if (ROLE.test(v)) title ??= v
      else return { title, company: v }
    }
  }
  return { title, company: null }
}

/** Job boards repeat a "title / company / location" block. Read the line above the company. */
function titleFromBlock(text: string, company: string) {
  const lines = text.split('\n').map((l) => l.trim()).filter((l) => l && !/^<?https?:\S*$/.test(l)) // links stand between them
  const i = lines.findIndex((l, n) =>
    n > 0 && (l === company || l.startsWith(`${company} · `) || l.startsWith(`${company} - `)))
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

/** The company behind a tracking-system email: the sender name, or the Workday tenant ("acme@myworkday.com"). */
function companyFromAtsSender(from: string) {
  const { name, local, domain } = parseSender(from)
  const fromName = clean(name.replace(/\b(recruiting|recruitment|careers?|talent( acquisition)?|hiring|team|hr|jobs|no-?reply|notifications?)\b/gi, ' ').trim(), 80)
  if (fromName && !USELESS_NAME.test(fromName)) return fromName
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
  const fromName = clean(name.replace(new RegExp(`\\b${TEAM_WORDS}\\b|\\b(talent( acquisition| attraction( and acquisition)?)?|recruiting|recruitment|careers?|interviews?|no-?reply)\\b`, 'gi'), ' ').replace(/\s+/g, ' ').trim(), 80)
  if (fromName && !USELESS_NAME.test(fromName) && !/@/.test(fromName)) return fromName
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
    const t = clean(re.exec(subject)?.[1], 120)
    if (t && ROLE.test(t) && !/\bindeed\b/i.test(t)) return t
  }
  return null
}
/** Indeed shows the role on one line and "Company - City" on the next. */
function companyBelowTitle(text: string, title: string) {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
  const i = lines.findIndex((l) => l.toLowerCase() === title.toLowerCase())
  const c = i >= 0 ? clean(lines[i + 1]?.split(/\s[-–·]\s/)[0], 80) : null
  return c && !NOT_A_COMPANY.test(c) && !ROLE.test(c) && !/application|submitted|indeed/i.test(c) ? c : null
}

export type RulesResult =
  | { kind: 'match'; data: Extraction }
  | { kind: 'ignore'; unlessKnownThread?: boolean; noSignal?: boolean }
  | { kind: 'unknown'; company: string | null }

export function parseWithRules(email: Email): RulesResult {
  const { domain } = parseSender(email.from)
  const platform = platformOf(email.from)
  const source = sourceOf(email)
  const body = email.text.slice(0, 6000)
  const all = `${email.subject}\n\n${body}`
  const confirm = CONFIRM_SUBJECT.test(email.subject)
  if (NOISE_SENDERS.test(domain)) return { kind: 'ignore' }
  if (SUMMARY.test(email.subject)) return { kind: 'ignore' }
  if (!confirm && NOISE.test(email.subject)) return { kind: 'ignore' }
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
  const weakReject = reject ? null : stated(REJECT_WEAK, all)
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
  const ack = confirm ? CONFIRM_SUBJECT.exec(email.subject)?.[0] ?? null : stated(ACK, all)
  set(platform?.kind === 'board' && !/viewed/i.test(email.subject) ? 'applied' : 'acknowledged', 'application confirmation', ack)

  const names = findNames(email)
  let company = names.company
    ?? (platform?.kind === 'ats' ? companyFromAtsSender(email.from) : platform ? null : companyFromSiteSender(email.from))
  let title = names.title
  if (platform?.name === 'Wellfound') {
    // One email can list several expired applications: the user decides.
    if ((body.match(/^\s*expired, applied/gim)?.length ?? 0) > 1) return { kind: 'unknown', company: null }
    company = clean(/^an update from ([^\n]{2,80})/i.exec(email.subject)?.[1], 80) ?? company
  }

  // Indeed: an email about one named role is an application, unless it is an alert (filtered above).
  if (platform?.name === 'Indeed' && (type === null || type === 'applied' || type === 'acknowledged')) {
    const phrase = INDEED_APPLIED.exec(all)?.[0]
    title ??= indeedTitle(email.subject)
    if (phrase && title) {
      company ??= companyBelowTitle(body, title)
      if (!company) return { kind: 'unknown', company: null } // a role but no employer: the user decides
      type = 'applied'
      reason = reasonOf('Indeed application', phrase)
    }
  }

  // From an unknown sender trust confirmations, rejections and closures, or a company writing from its own domain.
  const trusted = platform !== null || confirm || type === 'rejected' || type === 'position_closed' ||
    (company !== null && fromOwnDomain(company, email.from))
  if (!type || !company || !trusted) return { kind: 'unknown', company }

  const roles = findRoles(body)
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
        /\b(?:req(?:uisition)?|job)\s*(?:id|no\.?|number|#)\s*[:#]?\s*([A-Z]{0,4}[-_]?\d{3,12})\b/i.exec(all)?.[1] ?? null,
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
export function readEmail(email: Email): { rules: RulesResult; email: Email } {
  const rules = parseWithRules(email)
  if (!email.htmlText || (rules.kind === 'match' && rules.data.job_title)) return { rules, email }
  const html: Email = { ...email, text: email.htmlText }
  const second = parseWithRules(html)
  if (rules.kind === 'ignore') {
    // "Please view this email in a browser": only a clear result from the HTML counts.
    return rules.noSignal && second.kind === 'match' ? { rules: second, email: html } : { rules, email }
  }
  const richer = html.text.length > email.text.length ? html : email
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
