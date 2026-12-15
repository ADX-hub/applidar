import { serveUser } from '../_shared/http.ts'
import { syncUser } from '../_shared/sync.ts'

// Short slices so the browser can show progress; it calls again while `remaining` > 0.
serveUser(({ admin, userId }) => syncUser(admin, userId, 'manual', Date.now() + 40_000))
