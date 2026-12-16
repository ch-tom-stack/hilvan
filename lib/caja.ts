// lib/caja.ts
// Flujo de caja: de los datos de Hilván, el SII y el banco a una línea de tiempo.
// Todo acá es puro (sin base ni fechas del sistema) y se usa en tres partes: la
// pantalla /financiero/flujo (que además recalcula los escenarios en el
// navegador), /api/agent/caja y la proyección antigua. La base: lib/caja-io.ts.
//
// Reglas decididas por Tomás (dic-2026):
//   - La caja es Santander + la chequera BancoEstado de la empresa. La EIRL
//     cultural es otra caja.
//   - Factura de venta: fecha de emisión + plazo del cliente (30 si no tiene),
//     salvo que haya una fecha comprometida. Las cedidas a factoring no cuentan.
//   - Factura de compra: sale por el total con IVA. Boleta: sale el líquido, y la
//     retención se suma a los impuestos del mes siguiente.
//   - F29 (vence el 20) y Previred (vence el 13) salen el 13: es cuando se le
//     deposita al contador.
//   - Nada de esto mueve plata ni cambia documentos.

import { claveFactura, rutCruce } from './decisiones'
import { limpiarRut, rutsEnTexto, RUT_EMPRESA } from './pagos-masivos'
import { calcularRetencion } from './rendiciones-calc'
import { formatCLP } from './cotizaciones-calc'

// ── Constantes ───────────────────────────────────────────────────────────────

export const PLAZO_COBRO_DEFECTO = 30
export const PLAZO_PAGO_DEFECTO = 30
/** Un saldo de más de estos días se marca como desactualizado. */
export const DIAS_SALDO_VIGENTE = 3
/** Cobro atrasado: hasta 30 días se espera en una semana; más, sale del saldo. */
export const ATRASO_TOLERADO = 30
export const ESPERA_ATRASADO = 7
/** Aprobada sin OC/HES: días que se suponen hasta poder facturar. */
export const ESPERA_OC = 15
export const DIA_CONTADOR = 13
export const DIA_F29 = 20
export const DIA_SUELDO = 5
export const DIA_TARJETA = 5
export const TARJETA_DEFECTO = 758844
export const SUELDO_DEFECTO = 1467000
export const RUT_SUELDO = '18932507-K'
/** Desde este monto una entrada cuenta como "grande" en el resumen. */
export const ENTRADA_GRANDE = 1500000
/** Hasta dónde se arman los movimientos; la vista recorta a 30, 60 o 90. */
export const HORIZONTE_MAX = 365

export type Caja = 'empresa' | 'cultural'
export type Cuenta = 'santander' | 'bancoestado' | 'eirl_cultural'
export const CUENTAS: Record<Cuenta, { nombre: string; caja: Caja }> = {
  santander: { nombre: 'Santander', caja: 'empresa' },
  bancoestado: { nombre: 'Chequera BancoEstado', caja: 'empresa' },
  eirl_cultural: { nombre: 'Chequera EIRL cultural', caja: 'cultural' },
}
export const ESTADOS = ['confirmado', 'estimado', 'por_confirmar'] as const
export type Estado = (typeof ESTADOS)[number]
export const ETIQUETA_ESTADO: Record<Estado, string> = { confirmado: 'Confirmado', estimado: 'Estimado', por_confirmar: 'Por confirmar' }

export type Categoria =
  | 'factura' | 'por_facturar' | 'sin_oc' | 'factoring' | 'gasto' | 'boleta' | 'lote'
  | 'cuota' | 'sueldo' | 'tarjeta' | 'contador' | 'previred' | 'f29' | 'iva_futuro' | 'manual'
export const ETIQUETA_CATEGORIA: Record<Categoria, string> = {
  factura: 'Factura por cobrar',
  por_facturar: 'Con OC y HES, sin facturar',
  sin_oc: 'Aprobada, falta OC o HES',
  factoring: 'Retención de factoring',
  gasto: 'Gasto de proyecto',
  boleta: 'Boleta de honorarios (líquido)',
  lote: 'Transferencia masiva',
  cuota: 'Cuota de crédito',
  sueldo: 'Sueldo',
  tarjeta: 'Tarjeta de crédito',
  contador: 'Contador',
  previred: 'Previred',
  f29: 'Impuestos (F29)',
  iva_futuro: 'IVA y PPM por facturar',
  manual: 'Manual',
}
/** Claves que se repiten todos los meses: en ellas se puede reemplazar el monto. */
export const RECURRENTES = ['sueldo', 'tarjeta', 'contador', 'previred', 'f29'] as const
export type Recurrente = (typeof RECURRENTES)[number]

// ── Fechas (texto AAAA-MM-DD, sin zona horaria) ──────────────────────────────

const utc = (f: string) => Date.parse(`${f}T12:00:00Z`)
export function fechaOk(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const t = utc(s)
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s
}
export const sumarDias = (f: string, n: number) => new Date(utc(f) + n * 86400000).toISOString().slice(0, 10)
export const diasEntre = (a: string, b: string) => Math.round((utc(b) - utc(a)) / 86400000)
export const mesDe = (f: string) => f.slice(0, 7)
export function sumarMeses(mes: string, n: number): string {
  const [y, m] = mes.split('-').map(Number)
  const t = y * 12 + (m - 1) + n
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`
}
/** Día del mes, recortado al último (31 en febrero → 28 o 29). */
export function diaDelMes(mes: string, dia: number): string {
  const ultimo = Number(sumarDias(`${sumarMeses(mes, 1)}-01`, -1).slice(8))
  return `${mes}-${String(Math.min(dia, ultimo)).padStart(2, '0')}`
}
/** Lunes de la semana de una fecha. */
export const lunesDe = (f: string) => sumarDias(f, -((new Date(utc(f)).getUTCDay() + 6) % 7))

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']
export const nombreMes = (mes: string) => `${MESES[Number(mes.slice(5, 7)) - 1]} ${mes.slice(0, 4)}`
export const fechaLarga = (f: string) => `${Number(f.slice(8))} de ${MESES[Number(f.slice(5, 7)) - 1]}`

// ── Datos de entrada ─────────────────────────────────────────────────────────

export interface SaldoBancario { id?: string; cuenta: Cuenta; fecha: string; saldo: number; origen: 'cartola' | 'declarado'; nota?: string | null; dicho_por?: string | null }
export interface MovBanco { id: string; fecha: string; tipo: 'cargo' | 'abono'; monto: number; fuente: string | null; descripcion: string | null; conciliado: boolean }
export interface Ajuste { clave: string; fecha: string | null; monto: number | null; estado: Estado | null; resuelto_el: string | null; nota: string | null; dicho_por: string | null }
export interface Cedida {
  id: string; rut: string; folio: string; cesionario: string; retencion_pendiente: number; retencion_fecha: string | null
  retencion_recibida_el: string | null; cotizacion_id: string | null; nota: string | null; dicho_por: string | null
}
/** Factura o nota de crédito emitida por la empresa, del SII. */
export interface Venta { folio: string; rut: string | null; nombre: string | null; fecha: string; total: number; neto: number; iva: number; nc: boolean; ref: string | null }
/** Documento recibido, del SII. */
export interface Compra { folio: string; rut: string | null; fecha: string; total: number; neto: number; iva: number; tipo: 'factura' | 'exenta' | 'nota_credito' | 'boleta'; ref: string | null }
export interface CotCaja {
  id: string; numero: string | null; nombre: string; cliente: string; rut: string | null; con_iva: boolean; total: number
  folio: string | null; fecha_factura: string | null; proyecto_id: string | null; clientes: (string | null)[]
  /** Solo sin facturar: si la OC y la HES que pide el cliente están confirmadas. */
  referencias?: { oc: string; hes: string }
}
export interface GastoCaja {
  id: string; tabla: 'rendicion_gastos' | 'rendicion_mensual_gastos'; monto: number; tipo_documento: string | null; folio: string | null
  rut: string | null; nombre: string; descripcion: string | null; fecha_documento: string | null; creado: string
  /** Externo enviado pero aún no aprobado. */
  por_aprobar: boolean
  cotizacion_id: string | null; numero: string | null; proyecto: string | null; proyecto_id: string | null
}
export interface LoteItem { id: string; lote: string; fecha: string; rut: string; nombre: string; monto: number; glosa: string | null; origen_tabla: string | null; origen_id: string | null }
export interface CuotaCaja { id: string; credito: string; acreedor: string | null; numero: number; de: number | null; fecha: string; monto: number }
export interface Manual {
  id: string; descripcion: string; monto: number; fecha: string | null; tipo: 'entrada' | 'salida'; estado: Estado; contraparte: string | null
  cotizacion_id: string | null; numero: string | null; proyecto: string | null; proyecto_id: string | null
  repite_mensual: boolean; repite_hasta: string | null; nota: string | null; dicho_por: string | null
}
/** Algo marcado como pagado o cobrado en Hilván sin su movimiento del banco. */
export interface Marcado {
  tipo: 'entrada' | 'salida'; fecha: string; monto: number; concepto: string; caja: Caja
  /** Marcado a mano en la caja: su movimiento puede estar ya conciliado con otra cosa. */
  suelto?: boolean
}
export interface BaseF29 { periodo: string; fuente: 'sii' | 'hilvan'; debito: number; credito: number; neto_ventas: number; retencion: number; importado: string | null }

export interface DatosCaja {
  hoy: string
  caja: Caja
  saldos: SaldoBancario[]
  movimientos: MovBanco[]
  marcados: Marcado[]
  /** Facturadas sin pago. */
  facturadas: CotCaja[]
  /** Aprobadas o en producción sin factura. */
  sin_facturar: CotCaja[]
  /** Folios ya registrados en cotizaciones (pagadas o no). */
  folios_registrados: string[]
  ventas: Venta[]
  compras: Compra[]
  gastos: GastoCaja[]
  /** RUT|folio → suma de lo cargado en Hilván para esa factura (una factura puede ir en varios gastos). */
  cargado: Record<string, number>
  lotes: LoteItem[]
  cuotas: CuotaCaja[]
  manuales: Manual[]
  ajustes: Ajuste[]
  cedidas: Cedida[]
  /** RUT → días de pago. */
  plazos: Record<string, number>
  /** tabla:id → ya conciliado (pagos parciales). */
  asignado: Record<string, number>
  f29: BaseF29[]
  config: { ppm_tasa: number; previred: number; iusc: number; contador: number; sueldo: number }
}

// ── Salida ───────────────────────────────────────────────────────────────────

export interface Item {
  clave: string
  /** Todas las claves por las que se puede ajustar (la factura y su cotización). */
  claves: string[]
  tipo: 'entrada' | 'salida'
  categoria: Categoria
  concepto: string
  contraparte: string | null
  documento: string | null
  numero: string | null
  proyecto: string | null
  monto: number
  /** Null = no suma: está atrasada hace más de un mes o no tiene fecha. */
  fecha: string | null
  estado: Estado
  /** De dónde sale la fecha, en palabras. */
  motivo: string
  nota: string | null
  dicho_por: string | null
  avisos: string[]
  detalle: { concepto: string; monto: number }[]
  /** Solo existe si esta otra existe (el IVA de una factura que aún no se emite). */
  depende_de: string | null
  recurrente: Recurrente | null
  /** Para cruzar con la bitácora de decisiones. No se muestra. */
  relacion: { numeros: (string | null)[]; proyectos: (string | null)[]; clientes: (string | null)[]; facturas: (string | null)[]; gastos: string[]; ruts: (string | null)[] }
  decisiones?: { id: string; tema: string; decision?: string; fecha?: string; sobre?: string }[]
}

export interface SaldoCuenta {
  cuenta: Cuenta
  nombre: string
  /** Null si nunca se ha informado un saldo. */
  conocido: number | null
  fecha: string | null
  origen: 'cartola' | 'declarado' | null
  dicho_por: string | null
  dias: number | null
  desactualizado: boolean
  movimientos: { n: number; monto: number }
  marcados: { n: number; monto: number }
  saldo: number | null
}
export interface SaldoPartida {
  saldo: number
  /** Falta el saldo de alguna cuenta: el total está incompleto. */
  incompleto: boolean
  desactualizado: boolean
  /** La fecha del saldo conocido más viejo. */
  fecha: string | null
  cuentas: SaldoCuenta[]
  avisos: string[]
}

// ── Saldo de partida ─────────────────────────────────────────────────────────

/** A qué cuenta pertenece un movimiento según su fuente. Null = tarjeta o desconocida. */
export function cuentaDeFuente(fuente: string | null | undefined): Cuenta | null {
  const f = String(fuente ?? '').toLowerCase()
  if (!f || f.includes('tarjeta')) return null
  if (f.includes('eirl')) return 'eirl_cultural'
  if (f.replace(/\s/g, '').includes('bancoestado')) return 'bancoestado'
  return f.includes('corriente') || f.includes('santander') ? 'santander' : null
}

const firmado = (m: { tipo: string; monto: number }) => (m.tipo === 'abono' || m.tipo === 'entrada' ? m.monto : -m.monto)

/**
 * Último saldo conocido de cada cuenta, puesto al día con lo que se sabe que pasó
 * después: los movimientos del banco y lo marcado como pagado sin su movimiento.
 * Un traspaso entre cuentas propias cuya otra punta no se ha importado no se resta.
 */
export function saldoDePartida(d: Pick<DatosCaja, 'hoy' | 'caja' | 'saldos' | 'movimientos' | 'marcados'>): SaldoPartida {
  const cuentas = (Object.keys(CUENTAS) as Cuenta[]).filter(c => CUENTAS[c].caja === d.caja)
  const conocido = new Map<Cuenta, SaldoBancario>()
  for (const s of d.saldos) {
    if (s.fecha > d.hoy) continue
    const a = conocido.get(s.cuenta)
    if (!a || s.fecha > a.fecha || (s.fecha === a.fecha && s.origen === 'cartola')) conocido.set(s.cuenta, s)
  }
  const avisos: string[] = []
  const propio = (m: MovBanco) => rutsEnTexto(m.descripcion).includes(limpiarRut(RUT_EMPRESA))
  let enTransito = 0
  const salida = cuentas.map((cuenta): SaldoCuenta => {
    const s = conocido.get(cuenta)
    const base = { cuenta, nombre: CUENTAS[cuenta].nombre }
    if (!s) {
      avisos.push(`Falta el saldo de ${CUENTAS[cuenta].nombre}: el total no lo incluye`)
      return { ...base, conocido: null, fecha: null, origen: null, dicho_por: null, dias: null, desactualizado: true, movimientos: { n: 0, monto: 0 }, marcados: { n: 0, monto: 0 }, saldo: null }
    }
    const posteriores = d.movimientos.filter(m => cuentaDeFuente(m.fuente) === cuenta && m.fecha > s.fecha && m.fecha <= d.hoy).filter(m => {
      if (!propio(m)) return true
      const otra = cuentas.find(c => c !== cuenta)
      const saldoOtra = otra ? conocido.get(otra) : undefined
      if (!otra || !saldoOtra || m.fecha <= saldoOtra.fecha) return true
      const punta = d.movimientos.some(x => cuentaDeFuente(x.fuente) === otra && x.tipo !== m.tipo && x.monto === m.monto && Math.abs(diasEntre(x.fecha, m.fecha)) <= 3)
      if (!punta) enTransito += m.monto
      return punta
    })
    // Lo marcado como pagado sin movimiento se asigna a la cuenta principal de la
    // caja, salvo que ya haya un movimiento igual sin conciliar (sería el mismo).
    const marcados: Marcado[] = []
    if (cuenta === cuentas[0]) {
      const libres = d.movimientos.filter(m => cuentaDeFuente(m.fuente) !== null)
      for (const x of d.marcados) {
        if (x.caja !== d.caja || x.fecha <= s.fecha || x.fecha > d.hoy) continue
        const i = libres.findIndex(m => (x.suelto || !m.conciliado) && (m.tipo === 'abono') === (x.tipo === 'entrada') && m.monto === x.monto && Math.abs(diasEntre(m.fecha, x.fecha)) <= 5)
        if (i >= 0) libres.splice(i, 1)
        else marcados.push(x)
      }
    }
    const movs = { n: posteriores.length, monto: posteriores.reduce((t, m) => t + firmado(m), 0) }
    const marc = { n: marcados.length, monto: marcados.reduce((t, m) => t + firmado(m), 0) }
    const dias = diasEntre(s.fecha, d.hoy)
    return {
      ...base, conocido: s.saldo, fecha: s.fecha, origen: s.origen, dicho_por: s.dicho_por ?? null, dias,
      desactualizado: dias > DIAS_SALDO_VIGENTE, movimientos: movs, marcados: marc, saldo: s.saldo + movs.monto + marc.monto,
    }
  })
  for (const c of salida) if (c.desactualizado && c.fecha) avisos.push(`El saldo de ${c.nombre} es del ${fechaLarga(c.fecha)} (${c.dias} días): está ajustado con lo que Hilván sabe que pasó después`)
  if (enTransito) avisos.push(`Hay ${formatCLP(enTransito)} en traspasos entre cuentas propias que aún no aparecen en la otra cuenta: no se restaron`)
  const fechas = salida.map(c => c.fecha).filter((f): f is string => !!f).sort()
  return {
    saldo: salida.reduce((t, c) => t + (c.saldo ?? 0), 0),
    incompleto: salida.some(c => c.saldo === null),
    desactualizado: salida.some(c => c.desactualizado),
    fecha: fechas[0] ?? null,
    cuentas: salida,
    avisos,
  }
}

// ── Montos ───────────────────────────────────────────────────────────────────

const cerca = (a: number, b: number) => Math.abs(a - b) <= Math.max(2, Math.abs(b) * 0.01)

/**
 * Lo que realmente sale del banco por una factura de compra. En los proyectos se
 * cargan por el neto, pero no todas: manda el total del SII. Si una factura está
 * repartida en varios gastos, cada uno lleva su parte.
 *   cargado = suma de lo cargado en Hilván con el mismo RUT y folio.
 */
export function totalFacturaCompra(monto: number, cargado: number, sii: { neto: number; total: number } | null): { total: number; aviso: string | null; estimado: boolean } {
  if (sii && sii.total > 0) {
    if (cerca(cargado, sii.total) || sii.neto <= 0) return { total: Math.round(monto), aviso: null, estimado: false }
    if (cerca(cargado, sii.neto)) return { total: Math.round((monto * sii.total) / sii.neto), aviso: null, estimado: false }
    const esNeto = cargado < sii.neto
    return {
      total: Math.round(esNeto ? (monto * sii.total) / sii.neto : monto),
      aviso: `En Hilván hay ${formatCLP(cargado)} y la factura del SII es de ${formatCLP(sii.total)} (neto ${formatCLP(sii.neto)})`,
      estimado: true,
    }
  }
  return { total: Math.round(monto * 1.19), aviso: 'Sin la factura del SII: se sumó el IVA al monto cargado', estimado: true }
}

/** IVA, PPM, retenciones e impuesto único de un mes. El IVA a favor no se descuenta. */
export function calcularF29(b: BaseF29 | null, extra: { retenciones: number; iusc: number; ppm_tasa: number }) {
  const iva = Math.max(0, Math.round((b?.debito ?? 0) - (b?.credito ?? 0)))
  const ppm = Math.round(Math.max(0, b?.neto_ventas ?? 0) * extra.ppm_tasa)
  const retencion = Math.round((b?.retencion ?? 0) + extra.retenciones)
  const detalle = [
    { concepto: 'IVA', monto: iva },
    { concepto: 'PPM', monto: ppm },
    { concepto: 'Retención de boletas', monto: retencion },
    { concepto: 'Impuesto único', monto: Math.round(extra.iusc) },
  ].filter(x => x.monto > 0)
  return { total: detalle.reduce((t, x) => t + x.monto, 0), detalle }
}

/** Suma de los documentos del SII de un mes. */
export function baseF29DesdeSii(periodo: string, ventas: Venta[], compras: Compra[], importado: string | null): BaseF29 {
  const s = (nc: boolean) => (nc ? -1 : 1)
  const v = ventas.filter(x => mesDe(x.fecha) === periodo)
  const c = compras.filter(x => mesDe(x.fecha) === periodo)
  return {
    periodo, fuente: 'sii', importado,
    debito: v.reduce((t, x) => t + s(x.nc) * x.iva, 0),
    neto_ventas: v.reduce((t, x) => t + s(x.nc) * (x.total - x.iva), 0),
    credito: c.filter(x => x.tipo !== 'boleta').reduce((t, x) => t + s(x.tipo === 'nota_credito') * x.iva, 0),
    retencion: c.filter(x => x.tipo === 'boleta').reduce((t, x) => t + calcularRetencion({ monto: x.total, tipo_documento: 'boleta', fecha: x.fecha }).retencion, 0),
  }
}

// ── Movimientos futuros ──────────────────────────────────────────────────────

export interface Armado { items: Item[]; avisos: string[] }

const VACIA = (): Item['relacion'] => ({ numeros: [], proyectos: [], clientes: [], facturas: [], gastos: [], ruts: [] })

/** Arma todo lo que se espera que entre y salga, cada cosa con su fecha y estado. */
export function armarItems(d: DatosCaja): Armado {
  const { hoy } = d
  const items: Item[] = []
  const avisos: string[] = []
  const limite = sumarDias(hoy, HORIZONTE_MAX)
  const ajustes = new Map(d.ajustes.map(a => [a.clave, a]))
  const ajusteDe = (claves: string[]) => claves.map(c => ajustes.get(c)).find(Boolean) ?? null
  const empresa = d.caja === 'empresa'

  type Nuevo = Pick<Item, 'clave' | 'tipo' | 'categoria' | 'concepto' | 'monto'> & Partial<Item> & { base: string | null; baseMotivo: string; defecto: Estado }
  function agregar(n: Nuevo) {
    const { base, baseMotivo, defecto, ...resto } = n
    const claves = n.claves ?? [n.clave]
    const a = ajusteDe(claves)
    if (a?.resuelto_el) return
    if (n.monto <= 0) return
    let fecha = a?.fecha ?? base
    let estado: Estado = a?.estado ?? (a?.fecha ? 'confirmado' : defecto)
    let motivo = a?.fecha ? `Comprometida${a.dicho_por ? ` (${a.dicho_por})` : ''}` : baseMotivo
    if (fecha && fecha < hoy) {
      const atraso = diasEntre(fecha, hoy)
      if (n.tipo === 'salida') {
        motivo = `Venció el ${fechaLarga(fecha)}: se cuenta hoy`
        fecha = hoy
      } else if (atraso <= ATRASO_TOLERADO) {
        motivo = `Atrasada ${atraso} día${atraso === 1 ? '' : 's'}: se espera en una semana`
        fecha = sumarDias(hoy, ESPERA_ATRASADO)
        estado = 'por_confirmar'
      } else {
        motivo = `Atrasada ${atraso} días: no suma hasta tener una fecha`
        fecha = null
        estado = 'por_confirmar'
      }
    }
    items.push({
      contraparte: null, documento: null, numero: null, proyecto: null, avisos: [], detalle: [], depende_de: null, recurrente: null, relacion: VACIA(),
      ...resto, claves, fecha, estado, motivo, nota: a?.nota ?? n.nota ?? null, dicho_por: a?.dicho_por ?? n.dicho_por ?? null,
    })
  }

  // ── Entradas ───────────────────────────────────────────────────────────────
  const claveFac = (rut: string | null, folio: string | null) => { const c = claveFactura(rut, folio); return c ? `factura:${c}` : null }
  const cedidas = new Set(d.cedidas.map(c => claveFac(c.rut, c.folio)))
  const cotCedida = new Set(d.cedidas.map(c => c.cotizacion_id).filter(Boolean))
  const notas = new Map<string, number>()
  for (const v of d.ventas) if (v.nc && v.ref) notas.set(v.ref, (notas.get(v.ref) ?? 0) + v.total)
  const facturasSii = d.ventas.filter(v => !v.nc)
  const registrados = new Set(d.folios_registrados.map(f => f.trim()))
  const plazoDe = (rut: string | null) => { const r = rutCruce(rut); return r ? d.plazos[r] ?? null : null }
  const abonoIgual = (monto: number, desde: string) => d.movimientos.find(m => m.tipo === 'abono' && !m.conciliado && cuentaDeFuente(m.fuente) && m.monto === monto && m.fecha >= desde)

  const factura = (o: { cot: CotCaja | null; venta: Venta | null; folio: string | null; fecha: string; avisos?: string[] }) => {
    const rut = o.venta?.rut ?? o.cot?.rut ?? null
    const cf = claveFac(rut, o.folio)
    if ((cf && cedidas.has(cf)) || (o.cot && cotCedida.has(o.cot.id))) return
    const asignado = o.cot ? d.asignado[`cotizaciones:${o.cot.id}`] ?? 0 : 0
    const bruto = o.venta ? o.venta.total - (notas.get(o.venta.folio) ?? 0) : o.cot!.total
    const monto = Math.round(bruto - asignado)
    const propio = plazoDe(rut)
    const dias = propio ?? PLAZO_COBRO_DEFECTO
    const avs = [...(o.avisos ?? [])]
    if (asignado) avs.push(`Ya pagaron ${formatCLP(asignado)}: se espera el resto`)
    if (o.cot && o.venta && !cerca(o.cot.total, o.venta.total)) avs.push(`La cotización suma ${formatCLP(o.cot.total)} y la factura del SII ${formatCLP(o.venta.total)}: se usa la factura`)
    const abono = abonoIgual(monto, o.fecha)
    if (abono) avs.push(`Posible pago: entró un abono de ${formatCLP(monto)} el ${fechaLarga(abono.fecha)}. Concílialo para que salga de acá`)
    const claves = [cf, o.cot ? `cotizacion:${o.cot.id}` : null].filter((x): x is string => !!x)
    if (!claves.length) claves.push(`factura:${o.folio}`)
    // Una factura que no está en Hilván y ya tiene un abono igual se da por cobrada.
    const cobrada = !o.cot && !!abono
    agregar({
      clave: claves[0], claves, tipo: 'entrada', categoria: 'factura', monto,
      concepto: o.cot ? `${o.cot.cliente} — ${o.cot.nombre}` : o.venta?.nombre ?? 'Factura', contraparte: o.cot?.cliente ?? o.venta?.nombre ?? null,
      documento: o.folio ? `Factura ${o.folio}` : 'Factura sin número', numero: o.cot?.numero ?? null, proyecto: o.cot?.nombre ?? null,
      base: cobrada ? null : sumarDias(o.fecha, dias), defecto: cobrada ? 'por_confirmar' : 'estimado',
      baseMotivo: cobrada ? 'Parece cobrada: no suma' : `${dias} días desde la factura${propio === null ? ' (plazo general)' : ''}`, avisos: avs,
      relacion: { ...VACIA(), numeros: [o.cot?.numero ?? null], proyectos: [o.cot?.proyecto_id ?? null], clientes: o.cot?.clientes ?? [], facturas: [claveFactura(RUT_EMPRESA, o.folio)], ruts: [rut] },
    })
  }

  const deCaja = (c: CotCaja) => c.con_iva === empresa
  const usadas = new Set<string>()
  for (const c of d.facturadas) {
    if (!deCaja(c)) continue
    const folio = c.folio?.trim() || null
    const venta = c.con_iva && folio ? facturasSii.find(v => v.folio === folio && (!c.rut || !v.rut || limpiarRut(v.rut) === limpiarRut(c.rut))) ?? facturasSii.find(v => v.folio === folio) ?? null : null
    if (venta) usadas.add(venta.folio)
    factura({ cot: c, venta, folio, fecha: venta?.fecha ?? c.fecha_factura! })
  }

  for (const c of d.sin_facturar) {
    if (!deCaja(c) || cotCedida.has(c.id)) continue
    // ¿Ya se facturó y solo falta registrarlo? Mismo RUT y mismo monto en el SII.
    const ya = c.con_iva ? facturasSii.find(v => !registrados.has(v.folio) && !usadas.has(v.folio) && !cedidas.has(claveFac(v.rut, v.folio)) && limpiarRut(v.rut) !== '' && limpiarRut(v.rut) === limpiarRut(c.rut) && cerca(c.total, v.total)) : undefined
    if (ya) {
      usadas.add(ya.folio)
      factura({ cot: c, venta: ya, folio: ya.folio, fecha: ya.fecha, avisos: [`Parece ya facturada con la ${ya.folio}: falta registrarla en la cotización`] })
      continue
    }
    const r = c.referencias ?? { oc: 'no_aplica', hes: 'no_aplica' }
    const ok = (x: string) => x === 'confirmada' || x === 'no_aplica'
    const lista = ok(r.oc) && ok(r.hes) && (r.oc === 'confirmada' || r.hes === 'confirmada')
    const propio = plazoDe(c.rut)
    const dias = propio ?? PLAZO_COBRO_DEFECTO
    const emision = sumarDias(hoy, lista ? 0 : ESPERA_OC)
    const clave = `cotizacion:${c.id}`
    const asignado = d.asignado[`cotizaciones:${c.id}`] ?? 0
    const relacion = { ...VACIA(), numeros: [c.numero], proyectos: [c.proyecto_id], clientes: c.clientes, ruts: [c.rut] }
    agregar({
      clave, tipo: 'entrada', categoria: lista ? 'por_facturar' : 'sin_oc', monto: Math.round(c.total - asignado), concepto: `${c.cliente} — ${c.nombre}`,
      contraparte: c.cliente, documento: null, numero: c.numero, proyecto: c.nombre, base: sumarDias(emision, dias), defecto: 'por_confirmar',
      baseMotivo: lista ? `Si se factura hoy, a ${dias} días` : `Sin facturar: ${ESPERA_OC} días para la OC o HES y ${dias} de pago`, relacion,
      avisos: asignado ? [`Ya pagaron ${formatCLP(asignado)}: se espera el resto`] : [],
    })
    if (c.con_iva) {
      const neto = Math.round(c.total / 1.19)
      const iva = c.total - neto
      const ppm = Math.round(neto * d.config.ppm_tasa)
      agregar({
        clave: `iva:${clave}`, tipo: 'salida', categoria: 'iva_futuro', monto: iva + ppm, concepto: `IVA y PPM de ${c.numero ?? c.nombre}`, contraparte: 'SII',
        numero: c.numero, proyecto: c.nombre, base: diaDelMes(sumarMeses(mesDe(emision), 1), DIA_CONTADOR), defecto: 'por_confirmar', depende_de: clave,
        baseMotivo: 'Mes siguiente a la factura', detalle: [{ concepto: 'IVA', monto: iva }, { concepto: 'PPM', monto: ppm }], relacion,
      })
    }
  }

  if (empresa) {
    // Emitidas según el SII que no están en ninguna cotización.
    for (const v of facturasSii) {
      if (registrados.has(v.folio) || usadas.has(v.folio)) continue
      const cf = claveFac(v.rut, v.folio)
      if (diasEntre(v.fecha, hoy) > 60 && !(cf && ajustes.has(cf))) continue
      factura({ cot: null, venta: v, folio: v.folio, fecha: v.fecha, avisos: ['No está en ninguna cotización de Hilván'] })
    }
    for (const c of d.cedidas) {
      if (!c.retencion_pendiente || c.retencion_recibida_el) continue
      agregar({
        clave: `cedida:${c.id}`, tipo: 'entrada', categoria: 'factoring', monto: c.retencion_pendiente, concepto: `${c.cesionario} — retención de la factura ${c.folio}`,
        contraparte: c.cesionario, documento: `Factura ${c.folio}`, base: c.retencion_fecha, defecto: 'por_confirmar',
        baseMotivo: c.retencion_fecha ? 'Fecha informada por el factoring' : 'Sin fecha: no suma hasta tenerla', nota: c.nota, dicho_por: c.dicho_por,
        relacion: { ...VACIA(), facturas: [claveFactura(RUT_EMPRESA, c.folio)] },
      })
    }

    // ── Gastos ───────────────────────────────────────────────────────────────
    const compras = new Map<string, Compra>()
    const ncCompras = new Map<string, number>()
    const boletasSii = new Set<string>()
    for (const c of d.compras) {
      const k = claveFactura(c.rut, c.folio)
      if (!k) continue
      if (c.tipo === 'boleta') boletasSii.add(k)
      else if (c.tipo === 'nota_credito') { const r = claveFactura(c.rut, c.ref); if (r) ncCompras.set(r, (ncCompras.get(r) ?? 0) + c.total) }
      else compras.set(k, c)
    }
    const lotePorGasto = new Map(d.lotes.filter(l => l.origen_id).map(l => [l.origen_id!, l]))
    const retenciones = new Map<string, number>()
    for (const g of d.gastos) {
      if (g.monto < 0) {
        const sii = claveFactura(g.rut, g.folio)
        if (!sii || !d.compras.some(c => c.tipo === 'nota_credito' && claveFactura(c.rut, c.folio) === sii)) avisos.push(`Nota de crédito de ${g.nombre} por ${formatCLP(-g.monto)} sin cruzar con su factura`)
        continue
      }
      const k = claveFactura(g.rut, g.folio)
      const avs: string[] = []
      let monto = g.monto
      let dudoso = false
      const detalle: Item['detalle'] = []
      const doc = g.fecha_documento ?? g.creado
      const lote = lotePorGasto.get(g.id)
      const salidaBase = lote?.fecha ?? sumarDias(doc, PLAZO_PAGO_DEFECTO)
      const clave = `${g.tabla === 'rendicion_gastos' ? 'gasto' : 'mensual'}:${g.id}`
      const a = ajustes.get(clave)
      if (a?.resuelto_el) continue
      if (g.tipo_documento === 'boleta') {
        const r = calcularRetencion({ monto: g.monto, tipo_documento: 'boleta', fecha: g.fecha_documento ?? hoy })
        monto = r.neto
        detalle.push({ concepto: 'Bruto', monto: r.bruto }, { concepto: 'Retención (va en el F29)', monto: -r.retencion })
        if (!(k && boletasSii.has(k))) {
          const pago = a?.fecha ?? salidaBase
          const mes = mesDe(g.fecha_documento ?? (pago < hoy ? hoy : pago))
          retenciones.set(mes, (retenciones.get(mes) ?? 0) + r.retencion)
        }
      } else if (g.tipo_documento === 'factura' && rutCruce(g.rut)) {
        const sii = k ? compras.get(k) ?? null : null
        const t = totalFacturaCompra(g.monto, (k && d.cargado[k]) || g.monto, sii)
        monto = t.total
        dudoso = t.estimado
        if (t.aviso) avs.push(t.aviso)
        const nc = k ? ncCompras.get(k) ?? 0 : 0
        if (nc && sii) {
          monto = Math.round(monto * Math.max(0, 1 - nc / sii.total))
          avs.push(`Descontada una nota de crédito de ${formatCLP(nc)}`)
        }
      }
      const pagado = d.asignado[`${g.tabla}:${g.id}`] ?? 0
      if (pagado) { avs.push(`Ya se pagaron ${formatCLP(pagado)}: queda el resto`); monto -= pagado }
      monto = Math.round(monto)
      const rut = limpiarRut(g.rut)
      const cargo = d.movimientos.find(m => m.tipo === 'cargo' && !m.conciliado && m.monto === monto && m.fecha >= doc && rut && rutsEnTexto(m.descripcion).includes(rut))
      if (cargo) avs.push(`Posible pago: hay un cargo igual a ${g.nombre} el ${fechaLarga(cargo.fecha)}. Concílialo para que salga de acá`)
      agregar({
        clave, tipo: 'salida', categoria: g.tipo_documento === 'boleta' ? 'boleta' : 'gasto', monto, concepto: g.descripcion ? `${g.nombre} — ${g.descripcion}` : g.nombre,
        contraparte: g.nombre, documento: g.folio ? `${g.tipo_documento === 'boleta' ? 'Boleta' : g.tipo_documento === 'factura' || g.tipo_documento === 'exenta' ? 'Factura' : 'Documento'} ${g.folio}` : null,
        numero: g.numero, proyecto: g.proyecto, base: salidaBase, defecto: g.por_aprobar ? 'por_confirmar' : dudoso || !g.fecha_documento ? 'estimado' : 'confirmado',
        baseMotivo: lote ? `En la transferencia masiva "${lote.lote}"` : `${PLAZO_PAGO_DEFECTO} días desde ${g.fecha_documento ? 'el documento' : 'que se cargó'}`, avisos: avs, detalle,
        relacion: { ...VACIA(), numeros: [g.numero], proyectos: [g.proyecto_id], gastos: [g.id], ruts: [g.rut], facturas: [k] },
      })
    }

    // Transferencias masivas que no vienen de un gasto ya contado.
    const contados = new Set(d.gastos.map(g => g.id))
    const sueldoEnLote = new Map<string, LoteItem>()
    for (const l of d.lotes) {
      if (l.origen_id && contados.has(l.origen_id)) continue
      if (l.origen_tabla === 'nomina' && limpiarRut(l.rut) === RUT_SUELDO) { sueldoEnLote.set(mesDe(l.fecha), l); continue }
      agregar({
        clave: `lote:${l.id}`, tipo: 'salida', categoria: 'lote', monto: l.monto, concepto: l.glosa ? `${l.nombre} — ${l.glosa}` : l.nombre, contraparte: l.nombre,
        base: l.fecha, defecto: 'confirmado', baseMotivo: `En la transferencia masiva "${l.lote}"`, relacion: { ...VACIA(), ruts: [l.rut] },
      })
    }

    // ── Cuotas ───────────────────────────────────────────────────────────────
    // Se descuentan solas (PAC): las que vencieron hasta la fecha del saldo ya
    // están adentro del saldo aunque nadie las haya marcado como pagadas.
    const corte = d.saldos.filter(s => s.cuenta === 'santander' && s.fecha <= hoy).map(s => s.fecha).sort().at(-1) ?? sumarDias(hoy, -1)
    let supuestas = 0
    for (const c of d.cuotas) {
      const clave = `cuota:${c.id}`
      if (c.fecha <= corte && !ajustes.get(clave)?.fecha) { supuestas++; continue }
      const monto = c.monto - (d.asignado[`gastos_fijos_cuotas:${c.id}`] ?? 0)
      const cargo = d.movimientos.find(m => m.tipo === 'cargo' && !m.conciliado && m.monto === monto && Math.abs(diasEntre(m.fecha, c.fecha)) <= 7)
      agregar({
        clave, tipo: 'salida', categoria: 'cuota', monto, concepto: `${c.credito} — cuota ${c.numero}${c.de ? ` de ${c.de}` : ''}`, contraparte: c.acreedor, base: c.fecha,
        defecto: 'confirmado', baseMotivo: 'Vencimiento de la cuota', avisos: cargo ? [`Posible pago: hay un cargo igual el ${fechaLarga(cargo.fecha)}`] : [],
      })
    }
    if (supuestas) avisos.push(`${supuestas} cuota${supuestas === 1 ? '' : 's'} de crédito vencida${supuestas === 1 ? '' : 's'} figura${supuestas === 1 ? '' : 'n'} sin pagar en Hilván; se supone que ya se cargaron al banco. Márcalas como pagadas en Créditos`)

    // ── Lo que se repite todos los meses ─────────────────────────────────────
    const recurrente = (r: Recurrente, periodo: string, vence: string, monto: number, o: { concepto: string; contraparte: string | null; motivo: string; detalle?: Item['detalle']; avisos?: string[] }) => {
      const clave = `${r}:${periodo}`
      const a = ajustes.get(clave)
      const general = ajustes.get(r)
      // Los de meses anteriores se dan por pagados, salvo que alguien les puso fecha.
      const tope = r === 'f29' ? diaDelMes(mesDe(vence), DIA_F29) : vence
      if (!a?.fecha && tope < hoy) return
      const valor = a?.monto ?? general?.monto ?? monto
      agregar({
        clave, tipo: 'salida', categoria: r, recurrente: r, monto: valor, concepto: o.concepto, contraparte: o.contraparte, base: vence, defecto: 'estimado',
        baseMotivo: o.motivo, detalle: a?.monto == null && general?.monto == null ? o.detalle ?? [] : [], nota: general?.nota ?? null, dicho_por: general?.dicho_por ?? null,
        avisos: [...(o.avisos ?? []), ...(vence < hoy && !a?.fecha ? ['Si ya se depositó, márcalo como pagado'] : [])],
      })
    }
    const ultimo = mesDe(limite)
    for (let mes = mesDe(hoy); mes <= ultimo; mes = sumarMeses(mes, 1)) {
      const anterior = sumarMeses(mes, -1)
      const enLote = sueldoEnLote.get(mes)
      recurrente('sueldo', mes, enLote?.fecha ?? diaDelMes(mes, DIA_SUELDO), enLote?.monto ?? d.config.sueldo, { concepto: `Sueldo de Tomás, ${nombreMes(mes)}`, contraparte: 'Tomás Montealegre', motivo: enLote ? `En la transferencia masiva "${enLote.lote}"` : `Día ${DIA_SUELDO} de cada mes` })
      recurrente('tarjeta', mes, diaDelMes(mes, DIA_TARJETA), TARJETA_DEFECTO, { concepto: `Tarjeta de crédito, ${nombreMes(mes)}`, contraparte: 'Santander', motivo: `Día ${DIA_TARJETA} de cada mes`, avisos: ['Estimado con lo pagado en noviembre: reemplázalo con el monto real'] })
      recurrente('contador', anterior, diaDelMes(mes, DIA_CONTADOR), d.config.contador, { concepto: `Contador, ${nombreMes(anterior)}`, contraparte: 'Juan Carlos Morales', motivo: `Día ${DIA_CONTADOR}, con los impuestos` })
      recurrente('previred', anterior, diaDelMes(mes, DIA_CONTADOR), d.config.previred, { concepto: `Previred, ${nombreMes(anterior)}`, contraparte: 'Previred', motivo: `Vence el ${DIA_CONTADOR}` })
      const base = d.f29.find(b => b.periodo === anterior) ?? null
      const f = calcularF29(base, { retenciones: retenciones.get(anterior) ?? 0, iusc: d.config.iusc, ppm_tasa: d.config.ppm_tasa })
      recurrente('f29', anterior, diaDelMes(mes, DIA_CONTADOR), f.total, {
        concepto: `Impuestos de ${nombreMes(anterior)} (F29)`, contraparte: 'SII', detalle: f.detalle,
        motivo: `Vence el ${DIA_F29}; se deposita al contador el ${DIA_CONTADOR}`,
        avisos: !base ? ['Mes sin documentos todavía: solo incluye lo que ya se sabe']
          : base.fuente === 'hilvan' ? ['Calculado con lo cargado en Hilván: falta importar el mes del SII']
          : anterior === mesDe(hoy) ? ['El mes no ha cerrado: cambia con cada documento nuevo'] : [],
      })
    }
  }

  // ── Manuales ───────────────────────────────────────────────────────────────
  if (empresa) for (const m of d.manuales) {
    const pagado = d.asignado[`flujo_caja_manual:${m.id}`] ?? 0
    const uno = (clave: string, base: string | null, claves?: string[]) => agregar({
      clave, claves, tipo: m.tipo, categoria: 'manual', monto: m.monto - pagado, concepto: m.descripcion, contraparte: m.contraparte, numero: m.numero, proyecto: m.proyecto, base,
      defecto: m.estado, baseMotivo: base ? (m.repite_mensual ? 'Se repite cada mes' : 'Fecha ingresada a mano') : 'Sin fecha: no suma hasta tenerla', nota: m.nota, dicho_por: m.dicho_por,
      avisos: pagado ? [`Ya se movieron ${formatCLP(pagado)}: queda el resto`] : [], relacion: { ...VACIA(), numeros: [m.numero], proyectos: [m.proyecto_id] },
    })
    if (!m.repite_mensual || !m.fecha) { uno(`manual:${m.id}`, m.fecha); continue }
    const dia = Number(m.fecha.slice(8))
    for (let mes = mesDe(m.fecha); mes <= mesDe(limite); mes = sumarMeses(mes, 1)) {
      const f = diaDelMes(mes, dia)
      if (m.repite_hasta && f > m.repite_hasta) break
      if (f >= hoy || ajustes.get(`manual:${m.id}:${mes}`)?.fecha) uno(`manual:${m.id}:${mes}`, f)
    }
  }

  items.sort((a, b) => (a.fecha ?? '9999').localeCompare(b.fecha ?? '9999') || (a.tipo === b.tipo ? b.monto - a.monto : a.tipo === 'entrada' ? -1 : 1))
  return { items, avisos }
}

// ── Escenario y proyección ───────────────────────────────────────────────────

/** Una prueba: no se guarda ni toca los documentos. */
export interface Escenario { mover?: Record<string, string>; excluir?: string[] }

/** Aplica un escenario. Devuelve además las claves que no existen. */
export function aplicarEscenario(items: Item[], e: Escenario, hoy: string): { items: Item[]; desconocidas: string[] } {
  const mover = e.mover ?? {}
  const pedidas = new Set([...Object.keys(mover), ...(e.excluir ?? [])])
  const fuera = new Set<string>()
  for (const i of items) if (i.claves.some(c => e.excluir?.includes(c))) fuera.add(i.clave)
  const conocidas = new Set(items.flatMap(i => i.claves))
  return {
    items: items.filter(i => !fuera.has(i.clave) && !(i.depende_de && fuera.has(i.depende_de))).map(i => {
      const c = i.claves.find(x => mover[x])
      return c ? { ...i, fecha: mover[c] < hoy ? hoy : mover[c], motivo: 'Movida en el escenario' } : i
    }),
    desconocidas: [...pedidas].filter(c => !conocidas.has(c)),
  }
}

/**
 * El peor caso: solo se cuenta la plata que entra confirmada, pero todo lo que
 * sale. El IVA de una factura que no se cuenta tampoco se paga.
 */
export function soloConfirmado(items: Item[]): Item[] {
  const fuera = new Set(items.filter(i => i.tipo === 'entrada' && i.estado !== 'confirmado').map(i => i.clave))
  return items.filter(i => !fuera.has(i.clave) && !(i.depende_de && fuera.has(i.depende_de)))
}

export interface Dia { fecha: string; entra: number; sale: number; saldo: number }
export interface Semana { desde: string; hasta: string; entra: number; sale: number; saldo: number; minimo: number; items: Item[] }
export interface Proyeccion {
  desde: string
  hasta: string
  dias: Dia[]
  semanas: Semana[]
  minimo: { fecha: string; saldo: number }
  primera_negativa: string | null
  saldo_final: number
  entra: number
  sale: number
  /** Primera entrada de ENTRADA_GRANDE o más, y lo mínimo que queda antes de ella. */
  proxima_grande: { clave: string; fecha: string; monto: number; concepto: string; estado: Estado } | null
  margen: number
}

/** Saldo al cierre de cada día, desde hoy. */
export function proyectar(items: Item[], o: { saldo: number; hoy: string; dias: number }): Proyeccion {
  const hasta = sumarDias(o.hoy, o.dias)
  const dentro = items.filter(i => i.fecha && i.fecha >= o.hoy && i.fecha <= hasta)
  const porDia = new Map<string, Item[]>()
  for (const i of dentro) porDia.set(i.fecha!, [...(porDia.get(i.fecha!) ?? []), i])
  const suma = (l: Item[], t: Item['tipo']) => l.filter(i => i.tipo === t).reduce((s, i) => s + i.monto, 0)
  const dias: Dia[] = []
  const semanas: Semana[] = []
  let saldo = o.saldo
  for (let n = 0; n <= o.dias; n++) {
    const fecha = sumarDias(o.hoy, n)
    const l = porDia.get(fecha) ?? []
    const entra = suma(l, 'entrada')
    const sale = suma(l, 'salida')
    saldo += entra - sale
    dias.push({ fecha, entra, sale, saldo })
    const lunes = lunesDe(fecha)
    const s = semanas.at(-1)
    if (s && lunesDe(s.desde) === lunes) {
      Object.assign(s, { hasta: fecha, entra: s.entra + entra, sale: s.sale + sale, saldo, minimo: Math.min(s.minimo, saldo) })
      s.items.push(...l)
    } else semanas.push({ desde: fecha, hasta: fecha, entra, sale, saldo, minimo: saldo, items: [...l] })
  }
  const minimo = dias.reduce((m, x) => (x.saldo < m.saldo ? { fecha: x.fecha, saldo: x.saldo } : m), { fecha: o.hoy, saldo: dias[0].saldo })
  const grande = dentro.filter(i => i.tipo === 'entrada' && i.monto >= ENTRADA_GRANDE).sort((a, b) => a.fecha!.localeCompare(b.fecha!) || b.monto - a.monto)[0]
  const antes = grande ? dias.filter(x => x.fecha < grande.fecha!).map(x => x.saldo) : dias.map(x => x.saldo)
  return {
    desde: o.hoy, hasta, dias, semanas, minimo, saldo_final: saldo, entra: suma(dentro, 'entrada'), sale: suma(dentro, 'salida'),
    primera_negativa: dias.find(x => x.saldo < 0)?.fecha ?? null,
    proxima_grande: grande ? { clave: grande.clave, fecha: grande.fecha!, monto: grande.monto, concepto: grande.concepto, estado: grande.estado } : null,
    // Si la entrada grande es hoy, lo que queda antes es el saldo de partida.
    margen: antes.length ? Math.min(...antes) : o.saldo,
  }
}

/** Con el signo delante: −$200.000. */
export const plata = (n: number) => (Math.round(n) < 0 ? `−${formatCLP(-n)}` : formatCLP(n))

/** El resumen en una o dos frases, para el operador. */
export function resumenTexto(p: Proyeccion, s: SaldoPartida): string {
  const partes = [`Saldo hoy ${plata(s.saldo)}${s.incompleto ? ' (incompleto: falta una cuenta)' : s.desactualizado ? ' (ajustado: el último saldo conocido está desactualizado)' : ''}.`]
  partes.push(`Punto más bajo: ${plata(p.minimo.saldo)} el ${fechaLarga(p.minimo.fecha)}.`)
  partes.push(p.primera_negativa ? `La caja queda en negativo desde el ${fechaLarga(p.primera_negativa)}.` : `No queda en negativo hasta el ${fechaLarga(p.hasta)}.`)
  if (p.proxima_grande) partes.push(`${p.margen < 0 ? `Faltan ${formatCLP(-p.margen)}` : `Sobran ${formatCLP(p.margen)}`} hasta la próxima entrada grande: ${formatCLP(p.proxima_grande.monto)} el ${fechaLarga(p.proxima_grande.fecha)} (${p.proxima_grande.concepto}).`)
  return partes.join(' ')
}
