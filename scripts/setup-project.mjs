// npm run setup:project [https://app-origin …] : idempotent setup of the linked Supabase project.
// Creates the encryption key once (never printed), sets allowed origins, and tells pg_cron the project URL.
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { setSecrets, supabase } from './lib.mjs'

const ref = readFileSync('supabase/.temp/project-ref', 'utf8').trim()
if (!/^[a-z]{20}$/.test(ref)) throw new Error('Project is not linked. Run: npx supabase link --project-ref <ref>')
const url = `https://${ref}.supabase.co`

const extra = process.argv.slice(2)
if (extra.some((o) => !/^https:\/\/[\w.-]+$/.test(o))) throw new Error('Origin must look like https://example.pages.dev (no trailing slash)')
const secrets = { APP_ORIGINS: ['http://localhost:5173', ...extra].join(',') }

// Replacing this key would make every stored token unreadable, so only create it when it is missing.
const existing = supabase(['secrets', 'list', '--output-format', 'json'])
if (!existing.includes('TOKEN_ENCRYPTION_KEY')) secrets.TOKEN_ENCRYPTION_KEY = randomBytes(32).toString('base64')
setSecrets(secrets)
console.log(`Secrets set: ${Object.keys(secrets).join(', ')}`)

supabase(['db', 'query', '--remote', '--yes',
  `select vault.create_secret('${url}', 'project_url') where not exists (select 1 from vault.secrets where name = 'project_url')`])
console.log('pg_cron project URL set')

if (!existsSync('.env.local')) {
  writeFileSync('.env.local', `VITE_SUPABASE_URL=${url}\nVITE_SUPABASE_PUBLISHABLE_KEY=\n`)
  console.log('Created .env.local: fill in VITE_SUPABASE_PUBLISHABLE_KEY (the sb_publishable_... key, not the secret one)')
}
