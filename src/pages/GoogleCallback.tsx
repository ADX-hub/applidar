import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Alert } from '../components/ui'
import { message } from '../lib/data'
import { refresh } from '../lib/store'
import { callFunction } from '../lib/supabase'

/** Google sends the user back here. The code is useless without the server's secret and verifier. */
export default function GoogleCallback() {
  const navigate = useNavigate()
  const started = useRef(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (started.current) return // the code works only once
    started.current = true
    const params = new URLSearchParams(window.location.search)
    window.history.replaceState(null, '', '/oauth/google')
    const code = params.get('code')
    const state = params.get('state')
    if (!code || !state) {
      setError(params.get('error') === 'access_denied' ? 'You cancelled the Gmail connection.' : 'Google did not complete the connection.')
      return
    }
    callFunction('google-oauth', { action: 'finish', code, state }).then(() => { void refresh('integrations'); navigate('/', { replace: true }) }, (e) => setError(message(e)))
  }, [navigate])

  if (!error) return <p className="text-muted">Connecting Gmail…</p>
  return <div className="space-y-3"><Alert>{error}</Alert><Link to="/settings" className="underline">Back to Settings</Link></div>
}
