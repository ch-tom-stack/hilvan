import { describe, it, expect } from 'vitest'
import {
  claveFactura, crearAdjuntador, filtrarDecisiones, rutCruce, tocaRelacion, validarContenido, type Decision,
} from '@/lib/decisiones'

const base: Decision = {
  id: 'a', created_at: '2026-12-10T12:00:00Z', fecha: '2026-12-10', decidida_por: 'tomas', registrada_por: 'cowork', registrada_tipo: 'operador',
  numero: null, entidad_tipo: null, entidad_id: null, entidad_nombre: null, entidad_rut: null,
  tema: 'Tema', decision: 'Texto', fuente: 'chat', fuente_ref: null, monto: null, estado: 'vigente', reemplazada_por: null,
}
const d = (x: Partial<Decision>): Decision => ({ ...base, ...x })
const opts = { hoy: '2026-12-16', personas: ['tomas', 'natalia'] }
const minimo = { decidida_por: 'Tomás', tema: 'Extras', decision: 'Se pagan a 30 días', fuente: 'chat' }

describe('decisiones: validación', () => {
  it('acepta lo mínimo y completa la fecha con hoy', () => {
    const r = validarContenido(minimo, opts)
    expect(r).toEqual({ ok: true, valor: { fecha: '2026-12-16', decidida_por: 'tomas', tema: 'Extras', decision: 'Se pagan a 30 días', fuente: 'chat', fuente_ref: null, monto: null } })
  })
  it.each([
    ['quien no puede decidir', { decidida_por: 'Josué' }, /decidida_por/],
    ['sin fuente', { fuente: '' }, /fuente/],
    ['sin tema', { tema: '  ' }, /tema/],
    ['sin texto', { decision: '' }, /decision/],
    ['tema de más de una línea', { tema: 'x'.repeat(141) }, /140/],
    ['fecha imposible', { fecha: '2026-02-30' }, /YYYY-MM-DD/],
    ['fecha futura', { fecha: '2026-12-17' }, /futura/],
    ['monto que no es número', { monto: 'mucho' }, /monto/],
  ])('rechaza: %s', (_n, cambio, error) => {
    const r = validarContenido({ ...minimo, ...cambio }, opts)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toMatch(error)
  })
  it('monto acepta texto y decimales; vacío es null', () => {
    const m = (monto: unknown) => { const r = validarContenido({ ...minimo, monto }, opts); return r.ok ? r.valor.monto : 'error' }
    expect([m('45000.5'), m(0), m('')]).toEqual([45000.5, 0, null])
  })
})

describe('decisiones: identidades para cruzar', () => {
  it('el RUT genérico de extranjeros no identifica a nadie', () => {
    expect(rutCruce('55.555.555-5')).toBeNull()
    expect(rutCruce('19.410.450-2')).toBe('19410450-2')
    expect(rutCruce('')).toBeNull()
  })
  it('factura = RUT + folio, sin ceros a la izquierda', () => {
    expect(claveFactura('76.997.027-4', '0057136')).toBe('76997027-4|57136')
    expect(claveFactura('76.997.027-4', null)).toBeNull()
  })
  it('calza por proyecto o por entidad; por RUT con colaborador y proveedor', () => {
    const josue = d({ numero: 'CH-2026-136', entidad_tipo: 'colaborador', entidad_id: 'c1', entidad_rut: '19410450-2' })
    expect(tocaRelacion(josue, { numeros: ['CH-2026-136'] })).toBe(true)
    expect(tocaRelacion(josue, { ruts: ['19.410.450-2'] })).toBe(true)
    expect(tocaRelacion(josue, { colaboradores: ['c1'] })).toBe(true)
    expect(tocaRelacion(josue, { clientes: ['c1'], numeros: ['CH-2026-135', null], ruts: [null, ''] })).toBe(false)
    expect(tocaRelacion(d({}), { numeros: [null], gastos: [null], ruts: [null] })).toBe(false)
  })
})

describe('decisiones: filtros', () => {
  const lista = [
    d({ id: '1', numero: 'CH-2026-136', tema: 'Traje de Santa', fecha: '2026-12-01', entidad_tipo: 'colaborador', entidad_id: 'c1', entidad_nombre: 'Josué', entidad_rut: '19410450-2' }),
    d({ id: '2', numero: 'CH-2026-136', tema: 'Extras', decision: 'A 30 días', fecha: '2026-12-05', estado: 'reemplazada', reemplazada_por: '3' }),
    d({ id: '3', numero: 'CH-2026-136', tema: 'Extras', decision: 'A 45 días', fecha: '2026-12-08' }),
    d({ id: '4', entidad_tipo: 'cliente', entidad_id: 'k1', tema: 'MINSAL', fecha: '2026-11-01' }),
  ]
  const ids = (f: Parameters<typeof filtrarDecisiones>[1]) => filtrarDecisiones(lista, f).map(x => x.id)
  it('por defecto solo vigentes, la más nueva primero', () => expect(ids({})).toEqual(['3', '1', '4']))
  it('estado', () => {
    expect(ids({ estado: 'todas' })).toEqual(['3', '2', '1', '4'])
    expect(ids({ estado: 'reemplazada' })).toEqual(['2'])
  })
  it('número, entidad y colaborador', () => {
    expect(ids({ numero: 'CH-2026-136' })).toEqual(['3', '1'])
    expect(ids({ entidad: { tipo: 'cliente' } })).toEqual(['4'])
    expect(ids({ entidad: { tipo: 'cliente', id: 'otro' } })).toEqual([])
    expect(ids({ colaborador: { id: 'c1', rut: null } })).toEqual(['1'])
  })
  it('texto sin importar tildes ni orden, incluido el nombre de la entidad', () => {
    expect(ids({ q: 'josue traje' })).toEqual(['1'])
    expect(ids({ q: '45 dias' })).toEqual(['3'])
  })
  it('rango de fechas, con los extremos incluidos', () => expect(ids({ desde: '2026-12-01', hasta: '2026-12-01' })).toEqual(['1']))
})

describe('decisiones: adjuntar', () => {
  const x = d({ id: 'x', numero: 'CH-1', tema: 'T', decision: 'D' })
  it('completa la primera vez, después solo id y tema; sin decisiones no agrega nada', () => {
    const adjuntar = crearAdjuntador({ ok: true, valor: [x] })
    expect(adjuntar({ numeros: ['CH-2'] })).toEqual({})
    expect(adjuntar({ numeros: ['CH-1'] })).toEqual({ decisiones: [{ id: 'x', fecha: '2026-12-10', tema: 'T', decision: 'D' }] })
    expect(adjuntar({ numeros: ['CH-1'] })).toEqual({ decisiones: [{ id: 'x', tema: 'T' }] })
  })
  it('dice de qué cotización es cuando viene de otra', () => {
    const adjuntar = crearAdjuntador({ ok: true, valor: [d({ ...x, entidad_tipo: 'colaborador', entidad_id: 'c1' })] })
    expect(adjuntar({ numeros: ['CH-2'], colaboradores: ['c1'] }).decisiones?.[0]).toMatchObject({ numero: 'CH-1' })
  })
  it('dice sobre quién es, también en las filas de otros proveedores del proyecto', () => {
    const adjuntar = crearAdjuntador({ ok: true, valor: [d({ ...x, entidad_tipo: 'colaborador', entidad_id: 'c1', entidad_nombre: 'Isabella' })] })
    expect(adjuntar({ numeros: ['CH-1'], colaboradores: ['c1'] }).decisiones?.[0]).toMatchObject({ decision: 'D', sobre: 'colaborador: Isabella' })
    expect(adjuntar({ numeros: ['CH-1'], ruts: ['76745227-6'] })).toEqual({ decisiones: [{ id: 'x', tema: 'T', sobre: 'colaborador: Isabella' }] })
  })
  it('nunca adjunta reemplazadas ni anuladas', () => {
    const adjuntar = crearAdjuntador({ ok: true, valor: [d({ ...x, estado: 'anulada' }), d({ ...x, id: 'y', estado: 'reemplazada', reemplazada_por: 'x' })] })
    expect(adjuntar({ numeros: ['CH-1'] })).toEqual({})
  })
  it('si la bitácora no se pudo leer, cada fila lo dice', () => {
    const adjuntar = crearAdjuntador({ ok: false, status: 500, error: 'caída' })
    expect(adjuntar({ numeros: ['CH-1'] }).decisiones_error).toMatch(/caída.*No asumas/)
  })
})
