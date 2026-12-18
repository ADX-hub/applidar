import { serveUser } from '../_shared/http.ts'
import { syncUser } from '../_shared/sync.ts'

// Short slices so the browser can show progress; it calls again while `remaining` > 0.
// { mode: 'rescan', start: true } queues every processed email to be read again with the current rules.
serveUser(({ admin, userId, body }) =>
  syncUser(admin, userId, 'manual', Date.now() + 40_000, { rescan: body.mode === 'rescan', start: body.start === true }))
