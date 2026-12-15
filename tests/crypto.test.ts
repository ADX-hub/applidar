import { expect, test } from 'vitest'
import { decrypt, encrypt } from '../supabase/functions/_shared/crypto.ts'

const key = btoa('k'.repeat(32))

test('round-trip, with a fresh IV each time', async () => {
  const a = await encrypt('1//refresh-tokén', key, 'user-a', 'google')
  expect(a).not.toContain('refresh')
  expect(await encrypt('1//refresh-tokén', key, 'user-a', 'google')).not.toBe(a)
  expect(await decrypt(a, key, 'user-a', 'google')).toBe('1//refresh-tokén')
})

test('wrong user, purpose, key or tampering fails', async () => {
  const c = await encrypt('secret', key, 'user-a', 'google')
  const [v, iv, ct] = c.split('.')
  const bytes = Uint8Array.from(atob(ct), (x) => x.charCodeAt(0))
  bytes[0] ^= 1
  await expect(decrypt(c, key, 'user-b', 'google')).rejects.toThrow()
  await expect(decrypt(c, key, 'user-a', 'ai')).rejects.toThrow()
  await expect(decrypt(c, btoa('x'.repeat(32)), 'user-a', 'google')).rejects.toThrow()
  await expect(decrypt(`${v}.${iv}.${btoa(String.fromCharCode(...bytes))}`, key, 'user-a', 'google')).rejects.toThrow()
  await expect(encrypt('x', btoa('short'), 'u', 'p')).rejects.toThrow(/32 bytes/)
})
