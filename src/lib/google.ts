import { callFunction } from './supabase'

export async function connectGmail() {
  const { url } = await callFunction<{ url: string }>('google-oauth', { action: 'start' })
  if (!url.startsWith('https://accounts.google.com/')) throw new Error('Unexpected sign-in address.')
  window.location.assign(url)
}
