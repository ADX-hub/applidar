import { useState, type FormEvent } from 'react'
import { Alert, Button, Card, Field, Input } from '../components/ui'
import { configured, supabase } from '../lib/supabase'

export default function Login() {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    setBusy(true)
    setError('')
    const { error } = await supabase.auth.signInWithPassword({
      email: String(form.get('email')), password: String(form.get('password')),
    })
    setBusy(false)
    if (error) setError(error.code === 'invalid_credentials' ? 'Wrong email or password.' : 'Could not sign in. Please try again.')
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center gap-4 p-4">
      <h1 className="text-2xl font-semibold">JobTrail</h1>
      <Card>
        <form onSubmit={submit} className="space-y-4">
          {!configured && <Alert tone="warn">Supabase is not configured. Copy .env.example to .env.local and fill it in.</Alert>}
          <Field label="Email"><Input name="email" type="email" autoComplete="email" required /></Field>
          <Field label="Password"><Input name="password" type="password" autoComplete="current-password" required /></Field>
          {error && <Alert>{error}</Alert>}
          <Button type="submit" disabled={busy || !configured} className="w-full">{busy ? 'Signing in…' : 'Sign in'}</Button>
        </form>
      </Card>
      <p className="text-sm text-muted">JobTrail is invite-only. Ask the admin for an account or a password reset.</p>
      <p className="text-sm"><a href="/?demo" className="underline">Try the demo</a> <span className="text-muted">with sample data, no account needed.</span></p>
    </main>
  )
}
