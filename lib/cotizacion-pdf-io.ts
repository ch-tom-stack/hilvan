// lib/cotizacion-pdf-io.ts — cargar y renderizar el PDF de cotización desde
// el servidor sin sesión (agente, compaginado público). dic-2026.
//
// Usa createAdminClient: quien llama ya validó (token de agente, token del
// compaginado o firma). El render es el mismo componente que descarga la app.

import path from 'path'
import fs from 'fs'
import { createElement } from 'react'
import { renderToBuffer } from '@react-pdf/renderer'
import { PDFDocument } from 'pdf-lib'
import { createAdminClient } from '@/lib/supabase/admin'
import type { Cotizacion } from '@/types'
import { numeroCotizacion } from '@/types'
import CotizacionPDF from '@/components/cotizaciones/CotizacionPDF'

export const APP_URL = (process.env.NEXT_PUBLIC_APP_URL || 'https://app.casahiedra.com').replace(/\/$/, '')

export const SELECT_COTIZACION_PDF = `
  *,
  grupo:cotizacion_grupos(*),
  cliente:clientes!cliente_id(*), agencia:clientes!agencia_id(*),
  departamentos:cotizacion_departamentos(
    *,
    subgrupos:cotizacion_subgrupos(*, items:cotizacion_items(*)),
    items:cotizacion_items(*)
  )`

/** Deja en cada departamento solo sus ítems directos (como cargarCotizacionCompleta). */
function normalizar(c: any): Cotizacion {
  for (const dep of c.departamentos ?? []) {
    dep.items = (dep.items ?? []).filter((i: any) => i.subgrupo_id === null)
  }
  return c as Cotizacion
}

export async function cargarCotizacionesAdmin(ids: string[]): Promise<Map<string, Cotizacion>> {
  const out = new Map<string, Cotizacion>()
  if (ids.length === 0) return out
  const admin = createAdminClient()
  const { data, error } = await admin.from('cotizaciones').select(SELECT_COTIZACION_PDF).in('id', ids)
  if (error) throw new Error(error.message)
  for (const c of data ?? []) out.set((c as any).id, normalizar(c))
  return out
}

export async function cargarCotizacionAdmin(id: string): Promise<Cotizacion | null> {
  return (await cargarCotizacionesAdmin([id])).get(id) ?? null
}

let logoCache: string | null = null
export function logoPdfSrc(): string {
  if (!logoCache) {
    const buf = fs.readFileSync(path.join(process.cwd(), 'public/logos/logo-pdf.png'))
    logoCache = `data:image/png;base64,${buf.toString('base64')}`
  }
  return logoCache
}

export async function renderCotizacionPdf(cotizacion: Cotizacion): Promise<Uint8Array> {
  const buf = await renderToBuffer(createElement(CotizacionPDF, { cotizacion, logoSrc: logoPdfSrc() }) as any)
  return new Uint8Array(buf)
}

export async function contarPaginas(pdf: Uint8Array): Promise<number> {
  const doc = await PDFDocument.load(pdf)
  return doc.getPageCount()
}

/** Une PDFs en el orden dado. */
export async function unirPdfs(partes: Uint8Array[]): Promise<Uint8Array> {
  const destino = await PDFDocument.create()
  for (const p of partes) {
    const src = await PDFDocument.load(p)
    const paginas = await destino.copyPages(src, src.getPageIndices())
    for (const pg of paginas) destino.addPage(pg)
  }
  return destino.save()
}

/** Nombre sin caracteres inválidos: "CH-2026-141 - Título.pdf". */
export function nombreArchivoPdf(base: string): string {
  const limpio = base.replace(/[\/\\:*?"<>|]/g, '').replace(/\s+/g, ' ').trim()
  return `${limpio || 'documento'}.pdf`
}

export function nombreArchivoCotizacion(c: Cotizacion): string {
  const num = numeroCotizacion({ grupo: c.grupo, version: c.version, variante: c.variante })
  const titulo = (c.nombre ?? '').trim()
  return nombreArchivoPdf(titulo ? `${num} - ${titulo}` : num)
}
