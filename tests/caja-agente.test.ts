// Las rutas del flujo de caja contra una base en memoria: leer, escenarios,
// guardar con confirmación, deshacer, saldos de cartola y conciliación.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SupabaseFalso, uuid } from './supabase-falso'

let db: SupabaseFalso
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => db }))
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => db }))

import { POST as linea } from '@/app/api/agent/caja/route'
import { POST as guardar } from '@/app/api/agent/caja-guardar/route'
import { GET as proyeccion } from '@/app/api/agent/proyeccion-caja/route'
import { GET as porCobrar } from '@/app/api/agent/por-cobrar/route'
import { GET as estado } from '@/app/api/agent/estado-financiero/route'
import { POST as deshacer } from '@/app/api/agent/deshacer/route'
import { POST as importar } from '@/app/api/agent/importar-movimientos/route'
import { POST as conciliar } from '@/app/api/agent/conciliar/route'
import { POST as cliente } from '@/app/api/agent/cliente-editar/route'

const FALABELLA = '77.261.280-K'
const ID = { falabella: uuid(), prende: uuid(), facturada: uuid(), sinFacturar: uuid(), gasto: uuid(), mov: uuid(), manual: uuid() }

const cot = (id: string, numero: string, neto: number, extra = {}) => ({
  id, grupo: { numero_base: numero }, nombre: `Campaña ${numero}`, estado: 'aprobada', con_iva: true, cliente_id: ID.falabella, agencia_id: null, agencia: null, proyecto_id: null,
  cliente: { nombre: 'Falabella', rut: FALABELLA }, numero_factura: null, fecha_factura_emitida: null, fecha_pago_recibido: null, descuento_global: 0, descuento_global_tipo: 'monto', created_at: '2026-11-01T12:00:00Z',
  departamentos: [{ subgrupos: [], items: [{ precio_cliente: neto, cantidad: 1, dias: 1, incluido: false, descuento_item: 0, descuento_item_tipo: 'monto', subgrupo_id: null }] }], ...extra,
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-17T01:30:00Z')) // 16-dic, 22:30 en Santiago
  process.env.HILVAN_AGENT_TOKEN = 'prueba'
  db = new SupabaseFalso({
    saldos_bancarios: [
      { id: uuid(), cuenta: 'santander', fecha: '2026-12-16', saldo: 5000000, origen: 'declarado' },
      { id: uuid(), cuenta: 'bancoestado', fecha: '2026-12-16', saldo: 343783, origen: 'declarado' },
    ],
    clientes: [{ id: ID.falabella, nombre: 'Falabella', rut: FALABELLA, plazo_pago_dias: null }, { id: ID.prende, nombre: 'Falabella Retail', rut: '77261280-K', plazo_pago_dias: null }],
    cotizaciones: [cot(ID.facturada, 'CH-2026-120', 1000000, { numero_factura: '200', fecha_factura_emitida: '2026-12-01' }), cot(ID.sinFacturar, 'CH-2026-135', 5000000)],
    sii_documentos: [{ id: uuid(), fuente: 'rcv_compra', dte: 33, tipo_documento: 'factura', rut_emisor: '19410450-2', razon_social_emisor: 'SOSEMANN', folio: '1604', fecha_documento: '2026-12-02', neto: 800000, iva: 152000, total: 952000, monto: 952000, anulada: false, doc_ref_folio: null }],
    rendicion_gastos: [{ id: ID.gasto, monto: 800000, tipo_documento: 'factura', folio: '1604', rut_emisor: '19.410.450-2', razon_social_emisor: 'Sösemann', descripcion: null, fecha_documento: '2026-12-02', created_at: '2026-12-02T12:00:00Z', estado: 'aprobada', origen: 'externo', pagado: false, fecha_pago: null, rendicion: null }],
    movimientos_bancarios: [{ id: ID.mov, fecha: '2026-12-16', tipo: 'cargo', monto: 952000, fuente: 'cuenta corriente', descripcion: 'Transf 19.410.450-2', conciliado: false }],
    flujo_caja_manual: [{ id: ID.manual, descripcion: 'Indemnización', monto: 300000, fecha: '2027-01-20', tipo: 'salida', estado: 'confirmado', fecha_pago: null, repite_mensual: false, contraparte: null, cotizacion_id: null, repite_hasta: null, nota: null, dicho_por: 'Tomás' }],
    agente_acciones: [],
  })
  db.defaults.agente_acciones = { deshecha: false }
})
afterEach(() => { vi.useRealTimers() })

const req = (body?: unknown, url = 'http://x/api') => new Request(url, { headers: { authorization: 'Bearer prueba' }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) })
const leer = async (body: object = {}) => { const r = await linea(req(body)); return { status: r.status, j: await r.json() } }
const guarda = async (body: object) => { const r = await guardar(req(body)); return { status: r.status, j: await r.json() } }
const mov = (j: any, clave: string) => j.movimientos.find((m: any) => m.clave === clave)

describe('hilvan_caja_linea_tiempo', () => {
  it('exige el token', async () => {
    expect((await linea(new Request('http://x', { method: 'POST', body: '{}' }))).status).toBe(401)
  })
  it('arma la caja con el día de Santiago, el total del SII y el plazo', async () => {
    const { status, j } = await leer()
    expect(status).toBe(200)
    expect(j.hoy).toBe('2026-12-16')
    expect(j.saldo_partida.saldo).toBe(5343783)
    expect(mov(j, `gasto:${ID.gasto}`)).toMatchObject({ monto: 952000, fecha: '2027-01-01' })
    expect(j.movimientos.find((m: any) => m.numero === 'CH-2026-120')).toMatchObject({ monto: 1190000, fecha: '2026-12-31', estado: 'estimado' })
    expect(mov(j, `manual:${ID.manual}`)).toMatchObject({ monto: 300000, estado: 'confirmado' })
    expect(JSON.stringify(j)).not.toContain('"relacion"')
  })
  it('el escenario recalcula sin guardar y muestra cómo estaba', async () => {
    const antes = structuredClone(db.tablas)
    const { j } = await leer({ escenario: { mover: { [`gasto:${ID.gasto}`]: '2027-02-10' }, excluir: [`manual:${ID.manual}`] } })
    expect(mov(j, `gasto:${ID.gasto}`).fecha).toBe('2027-02-10')
    expect(mov(j, `manual:${ID.manual}`)).toBeUndefined()
    expect(j.sin_escenario).toBeDefined()
    expect(db.tablas.rendicion_gastos).toEqual(antes.rendicion_gastos)
    expect(db.tablas.agente_acciones).toHaveLength(0)
    expect((await leer({ escenario: { excluir: ['gasto:nada'] } })).status).toBe(404)
    expect((await leer({ escenario: { mover: { [`gasto:${ID.gasto}`]: '10/02' } } })).status).toBe(400)
  })
  it('avisa si el SQL no se ha corrido', async () => {
    db.fallas.saldos_bancarios = 'relation "saldos_bancarios" does not exist'
    db.codigos.saldos_bancarios = '42P01'
    const { status, j } = await leer()
    expect(status).toBe(503)
    expect(j.error).toContain('sql/flujo_caja.sql')
  })
  it('hilvan_proyeccion_caja da los mismos números y ya no exige el saldo', async () => {
    const a = (await leer()).j
    const b = await (await proyeccion(req(undefined, 'http://x/api?dias=90'))).json()
    expect(b.saldo_final).toBe(a.proyeccion.saldo_final)
    expect(b.saldo_minimo).toBe(a.proyeccion.punto_mas_bajo.saldo)
    const c = await (await proyeccion(req(undefined, 'http://x/api?saldo_inicial=0'))).json()
    expect(c.saldo_final).toBe(a.proyeccion.saldo_final - 5343783)
  })
})

describe('guardar', () => {
  it('sin confirmar no escribe; con confirmar sí, y se deshace', async () => {
    const pedido = { accion: 'fecha', ref: 'CH-2026-120', fecha: '2026-12-18', dicho_por: 'Tomás' }
    const previa = await guarda(pedido)
    expect(previa.j).toMatchObject({ guardado: false })
    expect(previa.j.haria).toContain('18 de diciembre')
    expect(db.tablas.caja_ajustes ?? []).toHaveLength(0)

    const hecha = await guarda({ ...pedido, confirmar: true })
    expect(hecha.j.guardado).toBe(true)
    expect((await leer()).j.movimientos.find((m: any) => m.numero === 'CH-2026-120')).toMatchObject({ fecha: '2026-12-18', estado: 'confirmado', dicho_por: 'Tomás' })
    expect(db.tablas.cotizaciones[0]).toMatchObject({ fecha_factura_emitida: '2026-12-01', fecha_pago_recibido: null })

    expect((await deshacer(req({ accion_id: hecha.j.accion_id }))).status).toBe(200)
    expect(db.tablas.caja_ajustes).toHaveLength(0)
  })
  it('rechaza lo que no corresponde', async () => {
    const f = (x: object) => guarda({ accion: 'fecha', confirmar: true, ...x })
    expect((await f({ ref: 'CH-2026-120', fecha: '2026-12-18' })).j.error).toContain('quién')
    expect((await f({ ref: 'CH-2026-120', fecha: '2026-12-01', dicho_por: 'T' })).j.error).toContain('ya pasó')
    expect((await f({ ref: 'CH-2026-120', monto: 5 })).j.error).toContain('no se cambia')
    expect((await f({ ref: 'CH-2026-120', resuelto_el: '2026-12-16' })).j.error).toContain('conciliando')
    expect((await f({ ref: 'CH-9', fecha: '2026-12-18', dicho_por: 'T' })).status).toBe(404)
    expect(db.tablas.caja_ajustes ?? []).toHaveLength(0)
  })
  it('reemplaza el monto de un mes recurrente', async () => {
    await guarda({ accion: 'fecha', ref: 'tarjeta:2027-01', monto: 500000, confirmar: true })
    const { j } = await leer()
    expect(mov(j, 'tarjeta:2027-01').monto).toBe(500000)
    expect(mov(j, 'tarjeta:2027-02').monto).toBe(758844)
  })
  it('crea, edita y borra un movimiento manual; todo se deshace', async () => {
    const c = await guarda({ accion: 'manual', tipo: 'entrada', descripcion: 'Reembolso', monto: 120000, fecha: '2026-12-28', numero: 'ch-2026-135', confirmar: true })
    expect(c.j.guardado).toBe(true)
    expect(db.tablas.flujo_caja_manual.at(-1)).toMatchObject({ estado: 'estimado', cotizacion_id: ID.sinFacturar })
    await guarda({ accion: 'manual', id: c.j.id, monto: 150000, confirmar: true })
    expect(mov((await leer()).j, `manual:${c.j.id}`).monto).toBe(150000)
    const b = await guarda({ accion: 'manual', id: c.j.id, borrar: true, confirmar: true })
    expect(db.tablas.flujo_caja_manual).toHaveLength(1)
    await deshacer(req({ accion_id: b.j.accion_id }))
    expect(db.tablas.flujo_caja_manual).toHaveLength(2)
  })
  it('una factura cedida sale de por cobrar y de la caja', async () => {
    const r = await guarda({ accion: 'cedida', factura: '200', rut: FALABELLA, cesionario: 'Fingo', retencion_pendiente: 11900, confirmar: true })
    expect(r.j.guardado).toBe(true)
    const { j } = await leer()
    expect(j.movimientos.some((m: any) => m.numero === 'CH-2026-120' && m.monto === 1190000)).toBe(false)
    expect(j.no_suman.find((m: any) => m.categoria.toLowerCase().includes('factoring'))?.monto).toBe(11900)
    expect(await (await porCobrar(req())).json()).toEqual([])
    await deshacer(req({ accion_id: r.j.accion_id }))
    expect(await (await porCobrar(req())).json()).toHaveLength(1)
  })
  it('el plazo del cliente vale para todas las fichas del RUT, y se deshace', async () => {
    const r = await (await cliente(req({ cliente_id: ID.falabella, plazo_pago_dias: 60 }))).json()
    expect(r.plazo).toContain('60 días')
    expect(db.tablas.clientes.map(c => c.plazo_pago_dias)).toEqual([60, 60])
    expect((await leer()).j.movimientos.find((m: any) => m.numero === 'CH-2026-120').fecha).toBe('2027-01-30')
    expect((await cliente(req({ cliente_id: ID.falabella, plazo_pago_dias: 'ocho', nombre: 'X' }))).status).toBe(400)
    expect(db.tablas.clientes[0].nombre).toBe('Falabella')
    await deshacer(req({ accion_id: db.tablas.agente_acciones[0].id }))
    expect(db.tablas.clientes.map(c => c.plazo_pago_dias)).toEqual([null, null])
  })
})

describe('saldos, conciliación y estado financiero', () => {
  it('la cartola deja su saldo aunque no traiga movimientos nuevos', async () => {
    const r = await (await importar(req({ saldos: [{ cuenta: 'santander', fecha: '2026-12-15', saldo: 777 }] }))).json()
    expect(r.saldos[0]).toContain('15 de diciembre')
    expect(db.tablas.saldos_bancarios.at(-1)).toMatchObject({ origen: 'cartola', saldo: 777 })
    const otra = await (await importar(req({ saldos: [{ cuenta: 'santander', fecha: '2026-12-15', saldo: 777 }] }))).json()
    expect(otra.saldos).toBeUndefined()
  })
  it('una factura cargada por el neto se cierra con el total, no antes', async () => {
    const parcial = await conciliar(req({ movimiento_id: ID.mov, asignaciones: [{ match_tabla: 'rendicion_gastos', match_id: ID.gasto, monto: 800000 }] }))
    expect(parcial.status).toBe(200)
    expect(db.tablas.rendicion_gastos[0].pagado).toBe(false)
    expect(mov((await leer()).j, `gasto:${ID.gasto}`).monto).toBe(152000)
  })
  it('concilia lo planificado a mano y deja de estar por venir', async () => {
    db.tablas.movimientos_bancarios[0].monto = 300000
    const r = await conciliar(req({ movimiento_id: ID.mov, asignaciones: [{ match_tabla: 'flujo_caja_manual', match_id: ID.manual }] }))
    expect(r.status).toBe(200)
    expect(db.tablas.flujo_caja_manual[0]).toMatchObject({ fecha_pago: '2026-12-16', estado: 'confirmado' })
    expect(mov((await leer()).j, `manual:${ID.manual}`)).toBeUndefined()
    const e = await (await estado(req(undefined, 'http://x/api?periodo=2026-12'))).json()
    expect(e.flujo_varios.salidas).toBe(300000)
  })
  it('un abono no concilia con una salida planificada', async () => {
    db.tablas.movimientos_bancarios[0].tipo = 'abono'
    expect((await conciliar(req({ movimiento_id: ID.mov, asignaciones: [{ match_tabla: 'flujo_caja_manual', match_id: ID.manual }] }))).status).toBe(400)
  })
  it('estado financiero separa el saldo de los bancos del flujo del mes', async () => {
    const e = await (await estado(req(undefined, 'http://x/api?periodo=2026-12'))).json()
    expect(e.resumen.saldo_bancos).toMatchObject({ saldo: 5343783, fecha: '2026-12-16' })
    expect(e.resumen.flujo_del_mes).toBe(0) // lo planificado para enero no cuenta
    expect(e.resumen).not.toHaveProperty('caja_aprox')
  })
})
