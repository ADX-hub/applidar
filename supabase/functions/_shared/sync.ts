import { AiError, buildInput, getAdapter } from './ai.ts'
import { decrypt } from './crypto.ts'
import { DEFAULT_ZONE, findDeadlines, findSubmission } from './deadlines.ts'
import { needsHold, parseAiOutput, type AiResult, type Email, type Extraction } from './extraction.ts'
import { buildQuery, gmailGet, ReconnectNeeded, toEmail, type GmailMessage } from './gmail.ts'
import { googleToken } from './google_auth.ts'
import { env, HttpError, must, type Admin } from './http.ts'
import { isIgnoredByUser, type IgnoreRule } from './ignore.ts'
import { employerFor, findApplication, type AppRow } from './match.ts'
import { PROVIDER_INFO, type ProviderName } from './providers.ts'
import { emptySummary, type ReviewReason, type Summary } from './review.ts'
import { parseSender, readEmail, sourceOf, type OwnPlatform, type RulesResult } from './rules.ts'

const COOLDOWN_MS = 2 * 60_000
const BATCH = 20
const MAX_ATTEMPTS = 3
const AI_WAIT_MS = 100_000 // from the start of a run: later than this, don't wait for a per-minute AI limit
const AI_WAITS = 3 // for one email
const SLICE_GAP_MS = 60_000 // the browser asks for the next slice right away; later than this is a new sync
const LOCK_SECONDS = 170 // longer than the 150 s function limit, so a crashed run unlocks itself
const OVERLAP_MS = 24 * 3600_000 // re-list one extra day; the ledger removes duplicates
const STALE_NOTE = 'Re-scan: this email no longer looks like an application. Delete this application if it is not one.'

export interface SyncResult {
  processed: number
  matched: number
  remaining: number
  /** Applications the AI completed, and changes it suggested, in this run. */
  filled: number
  suggested: number
  needsReconnect: boolean
  warning: string | null
  summary: Summary
}

interface Ai { label: string; free: boolean; generate(input: string): Promise<string> }
interface Ctx {
  admin: Admin
  userId: string
  token: string
  rescan: boolean
  ai: Ai | null
  aiPaused: boolean
  /** Why it was paused, shown on the emails that wait. */
  pausedFor: ReviewReason
  /** Wait for a per-minute AI limit only until then. */
  waitUntil: number
  /** The browser calls again right away, so end this slice instead of giving up on AI. */
  resumes: boolean
  stop: boolean
  rules: IgnoreRule[]
  /** The user's own platform list. */
  platforms: OwnPlatform[]
  /** For times written without a time zone. */
  zone: string
  result: SyncResult
}
type AiMatch = Extract<AiResult, { kind: 'match' }>
interface Row { gmail_message_id: string; attempts: number; result: string; review_reason: string | null }

/** What an email can change in an application. Compared before and after, for the summary. */
const COMPARED = ['company', 'job_title', 'location', 'work_mode', 'platform', 'ats', 'status', 'job_url', 'requisition_id',
  'recruiter_name', 'recruiter_email', 'applied_at'] as const
const SAVED_COLUMNS = `id, deleted_at, needs_review, ${COMPARED.join(', ')}`
type SavedApp = AppRow & Record<(typeof COMPARED)[number], string | null> & { needs_review: boolean }

/** Adds every matching message id to the ledger as 'pending'. Ids already there are left alone. */
async function listNewMessages(admin: Admin, userId: string, token: string, after: Date, rules: IgnoreRule[]) {
  let pageToken: string | undefined
  do {
    const params = new URLSearchParams({ q: buildQuery(after, rules), maxResults: '500', ...(pageToken && { pageToken }) })
    const page = await gmailGet<{ messages?: { id: string; threadId: string }[]; nextPageToken?: string }>(token, `/messages?${params}`)
    const rows = (page?.messages ?? []).map((m) => ({ user_id: userId, gmail_message_id: m.id, gmail_thread_id: m.threadId }))
    if (rows.length) {
      must(await admin.from('processed_messages').upsert(rows, { onConflict: 'user_id,gmail_message_id', ignoreDuplicates: true }))
    }
    pageToken = page?.nextPageToken
  } while (pageToken)
}

async function loadAi(admin: Admin, userId: string): Promise<Ai | null> {
  const row = must(await admin.from('ai_credentials').select('provider, api_key_enc, model').eq('user_id', userId).maybeSingle())
  if (!row) return null
  const provider = row.provider as ProviderName
  const key = await decrypt(row.api_key_enc, env('TOKEN_ENCRYPTION_KEY'), userId, `ai:${provider}`)
  return { label: `AI (${row.model})`, free: PROVIDER_INFO[provider].group === 'Free', generate: (input: string) => getAdapter(provider).generate(key, row.model, input) }
}

/** Asks the AI, waiting out per-minute limits (free tiers have small ones) while there is time. */
async function askAi(ctx: Ctx, input: string) {
  for (let waits = 0; ; waits++) {
    try {
      const out = await ctx.ai!.generate(input)
      ctx.result.summary.sent_ai++
      return out
    } catch (e) {
      const wait = e instanceof AiError ? e.retryAfterMs : null
      if (!wait || waits >= AI_WAITS || Date.now() + wait > ctx.waitUntil) throw e
      await new Promise((done) => setTimeout(done, wait))
    }
  }
}

/** The AI can't be used now. Stops using it in this run; everything else goes on. */
function pauseAi(ctx: Ctx, e: AiError) {
  if (e.retryAfterMs && ctx.resumes) {
    ctx.stop = true
    return
  }
  ctx.result.warning = e.kind !== 'rate_limit' ? e.message
    : e.retryAfterMs ? 'The AI allows only a few emails a minute. The rest will continue on the next sync.'
    : ctx.ai?.free ? 'Free AI limit reached for today, will continue on the next sync.' : e.message
  ctx.pausedFor = e.kind !== 'rate_limit' ? 'ai_waiting' : e.retryAfterMs ? 'ai_limit_minute' : 'ai_limit_day'
  ctx.ai = null
  ctx.aiPaused = true
}

/**
 * Matches the email to an application using only what the database holds (thread, IDs, company, title),
 * never the earlier emails, which may be deleted by now. One email listing several roles gives one
 * application per role.
 */
async function saveEvent(ctx: Ctx, msg: GmailMessage, email: Email, data: Extraction, source: 'rules' | 'ai') {
  const { admin, userId } = ctx
  const eventAt = new Date(Number(msg.internalDate))
  const apps = must(await admin.from('applications')
    .select(SAVED_COLUMNS)
    .eq('user_id', userId).order('applied_at', { ascending: false }).limit(1000)) as unknown as SavedApp[]
  const thread = must(await admin.from('application_events').select('application_id, gmail_message_id')
    .eq('user_id', userId).eq('gmail_thread_id', msg.threadId)) as { application_id: string; gmail_message_id: string | null }[]
  // On a re-scan the email already belongs to an application, so "which one?" is no longer a question.
  const known = thread.some((t) => t.gmail_message_id === msg.id)
  const { roles, ...rest } = data
  const titles = roles?.length ? roles : [data.job_title]
  const { summary } = ctx.result
  for (const [part, job_title] of titles.entries()) {
    const one = { ...rest, job_title }
    const found = findApplication(apps, thread.map((t) => t.application_id), one, eventAt)
    const match = { id: found.id, hold: found.hold && !known }
    const id = must(await admin.rpc('record_email_event', {
      p_user: userId,
      p_message_id: msg.id,
      p_thread_id: msg.threadId,
      p_event_at: eventAt.toISOString(),
      p_application_id: match.id,
      p_data: { ...one, board: sourceOf(email, ctx.platforms).board },
      p_source: source,
      p_hold: match.hold || needsHold(one),
      p_part: part,
      p_rfc822: email.messageId ?? null,
      p_rescan: ctx.rescan,
    })) as string | null
    if (!id) continue
    if (part === 0) {
      if (!match.hold) await closeDeadline(ctx, id, email, eventAt)
      for (const d of findDeadlines(email, eventAt, one.event_type, ctx.zone)) {
        must(await admin.rpc('record_deadline', {
          p_user: userId, p_app: id, p_kind: d.kind, p_due: d.due.toISOString(), p_phrase: d.phrase,
          p_message_id: msg.id, p_rfc822: email.messageId ?? null, p_email_at: eventAt.toISOString(),
        }))
      }
    }
    const before = apps.find((a) => a.id === id)
    const after = must(await admin.from('applications').select(SAVED_COLUMNS).eq('user_id', userId).eq('id', id).single()) as unknown as SavedApp
    if (!before) {
      summary.added++
      apps.push(after)
    } else if (!before.deleted_at && (!ctx.rescan || COMPARED.some((c) => before[c] !== after[c]))) summary.updated++
    else summary.unchanged++
    if (after.needs_review && !before?.needs_review) {
      summary.review++
      const why: ReviewReason = match.hold ? 'two_matches' : one.event_type === 'offer' ? 'offer'
        : needsHold(one) ? (source === 'ai' ? 'ai_unsure' : 'rules_unsure') : 'contradicts'
      must(await admin.from('applications').update({ review_reason: why }).eq('user_id', userId).eq('id', id))
    }
  }
}

/**
 * The email confirms that an assessment or interview was handed in: the open deadline it answers is done.
 * Only a deadline from an earlier email counts. An interview at a set time is done only once that time has come.
 */
async function closeDeadline(ctx: Ctx, applicationId: string, email: Email, eventAt: Date) {
  const submitted = findSubmission(email)
  if (!submitted) return
  const { admin, userId } = ctx
  const open = (must(await admin.from('deadlines').select('id, kind, due_at, email_at, state_at, created_at').eq('user_id', userId)
    .eq('application_id', applicationId).eq('state', 'open')) as Record<'id' | 'kind' | 'due_at' | 'email_at' | 'state_at' | 'created_at', string>[])
    .filter((d) => Date.parse(d.email_at) < eventAt.getTime())
    // Read again: what the user opened again by hand stays open.
    .filter((d) => !ctx.rescan || Date.parse(d.state_at) === Date.parse(d.created_at))
  // An invitation to a recorded interview gives a 'reply' deadline; 'interview' is a meeting at a set time.
  const order = submitted.kind === 'assessment' ? ['assessment', 'reply'] : ['reply', 'assessment']
  const answered = order.map((kind) => open.find((d) => d.kind === kind)).find(Boolean)
  const met = submitted.kind === 'interview' ? open.find((d) => d.kind === 'interview' && Date.parse(d.due_at) <= eventAt.getTime()) : undefined
  const ids = [answered, met].flatMap((d) => (d ? [d.id] : []))
  if (ids.length) must(await admin.from('deadlines').update({ state: 'done' }).eq('user_id', userId).in('id', ids))
}

/**
 * Re-scan found that an email which created an application no longer looks like one.
 * Nothing is deleted: the application is flagged so the user decides.
 */
async function flagStale(ctx: Ctx, messageId: string, onlyIfSource?: 'rules') {
  const { admin, userId } = ctx
  const events = must(await admin.from('application_events').select('application_id, source')
    .eq('user_id', userId).eq('gmail_message_id', messageId)) as { application_id: string; source: string }[]
  for (const ev of events) {
    if (onlyIfSource && ev.source !== onlyIfSource) continue
    const { count } = await admin.from('application_events').select('id', { count: 'exact', head: true })
      .eq('user_id', userId).eq('application_id', ev.application_id).not('gmail_message_id', 'is', null)
    if (count !== 1) continue // other emails still back this application
    const flagged = must(await admin.from('applications').update({ needs_review: true, review_reason: 'stale' })
      .eq('user_id', userId).eq('id', ev.application_id).eq('needs_review', false).select('id')) as { id: string }[]
    if (flagged.length) {
      ctx.result.summary.review++
      must(await admin.from('application_events').insert({
        user_id: userId, application_id: ev.application_id, event_type: 'note', details: STALE_NOTE, source: 'rules',
      }))
    }
  }
}

const aiReason = (ai: Ai, out: AiMatch) =>
  `${ai.label}, ${Math.round(out.data.confidence * 100)}% sure${out.evidence ? `: "${out.evidence}"` : ''}`.slice(0, 200)

/**
 * The two optional AI modes: reads queued emails of existing applications again. The database functions decide what
 * may happen with an answer: ai_fill only fills gaps, ai_suggest only writes suggestions. An answer that says the
 * email is no application, or that fails validation, does nothing. The queue is stored, so any later sync continues it.
 */
async function runAiTasks(ctx: Ctx, deadline: number) {
  const { admin, userId } = ctx
  let after = ''
  while (ctx.ai && !ctx.stop && Date.now() < deadline) {
    const row = must(await admin.from('processed_messages').select('gmail_message_id, attempts, ai_task').eq('user_id', userId)
      .eq('result', 'job_related').not('ai_task', 'is', null).gt('gmail_message_id', after)
      .order('gmail_message_id').limit(1).maybeSingle()) as { gmail_message_id: string; attempts: number; ai_task: 'fill' | 'check' } | null
    if (!row) return
    const id = after = row.gmail_message_id
    const settle = async (patch: Record<string, unknown>) => {
      must(await admin.from('processed_messages').update(patch).eq('user_id', userId).eq('gmail_message_id', id))
    }
    try {
      const msg = await gmailGet<GmailMessage>(ctx.token, `/messages/${id}?format=full&fields=id,threadId,internalDate,payload`)
      if (msg) { // null: deleted from Gmail, nothing to read
        const { email } = readEmail(toEmail(msg), ctx.platforms)
        const out = parseAiOutput(await askAi(ctx, buildInput(email, new Date(Number(msg.internalDate)))), email)
        if (out.kind === 'match') {
          const source = sourceOf(email, ctx.platforms)
          const platform = source.board ? source.platform : out.platform ?? (source.ats ? source.platform : null)
          const args = { p_user: userId, p_message_id: id, p_data: { ...out.data, platform } }
          if (row.ai_task === 'fill') ctx.result.filled += must(await admin.rpc('ai_fill', args)) as number
          else ctx.result.suggested += must(await admin.rpc('ai_suggest', { ...args, p_reason: aiReason(ctx.ai, out) })) as number
        }
      }
      await settle({ ai_task: null, attempts: 0, ...(row.ai_task === 'fill' && { ai_read: true }) })
      ctx.result.processed++
    } catch (e) {
      if (e instanceof AiError) pauseAi(ctx, e) // stays queued
      else await settle(row.attempts + 1 >= MAX_ATTEMPTS ? { ai_task: null, attempts: 0 } : { attempts: row.attempts + 1 })
    }
  }
}

async function processOne(ctx: Ctx, row: Row) {
  const { admin, userId } = ctx
  const { summary } = ctx.result
  const id = row.gmail_message_id
  const before = ctx.rescan ? row.result : 'pending'
  const settle = async (patch: Record<string, unknown>) => {
    must(await admin.from('processed_messages').update({ processed_at: new Date().toISOString(), rescan: false, ...patch })
      .eq('user_id', userId).eq('gmail_message_id', id))
  }

  const msg = await gmailGet<GmailMessage>(ctx.token, `/messages/${id}?format=full&fields=id,threadId,internalDate,payload`)
  if (!msg) {
    // Deleted from Gmail: whatever it already created stays exactly as it is.
    if (ctx.rescan) summary.unchanged++
    else summary.ignored++
    await settle(ctx.rescan ? {} : { result: 'ignored' })
    return
  }
  // An email the user took back from "Ignored by AI" stays in Needs review until the user decides.
  const restored = row.review_reason === 'restored'
  let review: Record<string, unknown> = {}
  try {
    const read = readEmail(toEmail(msg), ctx.platforms)
    const { email } = read
    const rfc822 = { rfc822_message_id: email.messageId ?? null }
    review = {
      ...rfc822,
      sender_domain: parseSender(email.from).domain.slice(0, 253),
      received_at: new Date(Number(msg.internalDate)).toISOString(),
    }
    const unclear = async (company: string | null, why: ReviewReason, waitForAi = false) => {
      if (before === 'job_related') {
        if (!waitForAi) await flagStale(ctx, id, 'rules')
        summary.unchanged++
        await settle(rfc822)
        return
      }
      if (!waitForAi) summary.review++ // the waiting ones are counted at the end
      await settle({ ...review, result: waitForAi ? 'pending_ai' : 'needs_review', company_guess: company?.slice(0, 200) ?? null, review_reason: restored ? 'restored' : why })
    }
    const noise = async (byAi = false) => {
      if (before === 'job_related') {
        await flagStale(ctx, id)
        summary.unchanged++
        await settle(rfc822)
      } else if (restored) await unclear(null, 'restored')
      else {
        if (byAi) summary.ignored_ai++
        else summary.ignored++
        await settle(byAi ? { ...review, result: 'ignored', ai_ignored: true } : { result: 'ignored' })
      }
    }
    const saved = async (data: Extraction, source: 'rules' | 'ai') => {
      await saveEvent(ctx, msg, email, data, source)
      await settle(source === 'ai' ? { ...rfc822, ai_read: true } : rfc822)
      ctx.result.matched++
    }

    let rules: RulesResult = isIgnoredByUser(email, ctx.rules) ? { kind: 'ignore' } : read.rules
    if (rules.kind === 'ignore' && rules.unlessKnownThread) {
      const known = must(await admin.from('application_events').select('id').eq('user_id', userId)
        .eq('gmail_thread_id', msg.threadId).limit(1)) as unknown[]
      if (known.length) rules = { kind: 'unknown', company: null }
    }

    if (rules.kind === 'unknown' && rules.title) {
      // The job board doesn't name the employer, but the employer may have written within minutes about the same role.
      const at = new Date(Number(msg.internalDate))
      const near = must(await admin.from('applications').select(SAVED_COLUMNS).eq('user_id', userId)
        .order('applied_at', { ascending: false }).limit(1000)) as unknown as SavedApp[]
      const company = employerFor(near, rules.title, at)
      if (company) {
        rules = { kind: 'match', data: { event_type: 'applied', company, job_title: rules.title, location: null, work_mode: null,
          requisition_id: null, recruiter_name: null, recruiter_email: null, job_url: null, ...sourceOf(email, ctx.platforms), confidence: 0.9,
          reason: 'Rule "same job": the employer confirmed this role within 30 minutes' } }
      }
    }
    if (rules.kind === 'match') await saved(rules.data, 'rules')
    else if (rules.kind === 'ignore') await noise()
    else if (rules.advert) await unclear(null, 'advert') // never sent to the AI, never an application by itself
    else if (ctx.aiPaused) await unclear(rules.company, ctx.pausedFor, true)
    else if (!ctx.ai) await unclear(rules.company, 'not_checked')
    else {
      const out = parseAiOutput(await askAi(ctx, buildInput(email, new Date(Number(msg.internalDate)))), email)
      if (out.kind === 'match') {
        await saved({ ...out.data, ...sourceOf(email, ctx.platforms), job_url: null, reason: aiReason(ctx.ai, out) }, 'ai')
      }
      else if (out.kind === 'ignore') await noise(true)
      else await unclear(rules.company ?? out.company ?? null, out.why)
    }
    summary.read_rules++
    ctx.result.processed++
  } catch (e) {
    if (e instanceof AiError) {
      // Not the email's fault: leave this email waiting.
      pauseAi(ctx, e)
      if (ctx.stop) return
      summary.read_rules++
      if (before === 'job_related') summary.unchanged++
      await settle(before === 'job_related' ? {} : { ...review, result: 'pending_ai', review_reason: restored ? 'restored' : ctx.pausedFor })
    } else if (ctx.rescan) {
      summary.unchanged++
      await settle({}) // keep what was there
    } else {
      const failed = row.attempts + 1 >= MAX_ATTEMPTS
      if (failed) summary.review++
      await settle({ attempts: row.attempts + 1, result: failed ? 'failed' : 'pending', ...(failed && { ...review, review_reason: 'failed' }) })
    }
  }
}

/**
 * Runs one sync (or one slice of a re-scan) for one user until done or the deadline is near.
 * Safe to call again to continue. A re-scan reads the emails already processed again with the current
 * rules: it updates only fields the user did not type, never duplicates and never deletes.
 * `check` with `start` queues the emails of all applications for the AI, which only makes suggestions.
 */
export async function syncUser(
  admin: Admin, userId: string, trigger: 'manual' | 'scheduled', deadline: number,
  opts: { rescan?: boolean; check?: boolean; start?: boolean } = {},
): Promise<SyncResult> {
  const conn = must(await admin.from('google_connections').select('refresh_token_enc, status, last_listed_at').eq('user_id', userId).maybeSingle())
  if (!conn) throw new HttpError(409, 'Connect Gmail first.')
  if (conn.status !== 'active') throw new HttpError(409, 'Reconnect Gmail to continue syncing.')
  if (opts.check && opts.start) {
    const mode = must(await admin.from('profiles').select('ai_mode').eq('user_id', userId).maybeSingle())
    const key = must(await admin.from('ai_credentials').select('provider').eq('user_id', userId).maybeSingle())
    if (!key) throw new HttpError(409, 'Add an AI key first.')
    if (mode?.ai_mode !== 'check') throw new HttpError(409, 'Choose "Check everything" first.')
  }
  if (!must(await admin.rpc('acquire_sync_lock', { p_user: userId, p_seconds: LOCK_SECONDS }))) {
    throw new HttpError(409, 'A sync is already running. Please wait a moment.')
  }

  const startedAt = Date.now()
  const rescan = opts.rescan === true
  const kind = rescan ? 'rescan' : opts.check ? 'check' : 'sync'
  const summary = emptySummary()
  const result: SyncResult = { processed: 0, matched: 0, remaining: 0, filled: 0, suggested: 0, needsReconnect: false, warning: null, summary }
  let runId: string | null = null
  let failed = false
  let aiWorks = false

  const queue = () => {
    const q = admin.from('processed_messages').select('gmail_message_id', { count: 'exact', head: true }).eq('user_id', userId)
    return rescan ? q.eq('rescan', true) : q.eq('result', 'pending')
  }

  try {
    // A slice that continues the one before it belongs to the same sync.
    const prev = must(await admin.from('sync_runs').select('id, batch, kind, trigger, finished_at, summary').eq('user_id', userId)
      .order('started_at', { ascending: false }).limit(1).maybeSingle()) as
      { id: string; batch: string | null; kind: string; trigger: string; finished_at: string | null; summary: Partial<Summary> | null } | null
    const continues = trigger === 'manual' && !opts.start && prev?.trigger === 'manual' && prev.kind === kind && !!prev.summary?.remaining
      && !!prev.finished_at && Date.now() - Date.parse(prev.finished_at) < SLICE_GAP_MS
    const batch = continues && prev?.batch ? prev.batch : crypto.randomUUID()
    const run = must(await admin.from('sync_runs').insert({ user_id: userId, trigger, kind, batch }).select('id').single()) as { id: string }
    runId = run.id
    const { access_token: token } = await googleToken({
      grant_type: 'refresh_token',
      refresh_token: await decrypt(conn.refresh_token_enc, env('TOKEN_ENCRYPTION_KEY'), userId, 'google'),
    })
    const rules = must(await admin.from('ignore_rules').select('sender, subject_contains').eq('user_id', userId)) as IgnoreRule[]
    const platforms = must(await admin.from('platforms').select('name, aliases').eq('user_id', userId).order('name')) as OwnPlatform[]

    if (rescan && opts.start) {
      must(await admin.from('processed_messages').update({ rescan: true })
        .eq('user_id', userId).in('result', ['job_related', 'needs_review', 'failed']))
    }

    const profile = must(await admin.from('profiles').select('initial_sync_days, time_zone').eq('user_id', userId).maybeSingle())
    const last = conn.last_listed_at ? Date.parse(conn.last_listed_at) : null
    if (!rescan && (last === null || Date.now() - last > COOLDOWN_MS)) {
      const listedAt = new Date()
      const after = last === null
        ? new Date(Date.now() - (profile?.initial_sync_days ?? 90) * 24 * 3600_000)
        : new Date(last - OVERLAP_MS)
      await listNewMessages(admin, userId, token, after, rules)
      must(await admin.from('google_connections').update({ last_listed_at: listedAt.toISOString() }).eq('user_id', userId))
      // Emails that waited for the AI provider get one new try per listing.
      must(await admin.from('processed_messages').update({ result: 'pending' }).eq('user_id', userId).eq('result', 'pending_ai'))
    }

    const ctx: Ctx = {
      admin, userId, token, rescan, ai: await loadAi(admin, userId), aiPaused: false, pausedFor: 'ai_waiting',
      waitUntil: startedAt + AI_WAIT_MS, resumes: trigger === 'manual', stop: false, rules, platforms, zone: profile?.time_zone ?? DEFAULT_ZONE, result,
    }
    while (Date.now() < deadline && !ctx.stop) {
      // Gmail ids grow over time, so this is roughly oldest first.
      const base = admin.from('processed_messages').select('gmail_message_id, attempts, result, review_reason').eq('user_id', userId)
      const batch = must(await (rescan ? base.eq('rescan', true) : base.eq('result', 'pending'))
        .order('gmail_message_id').limit(BATCH)) as Row[]
      if (!batch.length) break
      for (const row of batch) {
        if (Date.now() >= deadline || ctx.stop) break
        await processOne(ctx, row)
      }
    }
    if (!rescan) {
      must(await admin.rpc('queue_ai_tasks', { p_user: userId, p_check: !!(opts.check && opts.start) }))
      await runAiTasks(ctx, deadline)
    }
    aiWorks = ctx.ai !== null
    // Merge exact duplicates, list possible ones, and mark applications without a reply.
    must(await admin.rpc('maintain_applications', { p_user: userId }))
  } catch (e) {
    failed = true
    if (e instanceof ReconnectNeeded) {
      result.needsReconnect = true
      result.warning = 'Google access expired. Reconnect Gmail to continue.'
      await admin.from('google_connections').update({ status: 'needs_reconnect' }).eq('user_id', userId)
    } else {
      console.error('Sync failed:', e instanceof Error ? e.message.slice(0, 200) : 'unknown')
      result.warning = 'The sync was interrupted. Your progress is saved; please try again in a few minutes.'
    }
  } finally {
    result.remaining = (await queue()).count ?? 0
    if (!rescan && aiWorks) { // otherwise they wait for a later sync
      result.remaining += (await admin.from('processed_messages').select('gmail_message_id', { count: 'exact', head: true })
        .eq('user_id', userId).eq('result', 'job_related').not('ai_task', 'is', null)).count ?? 0
    }
    const waiting = () => admin.from('processed_messages').select('gmail_message_id', { count: 'exact', head: true }).eq('user_id', userId)
    summary.waiting_ai = ((await waiting().eq('result', 'pending_ai')).count ?? 0)
      + ((await waiting().eq('result', 'job_related').not('ai_task', 'is', null)).count ?? 0)
    Object.assign(summary, { filled: result.filled, suggested: result.suggested, remaining: result.remaining })
    if (runId) {
      await admin.from('sync_runs').update({
        status: failed ? 'error' : result.remaining || result.warning ? 'partial' : 'success',
        processed: result.processed,
        matched: result.matched,
        summary,
        error_message: result.warning,
        finished_at: new Date().toISOString(),
      }).eq('id', runId)
    }
    await admin.from('google_connections').update({ locked_until: null }).eq('user_id', userId)
  }
  return result
}
