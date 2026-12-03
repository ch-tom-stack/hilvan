import { NextResponse } from 'next/server'
import { requireAgentToken } from '@/lib/agent-auth'
import { createAdminClient } from '@/lib/supabase/admin'
import { registrarAccion } from '@/lib/agent-audit'
import { validarTitulo, validarIds, validarPortada, type Portada } from '@/lib/compaginado'
import {
  COLUMNAS_COMPAGINADO,
  cargarCompaginado,
  cotizacionesDe,
  enCompaginado,
  mapaHuellas,
  renderCompaginado,
  salidaCompaginado,
  type CompaginadoRow,
} from '@/lib/compaginado-io'

export const runtime = 'nodejs'
export const maxDuration = 60

const CLAVES = ['compaginado_id', 'titulo', 'cotizacion_ids', 'portada', 'portada_al_dia']

// POST /api/agent/compaginado-editar
//   { compaginado_id, titulo?, cotizacion_ids?, portada? (null = sin portada), portada_al_dia? }
// Cambia título, orden/lista de cotizaciones o la portada. Editar la portada
// (o portada_al_dia=true: "la revisé y sigue correcta") vuelve a tomar la
// huella de las cotizaciones, así desaparece el aviso de desfase. La URL no
// cambia. Valida TODO y prueba el render antes de escribir. Reversible con deshacer.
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

  const id = typeof body.compaginado_id === 'string' ? body.compaginado_id.trim() : ''
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'Falta compaginado_id (uuid)' }, { status: 400 })
  const previo = await cargarCompaginado({ id })
  if (!previo) return NextResponse.json({ error: 'Compaginado no encontrado' }, { status: 404 })

  const cambios: Partial<Pick<CompaginadoRow, 'titulo' | 'cotizacion_ids' | 'portada' | 'huellas' | 'portada_editada_en'>> = {}

  if (body.titulo !== undefined) {
    const t = validarTitulo(body.titulo)
    if (!t.ok) return NextResponse.json({ error: t.error }, { status: 400 })
    cambios.titulo = t.valor
  }
  if (body.cotizacion_ids !== undefined) {
    const ids = validarIds(body.cotizacion_ids)
    if (!ids.ok) return NextResponse.json({ error: ids.error }, { status: 400 })
    cambios.cotizacion_ids = ids.valor
  }
  let tocaPortada = false
  if (body.portada !== undefined) {
    let portada: Portada | null = null
    if (body.portada !== null) {
      const p = validarPortada(body.portada)
      if (!p.ok) return NextResponse.json({ error: p.error }, { status: 400 })
      portada = p.valor
    }
    cambios.portada = portada
    tocaPortada = true
  }
  if (body.portada_al_dia !== undefined) {
    if (typeof body.portada_al_dia !== 'boolean') return NextResponse.json({ error: 'portada_al_dia debe ser boolean' }, { status: 400 })
    if (body.portada_al_dia) tocaPortada = true
  }
  if (Object.keys(cambios).length === 0 && !tocaPortada) {
    return NextResponse.json({ error: 'Debe venir al menos un cambio (titulo, cotizacion_ids, portada o portada_al_dia)' }, { status: 400 })
  }

  const idsFinales = cambios.cotizacion_ids ?? previo.cotizacion_ids
  if (cambios.cotizacion_ids) {
    const { faltantes } = await cotizacionesDe(idsFinales)
    if (faltantes.length) return NextResponse.json({ error: `No existen: ${faltantes.join(', ')}` }, { status: 400 })
  }
  if (tocaPortada) {
    // La portada queda "escrita contra" las cotizaciones tal como están hoy.
    const { cots } = await cotizacionesDe(idsFinales)
    cambios.huellas = mapaHuellas(enCompaginado(cots))
    cambios.portada_editada_en = new Date().toISOString()
  }

  const nuevo: CompaginadoRow = { ...previo, ...cambios }
  let render
  try {
    render = await renderCompaginado(nuevo)
  } catch (e: any) {
    return NextResponse.json({ error: `No se pudo armar el PDF: ${e?.message ?? e}` }, { status: 500 })
  }

  // Lo previo de cada columna tocada, para deshacer.
  const antes: Record<string, unknown> = {}
  for (const k of Object.keys(cambios)) antes[k] = (previo as any)[k]

  const admin = createAdminClient()
  const { data, error } = await admin
    .from('compaginados')
    .update({ ...cambios, updated_at: new Date().toISOString() })
    .eq('id', id)
    .select(COLUMNAS_COMPAGINADO)
    .single()
  if (error || !data) {
    await registrarAccion({ herramienta: 'compaginado-editar', payload: body, ok: false, error: error?.message })
    return NextResponse.json({ error: error?.message ?? 'No se pudo guardar' }, { status: 500 })
  }

  const accionId = await registrarAccion({
    herramienta: 'compaginado-editar',
    payload: { compaginado_id: id, previo: antes, cambios: Object.keys(cambios) },
    resultado_tabla: 'compaginados',
    resultado_id: id,
    ok: true,
  })

  return NextResponse.json({ ...salidaCompaginado(data as CompaginadoRow, render), accion_id: accionId })
}
