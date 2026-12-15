import { AiError, buildInput, getAdapter, type ProviderName } from './ai.ts'
import { decrypt } from './crypto.ts'
import { needsHold, parseAiOutput, type Extraction } from './extraction.ts'
import { buildQuery, gmailGet, ReconnectNeeded, toEmail, type GmailMessage } from './gmail.ts'
import { googleToken } from './google_auth.ts'
import { env, HttpError, must, type Admin } from './http.ts'
import { findApplication, type AppRow } from './match.ts'
import { parseSender, parseWithRules, platformOf } from './rules.ts'

const COOLDOWN_MS = 2 * 60_000
const BATCH = 20
const MAX_ATTEMPTS = 3
const LOCK_SECONDS = 170 // longer than the 150 s function limit, so a crashed run unlocks itself
const OVERLAP_MS = 24 * 3600_000 // re-list one extra day; the ledger removes duplicates

export interface SyncResult {
  processed: number
  matched: number
  remaining: number
  needsReconnect: boolean
  warning: string | null
}

/** Adds every matching message id to the ledger as 'pending'. Ids already there are left alone. */
async function listNewMessages(admin: Admin, userId: string, token: string, after: Date) {
  let pageToken: string | undefined
  do {
    const params = new URLSearchParams({ q: buildQuery(after), maxResults: '500', ...(pageToken && { pageToken }) })
    const page = await gmailGet<{ messages?: { id: string; threadId: string }[]; nextPageToken?: string }>(token, `/messages?${params}`)
    const rows = (page?.messages ?? []).map((m) => ({ user_id: userId, gmail_message_id: m.id, gmail_thread_id: m.threadId }))
    if (rows.length) {
      must(await admin.from('processed_messages').upsert(rows, { onConflict: 'user_id,gmail_message_id', ignoreDuplicates: true }))
    }
    pageToken = page?.nextPageToken
  } while (pageToken)
}

async function loadAi(admin: Admin, userId: string) {
  const row = must(await admin.from('ai_credentials').select('provider, api_key_enc, model').eq('user_id', userId).maybeSingle())
  if (!row) return null
  const provider = row.provider as ProviderName
  const key = await decrypt(row.api_key_enc, env('TOKEN_ENCRYPTION_KEY'), userId, `ai:${provider}`)
  return { generate: (input: string) => getAdapter(provider).generate(key, row.model, input) }
}

async function saveEvent(admin: Admin, userId: string, msg: GmailMessage, data: Extraction, source: 'rules' | 'ai') {
  const eventAt = new Date(Number(msg.internalDate))
  const apps = must(await admin.from('applications')
    .select('id, company, job_title, job_url, requisition_id, applied_at')
    .eq('user_id', userId).order('applied_at', { ascending: false }).limit(1000)) as AppRow[]
  const thread = must(await admin.from('application_events').select('application_id')
    .eq('user_id', userId).eq('gmail_thread_id', msg.threadId)) as { application_id: string }[]
  const match = findApplication(apps, thread.map((t) => t.application_id), data, eventAt)
  must(await admin.rpc('record_email_event', {
    p_user: userId,
    p_message_id: msg.id,
    p_thread_id: msg.threadId,
    p_event_at: eventAt.toISOString(),
    p_application_id: match.id,
    p_data: data,
    p_source: source,
    p_hold: match.hold || needsHold(data),
  }))
}

/** Runs one sync for one user until everything is done or the deadline is near. Safe to call again to continue. */
export async function syncUser(admin: Admin, userId: string, trigger: 'manual' | 'scheduled', deadline: number): Promise<SyncResult> {
  const conn = must(await admin.from('google_connections').select('refresh_token_enc, status, last_listed_at').eq('user_id', userId).maybeSingle())
  if (!conn) throw new HttpError(409, 'Connect Gmail first.')
  if (conn.status !== 'active') throw new HttpError(409, 'Reconnect Gmail to continue syncing.')
  if (!must(await admin.rpc('acquire_sync_lock', { p_user: userId, p_seconds: LOCK_SECONDS }))) {
    throw new HttpError(409, 'A sync is already running. Please wait a moment.')
  }

  const result: SyncResult = { processed: 0, matched: 0, remaining: 0, needsReconnect: false, warning: null }
  let runId: string | null = null
  let failed = false

  const pending = () => admin.from('processed_messages').select('gmail_message_id', { count: 'exact', head: true })
    .eq('user_id', userId).eq('result', 'pending')
  const settle = async (id: string, patch: Record<string, unknown>) => {
    must(await admin.from('processed_messages').update({ processed_at: new Date().toISOString(), ...patch })
      .eq('user_id', userId).eq('gmail_message_id', id))
  }

  try {
    const run = must(await admin.from('sync_runs').insert({ user_id: userId, trigger }).select('id').single()) as { id: string }
    runId = run.id
    const { access_token: token } = await googleToken({
      grant_type: 'refresh_token',
      refresh_token: await decrypt(conn.refresh_token_enc, env('TOKEN_ENCRYPTION_KEY'), userId, 'google'),
    })

    const last = conn.last_listed_at ? Date.parse(conn.last_listed_at) : null
    if (last === null || Date.now() - last > COOLDOWN_MS) {
      const startedAt = new Date()
      const profile = must(await admin.from('profiles').select('initial_sync_days').eq('user_id', userId).maybeSingle())
      const after = last === null
        ? new Date(Date.now() - (profile?.initial_sync_days ?? 90) * 24 * 3600_000)
        : new Date(last - OVERLAP_MS)
      await listNewMessages(admin, userId, token, after)
      must(await admin.from('google_connections').update({ last_listed_at: startedAt.toISOString() }).eq('user_id', userId))
      // Emails that waited for the AI provider get one new try per listing.
      must(await admin.from('processed_messages').update({ result: 'pending' }).eq('user_id', userId).eq('result', 'pending_ai'))
    }

    let ai = await loadAi(admin, userId)
    let aiPaused = false

    while (Date.now() < deadline) {
      // Gmail ids grow over time, so this is roughly oldest first.
      const batch = must(await admin.from('processed_messages').select('gmail_message_id, attempts')
        .eq('user_id', userId).eq('result', 'pending').order('gmail_message_id').limit(BATCH)) as { gmail_message_id: string; attempts: number }[]
      if (!batch.length) break

      for (const { gmail_message_id: id, attempts } of batch) {
        if (Date.now() >= deadline) break
        const msg = await gmailGet<GmailMessage>(token, `/messages/${id}?format=full&fields=id,threadId,internalDate,payload`)
        if (!msg) {
          await settle(id, { result: 'ignored' })
          continue
        }
        try {
          const email = toEmail(msg)
          const review = {
            result: 'needs_review',
            sender_domain: parseSender(email.from).domain.slice(0, 253),
            received_at: new Date(Number(msg.internalDate)).toISOString(),
          }
          const rules = parseWithRules(email)
          if (rules.kind === 'match') {
            await saveEvent(admin, userId, msg, rules.data, 'rules')
            result.matched++
          } else if (rules.kind === 'ignore') {
            await settle(id, { result: 'ignored' })
          } else if (aiPaused) {
            await settle(id, { ...review, result: 'pending_ai', company_guess: rules.company })
          } else if (!ai) {
            await settle(id, { ...review, company_guess: rules.company })
          } else {
            const out = parseAiOutput(await ai.generate(buildInput(email, new Date(Number(msg.internalDate)))), email)
            if (out.kind === 'match') {
              await saveEvent(admin, userId, msg, { ...out.data, platform: platformOf(email.from)?.name ?? 'Other', job_url: null }, 'ai')
              result.matched++
            } else {
              await settle(id, out.kind === 'ignore' ? { result: 'ignored' } : { ...review, company_guess: rules.company })
            }
          }
          result.processed++
        } catch (e) {
          if (e instanceof AiError) {
            // Not the email's fault: stop using AI in this run and leave this email waiting.
            ai = null
            aiPaused = true
            result.warning = e.message
            await settle(id, { result: 'pending_ai' })
          } else {
            await settle(id, { result: attempts + 1 >= MAX_ATTEMPTS ? 'failed' : 'pending', attempts: attempts + 1 })
          }
        }
      }
    }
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
    result.remaining = (await pending()).count ?? 0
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
