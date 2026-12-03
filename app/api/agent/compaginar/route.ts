import { NextResponse } from 'next/server'
import { requireAgentToken } from '@/lib/agent-auth'
import { createAdminClient } from '@/lib/supabase/admin'
import { registrarAccion } from '@/lib/agent-audit'
import { validarTitulo, validarIds, validarPortada, type Portada } from '@/lib/compaginado'
import {
  COLUMNAS_COMPAGINADO,
  cotizacionesDe,
  enCompaginado,
  mapaHuellas,
  renderCompaginado,
  salidaCompaginado,
  type CompaginadoRow,
} from '@/lib/compaginado-io'

export const runtime = 'nodejs'
export const maxDuration = 60

const CLAVES = ['titulo', 'cotizacion_ids', 'portada']

// POST /api/agent/compaginar { titulo, cotizacion_ids: [uuid…], portada? }
// Crea un documento compuesto: portada opcional + N cotizaciones en el orden
// dado. Devuelve la URL pública (token no adivinable) que arma el PDF al
// momento con los datos actuales, páginas, índice y el texto de la portada.
// Valida TODO (y prueba el render) antes de escribir. Reversible con deshacer.
export async function POST(req: Request) {
  const unauthorized = requireAgentToken(req)
  if (unauthorized) return unauthorized

  let body: any
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'JSON inválido' }, { status: 400 })
  }
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Body inválido' }, { status: 400 })
  const malas = Object.keys(body).filter(k => !CLAVES.includes(k))
  if (malas.length) return NextResponse.json({ error: `Clave(s) desconocida(s): ${malas.join(', ')}. Válidas: ${CLAVES.join(', ')}` }, { status: 400 })

  const titulo = validarTitulo(body.titulo)
  if (!titulo.ok) return NextResponse.json({ error: titulo.error }, { status: 400 })
  const ids = validarIds(body.cotizacion_ids)
  if (!ids.ok) return NextResponse.json({ error: ids.error }, { status: 400 })
  let portada: Portada | null = null
  if (body.portada !== undefined && body.portada !== null) {
    const p = validarPortada(body.portada)
    if (!p.ok) return NextResponse.json({ error: p.error }, { status: 400 })
    portada = p.valor
  }

  const { cots, faltantes } = await cotizacionesDe(ids.valor)
  if (faltantes.length) {
    return NextResponse.json({ error: `No existen: ${faltantes.join(', ')}` }, { status: 400 })
  }

  const ahora = new Date().toISOString()
  const borrador = {
    titulo: titulo.valor,
    cotizacion_ids: ids.valor,
    portada,
    huellas: mapaHuellas(enCompaginado(cots)),
    portada_editada_en: ahora,
  }

  // Render antes de escribir: si algo no dibuja, no queda nada a medias.
  let render
  try {
    render = await renderCompaginado(borrador)
  } catch (e: any) {
    return NextResponse.json({ error: `No se pudo armar el PDF: ${e?.message ?? e}` }, { status: 500 })
  }

  const admin = createAdminClient()
  const { data, error } = await admin
    .from('compaginados')
    .insert({ ...borrador, token: crypto.randomUUID() })
    .select(COLUMNAS_COMPAGINADO)
    .single()
  if (error || !data) {
    await registrarAccion({ herramienta: 'compaginar', payload: { titulo: titulo.valor, cotizacion_ids: ids.valor }, ok: false, error: error?.message })
    return NextResponse.json({ error: error?.message ?? 'No se pudo guardar' }, { status: 500 })
  }
  const row = data as CompaginadoRow

  const accionId = await registrarAccion({
    herramienta: 'compaginar',
    payload: { titulo: row.titulo, cotizacion_ids: row.cotizacion_ids },
    resultado_tabla: 'compaginados',
    resultado_id: row.id,
    ok: true,
  })

  return NextResponse.json({ ...salidaCompaginado(row, render), accion_id: accionId })
}
