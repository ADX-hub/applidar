import { createClient } from '@supabase/supabase-js'

/** An error whose message is safe to show to the user. */
export class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export function env(name: string) {
  const v = Deno.env.get(name)
  if (!v) throw new Error(`Missing secret ${name}`)
  return v
}

/** Service-role client: bypasses RLS, so every query must filter by user_id. */
export function adminClient() {
  const keys = Deno.env.get('SUPABASE_SECRET_KEYS')
  const key = (keys && JSON.parse(keys).default) || env('SUPABASE_SERVICE_ROLE_KEY')
  return createClient(env('SUPABASE_URL'), key, { auth: { persistSession: false, autoRefreshToken: false } })
}
export type Admin = ReturnType<typeof adminClient>

/** Throws on a database error without exposing its details to the client. */
export function must<T>(r: { data: T; error: { code?: string } | null }): T {
  if (r.error) throw new Error(`Database error ${r.error.code ?? ''}`)
  return r.data
}

export const allowedOrigins = () =>
  (Deno.env.get('APP_ORIGINS') ?? 'http://localhost:5173').split(',').map((s) => s.trim().replace(/\/$/, ''))

export interface Context {
  admin: Admin
  userId: string
  origin: string
  body: Record<string, unknown>
}

/** POST-only JSON endpoint for a signed-in user: CORS allowlist, auth check, safe errors. */
export function serveUser(handler: (ctx: Context) => Promise<unknown>) {
  Deno.serve(async (req) => {
    const origin = req.headers.get('origin') ?? ''
    const okOrigin = allowedOrigins().includes(origin)
    const headers: Record<string, string> = { 'content-type': 'application/json', vary: 'Origin', 'cache-control': 'no-store' }
    if (okOrigin) {
      headers['access-control-allow-origin'] = origin
      headers['access-control-allow-headers'] = 'authorization, x-client-info, apikey, content-type, x-region'
      headers['access-control-allow-methods'] = 'POST'
    }
    const reply = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers })
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers })
    if (!okOrigin) return reply(403, { error: 'This site is not allowed to call the API.' })
    if (req.method !== 'POST') return reply(405, { error: 'Method not allowed.' })
    try {
      const token = /^Bearer (.+)$/.exec(req.headers.get('authorization') ?? '')?.[1]
      const admin = adminClient()
      const user = token ? (await admin.auth.getUser(token)).data.user : null
      if (!user) throw new HttpError(401, 'Please sign in again.')
      const parsed: unknown = await req.json().catch(() => null)
      const body = parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {}
      return reply(200, await handler({ admin, userId: user.id, origin, body }))
    } catch (e) {
      if (e instanceof HttpError) return reply(e.status, { error: e.message })
      console.error('Unhandled:', e instanceof Error ? e.message.slice(0, 200) : 'unknown') // our own messages only
      return reply(500, { error: 'Something went wrong. Please try again.' })
    }
  })
}
