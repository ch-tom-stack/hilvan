// lib/decisiones-io.ts
// Bitácora de decisiones — lecturas y escrituras. Siempre con el service role:
// la tabla no tiene políticas, así que quien llame desde la pantalla debe haber
// verificado antes que la persona está en decisiones_personas.

import type { SupabaseClient } from '@supabase/supabase-js'
import { UUID_RE, normalizarNombre } from './agent-categorias'
import { fechaChile } from './cotizacion-vigencia'
import { rutConPuntos } from './pagos-masivos'
import {
  ENTIDADES, claveFactura, crearAdjuntador, rutCruce, validarContenido,
  type Adjuntador, type Decision, type Entidad, type EntidadTipo, type EstadoDecision, type Resultado,
} from './decisiones'

const mal = (status: number, error: string): { ok: false; status: number; error: string } => ({ ok: false, status, error })
const texto = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '')
const hoy = () => fechaChile(new Date().toISOString())!

export interface PersonaDecision { clave: string; usuario_id: string; nombre: string; puede_borrar: boolean }

export async function leerPersonas(admin: SupabaseClient): Promise<Resultado<PersonaDecision[]>> {
  const { data, error } = await admin.from('decisiones_personas').select('clave, usuario_id, nombre, puede_borrar').order('clave', { ascending: false })
  if (error) return mal(500, error.message)
  return { ok: true, valor: (data ?? []) as PersonaDecision[] }
}

const PAGINA = 1000

/** Todas las decisiones del estado pedido. Pagina: PostgREST corta en 1000 sin avisar. */
export async function leerDecisiones(admin: SupabaseClient, estado: EstadoDecision | 'todas' = 'vigente'): Promise<Resultado<Decision[]>> {
  const todas: Decision[] = []
  for (let desde = 0; ; desde += PAGINA) {
    let q = admin.from('decisiones').select('*').order('created_at', { ascending: false }).order('id').range(desde, desde + PAGINA - 1)
    if (estado !== 'todas') q = q.eq('estado', estado)
    const { data, error } = await q
    if (error) return mal(500, error.message)
    todas.push(...((data ?? []) as Decision[]))
    if ((data ?? []).length < PAGINA) return { ok: true, valor: todas }
  }
}

/** Para las herramientas de lectura: `...adjuntar({ numeros: [...] })` en cada fila. */
export async function adjuntadorDecisiones(admin: SupabaseClient): Promise<Adjuntador> {
  return crearAdjuntador(await leerDecisiones(admin, 'vigente'))
}

/** Número y proyecto de cada gasto de proyecto (los mensuales no tienen). */
export async function origenDeGastos(admin: SupabaseClient, ids: string[]): Promise<Map<string, { numero: string | null; proyecto_id: string | null }>> {
  const mapa = new Map<string, { numero: string | null; proyecto_id: string | null }>()
  const unicos = [...new Set(ids)]
  if (unicos.length === 0) return mapa
  const { data, error } = await admin
    .from('rendicion_gastos')
    .select('id, rendicion:rendiciones(cotizacion:cotizaciones(proyecto_id, grupo:cotizacion_grupos(numero_base)))')
    .in('id', unicos)
  if (error) throw new Error(error.message)
  for (const g of (data ?? []) as any[]) {
    const cot = g.rendicion?.cotizacion
    mapa.set(g.id, { numero: cot?.grupo?.numero_base ?? null, proyecto_id: cot?.proyecto_id ?? null })
  }
  return mapa
}

// ── Resolver a qué se refiere ────────────────────────────────────────────────

export async function resolverNumero(admin: SupabaseClient, ref: unknown): Promise<Resultado<string | null>> {
  const numero = texto(ref).toUpperCase()
  if (!numero) return { ok: true, valor: null }
  const { data, error } = await admin.from('cotizacion_grupos').select('numero_base').eq('numero_base', numero).maybeSingle()
  if (error) return mal(500, error.message)
  if (!data) return mal(404, `No existe la cotización "${numero}"`)
  return { ok: true, valor: numero }
}

const ficha = (tipo: 'colaborador' | 'cliente', f: any): Entidad => ({
  tipo, id: f.id,
  nombre: f.nombre ?? f.empresa ?? null,
  // El RUT del cliente no se usa para cruzar: sus decisiones van por id.
  rut: tipo === 'colaborador' ? rutCruce(f.rut) : null,
})

/** Colaborador o cliente por uuid, RUT o nombre. Ambiguo → error con los candidatos. */
async function resolverFicha(admin: SupabaseClient, tipo: 'colaborador' | 'cliente', ref: string): Promise<Resultado<Entidad>> {
  const tabla = tipo === 'colaborador' ? 'colaboradores' : 'clientes'
  const cols = tipo === 'colaborador' ? 'id, nombre, rut' : 'id, nombre, empresa, rut'
  if (UUID_RE.test(ref)) {
    const { data, error } = await admin.from(tabla).select(cols).eq('id', ref).maybeSingle()
    if (error) return mal(500, error.message)
    return data ? { ok: true, valor: ficha(tipo, data) } : mal(404, `${tipo} ${ref} no encontrado`)
  }
  const { data, error } = await admin.from(tabla).select(cols).limit(PAGINA)
  if (error) return mal(500, error.message)
  const filas = (data ?? []) as any[]
  const rut = rutCruce(ref)
  const n = normalizarNombre(ref)
  const exactas = filas.filter(f => (rut ? rutCruce(f.rut) === rut : [f.nombre, f.empresa].some(x => x && normalizarNombre(x) === n)))
  const calzan = exactas.length || rut ? exactas : filas.filter(f => [f.nombre, f.empresa].some(x => x && normalizarNombre(x).includes(n)))
  if (calzan.length === 1) return { ok: true, valor: ficha(tipo, calzan[0]) }
  if (calzan.length === 0) return mal(404, `No hay ${tipo} que calce con "${ref}"`)
  return mal(409, `"${ref}" calza con varios: ${calzan.slice(0, 8).map(f => `${f.nombre ?? f.empresa} (${f.id})`).join(', ')}. Usa el id.`)
}

/**
 * Valida y normaliza la entidad. Devuelve null si no viene ninguna.
 * colaborador/cliente: uuid, RUT o nombre · gasto/proyecto: uuid ·
 * proveedor: RUT · factura: {rut, folio} o id "RUT|folio".
 */
export async function resolverEntidad(admin: SupabaseClient, raw: unknown): Promise<Resultado<Entidad | null>> {
  if (raw === undefined || raw === null || raw === '') return { ok: true, valor: null }
  if (typeof raw !== 'object') return mal(400, 'entidad debe ser {tipo, id}')
  const e = raw as Record<string, unknown>
  const tipo = texto(e.tipo) as EntidadTipo
  const id = texto(e.id)
  if (!ENTIDADES.includes(tipo)) return mal(400, `entidad.tipo debe ser uno de: ${ENTIDADES.join(', ')}`)

  if (tipo === 'factura') {
    const [rutId, folioId] = id.split('|')
    const clave = claveFactura(texto(e.rut) || rutId, texto(e.folio) || folioId)
    if (!clave) return mal(400, 'Para una factura van entidad.rut (del emisor) y entidad.folio')
    const [rut, folio] = clave.split('|')
    return { ok: true, valor: { tipo, id: clave, nombre: `Factura ${folio} · ${rutConPuntos(rut)}`, rut: null } }
  }
  if (tipo === 'proveedor') {
    const rut = rutCruce(id || texto(e.rut))
    if (!rut) return mal(400, 'Un proveedor se identifica por su RUT. Si es extranjero (55.555.555-5) o no tiene, asocia la decisión a su gasto')
    return { ok: true, valor: { tipo, id: rut, nombre: texto(e.nombre) || rutConPuntos(rut), rut } }
  }
  if (!id) return mal(400, `Falta entidad.id del ${tipo}`)
  if (tipo === 'colaborador' || tipo === 'cliente') return resolverFicha(admin, tipo, id)

  if (!UUID_RE.test(id)) return mal(400, `entidad.id del ${tipo} debe ser su uuid`)
  if (tipo === 'proyecto') {
    const { data, error } = await admin.from('proyectos').select('id, nombre').eq('id', id).maybeSingle()
    if (error) return mal(500, error.message)
    return data ? { ok: true, valor: { tipo, id, nombre: data.nombre ?? null, rut: null } } : mal(404, `proyecto ${id} no encontrado`)
  }
  for (const tabla of ['rendicion_gastos', 'rendicion_mensual_gastos']) {
    const { data, error } = await admin.from(tabla).select('id, descripcion, razon_social_emisor').eq('id', id).maybeSingle()
    if (error) return mal(500, error.message)
    if (data) return { ok: true, valor: { tipo, id, nombre: data.descripcion || data.razon_social_emisor || null, rut: null } }
  }
  return mal(404, `gasto ${id} no encontrado`)
}

// ── Escrituras ───────────────────────────────────────────────────────────────

/** Quién la registra: una persona en pantalla o un operador de IA. */
export interface Registrador { tipo: 'persona' | 'operador'; nombre: string }

type FilaNueva = Omit<Decision, 'id' | 'created_at' | 'estado' | 'reemplazada_por'>

async function prepararFila(admin: SupabaseClient, b: Record<string, unknown>, quien: Registrador, base?: Decision): Promise<Resultado<FilaNueva>> {
  const personas = await leerPersonas(admin)
  if (!personas.ok) return personas
  const c = validarContenido(b, { hoy: hoy(), personas: personas.valor.map(p => p.clave) })
  if (!c.ok) return c

  // Al reemplazar, lo que no se indica se hereda de la anterior.
  let numero = base?.numero ?? null
  if (!base || b.numero !== undefined) {
    const r = await resolverNumero(admin, b.numero)
    if (!r.ok) return r
    numero = r.valor
  }
  let entidad: Entidad | null = base?.entidad_tipo
    ? { tipo: base.entidad_tipo, id: base.entidad_id!, nombre: base.entidad_nombre, rut: base.entidad_rut }
    : null
  if (!base || b.entidad !== undefined) {
    const r = await resolverEntidad(admin, b.entidad)
    if (!r.ok) return r
    entidad = r.valor
  }
  // Sin ancla no le llega a nadie: solo aparecería buscándola a mano.
  if (!numero && !entidad) return mal(400, 'Indica a qué se refiere: numero (CH-2026-136), entidad, o ambos')

  return {
    ok: true,
    valor: {
      ...c.valor, numero,
      registrada_por: quien.nombre, registrada_tipo: quien.tipo,
      entidad_tipo: entidad?.tipo ?? null, entidad_id: entidad?.id ?? null,
      entidad_nombre: entidad?.nombre ?? null, entidad_rut: entidad?.rut ?? null,
    },
  }
}

export async function escribirDecision(admin: SupabaseClient, b: Record<string, unknown>, quien: Registrador): Promise<Resultado<Decision>> {
  const f = await prepararFila(admin, b, quien)
  if (!f.ok) return f
  const vigentes = await leerDecisiones(admin, 'vigente')
  if (!vigentes.ok) return vigentes
  const igual = vigentes.valor.find(d =>
    d.numero === f.valor.numero && d.entidad_tipo === f.valor.entidad_tipo && d.entidad_id === f.valor.entidad_id &&
    normalizarNombre(d.decision) === normalizarNombre(f.valor.decision))
  if (igual) return mal(409, `Esa decisión ya está registrada y vigente (${igual.id})`)
  const { data, error } = await admin.from('decisiones').insert(f.valor).select('*').single()
  if (error) return mal(500, error.message)
  return { ok: true, valor: data as Decision }
}

/** Errores que levantan las funciones de sql/decisiones.sql → status HTTP. */
const statusDe = (code?: string) => (code === 'P0002' ? 404 : code === 'P0001' ? 409 : code === '42501' ? 403 : 500)

export async function reemplazarDecision(
  admin: SupabaseClient, id: string, b: Record<string, unknown>, quien: Registrador,
): Promise<Resultado<{ anterior: Decision; nueva: Decision }>> {
  if (!UUID_RE.test(id)) return mal(400, 'decision_id debe ser el uuid de la decisión que se reemplaza')
  const { data: anterior, error } = await admin.from('decisiones').select('*').eq('id', id).maybeSingle()
  if (error) return mal(500, error.message)
  if (!anterior) return mal(404, 'La decisión no existe')
  if (anterior.estado !== 'vigente') {
    return mal(409, anterior.estado === 'reemplazada'
      ? `Esa decisión ya fue reemplazada por ${anterior.reemplazada_por}: reemplaza esa`
      : 'Esa decisión está anulada: escribe una nueva')
  }
  const f = await prepararFila(admin, { ...b, tema: b.tema ?? anterior.tema }, quien, anterior as Decision)
  if (!f.ok) return f
  const r = await admin.rpc('decision_reemplazar', { p_id: id, p_nueva: f.valor })
  if (r.error) return mal(statusDe(r.error.code), r.error.message)
  return { ok: true, valor: { anterior: anterior as Decision, nueva: r.data as Decision } }
}

/** hilvan_deshacer: anula; si había reemplazado a otra, esa vuelve a vigente. */
export async function anularDecision(admin: SupabaseClient, id: string): Promise<Resultado<{ anulada: string; vuelve_a_vigente: string | null }>> {
  const { data, error } = await admin.rpc('decision_anular', { p_id: id })
  if (error) return mal(statusDe(error.code), error.message)
  return { ok: true, valor: data as { anulada: string; vuelve_a_vigente: string | null } }
}
