// Escribir, reemplazar, leer, deshacer y las siete herramientas que adjuntan
// decisiones, corriendo los route handlers contra una base en memoria.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SupabaseFalso, uuid } from './supabase-falso'

let db: SupabaseFalso
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => db }))

import * as decisiones from '@/app/api/agent/decisiones/route'
import { POST as deshacer } from '@/app/api/agent/deshacer/route'
import { GET as gastos } from '@/app/api/agent/gastos/route'
import { GET as rentabilidad } from '@/app/api/agent/rentabilidad-proyecto/route'
import { GET as porCobrar } from '@/app/api/agent/por-cobrar/route'
import { GET as pagoLote } from '@/app/api/agent/pago-lote/route'
import { GET as detalle } from '@/app/api/agent/cotizacion-detalle/route'
import { GET as colaboradores } from '@/app/api/agent/colaboradores/route'

const NUM = 'CH-2026-136'
const RUT = '19.410.450-2'
const ID = { josue: uuid(), otro: uuid(), cliente: uuid(), cot: uuid(), grupo: uuid(), gasto: uuid(), gastoOtro: uuid(), lote: uuid(), item: uuid() }

function error(code: string, message: string) { return Object.assign(new Error(message), { code }) }

beforeEach(() => {
  process.env.HILVAN_AGENT_TOKEN = 'prueba'
  const grupo = { numero_base: NUM }
  const rendicion = { estado: 'abierta', cotizacion: { id: ID.cot, nombre: 'Stanley', proyecto_id: null, grupo } }
  const gasto = (id: string, rut: string, extra = {}) => ({
    id, rendicion_id: 'r1', monto: 45000, tipo: 'arte', tipo_documento: 'factura', estado: 'aprobada', origen: 'externo', rut_emisor: rut,
    razon_social_emisor: 'X', descripcion: 'Traje de Santa', folio: '12', pagado: false, fecha_pago: null, fecha_documento: '2026-12-10',
    created_at: '2026-12-10T12:00:00Z', colaborador_id: null, rendicion, ...extra,
  })
  db = new SupabaseFalso({
    decisiones: [],
    decisiones_personas: [
      { clave: 'tomas', usuario_id: 'u1', nombre: 'Tomás', puede_borrar: true },
      { clave: 'natalia', usuario_id: 'u2', nombre: 'Natalia', puede_borrar: false },
    ],
    agente_acciones: [],
    colaboradores: [{ id: ID.josue, nombre: 'Josué Pérez', rut: RUT }, { id: ID.otro, nombre: 'Diego Soto', rut: '11.111.111-1' }],
    clientes: [{ id: ID.cliente, nombre: 'MINSAL', empresa: null, rut: null }],
    cotizacion_grupos: [{ id: ID.grupo, numero_base: NUM }],
    cotizaciones: [{
      id: ID.cot, grupo_id: ID.grupo, grupo, nombre: 'Stanley', estado: 'aprobada', con_iva: true, version: 1, variante: null, cliente_id: ID.cliente,
      agencia_id: null, proyecto_id: null, cliente: { nombre: 'MINSAL' }, agencia: null, numero_factura: '77', fecha_factura_emitida: '2026-12-01',
      fecha_pago_recibido: null, descuento_global: 0, descuento_global_tipo: 'monto', created_at: '2026-11-01T12:00:00Z', departamentos: [],
    }],
    rendiciones: [{ id: 'r1', cotizacion_id: ID.cot }],
    rendicion_gastos: [gasto(ID.gasto, RUT)],
    rendicion_mensual_gastos: [{ ...gasto(ID.gastoOtro, '11.111.111-1', { rendicion: undefined, folio: '99' }), categoria: 'Otros', rendicion_mensual: { periodo: '2026-12-01' } }],
    pagos_lotes: [{ id: ID.lote, nombre: 'Lote', fecha: '2026-12-15', estado: 'borrador', created_at: '2026-12-15T12:00:00Z', items: [
      { id: ID.item, lote_id: ID.lote, orden: 0, rut: '19410450-2', nombre: 'Josué', banco_codigo: '037', numero_cuenta: '1', email: null, monto: 100000, glosa: 'x', origen_tabla: null, origen_id: null, estado: 'pendiente' },
      { id: uuid(), lote_id: ID.lote, orden: 1, rut: '22222222-2', nombre: 'Otro', banco_codigo: '037', numero_cuenta: '2', email: null, monto: 1, glosa: 'x', origen_tabla: 'rendicion_gastos', origen_id: ID.gasto, estado: 'pendiente' },
    ] }],
  })
  db.defaults.decisiones = { estado: 'vigente', reemplazada_por: null }
  // Imitan a decision_reemplazar y decision_anular de sql/decisiones.sql.
  db.rpcs.decision_reemplazar = ({ p_id, p_nueva }, b) => {
    const vieja = b.tablas.decisiones.find(x => x.id === p_id)
    if (vieja?.estado !== 'vigente') throw error('P0001', 'Solo se reemplaza una decisión vigente')
    const nueva = { id: uuid(), created_at: new Date().toISOString(), estado: 'vigente', reemplazada_por: null, ...p_nueva }
    b.tablas.decisiones.push(nueva)
    Object.assign(vieja, { estado: 'reemplazada', reemplazada_por: nueva.id })
    return nueva
  }
  db.rpcs.decision_anular = ({ p_id }, b) => {
    const x = b.tablas.decisiones.find(y => y.id === p_id)
    if (!x) throw error('P0002', 'La decisión no existe')
    if (x.estado !== 'vigente') throw error('P0001', 'Esta decisión ya fue reemplazada: deshaz primero la que la reemplazó')
    const previa = b.tablas.decisiones.find(y => y.reemplazada_por === p_id)
    if (previa) Object.assign(previa, { estado: 'vigente', reemplazada_por: null })
    x.estado = 'anulada'
    return { anulada: p_id, vuelve_a_vigente: previa?.id ?? null }
  }
})

const pedir = (cuerpo?: unknown, qs = '') => new Request(`http://x/api${qs}`, {
  method: cuerpo ? 'POST' : 'GET', headers: { Authorization: 'Bearer prueba' }, body: cuerpo ? JSON.stringify(cuerpo) : undefined,
})
const json = async (r: Response) => ({ status: r.status, ...(await r.json().then((b: any) => ({ b }))) })
const escribir = (x: Record<string, unknown> = {}) => decisiones.POST(pedir({
  accion: 'escribir', operador: 'cowork', decidida_por: 'tomas', tema: 'Traje de Santa',
  decision: 'Se descuenta de la transferencia de Josué', fuente: 'chat', numero: NUM, ...x,
})).then(json)
const leer = (qs = '') => decisiones.GET(pedir(undefined, qs)).then(json)

describe('hilvan_decision_escribir', () => {
  it('registra con su autor, entidad resuelta por nombre y acción para deshacer', async () => {
    const { status, b } = await escribir({ entidad: { tipo: 'colaborador', id: 'josue' }, monto: 45000 })
    expect(status).toBe(200)
    expect(b.accion_id).toBeTruthy()
    expect(b.decision).toMatchObject({ estado: 'vigente', numero: NUM, registrada_por: 'cowork', registrada_tipo: 'operador', decidida_por: 'tomas', fuente: 'chat', monto: 45000 })
    expect(b.decision.entidad).toEqual({ tipo: 'colaborador', id: ID.josue, nombre: 'Josué Pérez' })
    expect(db.tablas.decisiones[0].entidad_rut).toBe('19410450-2')
    expect(db.tablas.agente_acciones[0]).toMatchObject({ herramienta: 'decision-escribir', resultado_id: b.decision.id })
  })
  it.each([
    ['sin token de operador', { operador: '' }, 400],
    ['sin fuente', { fuente: undefined }, 400],
    ['número que no existe', { numero: 'CH-2026-999' }, 404],
    ['sin número ni entidad', { numero: undefined }, 400],
    ['colaborador que no existe', { entidad: { tipo: 'colaborador', id: 'Nadie' } }, 404],
    ['proveedor extranjero sin RUT propio', { entidad: { tipo: 'proveedor', id: '55.555.555-5' } }, 400],
    ['decidida por alguien que no puede', { decidida_por: 'josue' }, 400],
  ])('rechaza y no escribe: %s', async (_n, cambio, status) => {
    expect((await escribir(cambio)).status).toBe(status)
    expect(db.tablas.decisiones).toHaveLength(0)
  })
  it('la misma decisión dos veces no se duplica', async () => {
    await escribir()
    expect((await escribir({ decision: 'se descuenta de la transferencia de JOSUE' })).status).toBe(409)
    expect(db.tablas.decisiones).toHaveLength(1)
  })
  it('sin el token del agente no entra', async () => {
    expect((await decisiones.POST(new Request('http://x', { method: 'POST', body: '{}' }))).status).toBe(401)
  })
})

describe('hilvan_decision_reemplazar y hilvan_deshacer', () => {
  const reemplazar = (id: string, x = {}) => decisiones.POST(pedir({
    accion: 'reemplazar', decision_id: id, operador: 'claude-duet', decidida_por: 'natalia', decision: 'Lo paga Casa Hiedra', fuente: 'whatsapp', ...x,
  })).then(json)
  const volver = (accion_id: string) => deshacer(pedir({ accion_id })).then(json)

  it('crea la nueva heredando proyecto, entidad y tema, y conserva la anterior', async () => {
    const a = (await escribir({ entidad: { tipo: 'colaborador', id: RUT }, monto: 45000 })).b.decision
    const { status, b } = await reemplazar(a.id)
    expect(status).toBe(200)
    expect(b.decision).toMatchObject({ tema: 'Traje de Santa', numero: NUM, entidad: { id: ID.josue }, decision: 'Lo paga Casa Hiedra', decidida_por: 'natalia' })
    expect(b.decision.monto).toBeUndefined()
    expect(b.reemplaza_a.id).toBe(a.id)
    expect(db.tablas.decisiones.find(x => x.id === a.id)).toMatchObject({ estado: 'reemplazada', reemplazada_por: b.decision.id, decision: 'Se descuenta de la transferencia de Josué' })
  })
  it('no reemplaza una que ya no está vigente', async () => {
    const a = (await escribir()).b.decision
    await reemplazar(a.id)
    expect((await reemplazar(a.id, { decision: 'Otra cosa' })).status).toBe(409)
    expect((await reemplazar(uuid())).status).toBe(404)
  })
  it('deshacer escribir la anula sin borrarla', async () => {
    const { b } = await escribir()
    expect((await volver(b.accion_id)).b).toMatchObject({ ok: true, anulada: b.decision.id, vuelve_a_vigente: null })
    expect(db.tablas.decisiones).toHaveLength(1)
    expect((await leer()).b.total).toBe(0)
    expect((await volver(b.accion_id)).status).toBe(400)
  })
  it('deshacer el reemplazo devuelve la anterior; deshacer la original antes se rechaza', async () => {
    const uno = (await escribir()).b
    const dos = (await reemplazar(uno.decision.id)).b
    expect((await volver(uno.accion_id)).status).toBe(409)
    expect(db.tablas.agente_acciones[0].deshecha ?? false).toBe(false)
    expect((await volver(dos.accion_id)).b.vuelve_a_vigente).toBe(uno.decision.id)
    expect((await leer()).b.decisiones.map((x: any) => x.id)).toEqual([uno.decision.id])
  })
})

describe('hilvan_decisiones_leer', () => {
  beforeEach(async () => {
    await escribir({ entidad: { tipo: 'colaborador', id: ID.josue }, fecha: '2026-12-01' })
    await escribir({ numero: undefined, entidad: { tipo: 'cliente', id: 'MINSAL' }, tema: 'Extras', decision: 'Se pagan a 30 días', fecha: '2026-12-05' })
    const tercera = (await escribir({ tema: 'FOCH', decision: 'El monto es el de su cierre de arte', fecha: '2026-12-06' })).b
    await decisiones.POST(pedir({ accion: 'reemplazar', decision_id: tercera.decision.id, operador: 'cowork', decidida_por: 'tomas', decision: 'El de la planilla', fuente: 'reunion', fecha: '2026-12-07' }))
  })
  it.each([
    ['', ['FOCH', 'Extras', 'Traje de Santa']],
    [`?numero=${NUM.toLowerCase()}`, ['FOCH', 'Traje de Santa']],
    ['?colaborador=Josué', ['Traje de Santa']],
    [`?colaborador=${encodeURIComponent(RUT)}`, ['Traje de Santa']],
    ['?entidad_tipo=cliente&entidad_id=minsal', ['Extras']],
    ['?q=30 dias', ['Extras']],
    ['?estado=reemplazada', ['FOCH']],
    ['?estado=todas&q=foch', ['FOCH', 'FOCH']],
    ['?desde=2026-12-02&hasta=2026-12-05', ['Extras']],
  ])('filtra %s', async (qs, temas) => {
    const { status, b } = await leer(qs)
    expect(status).toBe(200)
    expect(b.decisiones.map((x: any) => x.tema)).toEqual(temas)
  })
  it('avisa cuando hay más de las que muestra, y rechaza filtros inválidos', async () => {
    const { b } = await leer('?limite=1')
    expect([b.total, b.mostradas, b.decisiones.length]).toEqual([3, 1, 1])
    for (const qs of ['?estado=x', '?desde=ayer', '?limite=0', '?entidad_id=1']) expect((await leer(qs)).status).toBe(400)
  })
})

describe('las herramientas de lectura adjuntan las decisiones vigentes', () => {
  const texto = 'Se descuenta de la transferencia de Josué'
  const dePersona = () => escribir({ entidad: { tipo: 'colaborador', id: ID.josue } })
  const temas = (x: any) => (x.decisiones ?? []).map((y: any) => y.tema)

  it('hilvan_buscar_gastos: por proyecto; el gasto ajeno no la trae', async () => {
    await escribir()
    const { b } = await gastos(pedir()).then(json)
    const propio = b.find((g: any) => g.id === ID.gasto)
    expect(propio.decisiones).toEqual([{ id: expect.any(String), fecha: expect.any(String), tema: 'Traje de Santa', decision: texto }])
    expect(b.find((g: any) => g.id === ID.gastoOtro)).not.toHaveProperty('decisiones')
  })
  it('hilvan_buscar_gastos: por gasto, proveedor y factura', async () => {
    await escribir({ numero: undefined, tema: 'Gasto', decision: 'g', entidad: { tipo: 'gasto', id: ID.gastoOtro } })
    await escribir({ numero: undefined, tema: 'Proveedor', decision: 'p', entidad: { tipo: 'proveedor', id: '11.111.111-1' } })
    await escribir({ numero: undefined, tema: 'Factura', decision: 'f', entidad: { tipo: 'factura', rut: '11.111.111-1', folio: '099' } })
    const { b } = await gastos(pedir()).then(json)
    expect(temas(b.find((g: any) => g.id === ID.gastoOtro)).sort()).toEqual(['Factura', 'Gasto', 'Proveedor'])
    expect(temas(b.find((g: any) => g.id === ID.gasto))).toEqual([])
  })
  it('hilvan_rentabilidad_proyecto: del proyecto y de sus gastos', async () => {
    await escribir()
    await escribir({ numero: undefined, tema: 'Gasto', decision: 'g', entidad: { tipo: 'gasto', id: ID.gasto } })
    const { b } = await rentabilidad(pedir(undefined, `?numero=${NUM}`)).then(json)
    expect(temas(b).sort()).toEqual(['Gasto', 'Traje de Santa'])
    expect(b.count_gastos).toBe(1)
  })
  it('hilvan_por_cobrar: por número, cliente y factura emitida', async () => {
    await escribir()
    await escribir({ numero: undefined, tema: 'Cliente', decision: 'c', entidad: { tipo: 'cliente', id: ID.cliente } })
    await escribir({ numero: undefined, tema: 'Factura', decision: 'f', entidad: { tipo: 'factura', rut: '77.151.117-1', folio: '77' } })
    const { b } = await porCobrar(pedir()).then(json)
    expect(temas(b[0]).sort()).toEqual(['Cliente', 'Factura', 'Traje de Santa'])
  })
  it('hilvan_pago_lotes: por destinatario y por el proyecto del gasto de origen', async () => {
    await dePersona()
    const { status, b } = await pagoLote(pedir()).then(json)
    expect(status).toBe(200)
    expect(b.lotes[0].pagos[0].decisiones[0]).toMatchObject({ decision: texto, numero: NUM })
    expect(b.lotes[0].pagos[1].decisiones).toEqual([{ id: expect.any(String), tema: 'Traje de Santa', sobre: 'colaborador: Josué Pérez' }])
  })
  it('hilvan_pagos_candidatos: antes de armar la transferencia', async () => {
    await dePersona()
    const { status, b } = await pagoLote(pedir(undefined, '?candidatos=true')).then(json)
    expect(status).toBe(200)
    expect(temas(b.gastos.find((g: any) => g.id === ID.gasto))).toEqual(['Traje de Santa'])
  })
  it('hilvan_cotizacion_detalle', async () => {
    await escribir()
    const { b } = await detalle(pedir(undefined, `?numero=${NUM}`)).then(json)
    expect(b[0].decisiones[0]).toMatchObject({ decision: texto })
  })
  it('hilvan_buscar_colaborador: solo en quien corresponde', async () => {
    await dePersona()
    const { b } = await colaboradores(pedir()).then(json)
    expect(temas(b.find((c: any) => c.id === ID.josue))).toEqual(['Traje de Santa'])
    expect(b.find((c: any) => c.id === ID.otro)).not.toHaveProperty('decisiones')
  })
  it('reemplazada o anulada deja de llegar; si la bitácora falla, se dice', async () => {
    const { b: w } = await escribir()
    await deshacer(pedir({ accion_id: w.accion_id }))
    expect((await gastos(pedir()).then(json)).b.some((g: any) => g.decisiones)).toBe(false)
    db.fallas.decisiones = 'sin conexión'
    const { status, b } = await gastos(pedir()).then(json)
    expect(status).toBe(200)
    expect(b.every((g: any) => /sin conexión/.test(g.decisiones_error))).toBe(true)
  })
})
