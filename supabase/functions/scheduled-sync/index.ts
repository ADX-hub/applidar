import { adminClient, HttpError, must } from '../_shared/http.ts'
import { syncUser } from '../_shared/sync.ts'

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void }

// Called by pg_cron once per user per day, with a secret generated in and stored by the database (Vault).
Deno.serve(async (req) => {
  const reply = (status: number) => new Response(null, { status })
  if (req.method !== 'POST') return reply(405)
  try {
    const admin = adminClient()
    const secret = req.headers.get('x-cron-secret') ?? ''
    if (!secret || !must(await admin.rpc('check_cron_secret', { p_secret: secret }))) return reply(401)
    const { user_id } = await req.json()
    if (typeof user_id !== 'string') return reply(400)
    // Answer right away; pg_net does not wait for the sync to finish.
    EdgeRuntime.waitUntil(
      syncUser(admin, user_id, 'scheduled', Date.now() + 100_000).catch((e) => {
        console.error('Scheduled sync skipped:', e instanceof HttpError ? e.message : 'unexpected error')
      }),
    )
    return reply(202)
  } catch {
    return reply(500)
  }
})
