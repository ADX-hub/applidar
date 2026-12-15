import { decrypt, encrypt, randomToken, sha256 } from '../_shared/crypto.ts'
import { gmailGet, ReconnectNeeded } from '../_shared/gmail.ts'
import { GMAIL_SCOPE, googleToken, revokeGoogle } from '../_shared/google_auth.ts'
import { env, HttpError, must, serveUser, type Context } from '../_shared/http.ts'

// Google redirects to the app (/oauth/google), and the app posts code + state here with the user's login.
// That way the account that started the flow must be the one finishing it, so nobody can be tricked into
// linking their Gmail to someone else's JobTrail account.

async function start({ admin, userId, origin }: Context) {
  const state = randomToken()
  const verifier = randomToken()
  const redirectUri = `${origin}/oauth/google` // origin is already checked against APP_ORIGINS
  must(await admin.from('oauth_states').delete().eq('user_id', userId))
  must(await admin.from('oauth_states').insert({
    state_hash: await sha256(state),
    user_id: userId,
    code_verifier_enc: await encrypt(verifier, env('TOKEN_ENCRYPTION_KEY'), userId, 'pkce'),
    redirect_uri: redirectUri,
    expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
  }))
  const params = new URLSearchParams({
    client_id: env('GOOGLE_CLIENT_ID'),
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: GMAIL_SCOPE,
    access_type: 'offline',
    prompt: 'consent',
    state,
    code_challenge: await sha256(verifier),
    code_challenge_method: 'S256',
  })
  return { url: `https://accounts.google.com/o/oauth2/v2/auth?${params}` }
}

async function finish({ admin, userId, body }: Context) {
  const { code, state } = body
  if (typeof code !== 'string' || typeof state !== 'string') throw new HttpError(400, 'Invalid response from Google.')
  // Single use: the row is deleted as it is read.
  const saved = must(await admin.from('oauth_states').delete()
    .eq('state_hash', await sha256(state)).eq('user_id', userId).gt('expires_at', new Date().toISOString())
    .select().maybeSingle())
  if (!saved) throw new HttpError(400, 'This connection attempt expired. Please connect Gmail again.')

  const key = env('TOKEN_ENCRYPTION_KEY')
  let token
  try {
    token = await googleToken({
      grant_type: 'authorization_code',
      code,
      redirect_uri: saved.redirect_uri,
      code_verifier: await decrypt(saved.code_verifier_enc, key, userId, 'pkce'),
    })
  } catch (e) {
    if (e instanceof ReconnectNeeded) throw new HttpError(400, 'Google rejected the connection. Please try again.')
    throw e
  }
  if (!token.refresh_token || !token.scope.split(' ').includes(GMAIL_SCOPE)) {
    await revokeGoogle(token.access_token)
    throw new HttpError(400, 'Gmail read access was not granted. Connect again and tick the Gmail permission.')
  }
  const profile = await gmailGet<{ emailAddress: string }>(token.access_token, '/profile')
  if (!profile) throw new HttpError(502, 'Could not read the Gmail address. Please try again.')

  const previous = must(await admin.from('google_connections').select('google_email, last_listed_at').eq('user_id', userId).maybeSingle())
  must(await admin.from('google_connections').upsert({
    user_id: userId,
    google_email: profile.emailAddress,
    refresh_token_enc: await encrypt(token.refresh_token, key, userId, 'google'),
    scopes: token.scope,
    status: 'active',
    // Same mailbox: continue where we stopped. Different mailbox: start fresh.
    last_listed_at: previous?.google_email === profile.emailAddress ? previous.last_listed_at : null,
    locked_until: null,
    connected_at: new Date().toISOString(),
  }))
  return { email: profile.emailAddress }
}

async function disconnect({ admin, userId }: Context) {
  const row = must(await admin.from('google_connections').delete().eq('user_id', userId).select('refresh_token_enc').maybeSingle())
  if (!row) return { revoked: true }
  const token = await decrypt(row.refresh_token_enc, env('TOKEN_ENCRYPTION_KEY'), userId, 'google').catch(() => null)
  return { revoked: token ? await revokeGoogle(token) : false }
}

serveUser((ctx) => {
  switch (ctx.body.action) {
    case 'start': return start(ctx)
    case 'finish': return finish(ctx)
    case 'disconnect': return disconnect(ctx)
    default: throw new HttpError(400, 'Unknown action.')
  }
})
