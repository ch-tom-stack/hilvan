// Cliente de Supabase en memoria, lo justo para correr route handlers de
// /api/agent en los tests. Los embeds (rendicion, grupo…) van ya anidados en las
// filas. `or` no filtra. Las funciones SQL se imitan con `rpcs`; las de verdad
// (sql/*.sql) solo se prueban contra la base.

type Fila = Record<string, any>
export type Tablas = Record<string, Fila[]>
type Respuesta = { data: any; error: { message: string; code?: string } | null; count?: number }

let serie = 0
export const uuid = () => `00000000-0000-4000-8000-${String(++serie).padStart(12, '0')}`

/** Columna propia, o de un embed anidado (`grupo.numero_base`). */
const de = (x: Fila, c: string) => c.split('.').reduce<any>((o, k) => o?.[k], x)

class Consulta implements PromiseLike<Respuesta> {
  private filtros: ((f: Fila) => boolean)[] = []
  private orden: [string, boolean][] = []
  private rango: [number, number] | null = null
  private unica: 'no' | 'maybe' | 'si' = 'no'
  private cambio: { tipo: 'insert' | 'update' | 'upsert' | 'delete'; valor?: any } | null = null
  constructor(private db: SupabaseFalso, private tabla: string) {}
  select() { return this }
  insert(valor: any) { this.cambio = { tipo: 'insert', valor }; return this }
  update(valor: any) { this.cambio = { tipo: 'update', valor }; return this }
  upsert(valor: any) { this.cambio = { tipo: 'upsert', valor }; return this }
  delete() { this.cambio = { tipo: 'delete' }; return this }
  private f(fn: (f: Fila) => boolean) { this.filtros.push(fn); return this }
  eq(c: string, v: any) { return this.f(x => de(x, c) === v) }
  neq(c: string, v: any) { return this.f(x => x[c] !== v) }
  in(c: string, vs: any[]) { return this.f(x => vs.includes(x[c])) }
  is(c: string, v: any) { return this.f(x => (x[c] ?? null) === v) }
  not(c: string, op: string, v: any) { return this.f(x => op === 'is' ? (x[c] ?? null) !== v : x[c] !== v) }
  gte(c: string, v: any) { return this.f(x => x[c] >= v) }
  lte(c: string, v: any) { return this.f(x => x[c] <= v) }
  gt(c: string, v: any) { return this.f(x => x[c] > v) }
  lt(c: string, v: any) { return this.f(x => x[c] < v) }
  or() { return this }
  order(c: string, o: { ascending?: boolean } = {}) { this.orden.push([c, o.ascending !== false]); return this }
  limit(n: number) { this.rango = [0, n - 1]; return this }
  range(a: number, b: number) { this.rango = [a, b]; return this }
  single() { this.unica = 'si'; return this }
  maybeSingle() { this.unica = 'maybe'; return this }

  private correr(): Respuesta {
    const falla = this.db.fallas[this.tabla]
    if (falla) return { data: null, error: { message: falla, code: this.db.codigos[this.tabla] } }
    const filas = (this.db.tablas[this.tabla] ??= [])
    let res: Fila[]
    if (this.cambio?.tipo === 'insert') {
      res = [this.cambio.valor].flat().map((v: Fila) => ({ id: uuid(), created_at: new Date().toISOString(), ...this.db.defaults[this.tabla], ...v }))
      filas.push(...res)
    } else if (this.cambio?.tipo === 'upsert') {
      res = [this.cambio.valor].flat().map((v: Fila) => {
        const ya = filas.find(x => x.id === v.id)
        if (!ya) { filas.push({ ...v }); return v }
        return Object.assign(ya, v)
      })
    } else {
      res = filas.filter(x => this.filtros.every(fn => fn(x)))
      if (this.cambio?.tipo === 'update') for (const x of res) Object.assign(x, this.cambio.valor)
      if (this.cambio?.tipo === 'delete') this.db.tablas[this.tabla] = filas.filter(x => !res.includes(x))
    }
    for (const [c, asc] of [...this.orden].reverse()) res = [...res].sort((a, b) => String(a[c] ?? '').localeCompare(String(b[c] ?? '')) * (asc ? 1 : -1))
    if (this.rango) res = res.slice(this.rango[0], this.rango[1] + 1)
    const copia = structuredClone(res)
    if (this.unica === 'no') return { data: copia, error: null, count: copia.length }
    if (copia.length === 1 || (this.unica === 'maybe' && copia.length === 0)) return { data: copia[0] ?? null, error: null }
    return { data: null, error: { message: `se esperaba una fila y hay ${copia.length}`, code: 'PGRST116' } }
  }
  then<A = Respuesta, B = never>(ok?: ((v: Respuesta) => A | PromiseLike<A>) | null, mal?: ((e: any) => B | PromiseLike<B>) | null): Promise<A | B> {
    return Promise.resolve().then(() => this.correr()).then(ok, mal)
  }
}

export class SupabaseFalso {
  /** tabla → mensaje de error que debe devolver */
  fallas: Record<string, string> = {}
  /** código de Postgres / PostgREST de esa falla (opcional) */
  codigos: Record<string, string> = {}
  /** valores por defecto de cada tabla al insertar */
  defaults: Record<string, Fila> = {}
  rpcs: Record<string, (args: any, db: SupabaseFalso) => any> = {}
  constructor(public tablas: Tablas) {}
  from(tabla: string) { return new Consulta(this, tabla) }
  async rpc(nombre: string, args: any): Promise<Respuesta> {
    try {
      return { data: structuredClone(this.rpcs[nombre](args, this)), error: null }
    } catch (e: any) {
      return { data: null, error: { message: e.message, code: e.code } }
    }
  }
}
