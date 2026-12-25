import { PGlite } from '@electric-sql/pglite'
import { readdirSync, readFileSync } from 'node:fs'

export const A = '00000000-0000-0000-0000-00000000000a'
export const B = '00000000-0000-0000-0000-00000000000b'

/**
 * Runs the real migrations on an in-process Postgres with a minimal stand-in for Supabase's auth schema.
 * With `before`, migrations from that file name on run only after `seed`, as on a live project with data.
 */
export async function createDb(opts: { before?: string; seed?: (db: PGlite) => Promise<void> } = {}) {
  if (opts.before || opts.seed) return buildDb(opts)
  // Running all migrations takes over a second: do it once per test file, then give every test its own copy.
  snapshot ??= buildDb({}).then(async (db) => {
    const dump = await db.dumpDataDir('none')
    await db.close()
    return dump
  })
  return new PGlite({ loadDataDir: await snapshot })
}
let snapshot: Promise<Blob> | undefined

async function buildDb(opts: { before?: string; seed?: (db: PGlite) => Promise<void> }) {
  const db = new PGlite()
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, email text);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth, public to anon, authenticated, service_role;
    -- Mimic Supabase's permissive defaults so the migration has to lock things down itself.
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
  `)
  const dir = 'supabase/migrations'
  const files = readdirSync(dir).sort().filter((f) => !f.includes('_cron')) // pg_cron isn't in PGlite
  const later = opts.before ? files.filter((f) => f >= opts.before!) : []
  for (const f of files.filter((f) => !later.includes(f))) await db.exec(readFileSync(`${dir}/${f}`, 'utf8'))
  await db.query('insert into auth.users values ($1, $2), ($3, $4)', [A, 'a@example.com', B, 'b@example.com'])
  if (opts.seed) await opts.seed(db)
  for (const f of later) await db.exec(readFileSync(`${dir}/${f}`, 'utf8'))
  return db
}

export async function as<T>(db: PGlite, role: 'anon' | 'authenticated' | 'service_role', uid: string | null, sql: string, params: unknown[] = []) {
  return db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid ?? ''])
    await tx.exec(`set local role ${role}`)
    return (await tx.query<T>(sql, params)).rows
  })
}
