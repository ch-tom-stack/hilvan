import { NextResponse } from 'next/server'
import { requireAgentToken } from '@/lib/agent-auth'
import { createAdminClient } from '@/lib/supabase/admin'
import { registrarAccion } from '@/lib/agent-audit'
import { validarInversionNueva, desglose } from '@/lib/agent-inversiones'
import { buscarDocumento, textoDuplicado } from '@/lib/agent-inversiones-io'

export const runtime = 'nodejs'

// POST /api/agent/gasto-a-inversion
//   { gasto_id, origen: 'mensual'|'proyecto', tipo, motivo,
//     descripcion?, fecha_compra?, credito_fiscal?, tratamiento_contable?, notas? }
// Un gasto que en realidad es una compra de activo pasa a `inversiones` en un
// paso: crea la inversión con los datos del documento (RUT, razón social,
// folio, fecha, monto bruto) y borra el gasto. Reversible: deshacer borra la
// inversión y reinserta el gasto con su mismo id.
// No se mueve un gasto conciliado o en un lote de pagos (las inversiones no se
// concilian; se perdería el vínculo). Si el documento YA está como inversión,
// lo que sobra es el gasto: hilvan_eliminar_gasto.
const CLAVES = ['gasto_id', 'origen', 'tipo', 'motivo', 'descripcion', 'fecha_compra', 'credito_fiscal', 'tratamiento_contable', 'notas']

export async function POST(req: Request) {
  const unauthorized = requireAgentToken(req)
  if (unauthorized) return unauthorized

  let body: any
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'JSON inválido' }, { status: 400 })
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return NextResponse.json({ error: 'Body inválido' }, { status: 400 })
  const malas = Object.keys(body).filter(k => !CLAVES.includes(k))
  if (malas.length) return NextResponse.json({ error: `Clave(s) desconocida(s): ${malas.join(', ')}. Válidas: ${CLAVES.join(', ')}` }, { status: 400 })

  const { gasto_id, origen, motivo } = body
  if (typeof gasto_id !== 'string' || !gasto_id) return NextResponse.json({ error: 'Falta gasto_id' }, { status: 400 })
  if (origen !== 'mensual' && origen !== 'proyecto') return NextResponse.json({ error: "origen debe ser 'mensual' o 'proyecto'" }, { status: 400 })
  if (typeof motivo !== 'string' || !motivo.trim()) return NextResponse.json({ error: 'motivo es obligatorio' }, { status: 400 })

  const tabla = origen === 'mensual' ? 'rendicion_mensual_gastos' : 'rendicion_gastos'
  const admin = createAdminClient()

  const { data: gasto, error: eLeer } = await admin.from(tabla).select('*').eq('id', gasto_id).maybeSingle()
  if (eLeer) return NextResponse.json({ error: eLeer.message }, { status: 500 })
  if (!gasto) return NextResponse.json({ error: 'Gasto no encontrado' }, { status: 404 })

  // ── Vínculos que se romperían ─────────────────────────────────────────────
  const [{ data: conc, error: eC }, { data: lote, error: eL }] = await Promise.all([
    admin.from('conciliaciones').select('id, movimiento_id').eq('match_tabla', tabla).eq('match_id', gasto_id),
    admin.from('pagos_lote_items').select('id, lote_id').eq('origen_tabla', tabla).eq('origen_id', gasto_id),
  ])
  if (eC || eL) return NextResponse.json({ error: (eC ?? eL)!.message }, { status: 500 })
  if (conc?.length) {
    return NextResponse.json({
      error: 'El gasto está conciliado con un movimiento del banco; las inversiones no se concilian. Decide con el usuario: desconciliar primero (y perder el vínculo con el cargo) o dejarlo como está.',
      conciliaciones: conc,
    }, { status: 409 })
  }
  if (lote?.length) return NextResponse.json({ error: 'El gasto está en un lote de transferencias masivas; sácalo del lote primero.', lotes: lote }, { status: 409 })

  // ── La inversión, con las mismas reglas que inversion-crear ──────────────
  const v = validarInversionNueva({
    descripcion: body.descripcion ?? gasto.descripcion,
    tipo: body.tipo,
    fecha_compra: body.fecha_compra ?? gasto.fecha_documento,
    monto: gasto.monto,
    monto_es: 'bruto',
    rut_emisor: gasto.rut_emisor ?? undefined,
    razon_social_emisor: gasto.razon_social_emisor ?? undefined,
    folio: gasto.folio ?? undefined,
    tipo_documento: gasto.tipo_documento === 'factura' ? 'factura' : 'sin_documento',
    credito_fiscal: typeof body.credito_fiscal === 'boolean' ? body.credito_fiscal : gasto.factura_casa_hiedra === true,
    tratamiento_contable: body.tratamiento_contable,
    comprobante_url: gasto.archivo_url ?? gasto.foto_url ?? undefined,
    notas: body.notas ?? `Movida desde gasto ${origen} ${gasto_id}: ${motivo.trim()}`,
  })
  if (!v.ok) return NextResponse.json({ error: `El gasto no alcanza para una inversión: ${v.error}` }, { status: 400 })
  const fila = v.valor

  try {
    const dup = (await buscarDocumento(admin, fila.rut_proveedor, fila.folio)).filter(d => !(d.tabla === tabla && d.id === gasto_id))
    if (dup.length) {
      return NextResponse.json({
        error: `Ese documento ya está cargado en otro lado: ${textoDuplicado(dup)}. Si ya es inversión, lo que sobra es este gasto: hilvan_eliminar_gasto (confirmándolo con el usuario).`,
        ya_cargado: dup,
      }, { status: 409 })
    }
  } catch (e: any) {
    return NextResponse.json({ error: e?.message ?? String(e) }, { status: 500 })
  }

  // ── Crear la inversión y borrar el gasto (si el borrado falla, se revierte) ─
  const { data: inv, error: eIns } = await admin.from('inversiones').insert(fila).select('*').single()
  if (eIns || !inv) return NextResponse.json({ error: eIns?.message ?? 'No se pudo crear la inversión' }, { status: eIns?.code === '23505' ? 409 : 500 })

  const { error: eDel } = await admin.from(tabla).delete().eq('id', gasto_id)
  if (eDel) {
    const { error: eRev } = await admin.from('inversiones').delete().eq('id', inv.id)
    await registrarAccion({ herramienta: 'gasto-a-inversion', payload: { gasto_id, origen, error: eDel.message, revertido: !eRev }, ok: false, error: eDel.message })
    return NextResponse.json({ error: `No se pudo borrar el gasto (${eDel.message}); ${eRev ? `y la inversión ${inv.id} quedó creada: bórrala a mano` : 'no se cambió nada'}` }, { status: 500 })
  }

  const accionId = await registrarAccion({
    herramienta: 'gasto-a-inversion',
    payload: { gasto_tabla: tabla, gasto: gasto, inversion_id: inv.id, motivo: motivo.trim() },
    resultado_tabla: 'inversiones',
    resultado_id: inv.id,
    ok: true,
  })

  return NextResponse.json({
    ok: true,
    inversion_id: inv.id,
    inversion: inv,
    ...desglose(inv),
    gasto_borrado: { tabla, id: gasto_id, monto: gasto.monto },
    accion_id: accionId,
  })
}
