import { NextResponse } from 'next/server'
import { requireAgentToken } from '@/lib/agent-auth'
import { createAdminClient } from '@/lib/supabase/admin'
import { ErrorCaja, armarCaja } from '@/lib/caja-io'
import { HORIZONTE_MAX, aplicarEscenario, fechaOk, proyectar, resumenTexto, soloConfirmado } from '@/lib/caja'
import { itemParaAgente } from '@/lib/agent-caja'

export const runtime = 'nodejs'

// POST /api/agent/caja (JSON) — línea de tiempo del flujo de caja. SOLO LEE.
//   { dias? (1–365, default 90), caja? 'empresa'|'cultural', solo_confirmado?,
//     detalle? (agrega el saldo de cada día, también los sin movimientos),
//     escenario?: { mover?: {clave: 'AAAA-MM-DD'}, excluir?: [clave] } }
// El escenario recalcula sin guardar nada. `solo_confirmado` es el peor caso:
// quita las entradas no confirmadas y deja TODAS las salidas.
export async function POST(req: Request) {
  const unauthorized = requireAgentToken(req)
  if (unauthorized) return unauthorized

  let body: any
  try { body = await req.json() } catch { return NextResponse.json({ error: 'JSON inválido' }, { status: 400 }) }

  const dias = Number(body?.dias ?? 90)
  if (!Number.isInteger(dias) || dias < 1 || dias > HORIZONTE_MAX) return NextResponse.json({ error: `dias debe ser un entero entre 1 y ${HORIZONTE_MAX}` }, { status: 400 })
  const caja = body?.caja ?? 'empresa'
  if (caja !== 'empresa' && caja !== 'cultural') return NextResponse.json({ error: "caja debe ser 'empresa' o 'cultural'" }, { status: 400 })
  const mover = body?.escenario?.mover ?? {}
  const excluir = body?.escenario?.excluir ?? []
  if (typeof mover !== 'object' || Array.isArray(mover) || Object.values(mover).some(f => !fechaOk(f))) return NextResponse.json({ error: 'escenario.mover debe ser {clave: "AAAA-MM-DD"}' }, { status: 400 })
  if (!Array.isArray(excluir) || excluir.some(c => typeof c !== 'string')) return NextResponse.json({ error: 'escenario.excluir debe ser una lista de claves' }, { status: 400 })

  try {
    const v = await armarCaja(createAdminClient(), { caja, decisiones: true })
    const hayEscenario = Object.keys(mover).length > 0 || excluir.length > 0
    const esc = aplicarEscenario(v.items, { mover, excluir }, v.hoy)
    if (esc.desconocidas.length) return NextResponse.json({ error: `No existen estos movimientos: ${esc.desconocidas.join(', ')}` }, { status: 404 })
    const o = { saldo: v.saldo.saldo, hoy: v.hoy, dias }
    const items = body?.solo_confirmado ? soloConfirmado(esc.items) : esc.items
    const p = proyectar(items, o)
    const base = hayEscenario ? proyectar(body?.solo_confirmado ? soloConfirmado(v.items) : v.items, o) : null
    const peor = body?.solo_confirmado ? null : proyectar(soloConfirmado(esc.items), o)
    const dentro = items.filter(i => i.fecha && i.fecha <= p.hasta).sort((a, b) => a.fecha!.localeCompare(b.fecha!))

    return NextResponse.json({
      hoy: v.hoy,
      caja,
      resumen: resumenTexto(p, v.saldo),
      ...(v.saldo.incompleto ? { aviso_saldo: 'El saldo de partida está incompleto: no digas que alcanza o que falta sin pedir antes el saldo que falta.' } : {}),
      saldo_partida: v.saldo,
      proyeccion: {
        hasta: p.hasta, saldo_final: p.saldo_final, punto_mas_bajo: p.minimo, primera_fecha_negativa: p.primera_negativa,
        proxima_entrada_grande: p.proxima_grande, sobra_hasta_entonces: p.proxima_grande ? p.margen : null, total_entra: p.entra, total_sale: p.sale,
      },
      ...(peor ? { solo_confirmado: { punto_mas_bajo: peor.minimo, primera_fecha_negativa: peor.primera_negativa, saldo_final: peor.saldo_final } } : {}),
      ...(base ? { sin_escenario: { punto_mas_bajo: base.minimo, primera_fecha_negativa: base.primera_negativa, saldo_final: base.saldo_final } } : {}),
      semanas: p.semanas.map(({ items: i, ...s }) => ({ ...s, movimientos: i.map(x => x.clave) })),
      dias: p.dias.filter(d => body?.detalle || d.entra || d.sale),
      movimientos: dentro.map(itemParaAgente),
      no_suman: items.filter(i => !i.fecha).map(itemParaAgente),
      despues: items.filter(i => i.fecha && i.fecha > p.hasta).length,
      avisos: v.avisos,
      por_revisar: v.por_revisar,
    })
  } catch (e) {
    const status = e instanceof ErrorCaja ? e.status : 500
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status })
  }
}
