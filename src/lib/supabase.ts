import { createClient, FunctionsHttpError, type SupabaseClient } from '@supabase/supabase-js'
import { createDemoClient } from './demo'

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined
if (key?.startsWith('sb_secret_')) throw new Error('A secret key must never be used in the frontend.')

// Demo mode: ?demo in the address (kept for this tab) or a build with VITE_DEMO=true. Sample data only.
const DEMO_KEY = 'jobtrail-demo'
if (new URLSearchParams(window.location.search).has('demo')) sessionStorage.setItem(DEMO_KEY, '1')
export const demo = import.meta.env.VITE_DEMO === 'true' || sessionStorage.getItem(DEMO_KEY) === '1'
export function exitDemo() {
  sessionStorage.removeItem(DEMO_KEY)
  window.location.assign('/')
}

export const configured = demo || Boolean(url && key)
export const supabase: SupabaseClient = demo
  ? (createDemoClient(exitDemo) as unknown as SupabaseClient)
  : createClient(url || 'http://localhost', key || 'missing', {
    auth: { detectSessionInUrl: false }, // ?code= on /oauth/google belongs to Google, not to Supabase Auth
  })

/** Calls an Edge Function and surfaces its safe error message. */
export async function callFunction<T>(name: string, body: object): Promise<T> {
  const { data, error } = await supabase.functions.invoke<T>(name, { body })
  if (error instanceof FunctionsHttpError) {
    const detail = await (error.context as Response).json().catch(() => null)
    throw new Error(detail?.error ?? 'Request failed. Please try again.')
  }
  if (error) throw new Error('Could not reach the server. Please try again.')
  return data as T
}
