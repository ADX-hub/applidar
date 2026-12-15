import { PGlite } from '@electric-sql/pglite'
import { readdirSync, readFileSync } from 'node:fs'

export const A = '00000000-0000-0000-0000-00000000000a'
export const B = '00000000-0000-0000-0000-00000000000b'

/** Runs the real migrations on an in-process Postgres with a minimal stand-in for Supabase's auth schema. */
export async function createDb() {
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
  for (const f of readdirSync(dir).sort()) {
    if (!f.includes('_cron')) await db.exec(readFileSync(`${dir}/${f}`, 'utf8')) // pg_cron isn't in PGlite
  }
  await db.query('insert into auth.users values ($1, $2), ($3, $4)', [A, 'a@example.com', B, 'b@example.com'])
  return db
}

export async function as<T>(db: PGlite, role: 'anon' | 'authenticated' | 'service_role', uid: string | null, sql: string, params: unknown[] = []) {
  return db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid ?? ''])
    await tx.exec(`set local role ${role}`)
    return (await tx.query<T>(sql, params)).rows
  })
}
