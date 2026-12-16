// Flujo de caja: reglas de lib/caja.ts, sin base.
import { describe, expect, it } from 'vitest'
import {
  aplicarEscenario, armarItems, baseF29DesdeSii, calcularF29, cuentaDeFuente, diaDelMes, proyectar, saldoDePartida, soloConfirmado, sumarMeses, totalFacturaCompra,
  type CotCaja, type DatosCaja, type GastoCaja, type MovBanco,
} from '@/lib/caja'

const HOY = '2026-12-16'
const FALABELLA = '77261280-K'
const PRENDE = '76580333-0'
const PROVEEDOR = '19410450-2'

function datos(x: Partial<DatosCaja> = {}): DatosCaja {
  return {
    hoy: HOY, caja: 'empresa', movimientos: [], marcados: [], facturadas: [], sin_facturar: [], folios_registrados: [], ventas: [], compras: [], gastos: [], cargado: {},
    saldos: [{ cuenta: 'santander', fecha: HOY, saldo: 1000000, origen: 'declarado' }, { cuenta: 'bancoestado', fecha: HOY, saldo: 343783, origen: 'declarado' }],
    lotes: [], cuotas: [], manuales: [], ajustes: [], cedidas: [], plazos: {}, asignado: {}, f29: [],
    config: { ppm_tasa: 0.07, previred: 0, iusc: 0, contador: 0, sueldo: 1467000 }, ...x,
  }
}
const cot = (x: Partial<CotCaja> = {}): CotCaja => ({
  id: 'c1', numero: 'CH-2026-100', nombre: 'Campaña', cliente: 'Marca', rut: FALABELLA, con_iva: true, total: 1190000, folio: '200', fecha_factura: '2026-12-01',
  proyecto_id: null, clientes: [], ...x,
})
const gasto = (x: Partial<GastoCaja> = {}): GastoCaja => ({
  id: 'g1', tabla: 'rendicion_gastos', monto: 100000, tipo_documento: 'factura', folio: '10', rut: PROVEEDOR, nombre: 'Proveedor', descripcion: null, fecha_documento: '2026-12-01',
  creado: '2026-12-01', por_aprobar: false, cotizacion_id: null, numero: 'CH-2026-100', proyecto: 'Campaña', proyecto_id: null, ...x,
})
const mov = (x: Partial<MovBanco>): MovBanco => ({ id: 'm', fecha: '2026-12-14', tipo: 'cargo', monto: 1000, fuente: 'cuenta corriente', descripcion: null, conciliado: false, ...x })
const ajuste = (clave: string, x = {}) => ({ clave, fecha: null, monto: null, estado: null, resuelto_el: null, nota: null, dicho_por: null, ...x })
const buscar = (d: DatosCaja, clave: string) => armarItems(d).items.find(i => i.claves.includes(clave))

describe('plazo de cobro', () => {
  it('usa el del cliente, y 30 días si no tiene', () => {
    expect(buscar(datos({ facturadas: [cot()] }), 'cotizacion:c1')).toMatchObject({ fecha: '2026-12-31', estado: 'estimado', monto: 1190000 })
    const d = datos({ facturadas: [cot()], plazos: { [FALABELLA]: 60 } })
    expect(buscar(d, 'cotizacion:c1')!.fecha).toBe('2027-01-30')
    expect(buscar(datos({ facturadas: [cot()], plazos: { [FALABELLA]: 15 } }), 'cotizacion:c1')!.fecha).toBe('2026-12-16')
  })
  it('la fecha comprometida manda y queda confirmada con quién lo dijo', () => {
    const d = datos({ ventas: [{ folio: '191', rut: PRENDE, nombre: 'ESTUDIO PRENDE', fecha: '2026-11-02', total: 1785000, neto: 1500000, iva: 285000, nc: false, ref: null }],
      ajustes: [ajuste(`factura:${PRENDE}|191`, { fecha: '2026-12-18', dicho_por: 'Tomás' })] })
    expect(buscar(d, `factura:${PRENDE}|191`)).toMatchObject({ fecha: '2026-12-18', estado: 'confirmado', monto: 1785000, motivo: 'Comprometida (Tomás)' })
  })
  it('la fecha puesta a la cotización sigue valiendo cuando se emite la factura', () => {
    expect(buscar(datos({ facturadas: [cot()], ajustes: [ajuste('cotizacion:c1', { fecha: '2027-02-01' })] }), `factura:${FALABELLA}|200`)!.fecha).toBe('2027-02-01')
  })
  it('atrasada hasta 30 días se espera en una semana; más, no suma', () => {
    expect(buscar(datos({ facturadas: [cot({ fecha_factura: '2026-11-10' })] }), 'cotizacion:c1')).toMatchObject({ fecha: '2026-12-23', estado: 'por_confirmar' })
    expect(buscar(datos({ facturadas: [cot({ fecha_factura: '2026-09-10' })] }), 'cotizacion:c1')).toMatchObject({ fecha: null, estado: 'por_confirmar' })
  })
})

describe('facturas', () => {
  const venta = (x = {}) => ({ folio: '200', rut: FALABELLA, nombre: 'FALABELLA RETAIL', fecha: '2026-12-02', total: 1190000, neto: 1000000, iva: 190000, nc: false, ref: null as string | null, ...x })
  it('una cedida a factoring no se cobra, aunque la cotización siga sin facturar en Hilván', () => {
    const cedidas = [{ id: 'f1', rut: FALABELLA, folio: '192', cesionario: 'Fingo', retencion_pendiente: 160038, retencion_fecha: null, retencion_recibida_el: null, cotizacion_id: 'c111', nota: null, dicho_por: null }]
    const { items } = armarItems(datos({ cedidas, sin_facturar: [cot({ id: 'c111', folio: null, fecha_factura: null })], ventas: [venta({ folio: '192' })] }))
    const entradas = items.filter(i => i.tipo === 'entrada')
    expect(entradas).toHaveLength(1)
    expect(entradas[0]).toMatchObject({ categoria: 'factoring', monto: 160038, fecha: null, estado: 'por_confirmar' })
    const recibida = [{ ...cedidas[0], retencion_recibida_el: '2026-12-15' }]
    expect(armarItems(datos({ cedidas: recibida })).items.filter(i => i.tipo === 'entrada')).toHaveLength(0)
  })
  it('usa el monto del SII, resta notas de crédito y pagos parciales', () => {
    const d = datos({ facturadas: [cot({ total: 1100000 })], asignado: { 'cotizaciones:c1': 190000 }, ventas: [venta(), venta({ folio: '5', nc: true, total: 100000, ref: '200' })] })
    expect(buscar(d, 'cotizacion:c1')!.monto).toBe(900000)
  })
  it('no cuenta dos veces una cotización ya facturada que falta registrar', () => {
    const { items } = armarItems(datos({ sin_facturar: [cot({ folio: null, fecha_factura: null })], ventas: [venta()] }))
    const e = items.filter(i => i.tipo === 'entrada')
    expect(e).toHaveLength(1)
    expect(e[0].categoria).toBe('factura')
    expect(e[0].avisos.join()).toContain('falta registrarla')
  })
  it('una factura suelta con un abono igual se da por cobrada', () => {
    const d = datos({ ventas: [venta()], movimientos: [mov({ tipo: 'abono', monto: 1190000, fecha: '2026-12-10' })] })
    expect(buscar(d, `factura:${FALABELLA}|200`)!.fecha).toBeNull()
  })
  it('una ya registrada en Hilván (pagada) no vuelve a aparecer', () => {
    expect(armarItems(datos({ ventas: [venta()], folios_registrados: ['200'] })).items.filter(i => i.tipo === 'entrada')).toHaveLength(0)
  })
  it('sin IVA es de la EIRL cultural: no entra a la caja de la empresa', () => {
    const d = { facturadas: [cot({ con_iva: false })] }
    expect(buscar(datos(d), 'cotizacion:c1')).toBeUndefined()
    const { items } = armarItems(datos({ ...d, caja: 'cultural' }))
    expect(items.map(i => i.clave)).toEqual([`factura:${FALABELLA}|200`])
  })
})

describe('sin facturar', () => {
  const sin = (referencias: CotCaja['referencias']) => datos({ sin_facturar: [cot({ folio: null, fecha_factura: null, referencias })] })
  it('separa las que tienen OC y HES de las que no', () => {
    expect(buscar(sin({ oc: 'confirmada', hes: 'confirmada' }), 'cotizacion:c1')).toMatchObject({ categoria: 'por_facturar', fecha: '2027-01-15', estado: 'por_confirmar' })
    expect(buscar(sin({ oc: 'confirmada', hes: 'propuesta' }), 'cotizacion:c1')).toMatchObject({ categoria: 'sin_oc', fecha: '2027-01-30' })
    expect(buscar(sin({ oc: 'no_aplica', hes: 'no_aplica' }), 'cotizacion:c1')!.categoria).toBe('sin_oc')
  })
  it('su IVA y PPM salen el mes siguiente y solo si la factura se cuenta', () => {
    const { items } = armarItems(sin({ oc: 'confirmada', hes: 'confirmada' }))
    const iva = items.find(i => i.categoria === 'iva_futuro')!
    expect(iva).toMatchObject({ monto: 190000 + 70000, fecha: '2027-01-13', depende_de: 'cotizacion:c1' })
    expect(soloConfirmado(items)).not.toContain(iva)
    expect(aplicarEscenario(items, { excluir: ['cotizacion:c1'] }, HOY).items.some(i => i.categoria === 'iva_futuro')).toBe(false)
  })
})

describe('gastos', () => {
  it('la factura sale por el total del SII, esté cargada neta o con IVA', () => {
    const sii = { neto: 800000, total: 952000 }
    expect(totalFacturaCompra(800000, 800000, sii).total).toBe(952000)
    expect(totalFacturaCompra(952000, 952000, sii).total).toBe(952000)
    expect(totalFacturaCompra(300000, 800000, sii).total).toBe(357000) // repartida en varios gastos
    expect(totalFacturaCompra(100000, 100000, null)).toMatchObject({ total: 119000, estimado: true })
    expect(totalFacturaCompra(500000, 500000, sii).aviso).toContain('factura del SII')
  })
  it('vence a 30 días; vencida se cuenta hoy; los pagos parciales se descuentan', () => {
    const compras = [{ folio: '10', rut: PROVEEDOR, fecha: '2026-12-01', total: 119000, neto: 100000, iva: 19000, tipo: 'factura' as const, ref: null }]
    expect(buscar(datos({ gastos: [gasto()], compras }), 'gasto:g1')).toMatchObject({ fecha: '2026-12-31', monto: 119000, estado: 'confirmado' })
    const viejo = buscar(datos({ gastos: [gasto({ fecha_documento: '2026-10-01' })], compras, asignado: { 'rendicion_gastos:g1': 19000 } }), 'gasto:g1')!
    expect(viejo).toMatchObject({ fecha: HOY, monto: 100000 })
    expect(viejo.motivo).toContain('Venció el 31 de octubre')
  })
  it('la boleta sale por el líquido y su retención va al F29 del mes siguiente', () => {
    const d = datos({ gastos: [gasto({ tipo_documento: 'boleta', monto: 1000000 })] })
    expect(buscar(d, 'gasto:g1')).toMatchObject({ monto: 847500, categoria: 'boleta' })
    expect(buscar(d, 'f29:2026-12')).toMatchObject({ fecha: '2027-01-13', monto: 152500 })
  })
  it('en 2027 la retención es 16%', () => {
    expect(buscar(datos({ hoy: '2027-01-20', gastos: [gasto({ tipo_documento: 'boleta', monto: 1000000, fecha_documento: '2027-01-10' })] }), 'gasto:g1')!.monto).toBe(840000)
  })
  it('si la boleta ya está en el SII su retención no se suma dos veces', () => {
    const boleta = { folio: '10', rut: PROVEEDOR, fecha: '2026-12-01', total: 1000000, neto: 0, iva: 0, tipo: 'boleta' as const, ref: null }
    const d = datos({ gastos: [gasto({ tipo_documento: 'boleta', monto: 1000000 })], compras: [boleta], f29: [baseF29DesdeSii('2026-12', [], [boleta], null)] })
    expect(buscar(d, 'f29:2026-12')!.monto).toBe(152500)
  })
  it('lo que está en una transferencia masiva sale en su fecha y una sola vez', () => {
    const lotes = [{ id: 'l1', lote: 'Viernes', fecha: '2026-12-18', rut: PROVEEDOR, nombre: 'P', monto: 847500, glosa: null, origen_tabla: 'rendicion_gastos', origen_id: 'g1' }]
    const { items } = armarItems(datos({ lotes, gastos: [gasto({ tipo_documento: 'boleta', monto: 1000000 })] }))
    expect(items.filter(i => i.monto === 847500)).toMatchObject([{ clave: 'gasto:g1', fecha: '2026-12-18' }])
  })
  it('avisa de un posible pago sin conciliar, sin sacarlo', () => {
    const d = datos({ gastos: [gasto({ tipo_documento: 'sin_documento' })], movimientos: [mov({ monto: 100000, descripcion: 'Transf a X 19.410.450-2' })] })
    expect(buscar(d, 'gasto:g1')!.avisos.join()).toContain('Posible pago')
  })
})

describe('impuestos y recurrentes', () => {
  it('F29: IVA débito menos crédito, PPM y retenciones; a favor no resta', () => {
    const v = [{ folio: '1', rut: FALABELLA, nombre: null, fecha: '2026-12-02', total: 1190000, neto: 1000000, iva: 190000, nc: false, ref: null }]
    const c = [{ folio: '9', rut: PROVEEDOR, fecha: '2026-12-03', total: 119000, neto: 100000, iva: 19000, tipo: 'factura' as const, ref: null },
      { folio: '8', rut: PROVEEDOR, fecha: '2026-12-03', total: 11900, neto: 10000, iva: 1900, tipo: 'nota_credito' as const, ref: '9' }]
    const b = baseF29DesdeSii('2026-12', v, c, null)
    expect(calcularF29(b, { retenciones: 0, iusc: 0, ppm_tasa: 0.07 }).total).toBe(190000 - 19000 + 1900 + 70000)
    expect(calcularF29({ ...b, credito: 900000 }, { retenciones: 10, iusc: 0, ppm_tasa: 0 }).total).toBe(10)
  })
  it('sueldo, cuota, Previred: día y reemplazo mes a mes', () => {
    const d = datos({ ajustes: [ajuste('tarjeta:2027-01', { monto: 500000 }), ajuste('tarjeta', { monto: 600000 }), ajuste('sueldo:2027-02', { resuelto_el: '2027-02-01' })],
      config: { ppm_tasa: 0, previred: 90000, iusc: 0, contador: 0, sueldo: 1467000 } })
    expect(buscar(d, 'sueldo:2027-01')).toMatchObject({ fecha: '2027-01-05', monto: 1467000, estado: 'estimado' })
    expect(buscar(d, 'sueldo:2026-12')).toBeUndefined() // ya pasó
    expect(buscar(d, 'sueldo:2027-02')).toBeUndefined() // marcado como pagado
    expect(buscar(d, 'tarjeta:2027-01')!.monto).toBe(500000)
    expect(buscar(d, 'tarjeta:2027-02')!.monto).toBe(600000)
    expect(buscar(d, 'previred:2026-12')!.fecha).toBe('2027-01-13')
  })
  it('los impuestos del mes pasado se cuentan hasta el 20 si nadie los marcó pagados', () => {
    const f29 = [{ periodo: '2026-11', fuente: 'sii' as const, debito: 500000, credito: 0, neto_ventas: 0, retencion: 0, importado: null }]
    expect(buscar(datos({ f29 }), 'f29:2026-11')).toMatchObject({ fecha: HOY, monto: 500000 })
    expect(buscar(datos({ f29, hoy: '2026-12-21' }), 'f29:2026-11')).toBeUndefined()
    expect(buscar(datos({ f29, ajustes: [ajuste('f29:2026-11', { resuelto_el: '2026-12-12' })] }), 'f29:2026-11')).toBeUndefined()
  })
  it('la cuota ya vencida a la fecha del saldo se supone cargada', () => {
    const c = (id: string, fecha: string) => ({ id, credito: 'Forum', acreedor: 'Forum', numero: 13, de: 36, fecha, monto: 254383 })
    const r = armarItems(datos({ cuotas: [c('a', '2026-12-05'), c('b', '2027-01-05')] }))
    expect(r.items.filter(i => i.categoria === 'cuota').map(i => i.clave)).toEqual(['cuota:b'])
    expect(r.avisos.join()).toContain('1 cuota de crédito')
  })
  it('un manual mensual se repite hasta su fecha de término; sin fecha no suma', () => {
    const m = { id: 'x', descripcion: 'Indemnización', monto: 100, fecha: '2026-12-31', tipo: 'salida' as const, estado: 'confirmado' as const, contraparte: null, cotizacion_id: null, numero: null, proyecto: null, proyecto_id: null, repite_mensual: true, repite_hasta: '2027-02-28', nota: null, dicho_por: null }
    const f = (x: typeof m) => armarItems(datos({ manuales: [x] })).items.filter(i => i.categoria === 'manual').map(i => i.fecha)
    expect(f(m)).toEqual(['2026-12-31', '2027-01-31', '2027-02-28'])
    expect(f({ ...m, repite_mensual: false, fecha: null as unknown as string })).toEqual([null])
  })
})

describe('saldo de partida', () => {
  it('suma las cuentas y marca desactualizado pasados 3 días', () => {
    expect(saldoDePartida(datos())).toMatchObject({ saldo: 1343783, desactualizado: false, incompleto: false })
    const s = (fecha: string) => saldoDePartida(datos({ saldos: [{ cuenta: 'santander', fecha, saldo: 1, origen: 'cartola' }, { cuenta: 'bancoestado', fecha: HOY, saldo: 0, origen: 'declarado' }] }))
    expect(s('2026-12-13').desactualizado).toBe(false)
    expect(s('2026-12-12').desactualizado).toBe(true)
  })
  it('se ajusta con lo posterior: banco y marcados, sin repetir ni contar la tarjeta', () => {
    const d = datos({
      saldos: [{ cuenta: 'santander', fecha: '2026-12-10', saldo: 1000000, origen: 'cartola' }, { cuenta: 'bancoestado', fecha: '2026-12-10', saldo: 0, origen: 'cartola' }],
      movimientos: [mov({ fecha: '2026-12-10', monto: 999 }), mov({ fecha: '2026-12-12', monto: 100000 }), mov({ fecha: '2026-12-13', monto: 50000, tipo: 'abono', fuente: 'cuenta corriente Santander' }), mov({ monto: 7777, fuente: 'tarjeta de crédito' })],
      marcados: [{ tipo: 'salida', fecha: '2026-12-11', monto: 100000, concepto: 'el mismo del banco', caja: 'empresa' }, { tipo: 'entrada', fecha: '2026-12-14', monto: 30000, concepto: 'cobro', caja: 'empresa' }],
    })
    const r = saldoDePartida(d)
    expect(r.saldo).toBe(1000000 - 100000 + 50000 + 30000)
    expect(r.cuentas[0]).toMatchObject({ conocido: 1000000, movimientos: { n: 2, monto: -50000 }, marcados: { n: 1, monto: 30000 } })
  })
  it('un traspaso propio sin su otra punta no baja el saldo', () => {
    const base = { saldos: [{ cuenta: 'santander' as const, fecha: '2026-12-10', saldo: 1000000, origen: 'cartola' as const }, { cuenta: 'bancoestado' as const, fecha: '2026-12-10', saldo: 0, origen: 'cartola' as const }] }
    const sale = mov({ monto: 200000, descripcion: 'Transf a Tomas Montealegre Producciones 77.151.117-1' })
    expect(saldoDePartida(datos({ ...base, movimientos: [sale] })).saldo).toBe(1000000)
    const entra = mov({ monto: 200000, tipo: 'abono', fuente: 'BancoEstado', descripcion: 'TEF de 77.151.117-1' })
    expect(saldoDePartida(datos({ ...base, movimientos: [sale, entra] })).saldo).toBe(1000000)
    // La otra cuenta ya lo tiene adentro de su saldo: acá sí se resta.
    expect(saldoDePartida(datos({ saldos: [base.saldos[0], { cuenta: 'bancoestado', fecha: HOY, saldo: 200000, origen: 'declarado' }], movimientos: [sale] })).saldo).toBe(1000000)
  })
  it('si falta una cuenta lo dice', () => {
    const r = saldoDePartida(datos({ saldos: [{ cuenta: 'bancoestado', fecha: HOY, saldo: 343783, origen: 'declarado' }] }))
    expect(r).toMatchObject({ saldo: 343783, incompleto: true })
    expect(r.avisos[0]).toContain('Falta el saldo de Santander')
  })
  it('reconoce la cuenta por la fuente', () => {
    expect(['cuenta corriente', 'cuenta corriente Santander', 'BancoEstado', 'BancoEstado Casa Hiedra EIRL', 'tarjeta de crédito', null].map(cuentaDeFuente))
      .toEqual(['santander', 'santander', 'bancoestado', 'eirl_cultural', null, null])
  })
})

describe('proyección y escenarios', () => {
  const d = datos({
    facturadas: [cot({ total: 2000000 })], // 31-dic, estimada
    gastos: [gasto({ tipo_documento: 'sin_documento', monto: 1200000, fecha_documento: '2026-11-25' })], // 25-dic
    saldos: [{ cuenta: 'santander', fecha: HOY, saldo: 1000000, origen: 'declarado' }, { cuenta: 'bancoestado', fecha: HOY, saldo: 0, origen: 'declarado' }],
  })
  const { items } = armarItems(d)
  const p = proyectar(items, { saldo: 1000000, hoy: HOY, dias: 30 })
  it('punto más bajo, primera fecha negativa y margen hasta la entrada grande', () => {
    expect(p.dias).toHaveLength(31)
    expect(p.primera_negativa).toBe('2026-12-25')
    expect(p.proxima_grande).toMatchObject({ fecha: '2026-12-31', monto: 2000000 })
    expect(p.margen).toBe(-200000)
    expect(p.minimo.saldo).toBe(1000000 - 1200000 + 2000000 - 1467000 - 758844)
  })
  it('las semanas van de lunes a domingo y cierran con el saldo del último día', () => {
    expect(p.semanas[0]).toMatchObject({ desde: HOY, hasta: '2026-12-20' })
    expect(p.semanas[1]).toMatchObject({ desde: '2026-12-21', hasta: '2026-12-27', sale: 1200000, saldo: -200000 })
    expect(p.semanas.reduce((s, x) => s + x.entra - x.sale, 1000000)).toBe(p.saldo_final)
  })
  it('mover y excluir cambian la proyección, no los datos', () => {
    const copia = structuredClone(items)
    const r = aplicarEscenario(items, { mover: { 'gasto:g1': '2027-01-04', 'no:existe': '2027-01-01' }, excluir: ['sueldo:2027-01'] }, HOY)
    expect(proyectar(r.items, { saldo: 1000000, hoy: HOY, dias: 30 }).primera_negativa).toBeNull()
    expect(r.desconocidas).toEqual(['no:existe'])
    expect(items).toEqual(copia)
  })
  it('solo confirmado quita entradas inciertas y deja todas las salidas', () => {
    const peor = soloConfirmado(items)
    expect(peor.some(i => i.tipo === 'entrada')).toBe(false)
    expect(peor.filter(i => i.tipo === 'salida')).toHaveLength(items.filter(i => i.tipo === 'salida').length)
  })
})

describe('fechas', () => {
  it('cambia de año y recorta febrero', () => {
    expect(sumarMeses('2026-12', 1)).toBe('2027-01')
    expect(sumarMeses('2027-01', -1)).toBe('2026-12')
    expect(diaDelMes('2027-02', 31)).toBe('2027-02-28')
  })
})
