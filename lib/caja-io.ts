// lib/caja-io.ts
// Flujo de caja — la parte que lee la base. Las reglas están en lib/caja.ts.
// Se llama con el admin client: quien la use valida antes el rol o el token.

import type { SupabaseClient } from '@supabase/supabase-js'
import { COT_COBRAR_SELECT, calcularTotalCot, clienteCot } from '@/app/actions/financiero-helpers'
import { _getHonorariosContador, _getIUSCMensual, _getNomina, _getPPMTasa, _getPreviredMensual } from '@/app/actions/financiero-config'
import { referenciasDe, exigenciasDe } from './cotizacion-referencias-io'
import { estadoReferencias } from './cotizacion-referencias'
import { fechaChile } from './cotizacion-vigencia'
import { claveFactura, rutCruce } from './decisiones'
import { adjuntadorDecisiones } from './decisiones-io'
import { limpiarRut } from './pagos-masivos'
import { calcularRetencion } from './rendiciones-calc'
import { formatCLP } from './cotizaciones-calc'
import {
  RUT_SUELDO, SUELDO_DEFECTO, armarItems, baseF29DesdeSii, mesDe, saldoDePartida, sumarDias, sumarMeses, totalFacturaCompra,
  type Ajuste, type BaseF29, type Caja, type Cedida, type Compra, type CotCaja, type DatosCaja, type GastoCaja, type Item, type Manual, type Marcado, type SaldoPartida, type Venta,
} from './caja'

/** Error con un mensaje que se puede mostrar tal cual. */
export class ErrorCaja extends Error {
  constructor(message: string, public status = 500) { super(message) }
}
const SIN_SQL = new Set(['42P01', '42703', 'PGRST200', 'PGRST204', 'PGRST205'])
export function errorDeBase(e: { message: string; code?: string }): ErrorCaja {
  return SIN_SQL.has(e.code ?? '') ? new ErrorCaja(`Falta correr sql/flujo_caja.sql en Supabase (${e.message})`, 503) : new ErrorCaja(e.message)
}

export const hoyEnChile = () => fechaChile(new Date().toISOString())!

const PAGINA = 1000
/** Lee todas las filas, de a 1000 (el tope de PostgREST). Si algo falla, lanza. */
async function todas<T = any>(consulta: (desde: number, hasta: number) => PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>): Promise<T[]> {
  const filas: T[] = []
  for (let desde = 0; ; desde += PAGINA) {
    const { data, error } = await consulta(desde, desde + PAGINA - 1)
    if (error) throw errorDeBase(error)
    const l = (data ?? []) as T[]
    filas.push(...l)
    if (l.length < PAGINA) return filas
  }
}
/** Lo mismo con un filtro por ids, de a 150 para no pasarse del largo de la URL. */
async function porIds<T = any>(ids: string[], consulta: (lote: string[], desde: number, hasta: number) => PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>): Promise<T[]> {
  const unicos = [...new Set(ids)]
  const filas: T[] = []
  for (let i = 0; i < unicos.length; i += 150) filas.push(...await todas<T>((a, b) => consulta(unicos.slice(i, i + 150), a, b)))
  return filas
}

/**
 * Facturas cedidas a factoring: ya se cobraron por ese lado, así que no van en
 * ningún "por cobrar". Si la tabla aún no existe, no hay ninguna.
 */
export async function leerCedidas(admin: SupabaseClient): Promise<{ es: (c: any) => boolean; error: string | null }> {
  const { data, error } = await admin.from('facturas_cedidas').select('rut, folio, cotizacion_id')
  if (error && !SIN_SQL.has(error.code ?? '')) return { es: () => false, error: error.message }
  const filas = (data ?? []) as { rut: string; folio: string; cotizacion_id: string | null }[]
  const ids = new Set(filas.map(f => f.cotizacion_id).filter(Boolean))
  const claves = new Set(filas.map(f => claveFactura(f.rut, f.folio)))
  return { error: null, es: c => ids.has(c.id) || (!!c.numero_factura && claves.has(claveFactura((c.agencia_id ? c.agencia : c.cliente)?.rut, c.numero_factura))) }
}

/** Lo que de verdad entró o salió en flujo_caja_manual (lo planificado no cuenta), entre dos fechas, la última sin incluir. */
export async function manualesRealizados(db: SupabaseClient, inicio: string, finExcl: string): Promise<{ filas: any[]; error: string | null }> {
  const [a, b] = await Promise.all([
    db.from('flujo_caja_manual').select('*').gte('fecha', inicio).lt('fecha', finExcl),
    db.from('flujo_caja_manual').select('*').gte('fecha_pago', inicio).lt('fecha_pago', finExcl),
  ])
  if (a.error) return { filas: [], error: a.error.message }
  if (b.error && !SIN_SQL.has(b.error.code ?? '')) return { filas: [], error: b.error.message }
  const propias = (a.data ?? []).filter((m: any) => (m.estado ?? 'realizado') === 'realizado')
  return { filas: [...propias, ...(b.data ?? []).filter((m: any) => m.estado !== 'realizado').map((m: any) => ({ ...m, fecha: m.fecha_pago }))], error: null }
}

const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0 }
const GASTO_SELECT = `id, monto, tipo_documento, folio, rut_emisor, razon_social_emisor, descripcion, fecha_documento, created_at, estado, origen, pagado, fecha_pago,
  rendicion:rendiciones(cotizacion:cotizaciones(id, nombre, proyecto_id, grupo:cotizacion_grupos(numero_base)))`
const MENSUAL_SELECT = 'id, monto, tipo_documento, folio, rut_emisor, razon_social_emisor, descripcion, fecha_documento, created_at, pagado, fecha_pago'

/** Por pagar: interno enviado o externo aprobado. El externo sin aprobar va como "por confirmar". */
const porPagar = (g: any) => (g.origen === 'interno' && g.estado === 'enviada') || (g.origen === 'externo' && g.estado === 'aprobada')
const porAprobar = (g: any) => g.origen === 'externo' && g.estado === 'enviada'

function gastoCaja(g: any, tabla: GastoCaja['tabla']): GastoCaja {
  const c = g.rendicion?.cotizacion
  return {
    id: g.id, tabla, monto: num(g.monto), tipo_documento: g.tipo_documento ?? null, folio: g.folio?.trim?.() || null, rut: limpiarRut(g.rut_emisor) || null,
    nombre: g.razon_social_emisor || g.descripcion || 'Gasto', descripcion: g.razon_social_emisor ? g.descripcion ?? null : null,
    fecha_documento: g.fecha_documento ?? null, creado: fechaChile(g.created_at) ?? g.fecha_documento ?? '1970-01-01', por_aprobar: tabla === 'rendicion_gastos' && porAprobar(g),
    cotizacion_id: c?.id ?? null, numero: c?.grupo?.numero_base ?? null, proyecto: c?.nombre ?? null, proyecto_id: c?.proyecto_id ?? null,
  }
}

/** Una cotización con lo que la caja necesita. Quien recibe la factura: la agencia si hay, si no el cliente. */
function cotCaja(c: any): CotCaja {
  const receptor = c.agencia_id ? c.agencia : c.cliente
  return {
    id: c.id, numero: c.grupo?.numero_base ?? null, nombre: c.nombre ?? '', cliente: clienteCot(c), rut: limpiarRut(receptor?.rut) || null, con_iva: !!c.con_iva,
    total: Math.round(calcularTotalCot(c)), folio: c.numero_factura ? String(c.numero_factura).trim() : null, fecha_factura: c.fecha_factura_emitida ?? null,
    proyecto_id: c.proyecto_id ?? null, clientes: [c.cliente_id ?? null, c.agencia_id ?? null],
  }
}

export interface PorRevisar { texto: string; total: number | null }
export interface CajaLeida { datos: DatosCaja; por_revisar: PorRevisar[] }

export async function leerDatosCaja(admin: SupabaseClient, o: { caja: Caja; hoy: string }): Promise<CajaLeida> {
  const { hoy, caja } = o
  const haceUnAno = sumarDias(hoy, -365)

  // Primero lo que define hasta cuándo mirar atrás: el saldo conocido más viejo.
  const saldosFilas = await todas((a, b) => admin.from('saldos_bancarios').select('*').order('fecha', { ascending: false }).range(a, b))
  const saldos = saldosFilas.map((s: any) => ({ ...s, saldo: num(s.saldo) })) as DatosCaja['saldos']
  const ultimos = new Map<string, string>()
  for (const s of saldos) if (s.fecha <= hoy && s.fecha > (ultimos.get(s.cuenta) ?? '')) ultimos.set(s.cuenta, s.fecha)
  const corte = [...ultimos.values()].sort()[0] ?? hoy
  const desdeMov = [corte, sumarDias(hoy, -120)].sort()[0]

  const [movs, facturadas, sinFacturar, conFolio, sii, imps, gastosProy, lotes, cuotas, manuales, ajustes, cedidas, plazosFilas, mensualesSinPagar, nomina, ppm_tasa, previred, iusc, contador] = await Promise.all([
    todas((a, b) => admin.from('movimientos_bancarios').select('id, fecha, tipo, monto, fuente, descripcion, conciliado, conciliado_tabla, conciliado_id').gte('fecha', desdeMov).order('fecha').order('id').range(a, b)),
    todas((a, b) => admin.from('cotizaciones').select(COT_COBRAR_SELECT).not('fecha_factura_emitida', 'is', null).is('fecha_pago_recibido', null).order('id').range(a, b)),
    todas((a, b) => admin.from('cotizaciones').select(COT_COBRAR_SELECT).in('estado', ['aprobada', 'en_produccion']).is('fecha_factura_emitida', null).is('fecha_pago_recibido', null).order('id').range(a, b)),
    todas((a, b) => admin.from('cotizaciones').select('numero_factura, con_iva').not('numero_factura', 'is', null).order('id').range(a, b)),
    todas((a, b) => admin.from('sii_documentos').select('fuente, dte, tipo_documento, rut_emisor, razon_social_emisor, folio, fecha_documento, neto, iva, total, monto, anulada, doc_ref_folio').gte('fecha_documento', haceUnAno).eq('anulada', false).order('id').range(a, b)),
    todas((a, b) => admin.from('sii_importaciones').select('periodo, lado, estado, importado_at').order('periodo', { ascending: false }).range(a, b)),
    todas((a, b) => admin.from('rendicion_gastos').select(GASTO_SELECT).eq('pagado', false).in('estado', ['enviada', 'aprobada']).order('id').range(a, b)),
    todas((a, b) => admin.from('pagos_lote_items').select('id, rut, nombre, monto, glosa, origen_tabla, origen_id, estado, lote:pagos_lotes(nombre, fecha, estado)').eq('estado', 'pendiente').order('id').range(a, b)),
    todas((a, b) => admin.from('gastos_fijos_cuotas').select('id, numero_cuota, monto, fecha_vencimiento, gasto_fijo:gastos_fijos(nombre, acreedor, n_cuotas, activo)').eq('pagada', false).order('fecha_vencimiento').order('id').range(a, b)),
    todas((a, b) => admin.from('flujo_caja_manual').select('*, cotizacion:cotizaciones(nombre, proyecto_id, grupo:cotizacion_grupos(numero_base))').neq('estado', 'realizado').is('fecha_pago', null).order('id').range(a, b)),
    todas<Ajuste & { id: string }>((a, b) => admin.from('caja_ajustes').select('*').order('clave').range(a, b)),
    todas<Cedida>((a, b) => admin.from('facturas_cedidas').select('*').order('id').range(a, b)),
    todas((a, b) => admin.from('clientes').select('rut, plazo_pago_dias').not('plazo_pago_dias', 'is', null).order('id').range(a, b)),
    todas((a, b) => admin.from('rendicion_mensual_gastos').select(MENSUAL_SELECT).eq('pagado', false).gte('fecha_documento', sumarDias(hoy, -120)).order('id').range(a, b)),
    _getNomina(), _getPPMTasa(), _getPreviredMensual(), _getIUSCMensual(), _getHonorariosContador(),
  ])

  // ── SII ────────────────────────────────────────────────────────────────────
  const ventas: Venta[] = []
  const compras: Compra[] = []
  for (const s of sii as any[]) {
    if (!s.folio || !s.fecha_documento) continue
    const total = num(s.total) || num(s.monto) || num(s.neto)
    const comun = { folio: String(s.folio).trim(), rut: s.rut_emisor ?? null, fecha: s.fecha_documento, total, neto: num(s.neto), iva: num(s.iva), ref: s.doc_ref_folio ? String(s.doc_ref_folio).trim() : null }
    if (s.fuente === 'rcv_venta') {
      if ([33, 34, 61].includes(Number(s.dte))) ventas.push({ ...comun, nombre: s.razon_social_emisor ?? null, nc: Number(s.dte) === 61 })
    } else if (s.fuente === 'bhe_recibida') compras.push({ ...comun, total: num(s.monto) || total, tipo: 'boleta' })
    else compras.push({ ...comun, tipo: s.tipo_documento === 'nota_credito' || Number(s.dte) === 61 ? 'nota_credito' : s.tipo_documento === 'exenta' ? 'exenta' : 'factura' })
  }

  // ── Gastos: los por pagar, y los mensuales solo si van en una masiva ────────
  const gastosFilas = (gastosProy as any[]).filter(g => porPagar(g) || porAprobar(g))
  const enLote = new Set((lotes as any[]).filter(l => l.origen_tabla === 'rendicion_mensual_gastos').map(l => l.origen_id))
  const gastos = [
    ...gastosFilas.map(g => gastoCaja(g, 'rendicion_gastos')),
    ...(mensualesSinPagar as any[]).filter(g => enLote.has(g.id)).map(g => gastoCaja(g, 'rendicion_mensual_gastos')),
  ]
  // Todo lo cargado con esos folios, pagado o no: una factura puede ir repartida.
  const folios = gastos.filter(g => g.tipo_documento === 'factura' && g.folio).map(g => g.folio!)
  const hermanos = [
    ...await porIds(folios, (l, a, b) => admin.from('rendicion_gastos').select('id, rut_emisor, folio, monto, tipo_documento').in('folio', l).order('id').range(a, b)),
    ...await porIds(folios, (l, a, b) => admin.from('rendicion_mensual_gastos').select('id, rut_emisor, folio, monto, tipo_documento').in('folio', l).order('id').range(a, b)),
  ] as any[]
  const cargado: Record<string, number> = {}
  for (const h of hermanos) {
    const k = h.tipo_documento === 'factura' ? claveFactura(h.rut_emisor, h.folio) : null
    if (k) cargado[k] = (cargado[k] ?? 0) + num(h.monto)
  }

  // ── Lo marcado como pagado después del saldo, sin movimiento del banco ──────
  const [cobradas, gastosPagados, cuotasPagadas, manualesHechos] = await Promise.all([
    todas((a, b) => admin.from('cotizaciones').select(COT_COBRAR_SELECT).gt('fecha_pago_recibido', corte).lte('fecha_pago_recibido', hoy).order('id').range(a, b)),
    todas((a, b) => admin.from('rendicion_gastos').select(GASTO_SELECT).eq('pagado', true).gt('fecha_pago', corte).lte('fecha_pago', hoy).order('id').range(a, b)),
    todas((a, b) => admin.from('gastos_fijos_cuotas').select('id, monto, fecha_pago, gasto_fijo:gastos_fijos(nombre)').eq('pagada', true).gt('fecha_pago', corte).lte('fecha_pago', hoy).order('id').range(a, b)),
    todas((a, b) => admin.from('flujo_caja_manual').select('id, descripcion, monto, tipo, fecha').eq('estado', 'realizado').gt('fecha', corte).lte('fecha', hoy).order('id').range(a, b)),
  ])

  const ids = (l: any[]) => l.map(x => x.id as string)
  const asignado: Record<string, number> = {}
  const concil = await porIds(
    [...ids(facturadas), ...ids(sinFacturar), ...ids(gastos), ...ids(cuotas), ...ids(manuales), ...ids(cobradas), ...ids(gastosPagados), ...ids(cuotasPagadas)],
    (l, a, b) => admin.from('conciliaciones').select('id, match_tabla, match_id, monto').in('match_id', l).order('id').range(a, b),
  )
  for (const c of concil as any[]) asignado[`${c.match_tabla}:${c.match_id}`] = (asignado[`${c.match_tabla}:${c.match_id}`] ?? 0) + num(c.monto)

  const facturaCompra = new Map(compras.filter(c => c.tipo === 'factura').map(c => [claveFactura(c.rut, c.folio), c]))
  const marcados: Marcado[] = []
  const marcar = (tabla: string, id: string, m: Marcado) => {
    const monto = Math.round(m.monto - (asignado[`${tabla}:${id}`] ?? 0))
    if (monto > 0) marcados.push({ ...m, monto })
  }
  const cotCedida = new Set(cedidas.map(c => c.cotizacion_id))
  for (const c of cobradas as any[]) if (!cotCedida.has(c.id)) marcar('cotizaciones', c.id, { tipo: 'entrada', fecha: c.fecha_pago_recibido, monto: calcularTotalCot(c), concepto: clienteCot(c), caja: c.con_iva ? 'empresa' : 'cultural' })
  for (const g of gastosPagados as any[]) {
    const x = gastoCaja(g, 'rendicion_gastos')
    if (x.monto <= 0) continue
    const k = claveFactura(x.rut, x.folio)
    const monto = x.tipo_documento === 'boleta' ? calcularRetencion({ monto: x.monto, tipo_documento: 'boleta', fecha: x.fecha_documento ?? g.fecha_pago }).neto
      : x.tipo_documento === 'factura' && k && facturaCompra.has(k) ? totalFacturaCompra(x.monto, x.monto, facturaCompra.get(k)!).total : x.monto
    marcar('rendicion_gastos', g.id, { tipo: 'salida', fecha: g.fecha_pago, monto, concepto: x.nombre, caja: 'empresa' })
  }
  for (const c of cuotasPagadas as any[]) marcar('gastos_fijos_cuotas', c.id, { tipo: 'salida', fecha: c.fecha_pago, monto: num(c.monto), concepto: c.gasto_fijo?.nombre ?? 'Cuota', caja: 'empresa' })
  const manualConMov = new Set((movs as any[]).filter(m => m.conciliado_tabla === 'flujo_caja_manual').map(m => m.conciliado_id))
  for (const m of manualesHechos as any[]) if (!manualConMov.has(m.id)) marcar('flujo_caja_manual', m.id, { tipo: m.tipo, fecha: m.fecha, monto: num(m.monto), concepto: m.descripcion, caja: 'empresa' })
  for (const a of ajustes) {
    if (!a.resuelto_el || a.resuelto_el <= corte || a.resuelto_el > hoy || !a.monto) continue
    marcados.push({ tipo: /^(factura|cotizacion|cedida):/.test(a.clave) ? 'entrada' : 'salida', fecha: a.resuelto_el, monto: num(a.monto), concepto: a.nota ?? a.clave, caja: 'empresa', suelto: true })
  }

  // ── Referencias OC/HES de lo que falta facturar ─────────────────────────────
  const idsSF = ids(sinFacturar)
  const [refs, exig] = await Promise.all([referenciasDe(admin, idsSF), exigenciasDe(admin, idsSF)])
  if (!refs.ok) throw new ErrorCaja(refs.error)
  if (!exig.ok) throw new ErrorCaja(exig.error)

  // ── F29: mes anterior y mes en curso ────────────────────────────────────────
  const registradas = new Set((conFolio as any[]).filter(c => c.con_iva).map(c => String(c.numero_factura).trim()))
  const f29: BaseF29[] = [sumarMeses(mesDe(hoy), -1), mesDe(hoy)].map(periodo => {
    const imp = (lado: string) => (imps as any[]).find(i => i.periodo === periodo.replace('-', '') && i.lado === lado && i.estado === 'completo')
    const completos = ['ventas', 'compras', 'bhe'].map(imp)
    const base = baseF29DesdeSii(periodo, ventas, compras, completos.map(i => i?.importado_at).filter(Boolean).sort()[0] ?? null)
    if (completos.every(Boolean)) return base
    if (!completos[0]) {
      const propias = [...facturadas, ...cobradas].filter((c: any) => c.con_iva && c.fecha_factura_emitida && mesDe(c.fecha_factura_emitida) === periodo)
      const neto = propias.reduce((t: number, c: any) => t + Math.round(calcularTotalCot(c) / 1.19), 0)
      Object.assign(base, { neto_ventas: neto, debito: Math.round(neto * 0.19) })
    }
    return { ...base, fuente: 'hilvan' as const }
  })

  const plazos: Record<string, number> = {}
  for (const p of plazosFilas as any[]) { const r = rutCruce(p.rut); if (r) plazos[r] = num(p.plazo_pago_dias) }

  const datos: DatosCaja = {
    hoy, caja, saldos, marcados, ventas, compras, gastos, cargado, asignado, f29, plazos,
    movimientos: (movs as any[]).map(m => ({ ...m, monto: num(m.monto), conciliado: !!m.conciliado })),
    facturadas: (facturadas as any[]).map(cotCaja),
    sin_facturar: (sinFacturar as any[]).map(c => ({ ...cotCaja(c), referencias: estadoReferencias(refs.valor.get(c.id) ?? [], exig.valor.get(c.id) ?? { oc: false, hes: false }) })),
    folios_registrados: [...registradas],
    lotes: (lotes as any[]).filter(l => l.lote && l.lote.estado !== 'cerrado').map(l => ({ id: l.id, lote: l.lote.nombre, fecha: l.lote.fecha, rut: l.rut, nombre: l.nombre, monto: num(l.monto), glosa: l.glosa ?? null, origen_tabla: l.origen_tabla ?? null, origen_id: l.origen_id ?? null })),
    cuotas: (cuotas as any[]).filter(c => c.gasto_fijo?.activo !== false).map(c => ({ id: c.id, credito: c.gasto_fijo?.nombre ?? 'Crédito', acreedor: c.gasto_fijo?.acreedor ?? null, numero: num(c.numero_cuota), de: c.gasto_fijo?.n_cuotas ?? null, fecha: c.fecha_vencimiento, monto: num(c.monto) })),
    manuales: (manuales as any[]).map((m): Manual => ({
      id: m.id, descripcion: m.descripcion, monto: num(m.monto), fecha: m.fecha ?? null, tipo: m.tipo, estado: m.estado, contraparte: m.contraparte ?? null, cotizacion_id: m.cotizacion_id ?? null,
      numero: m.cotizacion?.grupo?.numero_base ?? null, proyecto: m.cotizacion?.nombre ?? null, proyecto_id: m.cotizacion?.proyecto_id ?? null,
      repite_mensual: !!m.repite_mensual, repite_hasta: m.repite_hasta ?? null, nota: m.nota ?? null, dicho_por: m.dicho_por ?? null,
    })),
    ajustes: ajustes.map(a => ({ ...a, monto: a.monto === null || a.monto === undefined ? null : num(a.monto) })),
    cedidas: cedidas.map(c => ({ ...c, retencion_pendiente: num(c.retencion_pendiente) })),
    config: { ppm_tasa, previred, iusc, contador, sueldo: nomina.find(p => limpiarRut(p.rut) === RUT_SUELDO)?.monto ?? SUELDO_DEFECTO },
  }

  // ── Lo que no está en la proyección y conviene mirar ────────────────────────
  const por_revisar: PorRevisar[] = []
  if (caja === 'empresa') {
    const desde = sumarDias(hoy, -60)
    const recientes = compras.filter(c => c.tipo !== 'nota_credito' && c.fecha >= desde)
    const cargadas = new Set<string>()
    const foliosR = recientes.map(c => c.folio)
    for (const tabla of ['rendicion_gastos', 'rendicion_mensual_gastos', 'inversiones'] as const) {
      const rut = tabla === 'inversiones' ? 'rut_proveedor' : 'rut_emisor'
      for (const g of await porIds(foliosR, (l, a, b) => admin.from(tabla).select(`id, ${rut}, folio`).in('folio', l).order('id').range(a, b)) as any[]) { const k = claveFactura(g[rut], g.folio); if (k) cargadas.add(k) }
    }
    const sueltas = recientes.filter(c => { const k = claveFactura(c.rut, c.folio); return k && !cargadas.has(k) })
    if (sueltas.length) por_revisar.push({ texto: `${sueltas.length} facturas y boletas recibidas en los últimos 60 días (SII) que no están en Hilván. Pueden estar ya pagadas: no suman`, total: sueltas.reduce((t, c) => t + c.total, 0) })
    const boletas = (mensualesSinPagar as any[]).filter(g => g.tipo_documento === 'boleta' && !enLote.has(g.id))
    if (boletas.length) por_revisar.push({ texto: `${boletas.length} boletas de gastos mensuales sin marcar como pagadas. No suman hasta que entren a una transferencia masiva`, total: boletas.reduce((t, g) => t + num(g.monto), 0) })
  }
  return { datos, por_revisar }
}

export interface VistaCaja {
  hoy: string
  caja: Caja
  saldo: SaldoPartida
  items: Item[]
  avisos: string[]
  por_revisar: PorRevisar[]
  /** Los movimientos manuales tal como están guardados, para editarlos. */
  manuales: Manual[]
}

/**
 * La caja armada. `decisiones` pega a cada movimiento lo que Tomás y Natalia ya
 * resolvieron: pedirlo solo para el operador o para quien participa de la bitácora.
 */
export async function armarCaja(admin: SupabaseClient, o: { caja?: Caja; hoy?: string; decisiones: boolean }): Promise<VistaCaja> {
  const hoy = o.hoy ?? hoyEnChile()
  const caja = o.caja ?? 'empresa'
  const { datos, por_revisar } = await leerDatosCaja(admin, { caja, hoy })
  const saldo = saldoDePartida(datos)
  const { items, avisos } = armarItems(datos)
  if (o.decisiones) {
    const adjuntar = await adjuntadorDecisiones(admin)
    for (const i of items) {
      const r = adjuntar(i.relacion)
      if (r.decisiones) i.decisiones = r.decisiones
      if (r.decisiones_error && !avisos.includes(r.decisiones_error)) avisos.push(r.decisiones_error)
    }
  }
  const fuera = items.filter(i => i.tipo === 'entrada' && !i.fecha)
  if (fuera.length) avisos.push(`${fuera.length} cobro${fuera.length === 1 ? '' : 's'} por ${formatCLP(fuera.reduce((t, i) => t + i.monto, 0))} no suma${fuera.length === 1 ? '' : 'n'}: están muy atrasados, sin fecha o parecen ya cobrados. Ponles una fecha para contarlos`)
  return { hoy, caja, saldo, items, avisos: [...saldo.avisos, ...avisos], por_revisar, manuales: datos.manuales }
}
