import { describe, it, expect } from 'vitest'
import {
  validarPortada,
  validarIds,
  segmentosNegrita,
  textoPortada,
  avisosCompaginado,
  numerosGrupo,
  unirConY,
  pesosColumnas,
  huella,
} from '@/lib/compaginado'

const portadaEjemplo = {
  rotulo: 'Propuesta | Comer, Reír y Gozar — Podcast: cómo leer estas cotizaciones',
  cliente: 'Angélica Castro',
  secciones: [
    { bloques: [{ tipo: 'parrafo', texto: 'Texto con **negrita** simple.' }] },
    {
      titulo: 'Las tres cotizaciones',
      bloques: [
        {
          tipo: 'tabla',
          columnas: [{ titulo: 'Cotización' }, { titulo: 'Qué cubre' }, { titulo: 'Neto', alinear: 'derecha' }],
          filas: [['CH-2026-141', 'Una jornada de rodaje.', '$1.001.180']],
        },
        { tipo: 'nota', texto: 'Texto chico en gris.' },
      ],
    },
  ],
}

describe('validarPortada', () => {
  it('acepta el esquema del brief', () => {
    const r = validarPortada(portadaEjemplo)
    expect(r.ok).toBe(true)
  })
  it('rechaza claves desconocidas en vez de ignorarlas', () => {
    const r = validarPortada({ ...portadaEjemplo, secciones: [{ titulo: 'x', items: [] }] })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('"items"')
  })
  it('una fila debe tener una celda por columna', () => {
    const mala = structuredClone(portadaEjemplo) as any
    mala.secciones[1].bloques[0].filas = [['solo una']]
    const r = validarPortada(mala)
    expect(r.ok).toBe(false)
  })
  it('tipo de bloque desconocido', () => {
    const r = validarPortada({ rotulo: 'x', secciones: [{ bloques: [{ tipo: 'imagen', texto: 'x' }] }] })
    expect(r.ok).toBe(false)
  })
  it('las celdas numéricas pasan a texto', () => {
    const r = validarPortada({ rotulo: 'x', secciones: [{ bloques: [{ tipo: 'tabla', columnas: [{ titulo: 'n' }], filas: [[1001180]] }] }] })
    expect(r.ok && (r.valor.secciones[0].bloques[0] as any).filas[0][0]).toBe('1001180')
  })
})

describe('validarIds', () => {
  it('exige uuids sin repetir', () => {
    expect(validarIds(['CH-2026-141']).ok).toBe(false)
    const id = '1b041fee-3c3c-4210-8195-d1b0cf60d945'
    expect(validarIds([id, id.toUpperCase()]).ok).toBe(false)
    expect(validarIds([id])).toEqual({ ok: true, valor: [id] })
    expect(validarIds([]).ok).toBe(false)
  })
})

describe('negrita, números y anchos', () => {
  it('parte **negrita**', () => {
    expect(segmentosNegrita('a **b** c')).toEqual([
      { texto: 'a ', negrita: false }, { texto: 'b', negrita: true }, { texto: ' c', negrita: false },
    ])
    expect(segmentosNegrita('sin cerrar **x')).toEqual([{ texto: 'sin cerrar **x', negrita: false }])
  })
  it('números de grupo sin repetir y unidos', () => {
    const n = numerosGrupo(['CH-2026-141', 'CH-2026-142', 'CH-2026-142'])
    expect(n).toEqual(['CH-2026-141', 'CH-2026-142'])
    expect(unirConY(n)).toBe('CH-2026-141 y CH-2026-142')
    expect(unirConY(['A', 'B', 'C'])).toBe('A, B y C')
  })
  it('anchos proporcionales al contenido, con ancho explícito mandando', () => {
    const p = pesosColumnas([{ titulo: 'Cot' }, { titulo: 'Qué cubre', ancho: 50 }], [['CH-2026-142 v1-B', 'x']])
    expect(p).toEqual([16, 50])
  })
})

describe('textoPortada', () => {
  it('incluye encabezado, secciones y tablas sin marcas', () => {
    const r = validarPortada(portadaEjemplo)
    if (!r.ok) throw new Error(r.error)
    const t = textoPortada(r.valor, { fecha: '02 de diciembre de 2026', numeros: ['CH-2026-141', 'CH-2026-142'] })
    expect(t).toContain('PROPUESTA | COMER')
    expect(t).toContain('N°: CH-2026-141 y CH-2026-142')
    expect(t).toContain('Texto con negrita simple.')
    expect(t).toContain('CH-2026-141 | Una jornada de rodaje. | $1.001.180')
    expect(t).toContain('LAS TRES COTIZACIONES')
  })
})

describe('avisosCompaginado', () => {
  const c = (id: string, h: string) => ({ id, numero: id.toUpperCase(), nombre: 'n', huella: h })
  it('avisa la cotización que cambió después de la portada', () => {
    const r = avisosCompaginado({ tienePortada: true, guardadas: { a: '1', b: '2' }, actuales: [c('a', '1'), c('b', '3')], faltantes: [] })
    expect(r.cambiadas).toEqual(['b'])
    expect(r.avisos).toHaveLength(1)
    expect(r.avisos[0]).toContain('B')
  })
  it('sin portada no hay nada que quede desfasado', () => {
    const r = avisosCompaginado({ tienePortada: false, guardadas: {}, actuales: [c('a', '9')], faltantes: [] })
    expect(r.avisos).toEqual([])
  })
  it('avisa las agregadas después y las que ya no existen', () => {
    const r = avisosCompaginado({ tienePortada: true, guardadas: { a: '1' }, actuales: [c('a', '1'), c('n', '5')], faltantes: ['x'] })
    expect(r.avisos.some(a => a.includes('se agregó'))).toBe(true)
    expect(r.avisos.some(a => a.includes('ya no existe'))).toBe(true)
  })
  it('la huella cambia si cambia lo que lee el cliente', () => {
    expect(huella('Operador · $100')).not.toBe(huella('Operador · $120'))
    expect(huella('x')).toBe(huella('x'))
  })
})
