import type { PGlite } from '@electric-sql/pglite'
import type { Admin } from '../supabase/functions/_shared/http.ts'

type Out = { data: unknown; error: { code: string; message: string } | null; count?: number | null }
const FUNCTION_TYPES: Record<string, string> = { p_data: 'jsonb', p_ids: 'uuid[]' }

/**
 * The few Supabase client calls sync.ts makes, run as real SQL on the test database (service role),
 * so a whole sync can be tested against the real migrations.
 */
class Query implements PromiseLike<Out> {
  private op = 'select'
  private columns = '*'
  private values: Record<string, unknown>[] = []
  private where: string[] = []
  private params: unknown[] = []
  private tail = ''
  private mode: 'many' | 'single' | 'maybe' = 'many'
  private count = false
  private head = false
  private conflict = ''
  constructor(private db: PGlite, private table: string) {}
  private p(v: unknown) { this.params.push(v); return `$${this.params.length}` }
  select(columns = '*', o: { count?: string; head?: boolean } = {}) {
    this.columns = columns; this.count = !!o.count; this.head = !!o.head
    return this
  }
  insert(v: object) { this.op = 'insert'; this.values = [v].flat() as never; return this }
  update(v: object) { this.op = 'update'; this.values = [v] as never; return this }
  delete() { this.op = 'delete'; return this }
  upsert(v: object, o: { onConflict: string }) { this.insert(v); this.conflict = ` on conflict (${o.onConflict}) do nothing`; return this }
  eq(c: string, v: unknown) { this.where.push(`${c} = ${this.p(v)}`); return this }
  gt(c: string, v: unknown) { this.where.push(`${c} > ${this.p(v)}`); return this }
  is(c: string, _v: null) { this.where.push(`${c} is null`); return this }
  not(c: string, _op: 'is', _v: null) { this.where.push(`${c} is not null`); return this }
  in(c: string, v: unknown[]) { this.where.push(`${c} in (${v.map((x) => this.p(x)).join(', ') || 'null'})`); return this }
  order(c: string, o: { ascending?: boolean } = {}) { this.tail = ` order by ${c}${o.ascending === false ? ' desc' : ''}`; return this }
  limit(n: number) { this.tail += ` limit ${n}`; return this }
  single() { this.mode = 'single'; return this }
  maybeSingle() { this.mode = 'maybe'; return this }

  private async run(): Promise<Out> {
    const params = this.params
    this.params = [...params]
    const where = this.where.length ? ` where ${this.where.join(' and ')}` : ''
    let sql = `select ${this.columns} from ${this.table}${where}${this.tail}`
    if (this.op === 'delete') sql = `delete from ${this.table}${where} returning *`
    if (this.op === 'update') {
      sql = `update ${this.table} set ${Object.entries(this.values[0]).map(([k, v]) => `${k} = ${this.p(v)}`).join(', ')}${where} returning *`
    }
    if (this.op === 'insert') {
      const cols = Object.keys(this.values[0])
      sql = `insert into ${this.table} (${cols.join(', ')}) values ${this.values.map((r) => `(${cols.map((c) => this.p(r[c])).join(', ')})`).join(', ')}${this.conflict} returning *`
    }
    try {
      // Dates come back as text, as from the real API.
      const { rows } = await this.db.query(sql, this.params)
      const data = JSON.parse(JSON.stringify(rows)) as unknown[]
      if (this.mode !== 'many') return { data: data[0] ?? null, error: this.mode === 'single' && !data.length ? { code: 'none', message: '' } : null }
      return { data: this.head ? null : data, error: null, count: this.count ? data.length : null }
    } catch (e) {
      return { data: null, error: { code: 'sql', message: String(e) } }
    }
  }
  // oxlint-disable-next-line unicorn/no-thenable
  then<A = Out, B = never>(ok?: ((v: Out) => A | PromiseLike<A>) | null, fail?: ((e: unknown) => B | PromiseLike<B>) | null) {
    return this.run().then(ok, fail)
  }
}

export function fakeAdmin(db: PGlite) {
  return {
    from: (table: string) => new Query(db, table),
    async rpc(name: string, args: Record<string, unknown>): Promise<Out> {
      const keys = Object.keys(args)
      const list = keys.map((k, i) => `${k} => $${i + 1}${FUNCTION_TYPES[k] ? `::${FUNCTION_TYPES[k]}` : ''}`).join(', ')
      try {
        const { rows } = await db.query<{ r: unknown }>(`select ${name}(${list}) r`, Object.values(args))
        return { data: rows[0]?.r ?? null, error: null }
      } catch (e) {
        return { data: null, error: { code: 'sql', message: String(e) } }
      }
    },
  } as unknown as Admin
}
