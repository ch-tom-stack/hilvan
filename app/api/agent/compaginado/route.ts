import { NextResponse } from 'next/server'
import { requireAgentToken } from '@/lib/agent-auth'
import { cargarCompaginado, renderCompaginado, salidaCompaginado } from '@/lib/compaginado-io'

export const runtime = 'nodejs'
export const maxDuration = 60

// GET /api/agent/compaginado?compaginado_id=<uuid>
// Lee un compaginado: URL, páginas e índice ACTUALES (las cotizaciones se
// renderizan con sus datos de hoy), la portada y su texto, y `avisos` si alguna
// cotización cambió después de la última edición de la portada. Solo lectura.
export async function GET(req: Request) {
  const unauthorized = requireAgentToken(req)
  if (unauthorized) return unauthorized

  const id = new URL(req.url).searchParams.get('compaginado_id')?.trim() ?? ''
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'Falta compaginado_id (uuid)' }, { status: 400 })

  const row = await cargarCompaginado({ id })
  if (!row) return NextResponse.json({ error: 'Compaginado no encontrado' }, { status: 404 })

  try {
    return NextResponse.json(salidaCompaginado(row, await renderCompaginado(row)))
  } catch (e: any) {
    return NextResponse.json({ error: `No se pudo armar el PDF: ${e?.message ?? e}` }, { status: 500 })
  }
}
