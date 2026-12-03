import { describe, it, expect } from 'vitest'
import { documentoCotizacion, textoCliente } from '@/lib/cotizacion-documento'

const cot: any = {
  id: 'c1', grupo: { numero_base: 'CH-2026-141' }, version: 1, variante: null,
  nombre: 'Podcast: jornada', estado: 'borrador', con_iva: true,
  descuento_global: 0, descuento_global_tipo: 'monto',
  cliente_nombre_libre: 'Angélica Castro',
  created_at: '2026-12-02T15:00:00Z',
  notas_cliente: 'No incluye estudio.',
  notas_internas: 'SECRETO: margen 40%',
  departamentos: [
    { id: 'd2', nombre: 'Equipos', orden: 1, precio_manual: 300000, subgrupos: [], items: [
      { id: 'i3', nombre: 'Cámara cine', cantidad: 1, dias: 1, precio_cliente: 999, incluido: false, orden: 0, precio_bruto: 1, descuento_item: 0 },
    ] },
    { id: 'd1', nombre: 'Equipo humano', orden: 0, precio_manual: null, subgrupos: [], items: [
      { id: 'i1', nombre: 'Operador de cámara', descripcion: 'Jornada de 10 h', cantidad: 2, dias: 1, precio_cliente: 150000, incluido: false, orden: 0, precio_bruto: 1, descuento_item: 0 },
      { id: 'i2', nombre: 'Transporte', cantidad: 1, dias: 1, precio_cliente: 0, incluido: true, orden: 1, precio_bruto: 0, descuento_item: 0 },
    ] },
    { id: 'd3', nombre: 'Vacía', orden: 2, precio_manual: null, subgrupos: [], items: [] },
  ],
}

describe('documentoCotizacion / textoCliente', () => {
  const doc = documentoCotizacion(cot)
  const t = textoCliente(doc)

  it('ordena categorías, omite las vacías y no pone precio a ítems de un bundle', () => {
    expect(doc.departamentos.map(d => d.nombre)).toEqual(['Equipo humano', 'Equipos'])
    expect(doc.departamentos[1].items[0].precio).toBeNull()
    expect(doc.departamentos[0].items[1].precio).toBe('Incluida')
    expect(doc.departamentos[0].items[0].nombre).toBe('Operador de cámara (×2)')
  })
  it('el texto trae lo que imprime el PDF y nada interno', () => {
    expect(t).toContain('COTIZACIÓN | PODCAST: JORNADA')
    expect(t).toContain('Fecha: 02 de diciembre de 2026    N°: CH-2026-141')
    expect(t).toContain('Cliente: Angélica Castro')
    expect(t).toContain('Operador de cámara (×2)')
    expect(t).toContain('Jornada de 10 h')
    expect(t).toContain('No incluye estudio.')
    expect(t).toContain('FACTURACIÓN Y PAGO')
    expect(t).not.toContain('SECRETO')
    expect(t).not.toContain('Vacía')
  })
  it('NOTAS cierra con la vigencia', () => {
    expect(doc.notas[doc.notas.length - 1]).toBe('Esta cotización tiene una vigencia de 15 días hábiles desde su fecha de emisión.')
    const conTexto = documentoCotizacion({ ...cot, vigencia_texto: 'Válido en enero de 2027' })
    expect(conTexto.notas).toEqual(['No incluye estudio.', 'Válido en enero de 2027'])
    expect(documentoCotizacion({ ...cot, estado: 'aprobada' }).notas).toEqual(['No incluye estudio.'])
  })
  it('totales: neto 600.000 + IVA', () => {
    expect(doc.totales.neto).toBe(600000)
    expect(doc.totales.total).toBe(714000)
  })
})
