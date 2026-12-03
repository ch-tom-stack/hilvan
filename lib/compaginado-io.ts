// lib/compaginado-io.ts — base y render de los compaginados (dic-2026).
// Lógica pura en lib/compaginado.ts. Service role: quien llama ya validó
// (token de agente o token público del compaginado).

import { createElement } from 'react'
import { renderToBuffer } from '@react-pdf/renderer'
import { createAdminClient } from '@/lib/supabase/admin'
import type { Cotizacion } from '@/types'
import { documentoCotizacion, textoCliente, fechaLargaChile } from '@/lib/cotizacion-documento'
import {
  cargarCotizacionesAdmin,
  renderCotizacionPdf,
  contarPaginas,
  unirPdfs,
  logoPdfSrc,
  nombreArchivoPdf,
  APP_URL,
} from '@/lib/cotizacion-pdf-io'
import {
  huella,
  numerosGrupo,
  textoPortada,
  avisosCompaginado,
  type Portada,
  type CotizacionEnCompaginado,
} from '@/lib/compaginado'
import PortadaPDF from '@/components/cotizaciones/PortadaPDF'

export interface CompaginadoRow {
  id: string
  token: string
  titulo: string
  cotizacion_ids: string[]
  portada: Portada | null
  huellas: Record<string, string>
  portada_editada_en: string
  created_at: string
  updated_at: string
}

export const COLUMNAS_COMPAGINADO = 'id, token, titulo, cotizacion_ids, portada, huellas, portada_editada_en, created_at, updated_at'

export async function cargarCompaginado(por: { id?: string; token?: string }): Promise<CompaginadoRow | null> {
  const admin = createAdminClient()
  let q = admin.from('compaginados').select(COLUMNAS_COMPAGINADO)
  if (por.id) q = q.eq('id', por.id)
  else if (por.token) q = q.eq('token', por.token)
  else return null
  const { data, error } = await q.maybeSingle()
  if (error) throw new Error(error.message)
  return (data as CompaginadoRow | null) ?? null
}

export function urlCompaginado(token: string): string {
  return `${APP_URL}/api/compaginado/${token}/pdf`
}

/** Las cotizaciones en el orden pedido + las que ya no existen. */
export async function cotizacionesDe(ids: string[]): Promise<{ cots: Cotizacion[]; faltantes: string[] }> {
  const mapa = await cargarCotizacionesAdmin(ids)
  const cots: Cotizacion[] = []
  const faltantes: string[] = []
  for (const id of ids) {
    const c = mapa.get(id)
    if (c) cots.push(c)
    else faltantes.push(id)
  }
  return { cots, faltantes }
}

/** Número, nombre y huella de lo que lee el cliente en cada cotización. */
export function enCompaginado(cots: Cotizacion[]): CotizacionEnCompaginado[] {
  return cots.map(c => {
    const doc = documentoCotizacion(c)
    return { id: c.id, numero: doc.numero, nombre: c.nombre, huella: huella(textoCliente(doc)) }
  })
}

export function mapaHuellas(xs: CotizacionEnCompaginado[]): Record<string, string> {
  return Object.fromEntries(xs.map(x => [x.id, x.huella]))
}

export interface CompaginadoRender {
  pdf: Uint8Array
  paginas: number
  indice: { parte: 'portada' | 'cotizacion'; cotizacion_id?: string; numero?: string; nombre?: string; pagina_inicio: number; paginas: number }[]
  texto_portada: string | null
  avisos: string[]
  cotizaciones_cambiadas: string[]
  nombre_archivo: string
}

/**
 * Arma el PDF: portada (si hay) + cada cotización con sus datos ACTUALES, en
 * el orden guardado. Se usa al descargar y al crear/leer/editar (para devolver
 * páginas, índice y avisos).
 */
export async function renderCompaginado(c: Pick<CompaginadoRow, 'titulo' | 'cotizacion_ids' | 'portada' | 'huellas' | 'portada_editada_en'>): Promise<CompaginadoRender> {
  const { cots, faltantes } = await cotizacionesDe(c.cotizacion_ids)
  const actuales = enCompaginado(cots)
  const numeros = numerosGrupo(cots.map(x => x.grupo?.numero_base))
  const fecha = fechaLargaChile(c.portada_editada_en)
  const logo = logoPdfSrc()

  const partes: Uint8Array[] = []
  const indice: CompaginadoRender['indice'] = []
  let pagina = 1
  let texto_portada: string | null = null

  if (c.portada) {
    const buf = new Uint8Array(await renderToBuffer(
      createElement(PortadaPDF, { portada: c.portada, fecha, numeros, logoSrc: logo }) as any,
    ))
    const n = await contarPaginas(buf)
    partes.push(buf)
    indice.push({ parte: 'portada', pagina_inicio: pagina, paginas: n })
    pagina += n
    texto_portada = textoPortada(c.portada, { fecha, numeros })
  }

  for (const [i, cot] of cots.entries()) {
    const buf = await renderCotizacionPdf(cot)
    const n = await contarPaginas(buf)
    partes.push(buf)
    indice.push({ parte: 'cotizacion', cotizacion_id: cot.id, numero: actuales[i].numero, nombre: cot.nombre, pagina_inicio: pagina, paginas: n })
    pagina += n
  }

  if (partes.length === 0) throw new Error('El compaginado no tiene ninguna cotización vigente ni portada')

  const { avisos, cambiadas } = avisosCompaginado({
    tienePortada: !!c.portada,
    guardadas: c.huellas ?? {},
    actuales,
    faltantes,
  })

  return {
    pdf: await unirPdfs(partes),
    paginas: pagina - 1,
    indice,
    texto_portada,
    avisos,
    cotizaciones_cambiadas: cambiadas,
    nombre_archivo: nombreArchivoPdf(c.titulo),
  }
}

/** Lo que devuelven las tools (sin el binario). */
export function salidaCompaginado(row: CompaginadoRow, r: CompaginadoRender) {
  return {
    compaginado_id: row.id,
    titulo: row.titulo,
    url: urlCompaginado(row.token),
    nombre_archivo: r.nombre_archivo,
    paginas: r.paginas,
    indice: r.indice,
    cotizacion_ids: row.cotizacion_ids,
    tiene_portada: !!row.portada,
    portada_editada_en: row.portada_editada_en,
    texto_portada: r.texto_portada,
    avisos: r.avisos,
    cotizaciones_cambiadas: r.cotizaciones_cambiadas,
    portada: row.portada,
  }
}
