# Security notes

## Controls
- RLS on every table; `google_connections`, `ai_credentials` and `oauth_states` have no client access at all.
- Google tokens and AI keys: AES-256-GCM, bound to user and purpose. The key is only in Edge Function secrets.
- OAuth: `gmail.readonly`, PKCE, single-use 10-minute state bound to the signed-in user.
- Email is untrusted: no tools for the model, strict Zod schema, values must occur in the email, one email can touch one application, offers wait for the user.
- No email bodies or subjects stored; no tokens, bodies or AI output logged. Sign-ups disabled. CORS allowlist, CSP.

## Remaining risks
- Someone with the Supabase project login (or both the database and Edge Function secrets) can decrypt tokens.
- A convincing fake email can add a wrong application or status, for example a spoofed rejection. History shows the source.
- With AI enabled, text of unclear emails goes to that provider under its terms (Gemini free tier may use it for training).
- A stolen browser session gives access to that user's data until it expires. No 2FA in v1.
- The Google app is unverified. Losing `TOKEN_ENCRYPTION_KEY` means everyone must reconnect.
