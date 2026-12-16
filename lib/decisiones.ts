// lib/decisiones.ts
// Bitácora de decisiones — la parte pura (sin base), con tests en
// tests/decisiones.test.ts. La base vive en lib/decisiones-io.ts y el esquema en
// sql/decisiones.sql. Reglas de uso para los operadores: docs/decisiones.md.
//
//   - Validar lo que llega (agente o pantalla).
//   - Filtrar la bitácora.
//   - Cruzar: qué decisiones vigentes tocan un gasto, un pago, una cotización…
//     y adjuntarlas a la respuesta sin repetir el texto completo.

import { limpiarRut } from './pagos-masivos'
import { normalizarNombre } from './agent-categorias'

export const ENTIDADES = ['colaborador', 'gasto', 'proveedor', 'cliente', 'factura', 'proyecto'] as const
export type EntidadTipo = (typeof ENTIDADES)[number]
export const FUENTES = ['chat', 'whatsapp', 'correo', 'reunion', 'otra'] as const
export type Fuente = (typeof FUENTES)[number]
export const ETIQUETA_FUENTE: Record<Fuente, string> = { chat: 'Chat', whatsapp: 'WhatsApp', correo: 'Correo', reunion: 'Reunión', otra: 'Otra' }
export const ESTADOS_DECISION = ['vigente', 'reemplazada', 'anulada'] as const
export type EstadoDecision = (typeof ESTADOS_DECISION)[number]

export const TEMA_MAX = 140
export const DECISION_MAX = 2000

/** RUT que el SII usa para cualquier proveedor extranjero: no identifica a nadie. */
const RUT_EXTRANJERO = '55555555-5'

export interface Decision {
  id: string
  created_at: string
  fecha: string
  decidida_por: string
  registrada_por: string
  registrada_tipo: 'persona' | 'operador'
  numero: string | null
  entidad_tipo: EntidadTipo | null
  entidad_id: string | null
  entidad_nombre: string | null
  entidad_rut: string | null
  tema: string
  decision: string
  fuente: Fuente
  fuente_ref: string | null
  monto: number | null
  estado: EstadoDecision
  reemplazada_por: string | null
}

/** La entidad ya resuelta contra la base (lib/decisiones-io.ts). */
export interface Entidad { tipo: EntidadTipo; id: string; nombre: string | null; rut: string | null }

export type Resultado<T> = { ok: true; valor: T } | { ok: false; status: number; error: string }
const mal = (error: string, status = 400): { ok: false; status: number; error: string } => ({ ok: false, status, error })

const texto = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

export function fechaValida(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}

// ── Validación ───────────────────────────────────────────────────────────────

/** Lo que fija el contenido de una decisión, sin proyecto ni entidad. */
export interface Contenido {
  fecha: string
  decidida_por: string
  tema: string
  decision: string
  fuente: Fuente
  fuente_ref: string | null
  monto: number | null
}

/**
 * Valida el contenido. `personas` son las claves de quienes pueden decidir
 * ('tomas', 'natalia'): se acepta el nombre con o sin tilde. `hoy` en Chile.
 */
export function validarContenido(b: Record<string, unknown>, opts: { hoy: string; personas: string[] }): Resultado<Contenido> {
  const quien = normalizarNombre(texto(b.decidida_por))
  if (!opts.personas.includes(quien)) return mal(`decidida_por debe ser quien tomó la decisión: ${opts.personas.join(' o ')}`)

  const tema = texto(b.tema).replace(/\s+/g, ' ')
  if (!tema) return mal('Falta tema (una línea)')
  if (tema.length > TEMA_MAX) return mal(`tema es una línea: máximo ${TEMA_MAX} caracteres`)

  const decision = texto(b.decision)
  if (!decision) return mal('Falta decision (el texto de lo decidido)')
  if (decision.length > DECISION_MAX) return mal(`decision: máximo ${DECISION_MAX} caracteres`)

  const fuente = normalizarNombre(texto(b.fuente))
  if (!(FUENTES as readonly string[]).includes(fuente)) return mal(`fuente debe ser una de: ${FUENTES.join(', ')}`)

  const fecha = texto(b.fecha) || opts.hoy
  if (!fechaValida(fecha)) return mal('fecha debe ser YYYY-MM-DD')
  if (fecha > opts.hoy) return mal('fecha es el día en que se decidió: no puede ser futura')

  let monto: number | null = null
  if (b.monto !== undefined && b.monto !== null && b.monto !== '') {
    monto = typeof b.monto === 'number' ? b.monto : parseFloat(String(b.monto))
    if (!Number.isFinite(monto)) return mal('monto debe ser un número')
  }

  return { ok: true, valor: { fecha, decidida_por: quien, tema, decision, fuente: fuente as Fuente, fuente_ref: texto(b.fuente_ref) || null, monto } }
}

/** Identidad de una factura: RUT del emisor + folio. Null si falta alguno. */
export function claveFactura(rut: string | null | undefined, folio: string | number | null | undefined): string | null {
  const r = limpiarRut(rut)
  const f = String(folio ?? '').trim().replace(/^0+(?=.)/, '')
  return r && r !== RUT_EXTRANJERO && f ? `${r}|${f}` : null
}

/** RUT que sirve para cruzar, o null (vacío, inválido o el genérico de extranjeros). */
export function rutCruce(rut: string | null | undefined): string | null {
  const r = limpiarRut(rut)
  return r && r !== RUT_EXTRANJERO ? r : null
}

// ── Filtros ──────────────────────────────────────────────────────────────────

export interface FiltroDecisiones {
  numero?: string
  entidad?: { tipo: EntidadTipo; id?: string }
  /** Colaborador ya resuelto: calza por id o por su RUT. */
  colaborador?: { id: string; rut: string | null }
  q?: string
  estado?: EstadoDecision | 'todas'
  desde?: string
  hasta?: string
}

const masNueva = (a: Decision, b: Decision) => b.fecha.localeCompare(a.fecha) || b.created_at.localeCompare(a.created_at)

/** Filtra y ordena (más nueva primero). Sin `estado`, solo las vigentes. */
export function filtrarDecisiones(lista: Decision[], f: FiltroDecisiones): Decision[] {
  const estado = f.estado ?? 'vigente'
  const palabras = normalizarNombre(f.q ?? '').split(' ').filter(Boolean)
  return lista.filter(d => {
    if (estado !== 'todas' && d.estado !== estado) return false
    if (f.numero && d.numero !== f.numero) return false
    if (f.entidad && (d.entidad_tipo !== f.entidad.tipo || (f.entidad.id && d.entidad_id !== f.entidad.id))) return false
    if (f.colaborador && !tocaRelacion(d, { colaboradores: [f.colaborador.id], ruts: [f.colaborador.rut] })) return false
    if (f.desde && d.fecha < f.desde) return false
    if (f.hasta && d.fecha > f.hasta) return false
    if (palabras.length) {
      const pajar = normalizarNombre([d.tema, d.decision, d.entidad_nombre, d.numero, d.fuente_ref].filter(Boolean).join(' '))
      if (!palabras.every(p => pajar.includes(p))) return false
    }
    return true
  }).sort(masNueva)
}

// ── Cruce con lo que devuelven las otras herramientas ────────────────────────

/** Todo lo que identifica a una fila (un gasto, un pago, una cotización…). */
export interface Relacion {
  numeros?: (string | null | undefined)[]
  proyectos?: (string | null | undefined)[]
  gastos?: (string | null | undefined)[]
  colaboradores?: (string | null | undefined)[]
  clientes?: (string | null | undefined)[]
  facturas?: (string | null | undefined)[]
  /** RUT del emisor o del destinatario: calza con colaborador o proveedor. */
  ruts?: (string | null | undefined)[]
}

/** ¿La decisión es sobre este proyecto, o sobre alguna de estas entidades? */
export function tocaRelacion(d: Decision, r: Relacion): boolean {
  if (d.numero && r.numeros?.includes(d.numero)) return true
  if (d.entidad_rut && r.ruts?.some(x => rutCruce(x) === d.entidad_rut)) return true
  if (!d.entidad_id) return false
  switch (d.entidad_tipo) {
    case 'proyecto': return !!r.proyectos?.includes(d.entidad_id)
    case 'gasto': return !!r.gastos?.includes(d.entidad_id)
    case 'colaborador': return !!r.colaboradores?.includes(d.entidad_id)
    case 'cliente': return !!r.clientes?.includes(d.entidad_id)
    case 'factura': return !!r.facturas?.includes(d.entidad_id)
    default: return false // proveedor: ya se vio por RUT
  }
}

/** Como viaja pegada a una fila: completa la primera vez, después solo id y tema. */
export type DecisionAdjunta =
  | { id: string; fecha: string; tema: string; decision: string; sobre?: string; numero?: string }
  | { id: string; tema: string; sobre?: string }

export type Adjunto = { decisiones?: DecisionAdjunta[]; decisiones_error?: string }
export type Adjuntador = (r: Relacion) => Adjunto

/**
 * Devuelve una función que, por cada fila de una respuesta, entrega lo que hay
 * que esparcir en ella. Sin decisiones no agrega nada. `numero` solo aparece si
 * la decisión viene de otro proyecto (p. ej. otra decisión sobre la misma persona).
 * `sobre` dice de quién o de qué trata: una decisión sobre una persona llega a todas
 * las filas de su proyecto, y sin eso se le aplicaría al proveedor de al lado.
 *
 * Si la bitácora no se pudo leer, cada fila lo dice: callarlo se leería como
 * "no hay nada decidido", que es justo lo que se quiere evitar.
 */
export function crearAdjuntador(leidas: Resultado<Decision[]>): Adjuntador {
  if (!leidas.ok) {
    const decisiones_error = `No se pudieron leer las decisiones: ${leidas.error}. No asumas que no hay.`
    return () => ({ decisiones_error })
  }
  const vigentes = leidas.valor.filter(d => d.estado === 'vigente').sort(masNueva)
  const vistas = new Set<string>()
  return r => {
    const decisiones = vigentes.filter(d => tocaRelacion(d, r)).map((d): DecisionAdjunta => {
      const sobre = d.entidad_tipo ? { sobre: `${d.entidad_tipo}: ${d.entidad_nombre ?? d.entidad_id}` } : {}
      if (vistas.has(d.id)) return { id: d.id, tema: d.tema, ...sobre }
      vistas.add(d.id)
      return {
        id: d.id, fecha: d.fecha, tema: d.tema, decision: d.decision, ...sobre,
        ...(d.numero && !r.numeros?.includes(d.numero) ? { numero: d.numero } : {}),
      }
    })
    return decisiones.length ? { decisiones } : {}
  }
}

/** Como la devuelve hilvan_decisiones_leer: con su historia, sin campos vacíos. */
export function decisionCompleta(d: Decision, nombres: Record<string, string> = {}) {
  return {
    id: d.id, fecha: d.fecha, estado: d.estado,
    ...(d.reemplazada_por ? { reemplazada_por: d.reemplazada_por } : {}),
    tema: d.tema, decision: d.decision,
    ...(d.monto !== null ? { monto: Number(d.monto) } : {}),
    ...(d.numero ? { numero: d.numero } : {}),
    ...(d.entidad_tipo ? { entidad: { tipo: d.entidad_tipo, id: d.entidad_id, nombre: d.entidad_nombre } } : {}),
    decidida_por: nombres[d.decidida_por] ?? d.decidida_por,
    registrada_por: d.registrada_por, registrada_tipo: d.registrada_tipo,
    fuente: d.fuente, ...(d.fuente_ref ? { fuente_ref: d.fuente_ref } : {}),
  }
}
