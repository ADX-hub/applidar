import { serveUser } from '../_shared/http.ts'
import { syncUser } from '../_shared/sync.ts'

// Short slices so the browser can show progress; it calls again while `remaining` > 0.
// { mode: 'check', start: true } queues the emails of every application for AI suggestions.
// { mode: 'rescan', start: true } queues every processed email to be read again with the current rules.
serveUser(({ admin, userId, body }) =>
  syncUser(admin, userId, 'manual', Date.now() + 40_000, { rescan: body.mode === 'rescan', check: body.mode === 'check', start: body.start === true }))
