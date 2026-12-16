import { NextResponse } from 'next/server'
import { requireAgentToken } from '@/lib/agent-auth'
import { createAdminClient } from '@/lib/supabase/admin'
import { ErrorCaja, armarCaja } from '@/lib/caja-io'
import { HORIZONTE_MAX, proyectar, resumenTexto } from '@/lib/caja'

export const runtime = 'nodejs'

// GET /api/agent/proyeccion-caja?dias=90&saldo_inicial=
// La versión corta de /api/agent/caja, con el formato de siempre: usa el mismo
// motor (lib/caja.ts), así que los números son los de /financiero/flujo.
//   dias          — horizonte, 1 a 365 (default 90)
//   saldo_inicial — opcional: reemplaza el saldo de los bancos que ya conoce Hilván
// plazo_cobro, plazo_aprobado, dia_nomina y dias_gasto_pend ya no existen: los
// plazos son de cada cliente y los días, de cada movimiento.
const VIEJOS = ['plazo_cobro', 'plazo_aprobado', 'dia_nomina', 'dias_gasto_pend']

export async function GET(req: Request) {
  const unauthorized = requireAgentToken(req)
  if (unauthorized) return unauthorized

  const { searchParams } = new URL(req.url)
  const dias = Number(searchParams.get('dias') ?? 90)
  if (!Number.isInteger(dias) || dias < 1 || dias > HORIZONTE_MAX) return NextResponse.json({ error: `dias debe ser un entero entre 1 y ${HORIZONTE_MAX}` }, { status: 400 })
  const pedido = searchParams.get('saldo_inicial')?.trim()
  const saldoPedido = pedido ? Number(pedido) : null
  if (saldoPedido !== null && !Number.isFinite(saldoPedido)) return NextResponse.json({ error: 'saldo_inicial debe ser un número válido' }, { status: 400 })

  try {
    const v = await armarCaja(createAdminClient(), { decisiones: false })
    const saldo = saldoPedido === null ? v.saldo : { ...v.saldo, saldo: Math.round(saldoPedido), incompleto: false, desactualizado: false }
    const p = proyectar(v.items, { saldo: saldo.saldo, hoy: v.hoy, dias })
    const porDia = new Map(p.dias.map(d => [d.fecha, d.saldo]))
    const ignorados = VIEJOS.filter(k => searchParams.has(k))
    return NextResponse.json({
      aviso_supuestos: [
        saldoPedido !== null ? 'Parte del saldo que se pasó, no del que conoce Hilván.' : saldo.incompleto ? `El saldo de partida está incompleto: ${saldo.avisos.join('. ')}.` : saldo.desactualizado ? `El último saldo conocido es del ${saldo.fecha}, ajustado con los movimientos posteriores.` : '',
        'Para ver estados, escenarios y de dónde sale cada fecha, usa hilvan_caja_linea_tiempo.',
        ignorados.length ? `Ya no se usan: ${ignorados.join(', ')}.` : '',
      ].filter(Boolean).join(' '),
      supuestos: { saldo_inicial: saldo.saldo, fecha_saldo: saldoPedido === null ? saldo.fecha : v.hoy, horizonte_dias: dias, plazo_cobro_dias: 'el de cada cliente, o 30' },
      resumen: resumenTexto(p, saldo),
      primera_fecha_negativa: p.primera_negativa,
      saldo_final: p.saldo_final,
      saldo_minimo: p.minimo.saldo,
      fecha_saldo_minimo: p.minimo.fecha,
      totales: { entradas: p.entra, salidas: p.sale, neto: p.entra - p.sale },
      linea_tiempo: v.items.filter(i => i.fecha && i.fecha <= p.hasta).sort((a, b) => a.fecha!.localeCompare(b.fecha!)).map(i => ({
        fecha: i.fecha, tipo: i.tipo, monto: i.monto, concepto: i.concepto, categoria: i.categoria, estado: i.estado, fecha_estimada: i.estado !== 'confirmado', saldo_al_cierre_del_dia: porDia.get(i.fecha!) ?? null,
      })),
      no_suman: v.items.filter(i => !i.fecha).map(i => ({ concepto: i.concepto, monto: i.monto, motivo: i.motivo })),
      avisos: v.avisos,
    })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: e instanceof ErrorCaja ? e.status : 500 })
  }
}
