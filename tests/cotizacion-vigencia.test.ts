import { describe, it, expect } from 'vitest'
import { mapaFeriados } from '@/lib/crono'
import {
  fechaChile,
  fechaEmision,
  leyendaVigencia,
  sumarHabiles,
  vigenciaCotizacion,
  normalizarVigenciaEntrada,
  vigenciaDe,
} from '@/lib/cotizacion-vigencia'

const feriados = mapaFeriados([
  { fecha: '2026-12-08', nombre: 'Inmaculada Concepción' },
  { fecha: '2026-12-25', nombre: 'Navidad' },
] as any)

describe('fechaChile / fechaEmision', () => {
  it('un timestamp de noche en Chile no se corre al día siguiente (UTC)', () => {
    expect(fechaChile('2026-12-03T02:30:00Z')).toBe('2026-12-02')
  })
  it('una fecha plana queda igual', () => {
    expect(fechaChile('2026-12-02')).toBe('2026-12-02')
  })
  it('emisión = fecha_envio si existe, si no created_at (lo que imprime el PDF)', () => {
    expect(fechaEmision({ fecha_envio: '2026-12-10T15:00:00Z', created_at: '2026-12-01T15:00:00Z' })).toBe('2026-12-10')
    expect(fechaEmision({ fecha_envio: null, created_at: '2026-12-01T15:00:00Z' })).toBe('2026-12-01')
  })
})

describe('sumarHabiles', () => {
  it('15 hábiles desde el miércoles 2-dic-2026 saltan fines de semana y el 8 de diciembre', () => {
    expect(sumarHabiles('2026-12-02', 15, feriados)).toBe('2026-12-24')
    expect(sumarHabiles('2026-12-02', 15, new Map())).toBe('2026-12-23')
  })
  it('emitida un viernes, el primer hábil es el lunes', () => {
    expect(sumarHabiles('2026-12-04', 1, feriados)).toBe('2026-12-07')
  })
})

describe('leyendaVigencia', () => {
  it('por defecto: 15 días hábiles', () => {
    expect(leyendaVigencia({ estado: 'borrador' })).toBe(
      'Esta cotización tiene una vigencia de 15 días hábiles desde su fecha de emisión.')
  })
  it('días propios y singular', () => {
    expect(leyendaVigencia({ estado: 'enviada', vigencia_dias_habiles: 30 })).toContain('30 días hábiles')
    expect(leyendaVigencia({ estado: 'enviada', vigencia_dias_habiles: 1 })).toContain('1 día hábil desde')
  })
  it('el texto propio reemplaza la leyenda completa', () => {
    const t = 'Valores válidos para grabaciones realizadas en enero de 2027'
    expect(leyendaVigencia({ estado: 'borrador', vigencia_texto: t })).toBe(t)
    expect(leyendaVigencia({ estado: 'borrador', vigencia_texto: '   ' })).toContain('15 días hábiles')
  })
  it('aprobada, en producción y cerrada no muestran nada', () => {
    for (const estado of ['aprobada', 'en_produccion', 'cerrada']) {
      expect(leyendaVigencia({ estado, vigencia_texto: 'x' })).toBeNull()
    }
  })
})

describe('vigenciaCotizacion', () => {
  const base = { estado: 'enviada', created_at: '2026-11-20T12:00:00Z', fecha_envio: '2026-12-02T12:00:00Z' }
  it('calcula vigente_hasta y vencida', () => {
    const v = vigenciaCotizacion(base, feriados, '2026-12-24')
    expect(v.emitida).toBe('2026-12-02')
    expect(v.vigente_hasta).toBe('2026-12-24')
    expect(v.vencida).toBe(false)
    expect(vigenciaCotizacion(base, feriados, '2026-12-28').vencida).toBe(true)
  })
  it('con texto propio no hay fecha ni "vencida"', () => {
    const v = vigenciaCotizacion({ ...base, vigencia_texto: 'enero 2027' }, feriados, '2027-06-01')
    expect(v.vigente_hasta).toBeNull()
    expect(v.vencida).toBe(false)
  })
  it('una aprobada nunca está vencida', () => {
    expect(vigenciaCotizacion({ ...base, estado: 'aprobada' }, feriados, '2027-06-01').vencida).toBe(false)
  })
})

describe('entrada y copia', () => {
  it('valida días y normaliza el texto', () => {
    expect(normalizarVigenciaEntrada({ vigencia_dias_habiles: 0 }).ok).toBe(false)
    expect(normalizarVigenciaEntrada({ vigencia_dias_habiles: 2.5 }).ok).toBe(false)
    expect(normalizarVigenciaEntrada({ vigencia_texto: 5 }).ok).toBe(false)
    const r = normalizarVigenciaEntrada({ vigencia_dias_habiles: 20, vigencia_texto: '  ' })
    expect(r).toEqual({ ok: true, cambios: { vigencia_dias_habiles: 20, vigencia_texto: null } })
    expect(normalizarVigenciaEntrada({})).toEqual({ ok: true, cambios: {} })
  })
  it('vigenciaDe copia ambos campos, y nada si la fila no los trae', () => {
    expect(vigenciaDe({ vigencia_dias_habiles: 10, vigencia_texto: 'enero' })).toEqual({ vigencia_dias_habiles: 10, vigencia_texto: 'enero' })
    expect(vigenciaDe({ nombre: 'x' })).toEqual({})
  })
})
