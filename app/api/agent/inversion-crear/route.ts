import { NextResponse } from 'next/server'
import { requireAgentToken } from '@/lib/agent-auth'
import { createAdminClient } from '@/lib/supabase/admin'
import { registrarAccion } from '@/lib/agent-audit'
import { validarInversionNueva, desglose } from '@/lib/agent-inversiones'
import { buscarDocumento, documentoSii, textoDuplicado } from '@/lib/agent-inversiones-io'

export const runtime = 'nodejs'

// POST /api/agent/inversion-crear
// Registra una inversión de capital (CH-6, tabla `inversiones`, la misma de
// /financiero/inversiones). No es gasto: el estado de resultados la muestra
// aparte. Reglas:
//   - Mismos campos/valores que la UI (lib/agent-inversiones.ts).
//   - 409 si ese RUT + folio ya está como inversión o como gasto.
//   - Si el documento está en el RCV importado, el monto bruto debe calzar con
//     su total (±$2): evita cargar el neto como si fuera el total.
//   - Reversible con /api/agent/deshacer (borra la fila).
// Solo registra: nada de consejo de inversión.
export async function POST(req: Request) {
  const unauthorized = requireAgentToken(req)
  if (unauthorized) return unauthorized

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'JSON inválido' }, { status: 400 })
  }

  const v = validarInversionNueva(body)
  if (!v.ok) return NextResponse.json({ error: v.error }, { status: 400 })
  const fila = v.valor

  const admin = createAdminClient()
  try {
    const dup = await buscarDocumento(admin, fila.rut_proveedor, fila.folio)
    if (dup.length) {
      return NextResponse.json({
        error: `Ese documento (RUT ${fila.rut_proveedor}, folio ${fila.folio}) ya está cargado: ${textoDuplicado(dup)}. Si estaba como gasto y es una inversión, usa hilvan_gasto_a_inversion.`,
        ya_cargado: dup,
      }, { status: 409 })
    }
    const sii = await documentoSii(admin, fila.rut_proveedor, fila.folio)
    if (sii && Number.isFinite(Number(sii.total)) && Math.abs(Number(sii.total) - fila.monto) > 2) {
      return NextResponse.json({
        error: `El monto bruto (${fila.monto}) no calza con el total del SII (${sii.total}; neto ${sii.neto}, IVA ${sii.iva}). Revisa monto y monto_es.`,
        sii,
      }, { status: 400 })
    }

    const { data, error } = await admin.from('inversiones').insert(fila).select('*').single()
    if (error || !data) {
      await registrarAccion({ herramienta: 'inversion-crear', payload: fila, ok: false, error: error?.message })
      const status = error?.code === '23505' ? 409 : 500
      return NextResponse.json({ error: error?.message ?? 'No se pudo crear' }, { status })
    }

    const accionId = await registrarAccion({
      herramienta: 'inversion-crear',
      payload: { fila },
      resultado_tabla: 'inversiones',
      resultado_id: data.id,
      ok: true,
    })

    return NextResponse.json({
      ok: true,
      inversion_id: data.id,
      inversion: data,
      ...desglose(data),
      sii_rcv: sii ? { periodo: sii.periodo, total: sii.total, calza: true } : null,
      accion_id: accionId,
    })
  } catch (e: any) {
    return NextResponse.json({ error: e?.message ?? String(e) }, { status: 500 })
  }
}
