// Demo mode: an in-memory stand-in for the parts of the Supabase client the app uses.
// Fictional sample data, no network calls, nothing is saved. A reload starts over.
import { FunctionsHttpError } from '@supabase/supabase-js'

type Row = Record<string, unknown>
type Result = { data: unknown; error: null | { message: string }; count?: number }

const DAY = 86_400_000
const ago = (days: number, hour = 10) => {
  const d = new Date(Date.now() - days * DAY)
  d.setHours(hour, 0, 0, 0)
  return d.toISOString()
}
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
]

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
      user_edited: manual ? ['company', 'job_title', 'platform', 'applied_at'] : [],
      applied_at: ago(applied), status_at: ago(changed, 15), job_url: null, requisition_id: null,
      recruiter_name: null, recruiter_email: null, notes: null, needs_review: false,
      next_action_date: status === 'interview' ? ago(-3).slice(0, 10) : null,
    })
    const none = { gmail_message_id: null, rfc822_message_id: null }
    application_events.push({ id: id(), application_id: appId, event_type: manual ? 'applied' : 'acknowledged', event_at: ago(applied),
      details: manual ? 'Added manually' : null, source: manual ? 'manual' : 'rules', ...(manual ? none : email()) })
    if (status !== 'applied') {
      const byHand = status === 'offer' || status === 'withdrawn'
      application_events.push({ id: id(), application_id: appId, event_type: status, event_at: ago(changed, 15),
        details: byHand ? 'Status changed manually' : null, source: byHand ? 'manual' : 'rules', ...(byHand ? none : email()) })
    }
  }
  // One unclear result, so the review list has something in it.
  applications[3].needs_review = true
  return {
    applications,
    application_events,
    processed_messages: [
      { gmail_message_id: 'demo-msg-1', gmail_thread_id: null, sender_domain: 'careers.example.com', company_guess: 'Fernbrook Energy', received_at: ago(1), result: 'needs_review', rfc822_message_id: null },
      { gmail_message_id: 'demo-msg-2', gmail_thread_id: null, sender_domain: 'mail.example.org', company_guess: null, received_at: ago(3), result: 'needs_review', rfc822_message_id: null },
    ] as Row[],
    ignore_rules: [] as Row[],
    profiles: [{ user_id: 'demo-user', initial_sync_days: 90 }] as Row[],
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

  constructor(private rows: Row[]) {}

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
      const row: Row = { id: id(), needs_review: false, status_at: now, user_edited: [], ats: null, ...this.values }
      if (!('event_at' in row) && 'event_type' in row) row.event_at = now
      if ('event_type' in row) row.source ??= 'manual'
      this.rows.push(row)
      out = [row]
    } else if (this.op === 'update') {
      out = this.rows.filter(match)
      for (const r of out) {
        if (this.values.status && this.values.status !== r.status) r.status_at = now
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
    ai: { provider: 'gemini', last4: '4f2a', model: 'gemini-flash' } as null | { provider: string; last4: string; model: string },
  }
  const session = { access_token: 'demo', user: { id: 'demo-user', email: 'demo@example.com' } }
  const unavailable = (msg = 'Not available in demo mode.') =>
    ({ data: null, error: new FunctionsHttpError(new Response(JSON.stringify({ error: msg }), { status: 400 })) })

  return {
    from: (table: keyof typeof db) => new Query(db[table]),
    rpc: async (name: string) => (name === 'my_integrations' ? { data: structuredClone(integrations), error: null } : { data: null, error: { message: 'unknown' } }),
    functions: {
      async invoke(name: string, { body }: { body: { action?: string; provider?: string } }) {
        if (name === 'sync') {
          integrations.google.last_synced_at = new Date().toISOString()
          return { data: { processed: 0, matched: 0, remaining: 0, needsReconnect: false, warning: null }, error: null }
        }
        if (name === 'ai-key' && body.action === 'models') return { data: { models: ['demo-model'] }, error: null }
        if (name === 'ai-key' && body.action === 'save') {
          integrations.ai = { provider: body.provider ?? 'gemini', last4: '4f2a', model: 'demo-model' }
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
