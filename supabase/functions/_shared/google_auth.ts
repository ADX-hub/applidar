import { ReconnectNeeded } from './gmail.ts'
import { env } from './http.ts'

export const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly'

export async function googleToken(params: Record<string, string>) {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ client_id: env('GOOGLE_CLIENT_ID'), client_secret: env('GOOGLE_CLIENT_SECRET'), ...params }),
    signal: AbortSignal.timeout(15_000),
  })
  const json = await res.json().catch(() => ({}))
  if (json.error === 'invalid_grant') throw new ReconnectNeeded()
  if (!res.ok) throw new Error(`Google token endpoint returned ${res.status}`)
  return json as { access_token: string; refresh_token?: string; scope: string }
}

/** Best effort: the stored token is deleted either way. */
export async function revokeGoogle(token: string) {
  const res = await fetch('https://oauth2.googleapis.com/revoke', {
    method: 'POST',
    body: new URLSearchParams({ token }),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null)
  return res?.ok ?? false
}
