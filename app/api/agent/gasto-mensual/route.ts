import { NextResponse } from 'next/server'
import { requireAgentToken } from '@/lib/agent-auth'
import { createAdminClient } from '@/lib/supabase/admin'
import { calcularMontoBruto, yearParaRetencion } from '@/lib/agent-gastos'
import { registrarAccion } from '@/lib/agent-audit'
import { errorSiYaEsInversion } from '@/lib/agent-inversiones-io'

export const runtime = 'nodejs'

// POST /api/agent/gasto-mensual (JSON)
// Crea un gasto operacional mensual. Acepta `periodo` (YYYY-MM) o
// `rendicion_mensual_id`. Para boletas con monto neto, calcula y persiste el bruto.
export async function POST(req: Request) {
  const unauthorized = requireAgentToken(req)
  if (unauthorized) return unauthorized

  let body: any
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'JSON inválido' }, { status: 400 })
  }

  const {
    periodo,
    rendicion_mensual_id,
    descripcion,
    categoria,
    tipo_documento,
    monto: montoRaw,
    monto_es,
    rut_emisor,
    razon_social_emisor,
    factura_casa_hiedra,
    archivo_url,
    fecha_documento,
    folio,
  } = body ?? {}

  // ── Validaciones ──────────────────────────────────────────────────────────
  if (!descripcion || typeof descripcion !== 'string' || !descripcion.trim()) {
    return NextResponse.json({ error: 'Falta descripcion' }, { status: 400 })
  }
  if (!categoria || typeof categoria !== 'string') {
    return NextResponse.json({ error: 'Falta categoria' }, { status: 400 })
  }
  if (!tipo_documento || typeof tipo_documento !== 'string') {
    return NextResponse.json({ error: 'Falta tipo_documento' }, { status: 400 })
  }
  if (monto_es !== 'neto' && monto_es !== 'bruto') {
    return NextResponse.json({ error: "monto_es debe ser 'neto' o 'bruto'" }, { status: 400 })
  }
  const monto = parseFloat(montoRaw)
  if (!Number.isFinite(monto) || monto <= 0) {
    return NextResponse.json({ error: 'monto inválido' }, { status: 400 })
  }
  if (!periodo && !rendicion_mensual_id) {
    return NextResponse.json({ error: 'Falta periodo o rendicion_mensual_id' }, { status: 400 })
  }
  if (periodo && !/^\d{4}-\d{2}$/.test(periodo)) {
    return NextResponse.json({ error: 'periodo inválido (formato YYYY-MM)' }, { status: 400 })
  }
  if (fecha_documento != null && (typeof fecha_documento !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(fecha_documento))) {
    return NextResponse.json({ error: 'fecha_documento inválida (formato YYYY-MM-DD)' }, { status: 400 })
  }

  const admin = createAdminClient()

  // Un documento que ya está como inversión (CH-6) no se carga también como gasto.
  if (folio) {
    try {
      const err = await errorSiYaEsInversion(admin, [{ rut: rut_emisor || null, folio: String(folio) }])
      if (err) return NextResponse.json({ error: err }, { status: 409 })
    } catch (e: any) {
      return NextResponse.json({ error: e?.message ?? String(e) }, { status: 500 })
    }
  }

  // ── Resolver rendición mensual (obtener o crear) ──────────────────────────
  let rendicionId: string = rendicion_mensual_id
  if (!rendicionId) {
    const periodoDate = `${periodo}-01`
    const { data: existente } = await admin
      .from('rendiciones_mensuales')
      .select('id')
      .eq('periodo', periodoDate)
      .maybeSingle()
    if (existente) {
      rendicionId = existente.id
    } else {
      const { data: creada, error: eCrear } = await admin
        .from('rendiciones_mensuales')
        .insert({ periodo: periodoDate })
        .select('id')
        .single()
      if (eCrear) return NextResponse.json({ error: eCrear.message }, { status: 500 })
      rendicionId = creada.id
    }
  }

  // ── Calcular bruto: persistimos SIEMPRE el bruto ──────────────────────────
  // La tasa de retención depende del año de la boleta (Ley 21.133): usar el
  // año de `fecha_documento` si viene; si no, el del período; si no, el actual.
  const year = yearParaRetencion(fecha_documento, periodo)
  const { montoBruto, retencion, neto } = calcularMontoBruto({ monto, monto_es, tipo_documento, year })

  // ── Insertar gasto ────────────────────────────────────────────────────────
  const insert = {
    rendicion_mensual_id: rendicionId,
    descripcion: descripcion.trim(),
    categoria,
    tipo_documento,
    monto: montoBruto,
    cargado_por: 'Agente IA',
    rut_emisor: rut_emisor || null,
    razon_social_emisor: razon_social_emisor || null,
    factura_casa_hiedra: factura_casa_hiedra ?? false,
    archivo_url: archivo_url || null,
    fecha_documento: fecha_documento || null,
    folio: folio || null,
  }

  const { data, error } = await admin
    .from('rendicion_mensual_gastos')
    .insert(insert)
    .select('id')
    .single()

  if (error) {
    await registrarAccion({
      herramienta: 'gasto-mensual',
      payload: body,
      ok: false,
      error: error.message,
      archivo_url: archivo_url || null,
    })
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  await registrarAccion({
    herramienta: 'gasto-mensual',
    payload: body,
    resultado_tabla: 'rendicion_mensual_gastos',
    resultado_id: data.id,
    archivo_url: archivo_url || null,
    ok: true,
  })

  return NextResponse.json({ id: data.id, monto_bruto: montoBruto, retencion, neto })
}
