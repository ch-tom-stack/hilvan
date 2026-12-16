// lib/agent-conciliacion-io.ts
// Helpers de conciliación que SÍ tocan la DB (a diferencia de agent-conciliacion.ts,
// que es lógica pura). Se comparten entre el endpoint conciliar y deshacer para que
// el estado de pago de una obligación y de un movimiento se derive SIEMPRE del
// ledger `conciliaciones` (suma de asignaciones), nunca a ojo.

import type { SupabaseClient } from '@supabase/supabase-js'
import {
  patchPago,
  patchRestaurar,
  type MatchTabla,
} from '@/lib/agent-conciliacion'
import { COT_COBRAR_SELECT, calcularTotalCot } from '@/app/actions/financiero-helpers'
import { calcularRetencion } from '@/lib/rendiciones-calc'
import { totalFacturaCompra } from '@/lib/caja'
import { claveFactura } from '@/lib/decisiones'

/**
 * Total que debe FLUIR POR EL BANCO para considerar cubierta la obligación.
 *  - cotizaciones: calcularTotalCot (lo que paga el cliente, IVA incluido).
 *  - gastos_fijos_cuotas: el `monto` de la cuota.
 *  - rendicion_gastos / rendicion_mensual_gastos: el `monto` (bruto), SALVO las
 *    boletas de honorarios, donde lo que se transfiere al colaborador es el NETO
 *    (bruto − retención). La retención se paga al SII por separado, así que la
 *    boleta queda saldada con el colaborador al transferir el neto.
 *  - facturas de proveedor: en los proyectos se cargan por el NETO y por el banco
 *    sale el total con IVA. Si la factura está en el SII se usa ese total (en
 *    proporción, si está repartida en varios gastos); si no está, el monto cargado.
 *  - flujo_caja_manual: el monto planificado.
 */
export async function totalDeObligacion(
  admin: SupabaseClient,
  tabla: MatchTabla,
  id: string,
): Promise<{ ok: true; total: number } | { ok: false; error: string }> {
  if (tabla === 'cotizaciones') {
    const { data, error } = await admin
      .from('cotizaciones')
      .select(COT_COBRAR_SELECT)
      .eq('id', id)
      .maybeSingle()
    if (error) return { ok: false, error: error.message }
    if (!data) return { ok: false, error: `cotización ${id} no encontrada` }
    return { ok: true, total: Math.round(calcularTotalCot(data)) }
  }
  if (tabla === 'gastos_fijos_cuotas' || tabla === 'flujo_caja_manual') {
    const { data, error } = await admin.from(tabla).select('monto').eq('id', id).maybeSingle()
    if (error) return { ok: false, error: error.message }
    if (!data) return { ok: false, error: `fila ${id} no encontrada en ${tabla}` }
    return { ok: true, total: Math.round((data as { monto: number }).monto ?? 0) }
  }
  // rendicion_gastos | rendicion_mensual_gastos
  const { data, error } = await admin
    .from(tabla)
    .select('monto, tipo_documento, fecha_documento, rut_emisor, folio')
    .eq('id', id)
    .maybeSingle()
  if (error) return { ok: false, error: error.message }
  if (!data) return { ok: false, error: `fila ${id} no encontrada en ${tabla}` }
  const g = data as { monto: number; tipo_documento: string | null; fecha_documento: string | null; rut_emisor: string | null; folio: string | null }
  if (g.tipo_documento === 'boleta') {
    const { neto } = calcularRetencion({
      monto: g.monto ?? 0,
      tipo_documento: 'boleta',
      fecha: g.fecha_documento,
    })
    return { ok: true, total: Math.round(neto) }
  }
  const clave = g.tipo_documento === 'factura' && g.monto > 0 ? claveFactura(g.rut_emisor, g.folio) : null
  if (clave) {
    const [sii, proy, mens] = await Promise.all([
      admin.from('sii_documentos').select('rut_emisor, folio, neto, total, anulada').eq('fuente', 'rcv_compra').eq('tipo_documento', 'factura').eq('folio', g.folio!),
      admin.from('rendicion_gastos').select('rut_emisor, folio, monto, tipo_documento').eq('folio', g.folio!),
      admin.from('rendicion_mensual_gastos').select('rut_emisor, folio, monto, tipo_documento').eq('folio', g.folio!),
    ])
    const eF = sii.error ?? proy.error ?? mens.error
    if (eF) return { ok: false, error: eF.message }
    const doc = ((sii.data ?? []) as any[]).find(d => !d.anulada && claveFactura(d.rut_emisor, d.folio) === clave)
    if (doc) {
      const cargado = ([...(proy.data ?? []), ...(mens.data ?? [])] as any[])
        .filter(x => x.tipo_documento === 'factura' && claveFactura(x.rut_emisor, x.folio) === clave).reduce((t, x) => t + (x.monto ?? 0), 0)
      const r = totalFacturaCompra(g.monto, cargado, { neto: Number(doc.neto) || 0, total: Number(doc.total) || 0 })
      // Si lo cargado no calza ni con el neto ni con el total, no se adivina.
      return { ok: true, total: r.estimado ? Math.round(g.monto) : r.total }
    }
  }
  return { ok: true, total: Math.round(g.monto ?? 0) }
}

/**
 * Un movimiento manual de la caja solo se concilia si está planificado (no uno ya
 * realizado, que nació de otro movimiento), no se repite, y va en el mismo sentido.
 */
export async function revisarManual(admin: SupabaseClient, id: string, tipo: 'cargo' | 'abono'): Promise<string | null> {
  const { data, error } = await admin.from('flujo_caja_manual').select('*').eq('id', id).maybeSingle()
  if (error) return error.message
  const m = data as any
  if (!m) return `movimiento manual ${id} no encontrado`
  if (m.repite_mensual) return 'Se repite cada mes: marca como resuelto el mes que se pagó con hilvan_caja_fijar_fecha'
  if ((m.estado ?? 'realizado') === 'realizado') return 'Ese movimiento ya está registrado como realizado'
  if (m.tipo !== (tipo === 'abono' ? 'entrada' : 'salida')) return `Es una ${m.tipo} y el movimiento del banco es un ${tipo}`
  return null
}

/**
 * Etiqueta legible de una obligación para mostrar en la inspección del ledger.
 *  - cotizaciones: "CH-COT-xxx · <cliente>"
 *  - gastos: razón social / descripción (+ folio si lo hay)
 *  - cuotas: "<crédito> cuota N"
 * Devuelve un string corto (nunca falla; si no encuentra la fila, usa el id).
 */
export async function etiquetaObligacion(
  admin: SupabaseClient,
  tabla: MatchTabla,
  id: string,
): Promise<string> {
  if (tabla === 'cotizaciones') {
    const { data } = await admin
      .from('cotizaciones')
      .select('nombre, cliente_nombre_libre, grupo:cotizacion_grupos(numero_base), cliente:clientes!cliente_id(nombre)')
      .eq('id', id)
      .maybeSingle()
    if (!data) return `cotización ${id}`
    const numero = (data as any).grupo?.numero_base ?? '—'
    const cliente = (data as any).cliente?.nombre ?? (data as any).cliente_nombre_libre ?? (data as any).nombre ?? ''
    return cliente ? `${numero} · ${cliente}` : `${numero}`
  }
  if (tabla === 'gastos_fijos_cuotas') {
    const { data } = await admin
      .from('gastos_fijos_cuotas')
      .select('numero_cuota, gasto_fijo:gastos_fijos(nombre)')
      .eq('id', id)
      .maybeSingle()
    if (!data) return `cuota ${id}`
    const nombre = (data as any).gasto_fijo?.nombre ?? 'Crédito'
    return `${nombre} cuota ${(data as any).numero_cuota ?? '?'}`
  }
  if (tabla === 'flujo_caja_manual') {
    const { data } = await admin.from(tabla).select('descripcion').eq('id', id).maybeSingle()
    return (data as any)?.descripcion ?? `movimiento manual ${id}`
  }
  // rendicion_gastos | rendicion_mensual_gastos
  const { data } = await admin
    .from(tabla)
    .select('razon_social_emisor, descripcion, folio')
    .eq('id', id)
    .maybeSingle()
  if (!data) return `gasto ${id}`
  const base =
    (data as any).razon_social_emisor || (data as any).descripcion || `gasto ${id}`
  const folio = (data as any).folio ? ` (folio ${(data as any).folio})` : ''
  return `${base}${folio}`
}

/** Suma de asignaciones del ledger a una obligación, y la fecha de pago más reciente. */
export async function sumaAsignada(
  admin: SupabaseClient,
  tabla: MatchTabla,
  id: string,
): Promise<{ ok: true; suma: number; fechaMax: string | null } | { ok: false; error: string }> {
  const { data, error } = await admin
    .from('conciliaciones')
    .select('monto, fecha_pago')
    .eq('match_tabla', tabla)
    .eq('match_id', id)
  if (error) return { ok: false, error: error.message }
  const filas = (data ?? []) as { monto: number; fecha_pago: string }[]
  const suma = filas.reduce((s, f) => s + (f.monto ?? 0), 0)
  const fechaMax = filas.reduce<string | null>(
    (max, f) => (f.fecha_pago && (!max || f.fecha_pago > max) ? f.fecha_pago : max),
    null,
  )
  return { ok: true, suma, fechaMax }
}

/**
 * Recalcula el estado de pago de una obligación desde el ledger:
 *  - si la suma de asignaciones cubre el total → marcar pagada con la fecha más reciente.
 *  - si no (parcial o sin asignaciones) → dejar NO pagada.
 * Es idempotente: refleja exactamente lo que dice el ledger en ese momento.
 */
export async function recomputarObligacion(
  admin: SupabaseClient,
  tabla: MatchTabla,
  id: string,
): Promise<string | null> {
  const t = await totalDeObligacion(admin, tabla, id)
  if (!t.ok) return t.error
  const s = await sumaAsignada(admin, tabla, id)
  if (!s.ok) return s.error

  // Cobertura EXACTA: el líquido de una boleta (bruto − retención redondeada) es
  // determinista y debe calzar al peso con la transferencia real. No usamos banda de
  // tolerancia a propósito: una diferencia significa dato mal cargado o pago incompleto,
  // y debe quedar pendiente para revisión en vez de marcarse pagada a la fuerza.
  const cubierta = t.total > 0 && s.suma >= t.total
  const patch = cubierta
    ? patchPago(tabla, s.fechaMax ?? '')
    : patchRestaurar(tabla, null) // → pagado=false / fecha null

  const { error } = await admin.from(tabla).update(patch).eq('id', id)
  return error ? error.message : null
}

/**
 * Recalcula el estado de un movimiento desde el ledger:
 *  - conciliado = la suma de sus asignaciones cubre su monto.
 *  - conciliado_tabla/_id: se mantienen como referencia SOLO en el caso 1:1
 *    (una única asignación); con varias o ninguna se anulan (el ledger es la verdad).
 */
export async function recomputarMovimiento(
  admin: SupabaseClient,
  movimientoId: string,
): Promise<string | null> {
  const { data: mov, error: eMov } = await admin
    .from('movimientos_bancarios')
    .select('id, monto')
    .eq('id', movimientoId)
    .maybeSingle()
  if (eMov) return eMov.message
  if (!mov) return `movimiento ${movimientoId} no encontrado`

  const { data, error } = await admin
    .from('conciliaciones')
    .select('match_tabla, match_id, monto')
    .eq('movimiento_id', movimientoId)
  if (error) return error.message

  const filas = (data ?? []) as { match_tabla: string; match_id: string; monto: number }[]
  const suma = filas.reduce((s, f) => s + (f.monto ?? 0), 0)
  const conciliado = suma >= (mov as { monto: number }).monto && filas.length > 0
  const unica = filas.length === 1 ? filas[0] : null

  const { error: eUpd } = await admin
    .from('movimientos_bancarios')
    .update({
      conciliado,
      conciliado_tabla: unica ? unica.match_tabla : null,
      conciliado_id: unica ? unica.match_id : null,
    })
    .eq('id', movimientoId)
  return eUpd ? eUpd.message : null
}
