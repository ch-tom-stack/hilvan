// lib/cotizacion-vigencia.ts — vigencia de una cotización (dic-2026). PURA.
//
// Regla (decidida por Tomás, ver sql/cotizaciones_vigencia.sql):
//   - Toda cotización es válida por `vigencia_dias_habiles` (15 por defecto)
//     días hábiles desde su FECHA DE EMISIÓN, que es la misma "Fecha:" que
//     imprime el PDF: fecha_envio, o created_at si no se ha enviado. Así lo que
//     dice la leyenda ("desde su fecha de emisión") calza con lo impreso.
//   - `vigencia_texto` con contenido reemplaza la leyenda completa (condiciones
//     que no se expresan en días: "válido para grabaciones en enero de 2027").
//   - Aprobada, en producción o cerrada: sin leyenda (ya no hay nada que venza).
//   - Al vencer no pasa nada automático: solo se informa `vigente_hasta` y la
//     lista marca "vencida".
//
// Hábiles = ni sábado ni domingo ni feriado (tabla `feriados`, la de cronos);
// la aritmética de fechas es la de lib/crono.ts (sin Date local).

import { esHabil, fechaValida, sumarDias, type MapaFeriados } from '@/lib/crono'

export const VIGENCIA_DIAS_DEFAULT = 15
export const VIGENCIA_DIAS_MAX = 365

/** Estados en que la leyenda ya no se muestra. */
export const ESTADOS_SIN_VIGENCIA = ['aprobada', 'en_produccion', 'cerrada'] as const

export interface CotizacionVigenciaInput {
  estado?: string | null
  fecha_envio?: string | null
  created_at?: string | null
  vigencia_dias_habiles?: number | null
  vigencia_texto?: string | null
}

/** "YYYY-MM-DD" del día en Chile de un timestamp ISO (o la fecha tal cual si ya es plana). */
export function fechaChile(v: string | null | undefined): string | null {
  if (!v) return null
  const s = String(v).trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return fechaValida(s) ? s : null
  const d = new Date(s)
  if (Number.isNaN(d.getTime())) return null
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(d)
}

/** La fecha de emisión: la que imprime el PDF en "Fecha:". */
export function fechaEmision(c: Pick<CotizacionVigenciaInput, 'fecha_envio' | 'created_at'>): string | null {
  return fechaChile(c.fecha_envio || c.created_at || null)
}

/** Días hábiles efectivos (default 15 si viene vacío o fuera de rango). */
export function diasVigencia(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isInteger(n) && n >= 1 && n <= VIGENCIA_DIAS_MAX ? n : VIGENCIA_DIAS_DEFAULT
}

export function textoVigenciaPropio(c: Pick<CotizacionVigenciaInput, 'vigencia_texto'>): string | null {
  const t = (c.vigencia_texto ?? '').trim()
  return t ? t : null
}

/** ¿Se muestra alguna leyenda de vigencia en este estado? */
export function muestraVigencia(c: Pick<CotizacionVigenciaInput, 'estado'>): boolean {
  return !(ESTADOS_SIN_VIGENCIA as readonly string[]).includes(String(c.estado ?? ''))
}

/**
 * La línea que lee el cliente (PDF, vista del cliente, texto_cliente), o null
 * si no corresponde mostrar nada.
 */
export function leyendaVigencia(c: CotizacionVigenciaInput): string | null {
  if (!muestraVigencia(c)) return null
  const propio = textoVigenciaPropio(c)
  if (propio) return propio
  const n = diasVigencia(c.vigencia_dias_habiles)
  return `Esta cotización tiene una vigencia de ${n} ${n === 1 ? 'día hábil' : 'días hábiles'} desde su fecha de emisión.`
}

/** El N-ésimo día hábil DESPUÉS de `desde` (el día de emisión no cuenta). */
export function sumarHabiles(desde: string, n: number, feriados: MapaFeriados): string {
  let d = desde
  let contados = 0
  // Tope de seguridad: 365 hábiles caben holgados en 600 días corridos.
  for (let i = 0; i < 800 && contados < n; i++) {
    d = sumarDias(d, 1)
    if (esHabil(d, feriados)) contados++
  }
  return d
}

export interface Vigencia {
  vigencia_dias_habiles: number
  vigencia_texto: string | null
  /** Fecha de emisión (YYYY-MM-DD, Chile). */
  emitida: string | null
  /** Último día válido. null si la vigencia es un texto propio o no hay fecha. */
  vigente_hasta: string | null
  /** La línea que ve el cliente, o null (aprobada/en producción/cerrada). */
  leyenda: string | null
  /** true si vigente_hasta ya pasó y la cotización todavía puede vencer. */
  vencida: boolean
}

export function vigenciaCotizacion(c: CotizacionVigenciaInput, feriados: MapaFeriados, hoy: string): Vigencia {
  const dias = diasVigencia(c.vigencia_dias_habiles)
  const texto = textoVigenciaPropio(c)
  const emitida = fechaEmision(c)
  const vigente_hasta = !texto && emitida ? sumarHabiles(emitida, dias, feriados) : null
  const leyenda = leyendaVigencia(c)
  return {
    vigencia_dias_habiles: dias,
    vigencia_texto: texto,
    emitida,
    vigente_hasta,
    leyenda,
    vencida: !!leyenda && !!vigente_hasta && hoy > vigente_hasta,
  }
}

/**
 * Valida la entrada del agente / editor para los dos campos. undefined = no
 * viene (no tocar). Devuelve error legible si algo no calza.
 */
export function normalizarVigenciaEntrada(body: Record<string, unknown>):
  | { ok: true; cambios: { vigencia_dias_habiles?: number; vigencia_texto?: string | null } }
  | { ok: false; error: string } {
  const cambios: { vigencia_dias_habiles?: number; vigencia_texto?: string | null } = {}
  if (body.vigencia_dias_habiles !== undefined && body.vigencia_dias_habiles !== null) {
    const n = Number(body.vigencia_dias_habiles)
    if (!Number.isInteger(n) || n < 1 || n > VIGENCIA_DIAS_MAX) {
      return { ok: false, error: `vigencia_dias_habiles debe ser un entero entre 1 y ${VIGENCIA_DIAS_MAX}` }
    }
    cambios.vigencia_dias_habiles = n
  }
  if (body.vigencia_texto !== undefined) {
    const v = body.vigencia_texto
    if (v !== null && typeof v !== 'string') return { ok: false, error: 'vigencia_texto debe ser texto o null' }
    cambios.vigencia_texto = v ? v.trim() || null : null
  }
  return { ok: true, cambios }
}

/**
 * Los dos campos de una fila para copiarlos a otra (duplicar / versión /
 * variante). Si la fila no los trae (columna aún sin crear), no copia nada y
 * la DB pone el default.
 */
export function vigenciaDe(fila: Record<string, unknown> | null | undefined): { vigencia_dias_habiles?: number; vigencia_texto?: string | null } {
  const out: { vigencia_dias_habiles?: number; vigencia_texto?: string | null } = {}
  if (!fila) return out
  if (fila.vigencia_dias_habiles !== undefined && fila.vigencia_dias_habiles !== null) out.vigencia_dias_habiles = diasVigencia(fila.vigencia_dias_habiles)
  if (fila.vigencia_texto !== undefined) out.vigencia_texto = textoVigenciaPropio({ vigencia_texto: fila.vigencia_texto as string | null })
  return out
}
