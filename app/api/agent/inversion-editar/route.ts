import { NextResponse } from 'next/server'
import { requireAgentToken } from '@/lib/agent-auth'
import { createAdminClient } from '@/lib/supabase/admin'
import { registrarAccion } from '@/lib/agent-audit'
import { validarEdicionInversion, desglose, type FilaInversion } from '@/lib/agent-inversiones'
import { buscarDocumento, textoDuplicado } from '@/lib/agent-inversiones-io'

export const runtime = 'nodejs'

// POST /api/agent/inversion-editar { inversion_id, ...campos de inversion-crear }
// Corrige una inversión: descripción, tipo, fecha, monto (+monto_es),
// documento (rut/razón social/folio/tipo/crédito fiscal), tratamiento, notas.
// La fila resultante se valida con las mismas reglas que al crear y no puede
// chocar con otro documento cargado. Reversible (restaura `previo`).
export async function POST(req: Request) {
  const unauthorized = requireAgentToken(req)
  if (unauthorized) return unauthorized

  let body: any
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'JSON inválido' }, { status: 400 })
  }
  const id = typeof body?.inversion_id === 'string' ? body.inversion_id.trim() : ''
  if (!id) return NextResponse.json({ error: 'Falta inversion_id' }, { status: 400 })

  const admin = createAdminClient()
  const { data: actual, error: eLeer } = await admin.from('inversiones').select('*').eq('id', id).maybeSingle()
  if (eLeer) return NextResponse.json({ error: eLeer.message }, { status: 500 })
  if (!actual) return NextResponse.json({ error: 'Inversión no encontrada' }, { status: 404 })

  const v = validarEdicionInversion(body, actual as FilaInversion)
  if (!v.ok) return NextResponse.json({ error: v.error }, { status: 400 })
  const cambios = v.valor
  if (Object.keys(cambios).length === 0) return NextResponse.json({ ok: true, sin_cambios: true, inversion: actual })

  try {
    const rut = cambios.rut_proveedor !== undefined ? cambios.rut_proveedor : actual.rut_proveedor
    const folio = cambios.folio !== undefined ? cambios.folio : actual.folio
    if (cambios.rut_proveedor !== undefined || cambios.folio !== undefined) {
      const dup = await buscarDocumento(admin, rut, folio, { tabla: 'inversiones', id })
      if (dup.length) return NextResponse.json({ error: `Ese documento ya está cargado: ${textoDuplicado(dup)}`, ya_cargado: dup }, { status: 409 })
    }
  } catch (e: any) {
    return NextResponse.json({ error: e?.message ?? String(e) }, { status: 500 })
  }

  const previo: Record<string, unknown> = {}
  for (const k of Object.keys(cambios)) previo[k] = (actual as any)[k] ?? null

  const { data, error } = await admin.from('inversiones').update(cambios).eq('id', id).select('*').single()
  if (error || !data) {
    await registrarAccion({ herramienta: 'inversion-editar', payload: body, ok: false, error: error?.message })
    return NextResponse.json({ error: error?.message ?? 'No se pudo editar' }, { status: error?.code === '23505' ? 409 : 500 })
  }

  const accionId = await registrarAccion({
    herramienta: 'inversion-editar',
    payload: { inversion_id: id, previo, cambios },
    resultado_tabla: 'inversiones',
    resultado_id: id,
    ok: true,
  })

  return NextResponse.json({ ok: true, inversion: data, ...desglose(data), cambios, previo, accion_id: accionId })
}
