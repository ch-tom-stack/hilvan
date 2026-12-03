import { describe, it, expect } from 'vitest'
import {
  resolverCategoria,
  montoBruto,
  desglose,
  validarInversionNueva,
  validarEdicionInversion,
  rangoPeriodo,
  type FilaInversion,
} from '@/lib/agent-inversiones'

// La factura de prueba del brief: PYXIS, Horizontal SpA, folio 2716.
const PYXIS = {
  descripcion: 'PYXIS',
  tipo: 'equipos',
  fecha_compra: '2026-06-15',
  monto: 7426930,
  monto_es: 'bruto',
  rut_emisor: '76.895.668-5',
  razon_social_emisor: 'HORIZONTAL SPA',
  folio: '2716',
  credito_fiscal: true,
}

describe('resolverCategoria', () => {
  it('acepta valores de la UI y plurales con tilde', () => {
    expect(resolverCategoria('equipo_audiovisual')).toBe('equipo_audiovisual')
    expect(resolverCategoria('Equipos')).toBe('equipo_audiovisual')
    expect(resolverCategoria('Vehículos')).toBe('vehiculo')
    expect(resolverCategoria('consultorías')).toBe('consultoria')
    expect(resolverCategoria('otro')).toBe('otro')
    expect(resolverCategoria('muebles')).toBeNull()
    expect(resolverCategoria(3)).toBeNull()
  })
})

describe('montos', () => {
  it('neto con factura se lleva a bruto; sin documento no', () => {
    expect(montoBruto(6241118, 'neto', 'factura')).toBe(7426930)
    expect(montoBruto(100000, 'neto', 'sin_documento')).toBe(100000)
    expect(montoBruto(7426930, 'bruto', 'factura')).toBe(7426930)
  })
  it('desglose igual que el estado de resultados', () => {
    expect(desglose({ monto: 7426930, tipo_documento: 'factura', factura_casa_hiedra: true })).toEqual({ neto: 6241118, iva_credito: 1185812 })
    expect(desglose({ monto: 7426930, tipo_documento: 'factura', factura_casa_hiedra: false })).toEqual({ neto: 7426930, iva_credito: 0 })
  })
})

describe('validarInversionNueva', () => {
  it('la factura PYXIS queda bien', () => {
    const v = validarInversionNueva(PYXIS)
    expect(v.ok).toBe(true)
    if (!v.ok) return
    expect(v.valor).toMatchObject({
      categoria: 'equipo_audiovisual',
      proveedor: 'HORIZONTAL SPA',
      rut_proveedor: '76.895.668-5',
      folio: '2716',
      monto: 7426930,
      tipo_documento: 'factura',
      factura_casa_hiedra: true,
      tratamiento_contable: 'activo_fijo',
    })
  })
  it('el neto de la factura da el mismo bruto', () => {
    const v = validarInversionNueva({ ...PYXIS, monto: 6241118, monto_es: 'neto' })
    expect(v.ok && v.valor.monto).toBe(7426930)
  })
  it('normaliza el RUT', () => {
    const v = validarInversionNueva({ ...PYXIS, rut_emisor: '768956685' })
    expect(v.ok && v.valor.rut_proveedor).toBe('76.895.668-5')
  })
  it('rechaza claves desconocidas, RUT inválido y factura incompleta', () => {
    expect(validarInversionNueva({ ...PYXIS, proveedor: 'x' }).ok).toBe(false)
    expect(validarInversionNueva({ ...PYXIS, rut_emisor: '76.895.668-1' }).ok).toBe(false)
    expect(validarInversionNueva({ ...PYXIS, folio: undefined }).ok).toBe(false)
    expect(validarInversionNueva({ ...PYXIS, folio: 'A-12' }).ok).toBe(false)
    expect(validarInversionNueva({ ...PYXIS, credito_fiscal: undefined }).ok).toBe(false)
    expect(validarInversionNueva({ ...PYXIS, monto_es: undefined }).ok).toBe(false)
    expect(validarInversionNueva({ ...PYXIS, fecha_compra: '2026-02-30' }).ok).toBe(false)
    expect(validarInversionNueva({ ...PYXIS, monto: 0 }).ok).toBe(false)
  })
  it('sin documento no exige RUT ni folio y no tiene crédito fiscal', () => {
    const v = validarInversionNueva({
      descripcion: 'Curso', tipo: 'consultoria', fecha_compra: '2026-06-01', monto: 50000, monto_es: 'bruto',
      tipo_documento: 'sin_documento', credito_fiscal: true,
    })
    expect(v.ok).toBe(true)
    if (v.ok) expect(v.valor.factura_casa_hiedra).toBe(false)
  })
})

describe('validarEdicionInversion', () => {
  const base = validarInversionNueva(PYXIS)
  if (!base.ok) throw new Error('base')
  const actual: FilaInversion = base.valor

  it('devuelve solo lo que cambia', () => {
    const v = validarEdicionInversion({ inversion_id: 'x', descripcion: 'PYXIS 6K', tipo: 'equipo_audiovisual' }, actual)
    expect(v).toEqual({ ok: true, valor: { descripcion: 'PYXIS 6K' } })
  })
  it('monto exige monto_es', () => {
    expect(validarEdicionInversion({ inversion_id: 'x', monto: 1 }, actual).ok).toBe(false)
    const v = validarEdicionInversion({ inversion_id: 'x', monto: 6000000, monto_es: 'neto' }, actual)
    expect(v.ok && v.valor.monto).toBe(7140000)
  })
  it('una fila vieja sin folio se puede corregir sin completar el documento', () => {
    const vieja = { ...actual, rut_proveedor: null, folio: null }
    expect(validarEdicionInversion({ inversion_id: 'x', descripcion: 'otra' }, vieja).ok).toBe(true)
    // …pero si se toca el documento, va completo.
    expect(validarEdicionInversion({ inversion_id: 'x', folio: '57136' }, vieja).ok).toBe(false)
  })
})

describe('rangoPeriodo', () => {
  it('mes, AAAAMM y año', () => {
    expect(rangoPeriodo('2026-06')).toEqual({ desde: '2026-06-01', hasta: '2026-06-30' })
    expect(rangoPeriodo('202602')).toEqual({ desde: '2026-02-01', hasta: '2026-02-28' })
    expect(rangoPeriodo('2026')).toEqual({ desde: '2026-01-01', hasta: '2026-12-31' })
    expect(rangoPeriodo('2026-13')).toBeNull()
    expect(rangoPeriodo('junio')).toBeNull()
  })
})
