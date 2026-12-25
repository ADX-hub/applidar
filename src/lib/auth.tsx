import type { Session } from '@supabase/supabase-js'
import { createContext, use, useEffect, useState, type ReactNode } from 'react'
import { queryClient } from './store'
import { supabase } from './supabase'

const AuthContext = createContext<{ session: Session | null; loading: boolean }>({ session: null, loading: true })
export const useAuth = () => use(AuthContext)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ session: Session | null; loading: boolean }>({ session: null, loading: true })
  useEffect(() => {
    let user: string | undefined
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      if (user && user !== session?.user.id) queryClient.clear() // signed out: nothing of this account stays in memory
      user = session?.user.id
      // The login is renewed in the background and on every return to the tab; that is no reason to draw the page again.
      setState((s) => (!s.loading && s.session?.user.id === session?.user.id ? s : { session, loading: false }))
    })
    return () => data.subscription.unsubscribe()
  }, [])
  return <AuthContext value={state}>{children}</AuthContext>
}
