// lib/agent-inversiones-io.ts — dedup de documentos entre inversiones y gastos
// (dic-2026). Un documento (RUT emisor + folio) va UNA vez: como gasto o como
// inversión, nunca en las dos — si está en las dos, el estado de resultados lo
// cuenta doble. Lógica pura en lib/agent-inversiones.ts.

import type { SupabaseClient } from '@supabase/supabase-js'
import { claveDedup } from '@/lib/agent-sii'

export interface DocumentoCargado {
  tabla: 'inversiones' | 'rendicion_gastos' | 'rendicion_mensual_gastos'
  id: string
  descripcion: string | null
  monto: number | null
}

/** Dónde está ya cargado ese RUT + folio (puede ser más de un lugar). */
export async function buscarDocumento(
  admin: SupabaseClient,
  rut: string | null,
  folio: string | null,
  excluir?: { tabla: string; id: string },
): Promise<DocumentoCargado[]> {
  if (!folio) return []
  const clave = claveDedup(rut, folio)
  const out: DocumentoCargado[] = []
  const fuentes = [
    { tabla: 'inversiones' as const, rutCol: 'rut_proveedor' },
    { tabla: 'rendicion_gastos' as const, rutCol: 'rut_emisor' },
    { tabla: 'rendicion_mensual_gastos' as const, rutCol: 'rut_emisor' },
  ]
  for (const f of fuentes) {
    const { data, error } = await admin.from(f.tabla).select(`id, descripcion, monto, folio, ${f.rutCol}`).eq('folio', folio)
    if (error) throw new Error(`${f.tabla}: ${error.message}`)
    for (const r of (data ?? []) as any[]) {
      if (excluir && excluir.tabla === f.tabla && excluir.id === r.id) continue
      if (claveDedup(r[f.rutCol], r.folio) === clave) out.push({ tabla: f.tabla, id: r.id, descripcion: r.descripcion, monto: r.monto })
    }
  }
  return out
}

/** Claves (rut|folio) de esos folios que ya están como inversión. */
export async function clavesEnInversiones(admin: SupabaseClient, folios: string[]): Promise<Set<string>> {
  const out = new Set<string>()
  const lista = [...new Set(folios.filter(Boolean))]
  if (lista.length === 0) return out
  const { data, error } = await admin.from('inversiones').select('rut_proveedor, folio').in('folio', lista)
  if (error) throw new Error(`inversiones: ${error.message}`)
  for (const r of (data ?? []) as any[]) out.add(claveDedup(r.rut_proveedor, r.folio))
  return out
}

/** El documento tal como lo importó el SII (para cruzar el monto), o null. */
export async function documentoSii(admin: SupabaseClient, rut: string | null, folio: string | null) {
  if (!folio) return null
  const { data } = await admin
    .from('sii_documentos')
    .select('periodo, rut_emisor, razon_social_emisor, folio, fecha_documento, neto, iva, total, tipo_documento')
    .eq('folio', folio)
    .eq('fuente', 'rcv_compra')
  const clave = claveDedup(rut, folio)
  return ((data ?? []) as any[]).find(d => claveDedup(d.rut_emisor, d.folio) === clave) ?? null
}

export function textoDuplicado(d: DocumentoCargado[]): string {
  return d.map(x => `${x.tabla === 'inversiones' ? 'inversión' : `gasto (${x.tabla})`} ${x.id}${x.descripcion ? ` "${x.descripcion}"` : ''}`).join('; ')
}

/**
 * Para la carga de GASTOS: error si alguno de esos documentos ya está como
 * inversión (null si ninguno). Así no se repite lo de mayo (inversión + gasto).
 */
export async function errorSiYaEsInversion(
  admin: SupabaseClient,
  docs: { rut: string | null; folio: string | null; donde?: string }[],
): Promise<string | null> {
  const enInv = await clavesEnInversiones(admin, docs.map(d => d.folio ?? '').filter(Boolean))
  const malas = docs.filter(d => d.folio && enInv.has(claveDedup(d.rut, d.folio)))
  if (!malas.length) return null
  return `${malas.map(d => `${d.donde ? `${d.donde}: ` : ''}folio ${d.folio} (RUT ${d.rut ?? '—'})`).join('; ')} ya está cargado como INVERSIÓN (hilvan_inversiones). No se carga también como gasto.`
}
