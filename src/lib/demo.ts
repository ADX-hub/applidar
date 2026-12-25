// Demo mode: an in-memory stand-in for the parts of the Supabase client the app uses.
// Fictional sample data, no network calls, nothing is saved. A reload starts over.
import { FunctionsHttpError } from '@supabase/supabase-js'

type Row = Record<string, unknown>
type Result = { data: unknown; error: null | { message: string }; count?: number }

const DAY = 86_400_000
const HOUR = DAY / 24
const IST = 5.5 * HOUR
/** A full hour in India time, some days ago (or ahead), wherever the visitor is. Something of today is never still to come. */
const ago = (days: number, hour = 10) => {
  const now = Date.now()
  const at = (Math.floor((now + IST) / DAY) - days) * DAY + hour * HOUR - IST
  return new Date(days < 0 ? at : Math.min(at, now)).toISOString()
}
const weekday = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'Asia/Kolkata' })
let seq = 0
const id = () => `demo-${++seq}`

// [company, title, platform, status, applied days ago, last change days ago, location, mode]
const SAMPLE: [string, string, string, string, number, number, string | null, string | null][] = [
  ['Northwind Labs', 'Frontend Engineer', 'LinkedIn', 'interview', 21, 3, 'Bengaluru', 'hybrid'],
  ['Bluefin Analytics', 'Data Analyst', 'Naukri', 'assessment', 12, 2, 'Pune', 'onsite'],
  ['Kestrel Systems', 'Software Engineer II', 'Greenhouse', 'rejected', 34, 10, 'Remote', 'remote'],
  ['Orchid Health', 'Full Stack Developer', 'Lever', 'applied', 4, 4, 'Hyderabad', 'hybrid'],
  ['Tidewater Finance', 'Backend Engineer (Node.js)', 'Workday', 'applied', 6, 6, 'Mumbai', 'onsite'],
  ['Pinecrest Studio', 'React Developer', 'Wellfound', 'interview', 18, 1, 'Remote', 'remote'],
  ['Larkspur AI', 'ML Engineer', 'LinkedIn', 'position_closed', 40, 25, 'Bengaluru', 'hybrid'],
  ['Copperleaf Retail', 'Associate Software Engineer', 'Indeed', 'applied', 2, 2, 'Chennai', 'onsite'],
  ['Silverline Logistics', 'Platform Engineer', 'Instahyre', 'withdrawn', 29, 15, 'Gurugram', 'hybrid'],
  ['Meridian Cloud', 'DevOps Engineer', 'Company website', 'applied', 9, 9, 'Remote', 'remote'],
  ['Harbor & Finch', 'Product Engineer', 'Referral', 'offer', 45, 1, 'Bengaluru', 'hybrid'],
  ['Quartz Mobility', 'Android Developer', 'Foundit', 'rejected', 26, 19, 'Noida', 'onsite'],
  ['Juniper Edtech', 'Frontend Developer', 'Naukri', 'shortlisted', 11, 4, 'Kolkata', 'hybrid'],
  ['Alder Security', 'Security Engineer', 'Greenhouse', 'assessment', 8, 5, 'Remote', 'remote'],
  ['Saffron Foods', 'Software Developer', 'LinkedIn', 'applied', 15, 15, 'Pune', null],
  ['Redwood Games', 'Gameplay Programmer', 'Lever', 'rejected', 50, 38, 'Hyderabad', 'onsite'],
  ['Cobalt Insurance', 'QA Automation Engineer', 'Workday', 'applied', 20, 20, 'Mumbai', 'hybrid'],
  ['Elm Street Media', 'Web Developer', 'Indeed', 'interview', 14, 6, 'Remote', 'remote'],
  ['Granite Robotics', 'Embedded Software Engineer', 'LinkedIn', 'applied', 1, 1, 'Bengaluru', 'onsite'],
  ['Willow Payments', 'SDE 1', 'Naukri', 'rejected', 31, 22, 'Gurugram', 'hybrid'],
  ['Brightpath Logistics', 'Operations Analyst', 'LinkedIn', 'rejected', 16, 9, 'Pune', 'onsite'],
  ['Brightpath Logistics', 'Operations Analyst', 'Company website', 'shortlisted', 7, 3, 'Pune', 'onsite'],
  ['Fernway Labs', 'Support Engineer', 'Naukri', 'no_response', 44, 14, 'Remote', 'remote'],
  ['Glasswing Media', 'Content Engineer', 'Indeed', 'applied', 10, 10, 'Mumbai', 'hybrid'],
]
const DEFAULT_PLATFORMS = ['LinkedIn', 'Naukri', 'Indeed', 'HiRist', 'Wellfound', 'Instahyre', 'Foundit', 'Company website',
  'Referral', 'Other']
const REASON: Record<string, string> = {
  acknowledged: 'Rule "application confirmation": "Thank you for applying"', applied: 'Rule "application confirmation": "application was sent"',
  rejected: 'Rule "rejection": "not moving forward"', interview: 'Rule "interview invitation": "invite you to an interview"',
  assessment: 'Rule "assessment": "complete the online test"', shortlisted: 'Rule "screening / next round": "invited to the screening round"',
  position_closed: 'Rule "position closed": "position has been filled"', no_response: 'No reply for 30 days',
}

function seed() {
  const applications: Row[] = []
  const application_events: Row[] = []
  let mail = 0
  const email = () => ({ gmail_message_id: `demo-gm-${++mail}`, rfc822_message_id: `demo-${mail}@mail.example` })
  for (const [company, job_title, source, status, applied, changed, location, work_mode] of SAMPLE) {
    const appId = id()
    // Tracking systems are not platforms: the platform is the company's careers site.
    const ats = ['Greenhouse', 'Lever', 'Workday'].includes(source) ? source : null
    const platform = ats ? 'Company website' : source
    const manual = platform === 'Referral'
    applications.push({
      id: appId, company, job_title, platform, ats, status, location, work_mode,
      starred: status === 'interview' || status === 'offer', status_manual: status === 'offer' || status === 'withdrawn', deleted_at: null,
      user_edited: manual ? ['company', 'job_title', 'platform', 'applied_at'] : [],
      applied_at: ago(applied), status_at: ago(changed, 15), job_url: null, requisition_id: null,
      recruiter_name: null, recruiter_email: null, notes: null, needs_review: false, review_reason: null,
      next_action_date: status === 'interview' ? ago(-3).slice(0, 10) : null,
    })
    const none = { gmail_message_id: null, rfc822_message_id: null }
    application_events.push({ id: id(), application_id: appId, event_type: manual ? 'applied' : 'acknowledged', event_at: ago(applied),
      details: manual ? 'Added manually' : null, source: manual ? 'manual' : 'rules', reason: manual ? null : REASON.acknowledged,
      ...(manual ? none : email()) })
    if (status !== 'applied') {
      const byHand = status === 'offer' || status === 'withdrawn'
      const auto = status === 'no_response'
      application_events.push({ id: id(), application_id: appId, event_type: status, event_at: ago(changed, 15),
        details: byHand ? 'Status changed manually' : null, source: byHand ? 'manual' : 'rules', reason: byHand ? null : REASON[status] ?? null,
        ...(byHand || auto ? none : email()) })
    }
  }
  // One unclear result, so the review list has something in it.
  Object.assign(applications[3], { needs_review: true, review_reason: 'two_matches' })
  // One application in Recently deleted.
  applications[19].deleted_at = ago(4)
  const byCompany = (c: string) => applications.filter((a) => a.company === c).map((a) => a.id as string).sort()
  const [pa, pb] = byCompany('Brightpath Logistics')
  // The email each deadline comes from is in the history. The quoted words are made from the time itself, so they always agree.
  const deadline = (company: string, kind: string, due_at: string, phrase: string, sentAt?: string): Row => {
    const app = applications.find((a) => a.company === company)!
    const mail = application_events.find((e) => e.application_id === app.id && e.event_type === kind)!
    if (sentAt) app.status_at = mail.event_at = sentAt
    return { id: id(), application_id: app.id, kind, due_at, phrase, state: 'open', gmail_message_id: mail.gmail_message_id, rfc822_message_id: mail.rfc822_message_id }
  }
  const inHours = (h: number) => new Date(Date.now() + h * HOUR).toISOString()
  const [interview, missed] = [ago(-3, 15), ago(1, 18)]
  const deadlines = [
    deadline('Bluefin Analytics', 'assessment', inHours(9), 'within 48 hours', inHours(9 - 48)),
    deadline('Northwind Labs', 'interview', interview, `scheduled for ${weekday(interview)}, 3:00 PM IST`),
    deadline('Alder Security', 'assessment', missed, `by ${weekday(missed)}, 6:00 PM IST`),
  ]
  const platforms: Row[] = [...DEFAULT_PLATFORMS, 'iimjobs'].map((name) => ({ id: id(), name, hidden: false, is_new: name === 'iimjobs', aliases: [] }))
  return {
    applications,
    application_events,
    platforms,
    duplicate_pairs: [{ app_a: pa, app_b: pb, status: 'open', created_at: ago(3),
      reason: 'Same company and job title, applied through LinkedIn and Company website' }] as Row[],
    processed_messages: [
      { gmail_message_id: 'demo-msg-1', gmail_thread_id: null, sender_domain: 'careers.example.com', company_guess: 'Fernbrook Energy', received_at: ago(1), result: 'needs_review', rfc822_message_id: null, review_reason: 'ai_no_status', ai_ignored: false },
      { gmail_message_id: 'demo-msg-2', gmail_thread_id: null, sender_domain: 'mail.example.org', company_guess: null, received_at: ago(3), result: 'pending_ai', rfc822_message_id: null, review_reason: 'ai_limit_day', ai_ignored: false },
      { gmail_message_id: 'demo-msg-3', gmail_thread_id: null, sender_domain: 'courses.example.net', company_guess: null, received_at: ago(2), result: 'ignored', rfc822_message_id: null, review_reason: null, ai_ignored: true },
    ] as Row[],
    deadlines,
    ignore_rules: [] as Row[],
    sync_runs: [
      { batch: 'demo-run-2', kind: 'sync', trigger: 'scheduled', status: 'partial', started_at: ago(0, 7), finished_at: ago(0, 7),
        error_message: 'Free AI limit reached for today, will continue on the next sync.',
        summary: { added: 2, updated: 3, unchanged: 0, ignored: 6, ignored_ai: 1, review: 1, waiting_ai: 1, read_rules: 14, sent_ai: 4, filled: 0, suggested: 0, remaining: 0 } },
      { batch: 'demo-run-1', kind: 'rescan', trigger: 'manual', status: 'success', started_at: ago(1), finished_at: ago(1), error_message: null,
        summary: { added: 0, updated: 4, unchanged: 38, ignored: 1, ignored_ai: 0, review: 2, waiting_ai: 0, read_rules: 45, sent_ai: 5, filled: 0, suggested: 0, remaining: 0 } },
    ] as Row[],
    ai_suggestions: ([
      ['Orchid Health', 'job_title', 'Full Stack Developer', 'Full Stack Developer (React)', 'AI (gpt-oss-120b), 92% sure: "Full Stack Developer (React) role"'],
      ['Orchid Health', 'status', 'applied', 'shortlisted', 'AI (gpt-oss-120b), 84% sure: "a short screening call"'],
      ['Saffron Foods', 'work_mode', null, 'hybrid', 'AI (gpt-oss-120b), 88% sure: "three days a week in office"'],
    ] as const).map(([company, field, current_value, suggested_value, reason], i): Row => ({
      id: id(), application_id: byCompany(company)[0], field, current_value, suggested_value, reason, status: 'open',
      gmail_message_id: `demo-gm-s${i}`, rfc822_message_id: `demo-s${i}@mail.example`, email_at: ago(4),
    })),
    profiles: [{ user_id: 'demo-user', initial_sync_days: 90, auto_merge: true, no_response_days: 30, ai_mode: 'check', ai_check_total: null, time_zone: 'Asia/Kolkata' }] as Row[],
  }
}

class Query implements PromiseLike<Result> {
  private filters: ((r: Row) => boolean)[] = []
  private head = false
  private counted = false
  private sorts: [string, boolean][] = []
  private from = 0
  private to = Infinity
  private mode: 'many' | 'single' | 'maybe' = 'many'
  private op: 'select' | 'insert' | 'update' | 'delete' = 'select'
  private values: Row = {}

  constructor(private rows: Row[], private unique?: (a: Row, b: Row) => boolean) {}

  select(_columns?: string, opts?: { count?: 'exact'; head?: boolean }) {
    this.counted = opts?.count === 'exact'
    this.head = opts?.head === true
    return this
  }
  insert(values: Row) { this.op = 'insert'; this.values = values; return this }
  update(values: Row) { this.op = 'update'; this.values = values; return this }
  delete() { this.op = 'delete'; return this }
  eq(column: string, value: unknown) { this.filters.push((r) => r[column] === value); return this }
  in(column: string, values: unknown[]) { this.filters.push((r) => values.includes(r[column])); return this }
  not(column: string, _op: 'is', _value: null) { this.filters.push((r) => r[column] != null); return this }
  is(column: string, _value: null) { this.filters.push((r) => r[column] == null); return this }
  order(column: string, opts?: { ascending?: boolean }) { this.sorts.push([column, opts?.ascending ?? true]); return this }
  range(from: number, to: number) { this.from = from; this.to = to; return this }
  limit(n: number) { this.to = this.from + n - 1; return this }
  single() { this.mode = 'single'; return this }
  maybeSingle() { this.mode = 'maybe'; return this }

  private run(): Result {
    const now = new Date().toISOString()
    const match = (r: Row) => this.filters.every((f) => f(r))
    let out: Row[]
    if (this.op === 'insert') {
      if (this.unique && this.rows.some((r) => this.unique!(r, this.values))) return { data: null, error: { message: 'duplicate', code: '23505' } as never }
      const row: Row = this.values.name !== undefined ? { id: id(), hidden: false, is_new: false, aliases: [], ...this.values }
        : { id: id(), needs_review: false, status_at: now, user_edited: [], ats: null, starred: false, status_manual: false, deleted_at: null, reason: null, ...this.values }
      if (!('event_at' in row) && 'event_type' in row) row.event_at = now
      if ('event_type' in row) row.source ??= 'manual'
      this.rows.push(row)
      out = [row]
    } else if (this.op === 'update') {
      out = this.rows.filter(match)
      for (const r of out) {
        if (this.values.status && this.values.status !== r.status) Object.assign(r, { status_at: now, status_manual: true })
        // Like the review_state trigger.
        if (r.result === 'ignored' && this.values.result === 'needs_review') Object.assign(r, { ai_ignored: false, review_reason: 'restored' })
        Object.assign(r, this.values)
      }
    } else if (this.op === 'delete') {
      out = this.rows.filter(match)
      for (const r of out) this.rows.splice(this.rows.indexOf(r), 1)
    } else {
      out = this.rows.filter(match)
    }
    const total = out.length
    out = [...out].sort((a, b) => {
      for (const [c, asc] of this.sorts) {
        const x = String(a[c] ?? ''), y = String(b[c] ?? '')
        if (x !== y) return (x < y ? -1 : 1) * (asc ? 1 : -1)
      }
      return 0
    }).slice(this.from, this.to + 1).map((r) => ({ ...r }))
    if (this.counted) return { data: this.head ? null : out, error: null, count: total }
    if (this.mode === 'many') return { data: out, error: null }
    if (out.length === 1) return { data: out[0], error: null }
    if (this.mode === 'maybe' && out.length === 0) return { data: null, error: null }
    return { data: null, error: { message: 'Expected one row' } }
  }

  // Awaitable on purpose, like the real query builder.
  // oxlint-disable-next-line unicorn/no-thenable
  then<A = Result, B = never>(ok?: ((v: Result) => A | PromiseLike<A>) | null, fail?: ((e: unknown) => B | PromiseLike<B>) | null) {
    return Promise.resolve().then(() => this.run()).then(ok, fail)
  }
}

export function createDemoClient(onSignOut: () => void = () => {}) {
  const db = seed()
  const integrations = {
    google: { email: 'demo@example.com', status: 'active', last_synced_at: ago(0, 7) },
    ai: { provider: 'groq', last4: '4f2a', model: 'openai/gpt-oss-120b' } as null | { provider: string; last4: string; model: string },
  }
  const session = { access_token: 'demo', user: { id: 'demo-user', email: 'demo@example.com' } }
  const unavailable = (msg = 'Not available in demo mode.') =>
    ({ data: null, error: new FunctionsHttpError(new Response(JSON.stringify({ error: msg }), { status: 400 })) })

  const sameName = (a: Row, b: Row) => String(a.name).toLowerCase() === String(b.name).toLowerCase()
  const ok = (data: unknown = null) => ({ data, error: null })
  const fail = (msg: string) => ({ data: null, error: { message: msg } })
  const rpcs: Record<string, (args: Record<string, unknown>) => Result> = {
    my_integrations: () => ok(structuredClone(integrations)),
    my_counts: () => {
      const live = db.applications.filter((a) => a.deleted_at == null)
      const open = (rows: Row[]) => rows.filter((r) => r.status === 'open').length
      return ok({
        applications: live.length, flagged: live.filter((a) => a.needs_review).length, starred: live.filter((a) => a.starred).length,
        emails: db.processed_messages.filter((m) => m.review_reason && m.result !== 'ignored').length,
        ignored: db.processed_messages.filter((m) => m.result === 'ignored' && m.ai_ignored).length,
        duplicates: open(db.duplicate_pairs), suggestions: open(db.ai_suggestions),
      })
    },
    check_duplicates: () => ok(0),
    ai_check_size: () => ok(db.application_events.filter((e) => e.gmail_message_id).length),
    resolve_suggestions: ({ p_ids, p_accept }) => {
      const chosen = db.ai_suggestions.filter((s) => s.status === 'open' && (p_ids as string[]).includes(s.id as string))
      for (const s of chosen) {
        s.status = p_accept ? 'accepted' : 'rejected'
        const app = db.applications.find((a) => a.id === s.application_id)
        if (!p_accept || !app) continue
        app[s.field as string] = s.suggested_value
        const status = s.field === 'status'
        if (status) app.status_at = s.email_at
        db.application_events.push({ id: id(), application_id: app.id, event_type: status ? s.suggested_value : 'note',
          event_at: status ? s.email_at : new Date().toISOString(), source: 'ai', reason: s.reason, gmail_message_id: null, rfc822_message_id: null,
          details: `AI suggestion you accepted: ${String(s.field).replace('_', ' ')} changed from ${s.current_value ?? 'empty'} to ${s.suggested_value}` })
      }
      return ok(chosen.length)
    },
    keep_both: ({ p_app, p_others }) => {
      for (const other of p_others as string[]) {
        const [app_a, app_b] = [p_app as string, other].sort()
        db.duplicate_pairs.push({ app_a, app_b, status: 'kept_both', reason: null, created_at: new Date().toISOString() })
      }
      return ok()
    },
    merge_applications: ({ p_keep, p_drop, p_fields }) => {
      const keep = db.applications.find((a) => a.id === p_keep)
      const drop = db.applications.find((a) => a.id === p_drop)
      if (!keep || !drop) return fail('not found')
      for (const e of db.application_events) if (e.application_id === p_drop) e.application_id = p_keep
      const fields = p_fields as Row
      Object.assign(keep, { ...fields, job_title: fields.job_title || null, starred: keep.starred || drop.starred })
      db.application_events.push({ id: id(), application_id: p_keep, event_type: 'note', event_at: new Date().toISOString(), source: 'manual',
        details: `Merged by you with ${drop.company} · ${drop.job_title ?? ''} (${drop.platform})`, reason: null, gmail_message_id: null, rfc822_message_id: null })
      db.applications.splice(db.applications.indexOf(drop), 1)
      db.duplicate_pairs = db.duplicate_pairs.filter((p) => p.app_a !== p_drop && p.app_b !== p_drop)
      return ok(p_keep)
    },
    rename_platform: ({ p_id, p_name }) => {
      const p = db.platforms.find((x) => x.id === p_id)
      if (!p) return fail('not found')
      for (const a of db.applications) if (a.platform === p.name) a.platform = p_name
      Object.assign(p, { name: p_name, is_new: false })
      return ok()
    },
    delete_platform: ({ p_id, p_move_to }) => {
      const p = db.platforms.find((x) => x.id === p_id)
      if (!p || p.name === 'Other') return fail('not allowed')
      for (const a of db.applications) if (a.platform === p.name) a.platform = p_move_to
      db.platforms.splice(db.platforms.indexOf(p), 1)
      return ok()
    },
  }

  return {
    from: (table: keyof typeof db) => new Query(db[table], table === 'platforms' ? sameName : undefined),
    rpc: async (name: string, args: Record<string, unknown> = {}) => rpcs[name]?.(args) ?? fail('unknown'),
    functions: {
      async invoke(name: string, { body }: { body: { action?: string; provider?: string } }) {
        if (name === 'sync') {
          integrations.google.last_synced_at = new Date().toISOString()
          return { data: { processed: 0, matched: 0, remaining: 0, filled: 0, suggested: 0, needsReconnect: false, warning: null }, error: null }
        }
        if (name === 'ai-key' && body.action === 'models') return { data: { models: ['demo-model', 'demo-model-large'], suggested: 'demo-model' }, error: null }
        if (name === 'ai-key' && body.action === 'save') {
          integrations.ai = { provider: body.provider ?? 'groq', last4: '4f2a', model: 'demo-model' }
          return { data: {}, error: null }
        }
        if (name === 'ai-key' && body.action === 'delete') { integrations.ai = null; return { data: {}, error: null } }
        return unavailable()
      },
    },
    auth: {
      onAuthStateChange(cb: (event: string, s: typeof session) => void) {
        queueMicrotask(() => cb('INITIAL_SESSION', session))
        return { data: { subscription: { unsubscribe() {} } } }
      },
      getSession: async () => ({ data: { session }, error: null }),
      signInWithPassword: async () => ({ data: { session }, error: null }),
      signOut: async () => { onSignOut(); return { error: null } },
    },
  }
}
