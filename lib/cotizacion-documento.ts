// lib/cotizacion-documento.ts — LO QUE LEE EL CLIENTE en el PDF de una
// cotización (dic-2026). PURA.
//
// Una sola fuente para dos salidas:
//   - components/cotizaciones/CotizacionPDF.tsx dibuja SOLO lo que hay acá.
//   - textoCliente() lo pasa a texto plano para que el agente revise "que no
//     haya nada que el cliente no pueda ver" sin bajar el PDF (hilvan_cotizacion_pdf).
// Si la plantilla imprime algo nuevo, se agrega a este modelo; así el texto
// nunca queda atrás del PDF. Nada de notas internas, costos ni proveedores.

import {
  numeroCotizacion,
  calcularTotales,
  subtotalDepartamento,
  subtotalSubgrupo,
  subtotalItem,
  formatCLP,
  type Cotizacion,
} from '@/types'
import { encabezadoCotizacion } from '@/lib/cotizaciones-encabezado'
import { emisoraDe, numeroProveedorDe } from '@/lib/cotizacion-emisora'
import { leyendaVigencia, fechaChile } from '@/lib/cotizacion-vigencia'
import { ordenar } from '@/lib/orden'

export const PIE_CASA_HIEDRA = 'Casa Hiedra · Producción Audiovisual'

export interface ItemDoc {
  id: string
  /** "- Operador de cámara (×2)" sin el guion. */
  nombre: string
  descripcion: string | null
  /** Monto formateado, "Incluida", o null cuando la categoría es bundle (no se muestra precio). */
  precio: string | null
}
export interface SubgrupoDoc { id: string; nombre: string; total: string; items: ItemDoc[] }
export interface DepartamentoDoc { id: string; nombre: string; total: string; subgrupos: SubgrupoDoc[]; items: ItemDoc[] }

export interface DocumentoCotizacion {
  numero: string
  /** Lo que va en la barra gris: "COTIZACIÓN | <nombre>". */
  rotulo: string
  nombre: string
  fecha: string
  /** Filas del encabezado bajo Fecha/N°, en orden. */
  meta: { etiqueta: string; valor: string }[]
  medios: string | null
  descripcion: string | null
  departamentos: DepartamentoDoc[]
  totales: {
    neto: number
    iva: number
    total: number
    /** Lo impreso. ivaIncluido es null si la cotización es exenta. */
    netoTexto: string
    ivaIncluidoTexto: string | null
    totalTexto: string
  }
  /** Líneas de la sección NOTAS: notas al cliente y, al final, la vigencia. */
  notas: string[]
  pago: {
    tituloFactura: string
    razonSocial: string
    direccion: string
    rut: string
    email: string
    proveedor: string | null
    banco: { titular: string; rut: string; cuenta: string; numero: string; email: string; swift: string; cmf: string }
  }
  pie: { izquierda: string; derecha: string }
}

/** "02 de diciembre de 2026" — la fecha de emisión en Chile. */
export function fechaLargaChile(v: string | null | undefined): string {
  const iso = fechaChile(v)
  if (!iso) return '—'
  const [y, m, d] = iso.split('-').map(Number)
  const mes = new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString('es-CL', { month: 'long', timeZone: 'UTC' })
  return `${String(d).padStart(2, '0')} de ${mes} de ${y}`
}

function itemDoc(item: any, simple: boolean): ItemDoc {
  const sufijo = !item.incluido && item.cantidad > 1 ? ` (×${item.cantidad})` : ''
  return {
    id: item.id,
    nombre: `${item.nombre}${sufijo}`,
    descripcion: item.descripcion ? String(item.descripcion) : null,
    precio: simple ? null : item.incluido ? 'Incluida' : formatCLP(subtotalItem(item)),
  }
}

export function documentoCotizacion(cotizacion: Cotizacion): DocumentoCotizacion {
  // Orden como en la app (la carga por token no ordena).
  const deps = ordenar([...(cotizacion.departamentos ?? [])] as any[]).map((d: any) => ({
    ...d,
    items: ordenar([...(d.items ?? [])]),
    subgrupos: ordenar([...(d.subgrupos ?? [])]).map((sg: any) => ({ ...sg, items: ordenar([...(sg.items ?? [])]) })),
  }))
  const cot = { ...cotizacion, departamentos: deps } as Cotizacion
  const totales = calcularTotales(cot)
  const numero = numeroCotizacion({ grupo: cot.grupo, version: cot.version, variante: cot.variante })
  const enc = encabezadoCotizacion(cot)

  const meta: { etiqueta: string; valor: string }[] = []
  if (cot.solicita) meta.push({ etiqueta: 'Solicita', valor: cot.solicita })
  if (enc.agencia) meta.push({ etiqueta: 'Agencia', valor: enc.agencia })
  meta.push({ etiqueta: 'Cliente', valor: enc.cliente ?? '—' })
  if (cot.referencia) meta.push({ etiqueta: 'Referencia', valor: cot.referencia })

  // Categorías con contenido real (las vacías no se dibujan).
  const visibles = deps.filter((dep: any) =>
    dep.precio_manual != null ||
    (dep.subgrupos ?? []).some((sg: any) => (sg.items?.length ?? 0) > 0) ||
    (dep.items?.length ?? 0) > 0)

  const departamentos: DepartamentoDoc[] = visibles.map((dep: any) => {
    const depBundle = dep.precio_manual != null
    return {
      id: dep.id,
      nombre: dep.nombre,
      total: formatCLP(subtotalDepartamento(dep)),
      subgrupos: (dep.subgrupos ?? [])
        .filter((sg: any) => (sg.items?.length ?? 0) > 0 || sg.precio_manual != null)
        .map((sg: any) => ({
          id: sg.id,
          nombre: sg.nombre,
          total: formatCLP(subtotalSubgrupo(sg)),
          items: (sg.items ?? []).map((i: any) => itemDoc(i, depBundle || sg.precio_manual != null)),
        })),
      items: (dep.items ?? []).map((i: any) => itemDoc(i, depBundle)),
    }
  })

  const notas = cot.notas_cliente ? cot.notas_cliente.split('\n') : []
  const vigencia = leyendaVigencia(cot as any)
  if (vigencia) notas.push(vigencia)

  const e = emisoraDe(cot)
  const proveedor = numeroProveedorDe(cot as any)

  return {
    numero,
    rotulo: `COTIZACIÓN | ${cot.nombre}`,
    nombre: cot.nombre,
    fecha: fechaLargaChile(cot.fecha_envio || cot.created_at),
    meta,
    medios: cot.medios || null,
    descripcion: cot.descripcion || null,
    departamentos,
    totales: {
      neto: totales.neto_con_descuento,
      iva: totales.iva,
      total: totales.total,
      netoTexto: formatCLP(totales.neto_con_descuento),
      ivaIncluidoTexto: cot.con_iva ? formatCLP(totales.total) : null,
      totalTexto: formatCLP(totales.total),
    },
    notas,
    pago: {
      tituloFactura: e.clave === 'exenta' ? 'Factura exenta' : 'Factura afecta a IVA',
      razonSocial: e.razonSocial,
      direccion: e.direccion,
      rut: `R.U.T. ${e.rut}`,
      email: e.email,
      proveedor: proveedor ? `Proveedor N° ${proveedor.numero}` : null,
      banco: {
        titular: e.banco.titular,
        rut: e.banco.rut,
        cuenta: `${e.banco.tipoCuenta} ${e.banco.banco}`,
        numero: e.banco.numero,
        email: e.banco.email,
        swift: `SWIFT (transferencias internacionales): ${e.banco.swift}`,
        cmf: `CMF / SBIF (transferencias nacionales): ${e.banco.codigoCmf}`,
      },
    },
    pie: { izquierda: PIE_CASA_HIEDRA, derecha: numero },
  }
}

/**
 * El documento como texto plano, en el orden en que se lee el PDF. Cubre todo
 * lo que la plantilla imprime (sale del mismo modelo).
 */
export function textoCliente(doc: DocumentoCotizacion): string {
  const L: string[] = []
  L.push(doc.rotulo.toUpperCase())
  L.push(`Fecha: ${doc.fecha}    N°: ${doc.numero}`)
  for (const m of doc.meta) L.push(`${m.etiqueta}: ${m.valor}`)
  if (doc.medios) L.push(`Medios: ${doc.medios}`)
  if (doc.descripcion) L.push(doc.descripcion)
  L.push('')
  L.push('DETALLE BASE')
  const item = (i: ItemDoc, sangria: string) => {
    L.push(`${sangria}- ${i.nombre}${i.precio ? ` · ${i.precio}` : ''}`)
    if (i.descripcion) L.push(`${sangria}    ${i.descripcion.replace(/\n/g, `\n${sangria}    `)}`)
  }
  for (const d of doc.departamentos) {
    L.push(`${d.nombre.toUpperCase()} · ${d.total}`)
    for (const sg of d.subgrupos) {
      L.push(`  ${sg.nombre} · ${sg.total}`)
      for (const i of sg.items) item(i, '    ')
    }
    for (const i of d.items) item(i, '  ')
  }
  L.push('')
  L.push(`Valor (antes de Impuestos): ${doc.totales.netoTexto}`)
  if (doc.totales.ivaIncluidoTexto) L.push(`Valor IVA Incl.: ${doc.totales.ivaIncluidoTexto}`)
  L.push(`TOTAL: ${doc.totales.totalTexto}`)
  if (doc.notas.length) {
    L.push('')
    L.push('NOTAS')
    L.push(...doc.notas)
  }
  L.push('')
  L.push('FACTURACIÓN Y PAGO')
  const p = doc.pago
  L.push(p.tituloFactura.toUpperCase())
  L.push(p.razonSocial, p.direccion, p.rut, p.email)
  if (p.proveedor) L.push(p.proveedor)
  L.push('DATOS DE TRANSFERENCIA')
  L.push(p.banco.titular, p.banco.rut, p.banco.cuenta, p.banco.numero, p.banco.email, p.banco.swift, p.banco.cmf)
  L.push('')
  L.push(`Pie de página: ${doc.pie.izquierda} — ${doc.pie.derecha}`)
  return L.join('\n')
}
