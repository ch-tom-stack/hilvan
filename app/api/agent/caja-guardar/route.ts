import { NextResponse } from 'next/server'
import { requireAgentToken } from '@/lib/agent-auth'
import { createAdminClient } from '@/lib/supabase/admin'
import { registrarAccion } from '@/lib/agent-audit'
import { ErrorCaja, armarCaja, hoyEnChile } from '@/lib/caja-io'
import { ejecutar, prepararAjuste, prepararCedida, prepararManual, prepararSaldo, type Plan, type Resultado } from '@/lib/caja-escribir'

export const runtime = 'nodejs'

// POST /api/agent/caja-guardar (JSON) — lo que se fija a mano en el flujo de caja.
//   { accion: 'fecha' | 'manual' | 'saldo' | 'cedida', confirmar?: true, ...campos }
// Sin `confirmar: true` NO escribe: valida y devuelve en palabras qué haría.
// Nada de esto paga, cobra ni cambia una factura o un gasto. Reversible con
// hilvan_deshacer: cada acción guarda sus operaciones (payload.ops).
const HERRAMIENTA: Record<string, [string, string]> = {
  fecha: ['caja-fijar-fecha', 'caja_ajustes'],
  manual: ['caja-movimiento-manual', 'flujo_caja_manual'],
  saldo: ['caja-saldo', 'saldos_bancarios'],
  cedida: ['factura-cedida', 'facturas_cedidas'],
}

/** La factura exenta de la EIRL cultural también se puede comprometer. */
async function itemsDeLasDosCajas(admin: ReturnType<typeof createAdminClient>, hoy: string) {
  const [a, b] = await Promise.all([armarCaja(admin, { hoy, decisiones: false }), armarCaja(admin, { hoy, caja: 'cultural', decisiones: false })])
  const vistas = new Set(a.items.map(i => i.clave))
  return [...a.items, ...b.items.filter(i => !vistas.has(i.clave))]
}

export async function POST(req: Request) {
  const unauthorized = requireAgentToken(req)
  if (unauthorized) return unauthorized

  let body: any
  try { body = await req.json() } catch { return NextResponse.json({ error: 'JSON inválido' }, { status: 400 }) }
  const { accion, confirmar, ...pedido } = body ?? {}
  if (!HERRAMIENTA[accion]) return NextResponse.json({ error: `accion debe ser ${Object.keys(HERRAMIENTA).join(', ')}` }, { status: 400 })
  const [herramienta, tabla] = HERRAMIENTA[accion]

  const admin = createAdminClient()
  const hoy = hoyEnChile()
  let plan: Resultado<Plan>
  try {
    plan = accion === 'fecha'
      ? await prepararAjuste(admin, await itemsDeLasDosCajas(admin, hoy), pedido, hoy)
      : accion === 'manual' ? await prepararManual(admin, pedido, hoy)
      : accion === 'saldo' ? await prepararSaldo(admin, { ...pedido, origen: 'declarado' }, hoy)
      : await prepararCedida(admin, pedido)
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: e instanceof ErrorCaja ? e.status : 500 })
  }
  if (!plan.ok) return NextResponse.json({ error: plan.error }, { status: plan.status })
  if (confirmar !== true) {
    return NextResponse.json({ guardado: false, haria: plan.valor.descripcion, siguiente: 'Muéstraselo a la persona. Solo con su sí, repite la llamada con confirmar: true.' })
  }

  const r = await ejecutar(admin, plan.valor)
  const accion_id = await registrarAccion({
    herramienta, payload: { descripcion: plan.valor.descripcion, pedido, ops: r.ok ? r.valor.ops : [] },
    resultado_tabla: tabla, resultado_id: r.ok ? r.valor.id : null, ok: r.ok, error: r.ok ? null : r.error,
  })
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
  return NextResponse.json({ guardado: true, hecho: plan.valor.descripcion, id: r.valor.id, accion_id })
}
