// AES-256-GCM. Stored format: v1.<iv>.<ciphertext>, both base64.
// The user id and purpose are authenticated, so a value copied to another row or column won't decrypt.
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
const aad = (userId: string, purpose: string) => new TextEncoder().encode(`${userId}:${purpose}`)

async function importKey(masterKey: string) {
  const raw = unb64(masterKey)
  if (raw.length !== 32) throw new Error('TOKEN_ENCRYPTION_KEY must be 32 bytes, base64 encoded')
  return await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

export async function encrypt(plain: string, masterKey: string, userId: string, purpose: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad(userId, purpose) },
    await importKey(masterKey),
    new TextEncoder().encode(plain),
  )
  return `v1.${b64(iv)}.${b64(new Uint8Array(ct))}`
}

export async function decrypt(stored: string, masterKey: string, userId: string, purpose: string) {
  const [version, iv, ct] = stored.split('.')
  if (version !== 'v1' || !iv || !ct) throw new Error('Unknown ciphertext format')
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: unb64(iv), additionalData: aad(userId, purpose) },
    await importKey(masterKey),
    unb64(ct),
  )
  return new TextDecoder().decode(plain)
}

export const base64url = (bytes: Uint8Array) =>
  b64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
export const randomToken = () => base64url(crypto.getRandomValues(new Uint8Array(32)))
export const sha256 = async (s: string) =>
  base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))))
