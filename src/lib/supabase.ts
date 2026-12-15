import { createClient, FunctionsHttpError } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined
if (key?.startsWith('sb_secret_')) throw new Error('A secret key must never be used in the frontend.')

export const configured = Boolean(url && key)
export const supabase = createClient(url || 'http://localhost', key || 'missing', {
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
