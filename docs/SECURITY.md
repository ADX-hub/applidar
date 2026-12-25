# Security notes

## Controls
- RLS on every table; `google_connections`, `ai_credentials` and `oauth_states` have no client access at all.
- Google tokens and AI keys: AES-256-GCM, bound to user and purpose. The key is only in Edge Function secrets.
- OAuth: `gmail.readonly`, PKCE, single-use 10-minute state bound to the signed-in user.
- Email is untrusted: no tools for the model, strict Zod schema, values must occur in the email, one email can touch one application, offers wait for the user.
- AI modes: the default sends only unclear emails. "Fill gaps" can write only empty or unconfirmed low-confidence fields, never typed ones or the status. "Check everything" can only write suggestions; both limits are enforced in the database functions, not by the model.
- OpenRouter: only free models are accepted, and each request asks for hosts that don't store or train on the data.
- Emails the AI ignored keep sender domain, date and Message-ID so they can be restored; review reasons are fixed codes, never the AI's answer.
- A deadline keeps its time and the few words it was read from (at most 120 characters). The user marks it Done or Missed; an email confirming that the work was handed in marks it Done too, so a fake one could.
- No email bodies or subjects stored; no tokens, bodies or AI output logged. Sign-ups disabled. CORS allowlist, CSP.

## Remaining risks
- Someone with the Supabase project login (or both the database and Edge Function secrets) can decrypt tokens.
- A convincing fake email can add a wrong application or status, for example a spoofed rejection. History shows the source.
- Deadlines are read by rules and can be missed or wrong, also through a fake email. The email itself is what counts.
- With AI enabled, text of unclear emails goes to that provider under its terms; with "Fill gaps" or "Check everything", text of the emails behind applications too. Gemini's free tier may use it for training and people may read it, Mistral trains on it until switched off, and OpenRouter passes it to other hosts whose policies Applidar can't verify.
- A convincing fake email can also fill an empty field of the application it belongs to ("Fill gaps"), or produce a wrong suggestion. "Accept all" applies suggestions unread; the old values stay in the history.
- Text hidden in an HTML email by inline styles or the `hidden` attribute is dropped, but text hidden by a stylesheet class or by matching the background colour is still read. It stays untrusted data.
- A stolen browser session gives access to that user's data until it expires. No 2FA in v1.
- The Google app is unverified. Losing `TOKEN_ENCRYPTION_KEY` means everyone must reconnect.
