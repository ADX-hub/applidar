import { AiError, buildInput, getAdapter, type ProviderName } from './ai.ts'
import { decrypt } from './crypto.ts'
import { needsHold, parseAiOutput, type Email, type Extraction } from './extraction.ts'
import { buildQuery, gmailGet, ReconnectNeeded, toEmail, type GmailMessage } from './gmail.ts'
import { googleToken } from './google_auth.ts'
import { env, HttpError, must, type Admin } from './http.ts'
import { isIgnoredByUser, type IgnoreRule } from './ignore.ts'
import { findApplication, type AppRow } from './match.ts'
import { parseSender, parseWithRules, sourceOf } from './rules.ts'

const COOLDOWN_MS = 2 * 60_000
const BATCH = 20
const MAX_ATTEMPTS = 3
const LOCK_SECONDS = 170 // longer than the 150 s function limit, so a crashed run unlocks itself
const OVERLAP_MS = 24 * 3600_000 // re-list one extra day; the ledger removes duplicates
const STALE_NOTE = 'Re-scan: this email no longer looks like an application. Delete this application if it is not one.'

export interface SyncResult {
  processed: number
  matched: number
  remaining: number
  needsReconnect: boolean
  warning: string | null
}

interface Ai { label: string; generate(input: string): Promise<string> }
interface Ctx {
  admin: Admin
  userId: string
  token: string
  rescan: boolean
  ai: Ai | null
  aiPaused: boolean
  rules: IgnoreRule[]
  result: SyncResult
}
interface Row { gmail_message_id: string; attempts: number; result: string }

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
  return { label: `AI (${row.model})`, generate: (input: string) => getAdapter(provider).generate(key, row.model, input) }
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
    .select('id, company, job_title, job_url, requisition_id, applied_at, platform, deleted_at')
    .eq('user_id', userId).order('applied_at', { ascending: false }).limit(1000)) as AppRow[]
  const thread = must(await admin.from('application_events').select('application_id')
    .eq('user_id', userId).eq('gmail_thread_id', msg.threadId)) as { application_id: string }[]
  const { roles, ...rest } = data
  const titles = roles?.length ? roles : [data.job_title]
  for (const [part, job_title] of titles.entries()) {
    const one = { ...rest, job_title }
    const match = findApplication(apps, thread.map((t) => t.application_id), one, eventAt)
    const id = must(await admin.rpc('record_email_event', {
      p_user: userId,
      p_message_id: msg.id,
      p_thread_id: msg.threadId,
      p_event_at: eventAt.toISOString(),
      p_application_id: match.id,
      p_data: one,
      p_source: source,
      p_hold: match.hold || needsHold(one),
      p_part: part,
      p_rfc822: email.messageId ?? null,
      p_rescan: ctx.rescan,
    })) as string | null
    if (id && !apps.some((a) => a.id === id)) {
      apps.push({ id, company: one.company, job_title, job_url: one.job_url, requisition_id: one.requisition_id,
        applied_at: eventAt.toISOString(), platform: one.platform })
    }
  }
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
    const flagged = must(await admin.from('applications').update({ needs_review: true })
      .eq('user_id', userId).eq('id', ev.application_id).eq('needs_review', false).select('id')) as { id: string }[]
    if (flagged.length) {
      must(await admin.from('application_events').insert({
        user_id: userId, application_id: ev.application_id, event_type: 'note', details: STALE_NOTE, source: 'rules',
      }))
    }
  }
}

async function processOne(ctx: Ctx, row: Row) {
  const { admin, userId } = ctx
  const id = row.gmail_message_id
  const before = ctx.rescan ? row.result : 'pending'
  const settle = async (patch: Record<string, unknown>) => {
    must(await admin.from('processed_messages').update({ processed_at: new Date().toISOString(), rescan: false, ...patch })
      .eq('user_id', userId).eq('gmail_message_id', id))
  }

  const msg = await gmailGet<GmailMessage>(ctx.token, `/messages/${id}?format=full&fields=id,threadId,internalDate,payload`)
  if (!msg) {
    // Deleted from Gmail: whatever it already created stays exactly as it is.
    await settle(ctx.rescan ? {} : { result: 'ignored' })
    return
  }
  try {
    const email = toEmail(msg)
    const rfc822 = { rfc822_message_id: email.messageId ?? null }
    const review = {
      ...rfc822,
      result: 'needs_review',
      sender_domain: parseSender(email.from).domain.slice(0, 253),
      received_at: new Date(Number(msg.internalDate)).toISOString(),
    }
    const noise = async () => {
      if (before === 'job_related') {
        await flagStale(ctx, id)
        await settle(rfc822)
      } else await settle({ result: 'ignored' })
    }
    const unclear = async (company: string | null, waitForAi = false) => {
      if (before === 'job_related') {
        if (!waitForAi) await flagStale(ctx, id, 'rules')
        await settle(rfc822)
      } else await settle({ ...review, result: waitForAi ? 'pending_ai' : 'needs_review', company_guess: company })
    }
    const saved = async (data: Extraction, source: 'rules' | 'ai') => {
      await saveEvent(ctx, msg, email, data, source)
      await settle(rfc822)
      ctx.result.matched++
    }

    let rules = isIgnoredByUser(email, ctx.rules) ? { kind: 'ignore' as const } : parseWithRules(email)
    if (rules.kind === 'ignore' && 'unlessKnownThread' in rules && rules.unlessKnownThread) {
      const known = must(await admin.from('application_events').select('id').eq('user_id', userId)
        .eq('gmail_thread_id', msg.threadId).limit(1)) as unknown[]
      if (known.length) rules = { kind: 'unknown', company: null }
    }

    if (rules.kind === 'match') await saved(rules.data, 'rules')
    else if (rules.kind === 'ignore') await noise()
    else if (ctx.aiPaused) await unclear(rules.company, true)
    else if (!ctx.ai) await unclear(rules.company)
    else {
      const out = parseAiOutput(await ctx.ai.generate(buildInput(email, new Date(Number(msg.internalDate)))), email)
      if (out.kind === 'match') {
        const sure = `${Math.round(out.data.confidence * 100)}% sure`
        const reason = `${ctx.ai.label}, ${sure}${out.evidence ? `: "${out.evidence}"` : ''}`.slice(0, 200)
        await saved({ ...out.data, ...sourceOf(email), job_url: null, reason }, 'ai')
      }
      else if (out.kind === 'ignore') await noise()
      else await unclear(rules.company)
    }
    ctx.result.processed++
  } catch (e) {
    if (e instanceof AiError) {
      // Not the email's fault: stop using AI in this run and leave this email waiting.
      ctx.ai = null
      ctx.aiPaused = true
      ctx.result.warning = e.message
      await settle(before === 'job_related' ? {} : { result: 'pending_ai' })
    } else if (ctx.rescan) {
      await settle({}) // keep what was there
    } else {
      await settle({ result: row.attempts + 1 >= MAX_ATTEMPTS ? 'failed' : 'pending', attempts: row.attempts + 1 })
    }
  }
}

/**
 * Runs one sync (or one slice of a re-scan) for one user until done or the deadline is near.
 * Safe to call again to continue. A re-scan reads the emails already processed again with the current
 * rules: it updates only fields the user did not type, never duplicates and never deletes.
 */
export async function syncUser(
  admin: Admin, userId: string, trigger: 'manual' | 'scheduled', deadline: number,
  opts: { rescan?: boolean; start?: boolean } = {},
): Promise<SyncResult> {
  const conn = must(await admin.from('google_connections').select('refresh_token_enc, status, last_listed_at').eq('user_id', userId).maybeSingle())
  if (!conn) throw new HttpError(409, 'Connect Gmail first.')
  if (conn.status !== 'active') throw new HttpError(409, 'Reconnect Gmail to continue syncing.')
  if (!must(await admin.rpc('acquire_sync_lock', { p_user: userId, p_seconds: LOCK_SECONDS }))) {
    throw new HttpError(409, 'A sync is already running. Please wait a moment.')
  }

  const rescan = opts.rescan === true
  const result: SyncResult = { processed: 0, matched: 0, remaining: 0, needsReconnect: false, warning: null }
  let runId: string | null = null
  let failed = false

  const queue = () => {
    const q = admin.from('processed_messages').select('gmail_message_id', { count: 'exact', head: true }).eq('user_id', userId)
    return rescan ? q.eq('rescan', true) : q.eq('result', 'pending')
  }

  try {
    const run = must(await admin.from('sync_runs').insert({ user_id: userId, trigger }).select('id').single()) as { id: string }
    runId = run.id
    const { access_token: token } = await googleToken({
      grant_type: 'refresh_token',
      refresh_token: await decrypt(conn.refresh_token_enc, env('TOKEN_ENCRYPTION_KEY'), userId, 'google'),
    })
    const rules = must(await admin.from('ignore_rules').select('sender, subject_contains').eq('user_id', userId)) as IgnoreRule[]

    if (rescan && opts.start) {
      must(await admin.from('processed_messages').update({ rescan: true })
        .eq('user_id', userId).in('result', ['job_related', 'needs_review', 'failed']))
    }

    const last = conn.last_listed_at ? Date.parse(conn.last_listed_at) : null
    if (!rescan && (last === null || Date.now() - last > COOLDOWN_MS)) {
      const startedAt = new Date()
      const profile = must(await admin.from('profiles').select('initial_sync_days').eq('user_id', userId).maybeSingle())
      const after = last === null
        ? new Date(Date.now() - (profile?.initial_sync_days ?? 90) * 24 * 3600_000)
        : new Date(last - OVERLAP_MS)
      await listNewMessages(admin, userId, token, after, rules)
      must(await admin.from('google_connections').update({ last_listed_at: startedAt.toISOString() }).eq('user_id', userId))
      // Emails that waited for the AI provider get one new try per listing.
      must(await admin.from('processed_messages').update({ result: 'pending' }).eq('user_id', userId).eq('result', 'pending_ai'))
    }

    const ctx: Ctx = { admin, userId, token, rescan, ai: await loadAi(admin, userId), aiPaused: false, rules, result }
    while (Date.now() < deadline) {
      // Gmail ids grow over time, so this is roughly oldest first.
      const base = admin.from('processed_messages').select('gmail_message_id, attempts, result').eq('user_id', userId)
      const batch = must(await (rescan ? base.eq('rescan', true) : base.eq('result', 'pending'))
        .order('gmail_message_id').limit(BATCH)) as Row[]
      if (!batch.length) break
      for (const row of batch) {
        if (Date.now() >= deadline) break
        await processOne(ctx, row)
      }
    }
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
    if (runId) {
      await admin.from('sync_runs').update({
        status: failed ? 'error' : result.remaining || result.warning ? 'partial' : 'success',
        processed: result.processed,
        matched: result.matched,
        error_message: result.warning,
        finished_at: new Date().toISOString(),
      }).eq('id', runId)
    }
    await admin.from('google_connections').update({ locked_until: null }).eq('user_id', userId)
  }
  return result
}
