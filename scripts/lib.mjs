import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Runs the project's Supabase CLI. Arguments must not contain secrets. */
export function supabase(args) {
  const r = spawnSync(`npx supabase ${args.map((a) => `"${a}"`).join(' ')}`, { shell: true, encoding: 'utf8' })
  if (r.status !== 0) {
    console.error(r.stderr || r.stdout)
    process.exit(1)
  }
  return r.stdout
}

/** Hands secrets to the CLI through a temporary file that is deleted right away, never as arguments. */
export function setSecrets(values) {
  const dir = mkdtempSync(join(tmpdir(), 'jobtrail-'))
  try {
    const file = join(dir, 'secrets.env')
    writeFileSync(file, Object.entries(values).map(([k, v]) => `${k}=${v}`).join('\n'), { mode: 0o600 })
    const r = spawnSync(`npx supabase secrets set --yes --env-file "${file}"`, { shell: true, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`Could not save secrets. Are you logged in and linked?\n${r.stderr}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
