import { NextResponse } from 'next/server'
import { requireAgentToken } from '@/lib/agent-auth'
import { createAdminClient } from '@/lib/supabase/admin'
import { resolverCategoria, rangoPeriodo, desglose } from '@/lib/agent-inversiones'

export const runtime = 'nodejs'

// GET /api/agent/inversiones?periodo=2026-06|202606|2026&tipo=equipos
// Lista las inversiones (CH-6) con neto e IVA crédito como los calcula el
// estado de resultados. Solo lectura, solo estado (sin consejo de inversión).
export async function GET(req: Request) {
  const unauthorized = requireAgentToken(req)
  if (unauthorized) return unauthorized

  const sp = new URL(req.url).searchParams
  const admin = createAdminClient()
  let q = admin.from('inversiones').select('*').order('fecha_compra', { ascending: false })

  const periodo = sp.get('periodo')
  if (periodo) {
    const r = rangoPeriodo(periodo)
    if (!r) return NextResponse.json({ error: 'periodo inválido (AAAA-MM, AAAAMM o AAAA)' }, { status: 400 })
    q = q.gte('fecha_compra', r.desde).lte('fecha_compra', r.hasta)
  }
  const tipo = sp.get('tipo')
  if (tipo) {
    const c = resolverCategoria(tipo)
    if (!c) return NextResponse.json({ error: 'tipo inválido' }, { status: 400 })
    q = q.eq('categoria', c)
  }

  const { data, error } = await q
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  const items = (data ?? []).map((i: any) => ({ ...i, ...desglose(i) }))
  return NextResponse.json({
    total_bruto: items.reduce((s, i) => s + (i.monto ?? 0), 0),
    total_neto: items.reduce((s, i) => s + i.neto, 0),
    iva_credito: items.reduce((s, i) => s + i.iva_credito, 0),
    cantidad: items.length,
    items,
  })
}
